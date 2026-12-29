import type { ModelDoseState, ModelInstructionFile, ModelInstructionList } from "@omp-studio/studio-protocol";

export const PREVIEW_DOSES: ModelDoseState = {
  sessionId: "preview", selector: "stencil/meta/muse-glimmer-1.5", supportsDoses: true,
  presets: { cheese: "L43N1087+1", bard: "L21N10730-1", caps: "L46N9231-0.2", alien: "L42N15012+0.2" },
};

export function previewDoses(recipe: string | null): ModelDoseState {
  return !recipe || recipe.toLowerCase() === "off" ? PREVIEW_DOSES : {
    ...PREVIEW_DOSES, saved: { active: true, modelId: "meta/muse-glimmer-1.5", recipe },
  };
}

export const PREVIEW_INSTRUCTIONS: ModelInstructionList = {
  selector: "openai/gpt-4o",
  directories: { user: "~/.omp/agent/model-instructions", project: ".omp/model-instructions" },
  files: [
    { scope: "user", name: "style.md", at: "append", state: "shadowed" },
    { scope: "project", name: "style.md", at: "append", state: "matched" },
  ],
};

export function previewInstructionFiles(zh: boolean): ModelInstructionFile[] {
  const style = zh ? "回答时先给出结论。" : "Start with the conclusion.";
  const project = zh ? "说明涉及的文件，保留代码标识符原文。" : "List affected files and preserve code identifiers.";
  return PREVIEW_INSTRUCTIONS.files.map(({ name, scope }) => ({
    name, scope, version: "preview-v1", content: `---\nmodels: "**"\nat: append\n---\n${scope === "user" ? style : project}\n`,
  }));
}
