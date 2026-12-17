/** 用系统默认浏览器打开 URL（打不开只告警，不影响命令本身）。 */
import { spawn } from "node:child_process";

export const openBrowser = (url: string): void => {
  const [command, args]: [string, string[]] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const opener = spawn(command, args, { stdio: "ignore", detached: true });
    opener.on("error", () => {
      console.error(`[flying-free] 没能自动打开浏览器，请手动访问：${url}`);
    });
    opener.unref();
  } catch {
    console.error(`[flying-free] 没能自动打开浏览器，请手动访问：${url}`);
  }
};
