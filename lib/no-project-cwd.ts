import { join } from "path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

/**
 * A non-existent absolute path standing in for "no project selected".
 *
 * Some routes answer without a project: Settings › Models lists and toggles the
 * global `enabledModels`, the selectors' "save as default" writes the global
 * defaults, and Settings › Plugins lists the global packages. Reading against a
 * path that does not exist yields the global settings only, which is exactly the
 * project-less answer.
 *
 * The server's own working directory must never play this part: packaged, it is
 * the app bundle (its `.pi/settings.json` is not the user's, and the file
 * allow-list rightly refuses it), and in development it is the flying-free
 * checkout. Either way it silently answers for a project the person never chose.
 */
export function noProjectCwd(agentDir = getAgentDir()): string {
  return join(agentDir, "__no_project__");
}
