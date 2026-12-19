import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { InteractionId, SessionId } from "@omp-studio/client-contract";
import type { InteractionForm } from "@omp-studio/studio-protocol";
import { InteractionDeck } from "../InteractionDeck";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PreviewDeck } from "../preview/PreviewDeck";
import { getPreviewFormCards, getPreviewFormLong, getPreviewFormShort } from "../preview/formPreview";
import { closeFormSession, FormSession, type FormInteraction, type ReadInteractionForm } from "./FormSession";
import { QueuedDeck, type QueuedDeckItem } from "./QueuedDeck";

const PREVIEW_FORM_SHORT = getPreviewFormShort();
const PREVIEW_FORM_LONG = getPreviewFormLong();

const interactions: FormInteraction[] = [];
const localSessions: FormSession[] = [];
let originalTier: string | null;
let originalUrl: string;
let counter = 0;
beforeEach(() => {
  originalTier = document.documentElement.getAttribute("data-perf-tier");
  originalUrl = window.location.href;
  document.documentElement.setAttribute("data-perf-tier", "L1");
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:form-graphic");
    static revokeObjectURL = vi.fn();
  });
});
afterEach(() => {
  cleanup();
  for (const interaction of interactions.splice(0)) closeFormSession(interaction);
  for (const session of localSessions.splice(0)) session.close();
  if (originalTier === null) document.documentElement.removeAttribute("data-perf-tier");
  else document.documentElement.setAttribute("data-perf-tier", originalTier);
  window.history.replaceState(null, "", originalUrl);
  vi.unstubAllGlobals();
});
function pending(dto: InteractionForm, id = `form-ui-${++counter}`): FormInteraction {
  const interaction: FormInteraction = { kind: "form", interactionId: id as InteractionId, sessionId: id as SessionId, leaseGeneration: 1, title: "Agent 提问", summary: "确认交互行为", fieldCount: dto.fields.length, sectionCount: dto.sections.length };
  interactions.push(interaction);
  return interaction;
}
async function local(dto: InteractionForm, id: string): Promise<FormSession> {
  const session = new FormSession(pending(dto, id));
  localSessions.push(session);
  await session.load(() => Promise.resolve(dto));
  return session;
}

it.each([
  ["Accept", "submit", { data: { port: 42 } }],
  ["Decline", "cancel", { action: "decline" }],
  ["Cancel", "cancel", { action: "cancel" }],
] as const)("sends the explicit elicitation choice for %s", async (button, decision, value) => {
  const form: InteractionForm = {
    declinable: true, hidden: [], defaults: { port: 42 },
    fields: [{ kind: "text", id: "port", name: "port", question: "Port", label: [{ text: "Port" }], type: "number", multiline: false, value: "42", placeholder: "", required: true, rows: 1 }],
    sections: [{ title: [], fieldset: false, blocks: [{ kind: "field", fieldId: "port" }] }],
  };
  const interaction = { ...pending(form), declinable: true };
  const respond = vi.fn(async () => true);
  render(<I18nProvider forcedLanguage="en"><InteractionDeck interaction={interaction}
    readForm={async () => form} onRespond={respond} disabled={false} /></I18nProvider>);
  const control = await screen.findByRole<HTMLButtonElement>("button", { name: button });
  await waitFor(() => expect(control.disabled).toBe(false));
  fireEvent.click(control);
  await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith(decision, value));
});

it("preserves field DOM and edits through fieldset navigation, collapse, expansion and metadata refresh", async () => {
  const interaction = pending(PREVIEW_FORM_LONG);
  const read = vi.fn<ReadInteractionForm>(() => Promise.resolve(PREVIEW_FORM_LONG));
  const respond = vi.fn(() => Promise.resolve(true));
  const { rerender } = render(<InteractionDeck interaction={interaction} readForm={read} onRespond={respond} disabled={false} />);
  await screen.findByRole("navigation", { name: "表单题组" });
  fireEvent.click(screen.getByRole("button", { name: /交互参数/ }));
  const input = screen.getByRole("textbox", { name: "惯性衰减系数" }) as HTMLInputElement;
  expect(screen.getByRole("textbox", { name: "停止阈值" })).toBeTruthy();
  fireEvent.change(input, { target: { value: "0.85" } });
  fireEvent.click(screen.getByRole("button", { name: /1\s*惯性/ }));
  expect(input.isConnected).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: /交互参数/ }));
  expect(screen.getByRole("textbox", { name: "惯性衰减系数" })).toBe(input);
  fireEvent.click(screen.getByRole("button", { name: "收起表单" }));
  expect(input.isConnected).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "展开" }));
  expect(screen.getByRole("textbox", { name: "惯性衰减系数" })).toBe(input);
  fireEvent.click(screen.getByRole("button", { name: "放大表单" }));
  rerender(<InteractionDeck interaction={{ ...interaction, title: "更新的表单标题", summary: "更新的摘要" }} readForm={read} onRespond={respond} disabled={false} />);
  expect(screen.getByText("更新的表单标题")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "惯性衰减系数" })).toBe(input);
  expect(input.value).toBe("0.85");
  expect(read).toHaveBeenCalledTimes(1);
});

it("keeps transient drafts after a Deck host remount but starts fresh on a new lease", async () => {
  const interaction = pending(PREVIEW_FORM_LONG);
  const read = vi.fn<ReadInteractionForm>(() => Promise.resolve(PREVIEW_FORM_LONG));
  const respond = vi.fn(() => Promise.resolve(true));
  const first = render(<InteractionDeck interaction={interaction} readForm={read} onRespond={respond} disabled={false} />);
  await screen.findByRole("navigation", { name: "表单题组" });
  fireEvent.click(screen.getByRole("button", { name: /交互参数/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "惯性衰减系数" }), { target: { value: "0.81" } });
  first.unmount();
  const second = render(<InteractionDeck interaction={interaction} readForm={read} onRespond={respond} disabled={false} />);
  expect((screen.getByRole("textbox", { name: "惯性衰减系数" }) as HTMLInputElement).value).toBe("0.81");
  expect(read).toHaveBeenCalledTimes(1);
  const next = { ...interaction, leaseGeneration: 2 };
  interactions.push(next);
  second.rerender(<InteractionDeck interaction={next} readForm={read} onRespond={respond} disabled={false} />);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await screen.findByRole("navigation", { name: "表单题组" });
  fireEvent.click(screen.getByRole("button", { name: /交互参数/ }));
  expect((screen.getByRole("textbox", { name: "惯性衰减系数" }) as HTMLInputElement).value).toBe("0.92");
});

it("does not remount a visited form's input while paging to another queued form", async () => {
  const a = await local(PREVIEW_FORM_LONG, `queue-a-${++counter}`);
  const b = await local(PREVIEW_FORM_SHORT, `queue-b-${++counter}`);
  const items: QueuedDeckItem[] = [
    { kind: "form", id: "a", title: "参数", summary: "参数", session: a },
    { kind: "form", id: "b", title: "惯性", summary: "惯性", session: b },
  ];
  render(<QueuedDeck items={items} regionLabel="待处理提问" />);
  fireEvent.click(screen.getByRole("button", { name: /交互参数/ }));
  const input = screen.getByRole("textbox", { name: "惯性衰减系数" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "0.7" } });
  fireEvent.click(screen.getByRole("button", { name: "下一个请求" }));
  expect(input.isConnected).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "上一个请求" }));
  expect(screen.getByRole("textbox", { name: "惯性衰减系数" })).toBe(input);
  expect(input.value).toBe("0.7");
});

it("makes Other reachable from radio keys, keeps option notes attached and sends native named data", async () => {
  const interaction = pending(PREVIEW_FORM_SHORT);
  const respond = vi.fn(() => Promise.resolve(true));
  render(<InteractionDeck interaction={interaction} readForm={() => Promise.resolve(PREVIEW_FORM_SHORT)} onRespond={respond} disabled={false} />);
  const setting = await screen.findByRole("radio", { name: /^做成设置项/ });
  fireEvent.keyDown(setting, { key: "End" });
  const other = await screen.findByRole("textbox", { name: "Other：拖拽平移是否需要惯性？" });
  await waitFor(() => expect(document.activeElement).toBe(other));
  fireEvent.change(other, { target: { value: "只给触控板加惯性" } });
  expect(setting.getAttribute("aria-checked")).toBe("false");
  expect(screen.queryByRole("radio", { name: "默认关" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.queryByRole("radio", { name: /^做成设置项/ })).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "默认关" }));
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认关" }));
  fireEvent.change(screen.getByRole("textbox", { name: "附注：默认关" }), { target: { value: "保留精确定位" } });
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getByText(/Other: 只给触控板加惯性/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { data: { inertia: "只给触控板加惯性", default: "off" }, notes: [
    { name: "default", question: "如果做成设置项，默认值怎么定？", option: "默认关", value: "off", text: "保留精确定位" },
  ] }));
});

it("keeps visible notes on unselected choices and lets the user remove them without changing the vote", async () => {
  const interaction = pending(PREVIEW_FORM_SHORT);
  const respond = vi.fn(() => Promise.resolve(true));
  render(<InteractionDeck interaction={interaction} readForm={() => Promise.resolve(PREVIEW_FORM_SHORT)} onRespond={respond} disabled={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认开" }));
  const note = screen.getByRole("textbox", { name: "附注：默认开" });
  fireEvent.change(note, { target: { value: "仅供讨论\n保留默认关" } });
  expect(screen.getByRole("radio", { name: "默认关" }).getAttribute("aria-checked")).toBe("true");
  fireEvent.click(screen.getByRole("radio", { name: "默认开" }));
  fireEvent.click(screen.getByRole("radio", { name: "默认关" }));
  expect(screen.getByText("未选中，仍会提交附注")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认关" }));
  fireEvent.click(screen.getByRole("button", { name: "移除附注：默认关" }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(document.querySelector(".form-review")?.textContent).toContain("默认开（未选中） · 仅供讨论\n保留默认关");
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", expect.objectContaining({
    data: { inertia: "setting", default: "off" },
    notes: [expect.objectContaining({ option: "默认开", unchosen: true, text: "仅供讨论\n保留默认关" })],
  })));
});

async function pasteSlowNoteImage() {
  const interaction = pending(PREVIEW_FORM_SHORT);
  const respond = vi.fn(() => Promise.resolve(true));
  render(<InteractionDeck interaction={interaction} readForm={() => Promise.resolve(PREVIEW_FORM_SHORT)} onRespond={respond} disabled={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认开" }));
  const note = screen.getByRole("textbox", { name: "附注：默认开" });
  const read = Promise.withResolvers<ArrayBuffer>();
  const file = new File(["test"], "pending.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: () => read.promise });
  fireEvent.paste(note, { clipboardData: { files: [file] } });
  return { respond, note, finish: () => act(async () => { read.resolve(new Uint8Array([97]).buffer); }) };
}

it("submits a pending image once, even when Ctrl+Enter is pressed immediately after pasting", async () => {
  const { note, respond, finish } = await pasteSlowNoteImage();
  fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
  fireEvent.keyDown(note, { key: "Enter", ctrlKey: true });
  expect(respond).not.toHaveBeenCalled();
  await finish();
  await waitFor(() => expect(respond).toHaveBeenCalledTimes(1));
  expect(respond).toHaveBeenCalledWith("submit", expect.objectContaining({
    data: { inertia: "setting", default: "off" },
    notes: [expect.objectContaining({ unchosen: true, option: "默认开", images: [expect.objectContaining({ data: "YQ==" })] })],
  }));
});

it("does not return a discarded upload after reopening the same option's note", async () => {
  const { finish } = await pasteSlowNoteImage();
  fireEvent.click(screen.getByRole("button", { name: "移除附注：默认开" }));
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认开" }));
  await finish();
  expect(screen.queryByRole("button", { name: "移除图片 1" })).toBeNull();
});

it("inserts a browser video filename into native Other and option notes without replacing surrounding text", async () => {
  const interaction = pending(PREVIEW_FORM_SHORT);
  render(<InteractionDeck interaction={interaction} readForm={() => Promise.resolve(PREVIEW_FORM_SHORT)} onRespond={vi.fn()} disabled={false} />);
  const drop = (field: HTMLInputElement | HTMLTextAreaElement) => {
    fireEvent.change(field, { target: { value: "see here" } });
    field.setSelectionRange(4, 8);
    fireEvent.drop(field, { dataTransfer: { files: [new File([""], "clip.webm")] } });
    expect(field.value).toBe("see clip.webm");
  };
  fireEvent.keyDown(await screen.findByRole("radio", { name: /^做成设置项/ }), { key: "End" });
  drop(await screen.findByRole<HTMLInputElement>("textbox", { name: /^Other/ }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("radio", { name: "默认关" }));
  fireEvent.click(screen.getByRole("button", { name: "添加附注：默认关" }));
  drop(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "附注：默认关" }));
});

it("pages loose questions with their context and opens the invalid page on submission", async () => {
  const decay = PREVIEW_FORM_LONG.fields[2]!;
  const threshold = PREVIEW_FORM_LONG.fields[3]!;
  const dto: InteractionForm = {
    ...PREVIEW_FORM_SHORT, fields: [PREVIEW_FORM_SHORT.fields[0]!, decay, threshold],
    sections: [PREVIEW_FORM_SHORT.sections[1]!, { title: [], fieldset: false, blocks: [
      { kind: "field", fieldId: decay.id },
      { kind: "text", heading: false, spans: [{ text: "Threshold context" }] },
      { kind: "field", fieldId: threshold.id },
    ] }],
  };
  const target = pending(dto);
  const read = async () => dto;
  const respond = vi.fn(() => Promise.resolve(true));
  const surface = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}>
    <InteractionDeck interaction={target} readForm={read} onRespond={respond} disabled={false} />
  </I18nProvider>;
  const { rerender } = render(surface("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
  const input = screen.getByRole("textbox", { name: decay.question });
  expect(screen.queryByRole("textbox", { name: threshold.question })).toBeNull();
  fireEvent.change(input, { target: { value: "2" } });
  rerender(surface("en"));
  expect(screen.getByRole("separator", { name: "Resize question card" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(screen.getByText("Threshold context").closest("[hidden]")).toBeNull();
  rerender(surface("zh"));
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  expect(screen.getByRole("textbox", { name: decay.question })).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(respond).not.toHaveBeenCalled();
});

it("keeps authored card labels and boolean decisions across language changes", async () => {
  const dto = getPreviewFormCards(false);
  const interaction = pending(dto);
  const readForm = () => Promise.resolve(dto);
  const respond = vi.fn(() => Promise.resolve(true));
  const surface = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <InteractionDeck interaction={interaction} readForm={readForm} onRespond={respond} disabled={false} />
  </I18nProvider>;
  const { rerender } = render(surface("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "Use it" }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  const no = screen.getByRole("button", { name: "Leave off" });
  fireEvent.click(no);
  rerender(surface("en"));
  expect(screen.getByRole("button", { name: "Leave off" })).toBe(no);
  expect(no.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  rerender(surface("zh"));
  expect(screen.getByRole("button", { name: "跳过" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  const review = document.querySelector(".form-review");
  expect(review?.textContent).toContain("Leave off");
  expect(review?.textContent).toContain("已跳过");
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledExactlyOnceWith("submit", { data: { inertia: true, precision: false } }));
});

it("attaches native card notes to the verdict or skip and keeps them on back navigation", async () => {
  const dto = getPreviewFormCards(false);
  const respond = vi.fn(() => Promise.resolve(true));
  render(<InteractionDeck interaction={pending(dto)} readForm={() => Promise.resolve(dto)} onRespond={respond} disabled={false} />);
  const first = await screen.findByRole("button", { name: "Use it" });
  fireEvent.click(first);
  fireEvent.keyDown(first, { key: "k" });
  const note = screen.getByRole("textbox", { name: "卡片备注" });
  expect(document.activeElement).toBe(note);
  fireEvent.change(note, { target: { value: "Keep it" } });
  fireEvent.keyDown(note, { key: "s" });
  expect(screen.getByRole("textbox", { name: "卡片备注" })).toBe(note);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  const second = screen.getByRole("button", { name: "Leave off" });
  fireEvent.keyDown(second, { key: "ArrowUp" });
  fireEvent.change(document.activeElement!, { target: { value: "Later" } });
  fireEvent.keyDown(second, { key: "s" });
  fireEvent.keyDown(screen.getByRole("button", { name: "Use it" }), { key: "ArrowDown" });
  expect(screen.getByRole("button", { name: "跳过" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "卡片备注" }).value).toBe("Later");
  fireEvent.click(screen.getByRole("button", { name: /Keep gliding/ }));
  expect(first.getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector(".form-stack-summary")?.getAttribute("data-tip")).toBe(dto.cards![0]!.question);
  fireEvent.click(screen.getByRole("button", { name: /核对答案/ }));
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(respond).toHaveBeenCalledWith("submit", { data: { inertia: true }, notes: [
    { name: "inertia", question: dto.cards![0]!.question, option: "Use it", value: true, text: "Keep it" },
    { name: "precision", question: dto.cards![1]!.question, option: "Skip", text: "Later" },
  ] }));
});

it("keeps the preview card and its selection while translating it with marks off", async () => {
  window.history.replaceState(null, "", "?preview=1&marks=off");
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <PreviewDeck />
  </PreviewModeProvider></I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "关闭计划" }, { timeout: 5000 }));
  fireEvent.click(await screen.findByRole("button", { name: "下一个请求" }));
  fireEvent.click(screen.getByRole("button", { name: "下一个请求" }));
  const yes = await screen.findByRole("button", { name: "采用" });
  fireEvent.click(yes);
  rerender(view("en"));
  expect(screen.getByRole("button", { name: "Use it" })).toBe(yes);
  expect(yes.getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByText("Demo", { exact: true })).toBeNull();
  rerender(view("zh"));
  expect(screen.getByRole("button", { name: "采用" })).toBe(yes);
});

it("never inserts model HTML or SVG into the privileged form DOM", async () => {
  const dto: InteractionForm = { ...PREVIEW_FORM_SHORT, sections: [
    { title: [], fieldset: false, blocks: [
      { kind: "text", heading: false, spans: [{ text: '<img src="https://untrusted.invalid/pixel" onerror="run()">' }] },
      { kind: "graphic", format: "svg", alt: "model diagram", source: '<svg xmlns="http://www.w3.org/2000/svg" aria-label="model diagram"><script>parent.ompStudio.command()</script></svg>' },
    ] },
    ...PREVIEW_FORM_SHORT.sections.slice(1),
  ] };
  const { container } = render(<InteractionDeck interaction={pending(dto)} readForm={() => Promise.resolve(dto)} onRespond={() => Promise.resolve(true)} disabled={false} />);
  await screen.findByText(/Executable SVG elements are disabled/);
  expect(container.querySelector('svg[aria-label="model diagram"]')).toBeNull();
  expect(container.querySelector('img[src="https://untrusted.invalid/pixel"]')).toBeNull();
  expect(screen.getByText(/<img src=/).textContent).toContain('onerror="run()"');
});

it("hides preview marks in both compact and open forms and keeps demo submissions local", async () => {
  window.history.replaceState(null, "", "?preview=1&marks=off");
  const session = await local(PREVIEW_FORM_SHORT, `preview-form-${++counter}`);
  const items: QueuedDeckItem[] = [{ kind: "form", id: "preview", title: "Agent 提问", summary: "交互默认", session }];
  const preview = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <QueuedDeck demo items={items} regionLabel="待处理提问" />
  </PreviewModeProvider></I18nProvider>;
  const { rerender } = render(preview("zh"));
  expect(screen.queryByText("演示")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "收起表单" }));
  expect(screen.queryByText("演示")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "展开" }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  rerender(preview("en"));
  expect(screen.getByRole("button", { name: "Review answers" })).toBeTruthy();
  expect(screen.getByRole("radio", { name: "默认关" }).getAttribute("aria-checked")).toBe("true");
  rerender(preview("zh"));
  fireEvent.click(screen.getByRole("button", { name: "提交" }));
  await waitFor(() => expect(session.getMeta().phase).toBe("closed"));
  expect(screen.queryByRole("button", { name: "提交" })).toBeNull();
});
