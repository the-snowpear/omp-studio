import { useEffect, useMemo, useRef, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { InputPreferencesContext, DEFAULT_INPUT_PREFERENCES } from "../composer/InputPreferences";
import { useInputConfirmation } from "../composer/useInputConfirmation";
import { ApprovalCard } from "../deck/ApprovalCard";
import { ChipComposer, type ChipComposerHandle } from "../composer/ChipComposer";
import { ComposerRecipient } from "../composer/ComposerRecipient";
import { composerAgentAddress } from "../composer/agentAddress";
import { snapshotFromRichText } from "../composer/richTextAdapter";
import { emptySnapshot } from "../composer/types";
import { composerMentionsPreview, PREVIEW_COMPOSER_AGENTS } from "../preview/composerMentionsPreview";
import { nativeMentionCandidate, mentionScope } from "../composer/mentionScopes";
import { ModelRequestFields } from "../models/config/ModelRequestFields";
import { blankCustomForm } from "../models/config/drafts";
import { AccountStatusPane } from "../models/AccountStatusPane";
import { getPreviewAccountStatus } from "../preview/accountsPreview";
import "../composer/composerModes.css";

/** Actual product components, with controlled local receipts instead of a live provider. */
export function ComposerMigrationHarness() {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview } = usePreviewMode();
  const editor = useRef<ChipComposerHandle>(null);
  const [draft, setDraft] = useState(emptySnapshot);
  const [model, setModel] = useState(blankCustomForm);
  const [result, setResult] = useState("");
  const confirmation = useInputConfirmation("qa");
  const address = composerAgentAddress(draft, PREVIEW_COMPOSER_AGENTS);
  const client = useMemo(() => {
    const commands: Record<string, unknown> = {};
    let sequence = 0;
    return {
      command: async (name: string) => {
        const requestId = String(++sequence);
        commands[requestId] = { status: "completed", result: name === "accounts.logout" ? { loggedOut: true, signOutError: "Provider unavailable" } : { result: getPreviewAccountStatus(false) } };
        return { requestId };
      },
      query: async (_name: string, input: { text?: string }) => ({ detected: false, richText: [input.text ?? ""], atoms: [] }),
      getState: () => ({ commands }), subscribe: () => () => {},
    } as unknown as StudioClient;
  }, []);
  const capabilities = useMemo(() => ({ capabilities: ["accounts.status", "accounts.logout"].map(id => ({ id, grade: "stable" })) }) as ClientBootstrap["capabilityManifest"], []);
  useEffect(() => {
    editor.current!.setSnapshot(snapshotFromRichText([
      "@reviewer Review this draft ", { type: "image", n: 1 }, " ",
      { type: "paste", n: 1, content: ["First note\nSecond note\nThird note"], wrapped: true },
    ], { images: [{ type: "image", mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6X8AAAAASUVORK5CYII=" }] }));
  }, []);
  const confirm = async (action: "clear" | "interrupt") => { if (await confirmation.request(action, "confirm")) setResult(action); };
  return <InputPreferencesContext.Provider value={{ ...DEFAULT_INPUT_PREFERENCES, "tools.approvalKeys": "strict", "paste.largeMenuThreshold": 3 }}>
    <main style={{ maxWidth: 1100, margin: "24px auto", padding: 24, display: "grid", gap: 24 }}>
      <h1>{zh ? "输入与账户 · 迁移验收" : "Composer & accounts · migration review"}</h1>
      <p>{preview ? (zh ? "预览数据" : "Preview data") : (zh ? "受控客户端 · 实际组件" : "Controlled client · actual components")}</p>
      <section className="card" style={{ padding: 20, marginTop: 340 }} data-qa="composer">
        {address ? <ComposerRecipient label={address.label} agent={address.agent} onRemove={() => editor.current!.setSnapshot(address.body)} /> : null}
        <ChipComposer ref={editor} secrets={{ client, sessionId: "qa" }} onChange={setDraft} onSubmit={() => setResult("sent")}
          nativeMentionsAvailable loadMentions={async (_trigger, query) => composerMentionsPreview(zh).filter(item => !mentionScope(query) || item.category === mentionScope(query)).map(nativeMentionCandidate)}
          importAttachment={async () => ({ uri: "local://paste.md", path: "paste.md" })} />
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button className="btn outline" onClick={() => void confirm("clear")}>{zh ? "清空草稿" : "Clear draft"}</button>
          <button className="btn outline" onClick={() => void confirm("interrupt")}>{zh ? "停止任务" : "Stop turn"}</button>
        </div>
        <output data-qa="state">{JSON.stringify({ text: draft.text, images: draft.images.length, paste: draft.doc.nodes.filter(n => n.type === "chip" && n.chip.kind === "paste").length, recipient: address?.id, result })}</output>
      </section>
      <section data-qa="approval"><ApprovalCard view={{ title: "git diff --stat", toolLabel: "bash", risk: "low", command: "git diff --stat" }} onAllow={() => setResult("allowed")} onAlways={() => setResult("always")} onDeny={() => setResult("denied")} /></section>
      <section className="card" style={{ padding: 20, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 18 }} data-qa="model"><ModelRequestFields draft={model} onChange={patch => setModel(old => ({ ...old, ...patch }))} /></section>
      <AccountStatusPane client={client} sessionId="qa" standalone capabilities={capabilities} />
      {confirmation.dialog}
    </main>
  </InputPreferencesContext.Provider>;
}
