import { randomBytes } from "node:crypto";
import { link, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export const atomicWriteFile = async (
  file: string,
  data: string | Buffer,
  options: { mode?: number } = {},
): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  const temporary = join(
    dirname(file),
    `.${basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temporary, data, {
      encoding: typeof data === "string" ? "utf8" : undefined,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
};

export const atomicWriteJson = async (
  file: string,
  value: unknown,
  options: { mode?: number } = {},
): Promise<void> => {
  await atomicWriteFile(file, `${JSON.stringify(value, null, 2)}\n`, options);
};

export const exclusiveCreateJson = async (
  file: string,
  value: unknown,
  options: { mode?: number } = {},
): Promise<void> => {
  await mkdir(dirname(file), { recursive: true });
  const temporary = join(
    dirname(file),
    `.${basename(file)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      encoding: "utf8",
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    });
    await link(temporary, file);
  } finally {
    await rm(temporary, { force: true }).catch(() => undefined);
  }
};
