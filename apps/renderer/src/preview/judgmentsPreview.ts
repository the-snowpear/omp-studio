import type { JudgmentEvaluationSpec } from "@omp-studio/studio-protocol";
import { isZh } from "../i18n";

export function getPreviewJudgmentSpec(zh = isZh()): Omit<JudgmentEvaluationSpec, "kind"> & { intent: string } {
  return {
    intent: zh ? "检查工作台验收说明" : "Check workbench acceptance notes",
    concurrency: 4,
    retries: 1,
    minOk: 1,
    items: zh
      ? [
          { key: "composer", state: "输入框保留草稿，发送前可以编辑。" },
          { key: "services", state: "保存服务配置不会自动启动。" },
          { key: "quota", state: "额度刷新失败时显示未知。" },
        ]
      : [
          { key: "composer", state: "The composer preserves the draft so it can be edited before sending." },
          { key: "services", state: "Saving a service configuration does not auto-start it." },
          { key: "quota", state: "Quota shows unknown when refresh fails." },
        ],
    questions: { clear: { type: "bool", instructions: "Does the description explain observable behavior?" } },
  };
}
