/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { StudioClientImpl } from "@omp-studio/client";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { RemoteApi, RemoteConnectionProfile, GatewayReview } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { GatewayNetworkFacts, ModelGatewayProvider, useGatewayMenu } from "./ModelGateway";

const ssh = { id: "dev", kind: "ssh", host: "build", name: "Build", networkMode: "remote-only" } as const;
const wsl = { id: "wsl-debian", kind: "wsl", host: "Debian", distro: "Debian", name: "Debian" } as const;
function review(id: string): GatewayReview {
  return {
    version: "version-" + id,
    migration: true,
    candidates: [
      {
        providerId: "private-" + id,
        choice: "disabled",
        state: "pending",
        destinations: ["http://localhost:3425/v1"],
        apis: ["openai-responses"],
        canUseTarget: true,
      },
      {
        providerId: "changed",
        choice: "on-host",
        state: "unreachable",
        error: "unreachable",
        destinations: ["https://[::1]:5555/v1"],
        apis: ["openai-completions"],
        canUseTarget: true,
      },
    ],
  };
}

function harness(client?: StudioClientImpl) {
  const candidates = vi.fn(async (id: string) => review(id));
  const decide = vi.fn(async (id: string) => review(id));
  const api = { gatewayCandidates: candidates, gatewayDecide: decide } as unknown as RemoteApi;
  function Menu() {
    const { open } = useGatewayMenu();
    return (
      <>
        <input aria-label="draft" />
        <button onClick={() => open(ssh)}>SSH</button>
        <button onClick={() => open(wsl)}>WSL</button>
        <dl>
          <GatewayNetworkFacts
            profile={ssh}
            status={{ id: ssh.id, state: "connected", networkRoute: "local", gateway: review(ssh.id).candidates }}
          />
        </dl>
      </>
    );
  }
  const view = (language: "zh" | "en", preview = false, prompt?: RemoteConnectionProfile, recovered = false) => (
    <I18nProvider forcedLanguage={language}>
      <PreviewModeProvider switchEnabled>
        <PreviewSurface preview={preview}>
          <ModelGatewayProvider
            api={api}
            client={id => (id === ssh.id ? client : undefined)}
            prompt={prompt}
            statuses={[
              {
                id: ssh.id,
                state: "connected",
                networkRoute: "local",
                ...(recovered && { gateway: [{ providerId: "changed", choice: "on-host", state: "ready" } as const] }),
              },
              { id: wsl.id, state: "connected" },
            ]}
          >
            <Menu />
          </ModelGatewayProvider>
        </PreviewSurface>
      </PreviewModeProvider>
    </I18nProvider>
  );
  return { view, candidates, decide };
}
beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.setAttribute("open", "");
    },
    close(this: HTMLDialogElement) {
      this.removeAttribute("open");
    },
  });
});
afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
  localStorage.clear();
});

for (const demo of [false, true])
  it("keeps gateway selections and drafts through zh → en → zh in " + (demo ? "preview" : "live mode"), async () => {
    const { view, candidates, decide } = harness();
    const ui = render(view("zh", demo));
    const draft = screen.getByRole("textbox", { name: "draft" }) as HTMLInputElement;
    fireEvent.change(draft, { target: { value: "in progress" } });
    fireEvent.click(screen.getByRole("button", { name: "WSL" }));
    const dialog = within(await screen.findByRole("dialog", { name: /本机模型网关/ }));
    const name = demo ? "Magpie" : "private-wsl-debian";
    const field = await dialog.findByRole("combobox", { name: new RegExp(name) });
    fireEvent.click(field);
    fireEvent.click(dialog.getByRole("option", { name: "使用远端同地址" }));
    expect(dialog.getByText(/WSL 镜像网络/).textContent).toContain("::1");
    expect(dialog.getByText(/密钥和认证请求头/)).toBeTruthy();
    if (demo) expect(dialog.getByText("演示")).toBeTruthy();
    else expect(dialog.getByText(/轮换密钥/)).toBeTruthy();
    ui.rerender(view("en", demo));
    expect(dialog.getByRole("combobox", { name: "Model access for " + name })).toBe(field);
    expect(field.textContent).toBe("Use same remote address");
    expect(dialog.getByText(/mirrored networking/)).toBeTruthy();
    expect(dialog.getByText("Internet policy")).toBeTruthy();
    expect(dialog.getByText("Last proxy route")).toBeTruthy();
    if (!demo) expect(dialog.getByText(/Cannot reach the local service/)).toBeTruthy();
    ui.rerender(view("zh", demo));
    expect(field.textContent).toBe("使用远端同地址");
    expect(draft.value).toBe("in progress");
    fireEvent.click(dialog.getByRole("button", { name: "保存更改" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    if (demo) {
      expect(candidates).not.toHaveBeenCalled();
      expect(decide).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("WSL"));
      expect((await screen.findByRole("combobox", { name: /Magpie/ })).textContent).toBe("使用远端同地址");
      ui.rerender(view("zh", false));
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByText("SSH"));
      expect((await screen.findByRole("combobox", { name: /private-dev/ })).textContent).toBe("停用");
      expect(screen.queryByText("Magpie")).toBeNull();
    } else {
      expect(candidates).toHaveBeenCalledTimes(1);
      expect(decide).toHaveBeenCalledExactlyOnceWith(wsl.id, {
        version: "version-" + wsl.id,
        decisions: [{ providerId: "private-wsl-debian", choice: "on-target" }],
      });
      expect(screen.queryByText("Magpie")).toBeNull();
    }
  });

it("marks=off hides demo labels and changing the simulated choice never touches desktop authorization", async () => {
  window.history.replaceState({}, "", "/?marks=off");
  const { view, candidates, decide } = harness();
  render(view("en", true));
  fireEvent.click(screen.getByText("SSH"));
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.queryByText(/demo|preview/i)).toBeNull();
  fireEvent.click(dialog.getByRole("combobox", { name: /local-code/ }));
  fireEvent.click(dialog.getByRole("option", { name: "Use local gateway" }));
  fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
  expect(candidates).not.toHaveBeenCalled();
  expect(decide).not.toHaveBeenCalled();
});

it("skip leaves all pending providers undecided, and stale reviews reload before saving", async () => {
  const { view, candidates, decide } = harness();
  const ui = render(view("zh", false, ssh));
  const dialog = within(await screen.findByRole("dialog"));
  await dialog.findByText("private-dev");
  fireEvent.click(dialog.getByRole("button", { name: "暂时跳过" }));
  await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith("dev", { version: "version-dev", decisions: [] }));
  ui.rerender(view("zh"));
  fireEvent.click(screen.getByText("SSH"));
  await screen.findByText("private-dev");
  decide.mockRejectedValueOnce(new Error("stale"));
  candidates.mockResolvedValueOnce({ ...review("dev"), version: "new-version" });
  fireEvent.click(screen.getByText("保存更改"));
  expect((await screen.findByRole("alert")).textContent).toContain("重新读取");
  fireEvent.click(screen.getByText("重新读取"));
  await screen.findByText("private-dev");
  fireEvent.click(screen.getByText("保存更改"));
  await waitFor(() =>
    expect(decide).toHaveBeenLastCalledWith("dev", {
      version: "new-version",
      decisions: [{ providerId: "private-dev", choice: "disabled" }],
    }),
  );
});

it("late SSH reads cannot repopulate the next WSL sheet", async () => {
  const { view, candidates } = harness();
  const late = Promise.withResolvers<GatewayReview>();
  candidates.mockReturnValueOnce(late.promise);
  render(view("en"));
  fireEvent.click(screen.getByText("SSH"));
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByText("WSL"));
  await screen.findByText("private-wsl-debian");
  await act(async () => late.resolve(review("dev")));
  expect(screen.queryByText("private-dev")).toBeNull();
  expect(screen.getByText("private-wsl-debian")).toBeTruthy();
});

it("rechecks the active model directory without testing inference, changing consent or claiming cached success", async () => {
  let authoritative = true;
  const command = vi.fn(async () => ({ requestId: "roster-1" }));
  const client = {
    command,
    getState: () => ({
      entities: { snapshot: { sessionId: "active-ssh" } },
      commands: { "roster-1": { status: "completed", result: { status: "ready", authoritative } } },
    }),
  } as unknown as StudioClientImpl;
  const { view, decide } = harness(client);
  const ui = render(view("zh"));
  fireEvent.click(screen.getByText("SSH"));
  expect(await screen.findByText(/本机服务不可达/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "刷新 changed 的模型目录" }));
  await waitFor(() =>
    expect(command).toHaveBeenCalledExactlyOnceWith("models.provider.roster.refresh", {
      sessionId: "active-ssh",
      providerId: "changed",
    }),
  );
  ui.rerender(view("zh", false, undefined, true));
  expect(await screen.findByText("模型目录可访问")).toBeTruthy();
  authoritative = false;
  fireEvent.click(screen.getByRole("button", { name: "刷新 changed 的模型目录" }));
  expect(await screen.findByText("尚未确认目录可访问")).toBeTruthy();
  expect(command).toHaveBeenCalledTimes(2);
  expect(decide).not.toHaveBeenCalled();
});
