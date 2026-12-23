/**
 * 上一次有效作品备份（`.ff/backup/page.html`）。
 *
 * 不做逐次版本历史：只在即将覆盖 `page.html`、且被覆盖的内容本身是「有效作品」
 * （通过自检且无报错 / 拦截请求，或已经导出过）时，把那一份存成唯一备份。
 * 模型连续修改产生的中间态不会覆盖备份；用户想回到上一版时由 Agent 调用
 * `manage_versions({ action: "restore_page" })` 恢复。
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { PAGE_FILE } from "../artifacts.ts";
import { readExportRecords, readQualityRecord } from "../mcp/state.ts";
import { atomicWriteFile } from "../shared/fs.ts";

export const BACKUP_DIR = join(".ff", "backup");

const sha1 = (content: Buffer): string => createHash("sha1").update(content).digest("hex");

const backupFileOf = (projectDir: string): string => join(projectDir, BACKUP_DIR, PAGE_FILE);

const writeAtomic = async (target: string, content: Buffer): Promise<void> => {
  await mkdir(dirname(target), { recursive: true });
  await atomicWriteFile(target, content);
};

const readPage = (projectDir: string): Promise<Buffer | undefined> =>
  readFile(join(projectDir, PAGE_FILE)).catch(() => undefined);

/** 页面内容是否算「有效作品」：与当前内容一致的自检记录通过，或这份内容已经导出过。 */
export const isPageValid = async (projectDir: string, content: Buffer): Promise<boolean> => {
  const hash = sha1(content);
  const quality = await readQualityRecord(projectDir, PAGE_FILE);
  if (quality && quality.hash === hash && quality.errors === 0 && quality.blockedRequests === 0) return true;
  const exports = await readExportRecords(projectDir);
  return Object.values(exports).some((record) => record.pageHash === hash);
};

/**
 * 覆盖 `page.html` 之前调用：当前页面有效且内容会变化时，更新唯一一份备份。
 * 返回是否写入了备份。
 */
export const backupValidPageBeforeChange = async (
  projectDir: string,
  nextContent: string | Buffer,
): Promise<boolean> => {
  const next = typeof nextContent === "string" ? Buffer.from(nextContent, "utf8") : nextContent;
  const current = await readPage(projectDir);
  if (!current || current.equals(next)) return false;
  if (!(await isPageValid(projectDir, current))) return false;
  await writeAtomic(backupFileOf(projectDir), current);
  return true;
};

export interface PageBackup {
  content: Buffer;
  savedAt: number;
  bytes: number;
}

/** 读取唯一一份上次有效作品备份；没有返回 null。 */
export const readPageBackup = async (projectDir: string): Promise<PageBackup | null> => {
  const file = backupFileOf(projectDir);
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile()) return null;
  const content = await readFile(file).catch(() => undefined);
  if (!content) return null;
  return { content, savedAt: info.mtimeMs, bytes: content.byteLength };
};

export interface RestorePageResult {
  content: Buffer;
  /** 恢复前当前页面本身有效，已换进备份位（仍只有一份，可再恢复回来） */
  previousPreserved: boolean;
}

/**
 * 把上次有效作品备份恢复到 `page.html`；没有备份返回 null。
 * 如果当前页没被改坏（同样有效），先把它换进备份位，恢复本身也可反悔。
 */
export const restorePageBackup = async (projectDir: string): Promise<RestorePageResult | null> => {
  const backup = await readPageBackup(projectDir);
  if (!backup) return null;
  const current = await readPage(projectDir);
  let previousPreserved = false;
  if (current && !current.equals(backup.content) && (await isPageValid(projectDir, current))) {
    await writeAtomic(backupFileOf(projectDir), current);
    previousPreserved = true;
  }
  await writeAtomic(join(projectDir, PAGE_FILE), backup.content);
  return { content: backup.content, previousPreserved };
};
