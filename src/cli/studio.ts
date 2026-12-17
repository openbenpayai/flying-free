/**
 * `flying-free studio <目录>`：在 flying-free 工作台里打开一个（由外部 Agent 或 CLI 创建的）项目。
 *
 * 做法：把全局设置里的工作目录切成项目所在目录、当前项目切成项目 id，然后起本地服务并打开浏览器。
 * 服务端 `/api/bootstrap` 会按设置里的 projectId 返回项目快照；已有 page.html 的项目会被推断为「修改」阶段。
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isProjectId } from "../server/project.ts";
import { SettingsStore } from "../server/settings.ts";
import { CliError } from "./errors.ts";
import { openBrowser } from "./open.ts";

export interface StudioTarget {
  id: string;
  dir: string;
  workCwd: string;
}

export interface PrepareStudioOptions {
  projectDir: string;
  cwd?: string;
  /** 测试用：换掉 ~/.flying-free/settings.json */
  settingsFile?: string;
}

/** 校验项目目录、把工作目录 / 当前项目写进设置，返回打开目标。 */
export const prepareStudioTarget = async (options: PrepareStudioOptions): Promise<StudioTarget> => {
  const dir = resolve(options.cwd ?? process.cwd(), options.projectDir);
  const info = await stat(dir).catch(() => undefined);
  if (!info?.isDirectory()) {
    throw new CliError(`项目目录不存在：${options.projectDir}`, { code: "no_project" });
  }
  const id = basename(dir);
  if (!isProjectId(id)) {
    throw new CliError(`项目目录名「${id}」不能作为工作台项目 id：需以字母或数字开头，只含字母、数字、点、下划线、连字符。`, {
      code: "invalid_project_id",
    });
  }
  if (!existsSync(join(dir, ".project.json"))) {
    throw new CliError(`目录还不是 flying-free 项目（缺少 .project.json）：${dir}`, {
      code: "not_initialized",
      hint: `先运行：npx -y flying-free init ${JSON.stringify(options.projectDir)}`,
    });
  }
  const workCwd = dirname(dir);
  const store = new SettingsStore(options.settingsFile);
  await store.update({ workCwd, projectId: id });
  return { id, dir, workCwd };
};

export interface StartStudioOptions {
  target: StudioTarget;
  packageRoot: string;
  port?: number;
  noOpen?: boolean;
  /** 不转发服务子进程的 stdout（`--json` 模式：保证 stdout 只有一份 JSON） */
  quiet?: boolean;
  onReady?: (info: { url: string; port: number }) => void;
}

const serverEntryOf = (packageRoot: string): { file: string; args: string[] } => {
  const candidates = [
    { file: join(packageRoot, "dist", "server", "index.js"), args: [] as string[] },
    { file: join(packageRoot, "src", "server", "index.ts"), args: ["--experimental-strip-types"] },
  ];
  const found = candidates.find((candidate) => existsSync(candidate.file));
  if (!found) {
    throw new CliError("包不完整：缺少 dist/server/index.js（发布包）或 src/server/index.ts（源码仓库）。请重新安装。", {
      code: "missing_server",
    });
  }
  return found;
};

/** 起本地工作台服务、解析出带访问令牌的地址、按需打开浏览器；返回进程退出码。 */
export const startStudioServer = async (options: StartStudioOptions): Promise<number> => {
  if (!existsSync(join(options.packageRoot, "web", "dist", "index.html"))) {
    throw new CliError("缺少前端构建产物 web/dist/index.html：在源码仓库里先运行 npm run build，或使用已发布的 npm 包。", {
      code: "missing_web",
    });
  }
  const entry = serverEntryOf(options.packageRoot);
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.port !== undefined) env.PORT = String(options.port);
  const child = spawn(process.execPath, [...entry.args, entry.file], {
    cwd: process.cwd(),
    env,
    stdio: ["ignore", "pipe", "inherit"],
  });

  return await new Promise<number>((resolveExit) => {
    let ready = false;
    let buffer = "";
    const forward = (signal: NodeJS.Signals): void => {
      if (!child.killed) child.kill(signal);
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, forward);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      if (options.quiet !== true) process.stdout.write(chunk);
      if (ready) return;
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const match = /flying-free server: (http:\/\/\S+)/.exec(line);
        if (!match) continue;
        ready = true;
        const url = match[1] as string;
        const port = Number(new URL(url).port);
        options.onReady?.({ url, port });
        if (!options.noOpen) openBrowser(url);
        break;
      }
    });
    child.on("error", (error) => {
      console.error(`[flying-free] 启动工作台失败：${error.message}`);
      resolveExit(1);
    });
    child.on("exit", (code, signal) => {
      for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.off(name, forward);
      if (signal) resolveExit(0);
      else resolveExit(code ?? 0);
    });
  });
};
