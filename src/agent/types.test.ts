import assert from "node:assert/strict";
import { test } from "node:test";
import {
  convertToLlm,
  isCustomMessage,
  messageText,
  noteMessage,
  projectStateMessage,
  summaryMessage,
  type AgentMessage,
} from "./types.ts";

test("note 不进模型，summary / projectState 映射成 user 消息", () => {
  const messages: AgentMessage[] = [
    { role: "system", content: "前缀", timestamp: 1 },
    { role: "user", content: "你好", timestamp: 2 },
    noteMessage("审计", { action: "confirm_brief" }, 3),
    summaryMessage("摘要正文", { fromSeq: 1, toSeq: 9 }, 0, 4),
    projectStateMessage("<project_state>stage: brief</project_state>", 5),
    {
      role: "assistant",
      content: [{ type: "text", text: "嗨" }],
      api: "faux",
      provider: "faux",
      model: "m",
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: 6,
    },
  ];

  const llm = convertToLlm(messages);
  assert.deepEqual(
    llm.map((message) => message.role),
    ["system", "user", "user", "user", "assistant"],
  );
  assert.equal(messageText(llm[2] as never), "<conversation_summary>\n摘要正文\n</conversation_summary>");
  assert.equal(messageText(llm[3] as never), "<project_state>stage: brief</project_state>");
});

test("自定义消息判定", () => {
  assert.equal(isCustomMessage(noteMessage("x")), true);
  assert.equal(isCustomMessage({ role: "user", content: "x", timestamp: 1 }), false);
});

test("messageText 覆盖四种角色", () => {
  assert.equal(messageText({ role: "user", content: "hi", timestamp: 1 }), "hi");
  assert.equal(messageText({ role: "system", content: "s", timestamp: 1 }), "s");
  assert.equal(
    messageText({
      role: "toolResult",
      toolCallId: "1",
      toolName: "read_file",
      content: [{ type: "text", text: "内容" }],
      isError: false,
      timestamp: 1,
    } as never),
    "内容",
  );
});
