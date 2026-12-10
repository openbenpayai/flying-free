/**
 * 会话持久化：JSONL 只追加 + 崩溃恢复（agent-design-v1 §10）。
 * pi 不提供持久化；transcript 存在 `agent.state.messages`，我们把它落成记录。
 *
 * 耦合点（升级 pi 时先看这里）：transcript 的消息角色 / 字段变化 → 旧 session 文件的兼容。
 */
import { mkdir, open, readFile, truncate } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentMessage, ToolResultMessage } from "./types.ts";

export type SessionRecord =
  | { type: "meta"; version: 1; sessionId: string; projectId: string; createdAt: number }
  | { type: "message"; seq: number; ts: number; message: AgentMessage }
  | { type: "snapshot"; seq: number; ts: number; manifestId: string; stage: string; note?: string }
  | { type: "revert"; seq: number; ts: number; manifestId: string; note?: string };

/** 追加时不需要调用方给 seq / ts。 */
export type NewRecord =
  | { type: "message"; message: AgentMessage }
  | { type: "snapshot"; manifestId: string; stage: string; note?: string }
  | { type: "revert"; manifestId: string; note?: string };

export interface StoreMeta {
  sessionId: string;
  projectId: string;
}

export class SessionStore {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly handle: FileHandle;
  readonly file: string;
  private readonly loaded: SessionRecord[];
  private seq: number;
  private rev: number;

  private constructor(handle: FileHandle, file: string, loaded: SessionRecord[], seq: number, rev: number) {
    this.handle = handle;
    this.file = file;
    this.loaded = loaded;
    this.seq = seq;
    this.rev = rev;
  }

  static async open(file: string, meta: StoreMeta): Promise<SessionStore> {
    await mkdir(dirname(file), { recursive: true });
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    const records: SessionRecord[] = [];
    const lines = text.split("\n");
    let goodLength = 0;
    let truncatedTail = false;
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index] ?? "";
      if (line === "") {
        goodLength += 1;
        continue;
      }
      const isLast = index === lines.length - 1;
      try {
        records.push(JSON.parse(line) as SessionRecord);
        goodLength += line.length + 1;
      } catch {
        if (isLast) {
          // 崩溃留下的半截最后一行：丢弃并截断文件
          truncatedTail = true;
          break;
        }
        goodLength += line.length + 1;
      }
    }
    if (truncatedTail) {
      await truncate(file, Buffer.byteLength(text.slice(0, goodLength), "utf8"));
    }

    const handle = await open(file, "a");
    let seq = 0;
    for (const record of records) {
      if ("seq" in record && record.seq > seq) seq = record.seq;
    }
    const store = new SessionStore(handle, file, records, seq + 1, records.length);
    if (!records.some((record) => record.type === "meta")) {
      const metaRecord: SessionRecord = {
        type: "meta",
        version: 1,
        sessionId: meta.sessionId,
        projectId: meta.projectId,
        createdAt: Date.now(),
      };
      await handle.write(`${JSON.stringify(metaRecord)}\n`);
      records.push(metaRecord);
      store.rev++;
    }
    return store;
  }

  get nextSeq(): number {
    return this.seq;
  }

  /** 任何落盘变化 +1 */
  get revision(): number {
    return this.rev;
  }

  get records(): readonly SessionRecord[] {
    return this.loaded;
  }

  messages(): AgentMessage[] {
    return this.loaded.flatMap((record) => (record.type === "message" ? [record.message] : []));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** 只追加；写完 datasync，保证"UI 看到的已经落盘"。 */
  async append(record: NewRecord): Promise<number> {
    return this.enqueue(async () => {
      const seq = this.seq++;
      const full = { ...record, seq, ts: Date.now() } as SessionRecord;
      await this.handle.write(`${JSON.stringify(full)}\n`);
      await this.handle.datasync();
      this.loaded.push(full);
      this.rev++;
      return seq;
    });
  }

  /** `projectState` 是视图层的临时注入，永远不落盘。 */
  async appendMessage(message: AgentMessage): Promise<number | undefined> {
    if (message.role === "projectState") return undefined;
    return this.append({ type: "message", message });
  }

  async close(): Promise<void> {
    await this.queue;
    await this.handle.close();
  }
}

export interface RepairResult {
  messages: AgentMessage[];
  /** 补出来的 toolResult（调用方负责落盘） */
  synthesized: ToolResultMessage[];
}

/**
 * 崩溃恢复：assistant 里有 toolCall 但缺 toolResult → 每个缺失的 id 补一条 isError 的结果，**不重跑**。
 * 补完后尾部是 toolResult，可以直接 `agent.continue()` 续跑。
 */
export const repairTranscript = (messages: readonly AgentMessage[]): RepairResult => {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") answered.add(message.toolCallId);
  }
  const synthesized: ToolResultMessage[] = [];
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const block of message.content) {
      if (block.type !== "toolCall" || answered.has(block.id)) continue;
      answered.add(block.id);
      synthesized.push({
        role: "toolResult",
        toolCallId: block.id,
        toolName: block.name,
        content: [{ type: "text", text: "运行被中断，未执行" }],
        isError: true,
        timestamp: Date.now(),
      } as ToolResultMessage);
    }
  }
  return { messages: [...messages, ...synthesized], synthesized };
};

const isFailedAssistant = (message: AgentMessage | undefined): boolean =>
  message?.role === "assistant" && (message.stopReason === "error" || message.stopReason === "aborted");

/**
 * 尾部噪声：不会成为"发给模型的最后一条"，所以不该挡住失败 assistant 的弹出。
 * - `note`：`convertToLlm` 直接过滤；
 * - `system`：`buildView` 把所有 system 提到视图最前，尾部另有 `<project_state>`（→ user），
 *   不支持中途 system 的 provider 还会 `collapseSystemMessages` 再折一次；
 * - `projectState`：只活在视图层，永远不落盘。
 *
 * `toolResult` / `user` / `summary` / 正常 assistant 都**不是**噪声：扫到它们就停，
 * 否则会把"已经有结果"的失败 assistant 弹掉，留下孤儿 toolResult。
 */
const isTailNoise = (message: AgentMessage): boolean =>
  message.role === "note" || message.role === "system" || message.role === "projectState";

/**
 * 失败 / 被中断的 assistant 消息：加载与重试时只在内存里弹出（磁盘保留，排障要用）。
 *
 * 允许尾部噪声（note / system / projectState）挡在它后面——阶段迁移会在 run 内往尾部追加
 * `stage_changed` note 和阶段 section，不跳过就会漏弹，导致下一次 `continue()` 撞上 assistant 尾部。
 */
export const dropFailedTail = (messages: readonly AgentMessage[]): AgentMessage[] => {
  const kept = [...messages];
  for (;;) {
    let index = kept.length - 1;
    while (index >= 0 && isTailNoise(kept[index] as AgentMessage)) index -= 1;
    if (index < 0 || !isFailedAssistant(kept[index])) break;
    kept.splice(index, 1);
  }
  return kept;
};
