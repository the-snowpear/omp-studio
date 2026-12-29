import type { TextToolModelState } from "@omp-studio/studio-protocol";

// The preview client identifies a demo workspace; no command or real settings are involved.
const choices = new WeakMap<object, { global?: boolean; override: boolean | null }>();
export function previewTextTools(owner: object, change?: { global: boolean | undefined } | { override: boolean | null }) {
  const choice = choices.get(owner) ?? { override: null };
  if (change) {
    if ("override" in change) choice.override = change.override;
    else if (change.global === undefined) delete choice.global;
    else choice.global = change.global;
    choices.set(owner, choice);
  }
  const model: TextToolModelState = {
    key: "local/qwen3", nativeOnly: false, enabled: choice.override ?? choice.global ?? false,
    override: choice.override, configured: choice.global !== undefined, madeNativeCall: false,
  };
  return { model, global: choice.global };
}
