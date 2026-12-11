/** read_skill：模型主动读技能正文；正文带 `<skill name hash>` 标记，beforeToolCall 靠它判定"读过"。 */
import { obj, str } from "@earendil-works/pi-schema";
import { skillTag } from "../skills/index.ts";
import type { StudioTool, ToolDeps } from "./deps.ts";

const readSkillParams = obj({
  name: str({ description: "技能名，见系统提示词里的技能索引" }),
});

export const readSkillTool = (deps: ToolDeps): StudioTool<typeof readSkillParams> => ({
  name: "read_skill",
  label: "读技能",
  description: "读技能正文。使用绑定了技能的工具之前先读。",
  parameters: readSkillParams,
  async execute(_toolCallId, params) {
    const skill = deps.skills.get(params.name);
    if (!skill) {
      const available = deps.skills
        .list()
        .map((candidate) => candidate.name)
        .join("、");
      throw new Error(`没有名为 ${params.name} 的技能；可用：${available || "无"}`);
    }
    deps.bus.publish({ type: "skill_loaded", name: skill.name, hash: skill.hash, via: "read_skill" });
    return {
      content: [{ type: "text", text: skillTag(skill) }],
      details: { name: skill.name, hash: skill.hash },
    };
  },
});
