import { AppSelect } from "../AppSelect";
import {
  WorkspaceDialog,
  WorkspaceSection,
  WorkspaceStatus,
} from "../workspaces/Workspace";
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  StudioClient,
  ClientBootstrap,
  CommandInput,
} from "@omp-studio/client-contract";
import {
  validateServiceSpec,
  type StudioServiceSpec,
  type StudioServiceRow,
  type WorkbenchResultMap,
} from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import {
  PREVIEW_SERVICES,
  PREVIEW_SERVICES_PAGE_EXTRA,
  PREVIEW_SERVICE_SPEC,
} from "../preview/servicesPreview";
import { hostErrorMessage } from "../hostError";
import { invokeServiceCommand, type ServiceCommandKind } from "./serviceCommands";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./services.css";
import { LeftoverProcesses } from "./LeftoverProcesses";

type Definition = {
  id: string;
  revision: number;
  workspaceId: string;
  updatedAt: string;
  spec: StudioServiceSpec;
};
const emptySpec: StudioServiceSpec = {
  name: "",
  command: "",
  cwd: ".",
  pty: true,
  mode: "session",
  restart: "no",
};

export function ServicesPane({
  client,
  workspaceId,
  sessionId,
  available,
  capabilities,
  standalone = false,
  visible = true,
}: {
  client?: StudioClient | undefined;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  standalone?: boolean;
  visible?: boolean;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage: locale } = useI18n();
  const label = (zh: string, en: string) => (locale === "zh" ? zh : en);
  const lifetimeLabel = (mode: StudioServiceSpec["mode"]) =>
    mode === "persist"
      ? label("持久化", "Persistent")
      : mode === "detached"
        ? label("脱离运行", "Detached")
        : label("会话内", "Session");
  const restartLabel = (restart: StudioServiceSpec["restart"]) =>
    restart === "always"
      ? label("始终重启", "Always restart")
      : restart === "on-failure"
        ? label("失败时重启", "Restart on failure")
        : label("不自动重启", "No automatic restart");
  const [open, setOpen] = useState(standalone);
  const [scope, setScope] = useState("all");
  const [rows, setRows] = useState<StudioServiceRow[]>([]);
  const [definitions, setDefinitions] = useState<Definition[]>([]);
  const [editing, setEditing] = useState<Definition>();
  const [spec, setSpec] = useState<StudioServiceSpec>(emptySpec);
  const [form, setForm] = useState(false);
  const [environment, setEnvironment] = useState("");
  const [selected, setSelected] = useState<StudioServiceRow>();
  const [logs, setLogs] = useState("");
  const [input, setInput] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [confirm, setConfirm] = useState<{
    kind: "services.stop" | "services.restart" | "services.mode.set";
    row: StudioServiceRow;
    mode?: StudioServiceRow["mode"];
  }>();
  const generation = useRef(0);
  const lastSelected = useRef<string | undefined>(undefined);
  const canControl =
    preview ||
    (available &&
      !!client &&
      capabilities?.capabilities.some(
        (item) => item.id === "services.start" && item.grade !== "unavailable",
      ) === true);
  const invoke = useCallback(
    async <K extends ServiceCommandKind>(
      kind: K,
      payload: CommandInput<K>,
    ): Promise<WorkbenchResultMap[K]> => invokeServiceCommand(client, kind, payload),
    [client],
  );
  const refresh = useCallback(async () => {
    const epoch = generation.current;
    if (preview) {
      setRows([...PREVIEW_SERVICES, ...PREVIEW_SERVICES_PAGE_EXTRA]);
      return;
    }
    if (!available || !client) {
      setRows([]);
      return;
    }
    try {
      const value = await invoke("services.list", {});
      if (epoch !== generation.current) return;
      setRows(value.services);
      setEnabled(value.enabled);
      setSelected((current) =>
        current
          ? value.services.find((row) => row.name === current.name)
          : undefined,
      );
    } catch (cause) {
      if (epoch === generation.current)
        setError(hostErrorMessage(cause, "Services unavailable"));
    }
  }, [preview, available, client, invoke]);
  const loadDefinitions = useCallback(async () => {
    const epoch = generation.current;
    if (preview) {
      setDefinitions([
        {
          id: "preview",
          revision: 1,
          workspaceId: "preview",
          updatedAt: "",
          spec: PREVIEW_SERVICE_SPEC,
        },
      ]);
      return;
    }
    if (!workspaceId || !globalThis.ompStudioChrome?.listServiceDefinitions) {
      setDefinitions([]);
      return;
    }
    try {
      const value = await globalThis.ompStudioChrome.listServiceDefinitions({
        workspaceId,
      });
      if (epoch !== generation.current) return;
      if (!value.ok) throw new Error(value.message);
      setDefinitions(value.definitions);
    } catch (cause) {
      if (epoch === generation.current)
        setError(hostErrorMessage(cause, "Saved configurations unavailable"));
    }
  }, [preview, workspaceId]);
  useEffect(() => {
    generation.current++;
    lastSelected.current = undefined;
    setSelected(undefined);
    setLogs("");
    setError("");
    setConfirm(undefined);
    setForm(false);
    setEditing(undefined);
    setEnvironment("");
    setSpec(emptySpec);
    setBusy(false);
  }, [sessionId, workspaceId, preview]);
  useEffect(() => {
    if (!visible || !open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    void loadDefinitions();
    if (preview) {
      void refresh();
      return () => {
        active = false;
      };
    }
    const poll = () => {
      clearTimer();
      if (!active || document.hidden) return;
      void refresh().finally(() => {
        if (active && !document.hidden) {
          timer = setTimeout(poll, 4000);
        }
      });
    };
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else poll();
    };
    poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [visible, open, sessionId, preview, refresh, loadDefinitions]);
  const selectedKey = selected ? `${selected.name}:${selected.instanceId ?? ""}` : "";
  useEffect(() => {
    setLogs("");
  }, [selectedKey, sessionId, preview]);
  useEffect(() => {
    if (!visible || !open || !selected) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    if (preview) {
      setLogs(marks ? "[demo] Server ready\n[demo] Watching workspace files…" : "Server ready\nWatching workspace files…");
      return () => {
        active = false;
      };
    }
    const targetName = selected.name;
    const targetInstanceId = selected.instanceId;
    const isExited = selected.state === "exited";
    const load = async () => {
      try {
        const value = await invoke("services.logs", {
          name: targetName,
          instanceId: targetInstanceId,
          lines: 300,
        });
        if (active) setLogs(value.text);
      } catch (cause) {
        if (active) setError(hostErrorMessage(cause, "Cannot read logs"));
      }
    };
    const poll = () => {
      clearTimer();
      if (!active || document.hidden) return;
      void load().finally(() => {
        if (active && !isExited && !document.hidden) {
          timer = setTimeout(poll, 3000);
        }
      });
    };
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else poll();
    };
    poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [visible, open, selected?.name, selected?.instanceId, selected?.state, preview, marks, invoke]);
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    const epoch = generation.current;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (cause) {
      if (epoch === generation.current)
        setError(hostErrorMessage(cause, "Service operation failed"));
    } finally {
      if (epoch === generation.current) setBusy(false);
    }
  };
  const draft = (): StudioServiceSpec => {
    const env = Object.fromEntries(
      environment
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => {
          const index = line.indexOf("=");
          if (index < 1)
            throw new Error("Use KEY=value for each environment variable");
          return [line.slice(0, index).trim(), line.slice(index + 1)];
        }),
    );
    const value = {
      ...spec,
      ...(Object.keys(env).length ? { env } : { env: undefined }),
    };
    validateServiceSpec(value);
    return value;
  };
  const edit = (definition?: Definition) => {
    setEditing(definition);
    setSpec(definition?.spec ?? emptySpec);
    setEnvironment(
      Object.entries(definition?.spec.env ?? {})
        .map(([key, value]) => `${key}=${value}`)
        .join("\n"),
    );
    setForm(true);
  };
  const save = () =>
    run(async () => {
      const value = draft();
      if (preview) {
        setDefinitions((current) => [
          ...current.filter((row) => row.id !== editing?.id),
          {
            id: editing?.id ?? "demo-" + Date.now(),
            revision: 1,
            workspaceId: "preview",
            updatedAt: "",
            spec: value,
          },
        ]);
        setForm(false);
        return;
      }
      if (!workspaceId || !globalThis.ompStudioChrome?.saveServiceDefinition)
        throw new Error("Secure desktop storage is unavailable");
      const result = await globalThis.ompStudioChrome.saveServiceDefinition({
        workspaceId,
        spec: value,
        ...(editing ? { id: editing.id, revision: editing.revision } : {}),
      });
      if (!result.ok) throw new Error(result.message);
      setDefinitions(result.definitions);
      setForm(false);
      setEnvironment("");
    });
  const start = (value: StudioServiceSpec) =>
    run(async () => {
      validateServiceSpec(value);
      if (preview) {
        setRows((current) => [
          ...current.filter((row) => row.name !== value.name),
          {
            name: value.name,
            instanceId: "demo-" + Date.now(),
            state: "running",
            mode: value.mode ?? "session",
            startedAt: Date.now(),
            restartCount: 0,
            outputBytes: 0,
          },
        ]);
        return;
      }
      const result = await invoke("services.start", { spec: value });
      setSelected(result.service);
      setForm(false);
      setEnvironment("");
      await refresh();
      if (result.readyTimedOut)
        setError(
          label(
            "进程已启动，但就绪检查超时；请检查日志。",
            "Started, but readiness timed out. Check the logs.",
          ),
        );
    });
  const confirmAction = () =>
    run(async () => {
      if (!confirm) return;
      if (preview)
        setRows((current) =>
          current.map((row) =>
            row.name !== confirm.row.name
              ? row
              : {
                  ...row,
                  state:
                    confirm.kind === "services.stop" ? "exited" : "running",
                  mode: confirm.mode ?? row.mode,
                },
          ),
        );
      else {
        const named = {
          name: confirm.row.name,
          instanceId: confirm.row.instanceId,
        };
        if (confirm.kind === "services.mode.set")
          await invoke(confirm.kind, { ...named, mode: confirm.mode! });
        else await invoke(confirm.kind, named);
        await refresh();
      }
      setConfirm(undefined);
    });
  const live = (state: StudioServiceRow["state"]) =>
    ["running", "starting", "restarting"].includes(state);
  const stopped = (state: StudioServiceRow["state"]) =>
    ["exited", "failed"].includes(state);
  const counts = {
    total: rows.length,
    live: rows.filter((row) => live(row.state)).length,
    ready: rows.filter((row) => row.state === "ready").length,
    down: rows.filter((row) => stopped(row.state)).length,
  };
  const clock = (at: number) =>
    new Date(at).toLocaleTimeString(locale === "zh" ? "zh-CN" : "en-US", {
      hour: "2-digit",
      minute: "2-digit",
    });
  const bytes = (value: number) =>
    value >= 1048576
      ? `${(value / 1048576).toFixed(1)} MB`
      : value >= 1024
        ? `${(value / 1024).toFixed(1)} KB`
        : `${value} B`;
  if (selected) lastSelected.current = selected.name;
  const shownLog = selected?.name ?? lastSelected.current;
  const visibleRows = rows.filter(
    (row) => scope === "all" || row.scope === scope,
  );
  const controlReason = !canControl
    ? label(
        "当前会话没有服务控制能力。连接更新后的 Runtime 并切回活动会话。",
        "Service control is unavailable. Connect the updated Runtime and open the active session.",
      )
    : undefined;
  const headerActions = (
    <>
      <button
        className="btn small outline"
        onClick={() => {
          setError("");
          void refresh();
          void loadDefinitions();
        }}
      >
        <Icon name="refresh" extra="sm" />
        {label("刷新", "Refresh")}
      </button>
      <button className="btn small primary" onClick={() => edit()}>
        <Icon name="plus" extra="sm" />
        {label("新建服务", "New service")}
      </button>
    </>
  );
  return (
    <WorkspaceSection
      className="services-pane"
      standalone={standalone}
      onOpenChange={setOpen}
      title={
        standalone ? (
          <span className="svc-title">
            {label("服务", "Services")}
            {preview && marks ? (
              <span className="chip gray xs">{label("演示", "Demo")}</span>
            ) : null}
          </span>
        ) : (
          <>
            {label("服务", "Services")}
            {preview && marks ? (
              <span className="chip gray">{label("演示", "Demo")}</span>
            ) : null}
            <span className="muted">
              {label(
                "工作区进程与保存配置",
                "Workspace processes and saved configurations",
              )}
            </span>
          </>
        )
      }
      description={
        standalone
          ? label(
              "工作区进程与保存配置。默认随会话结束；保存配置不会启动进程。",
              "Workspace processes and saved configurations. Session lifetime by default; saving a configuration does not start it.",
            )
          : undefined
      }
      actions={standalone ? headerActions : undefined}
    >
      {open ? (
        <div className="services-content">
          {standalone ? null : (
            <div className="services-toolbar">
              <p className="small muted">
                {label(
                  "默认随会话结束；保存配置不会启动进程。",
                  "Session lifetime by default. Saving a configuration does not start it.",
                )}
              </p>
              <span className="spacer" />
              {headerActions}
            </div>
          )}
          <div className="svc-stats">
            {(
              [
                ["total", label("服务", "Services"), counts.total, "server"],
                ["live", label("运行中", "Running"), counts.live, "pulse"],
                ["ready", label("已就绪", "Ready"), counts.ready, "check"],
                ["down", label("已退出 / 失败", "Exited / failed"), counts.down, "stop"],
              ] as const
            ).map(([id, text, value, icon], index) => (
              <div
                className="svc-stat"
                data-kind={id}
                data-zero={value === 0 ? "" : undefined}
                key={id}
                style={{ "--i": index } as CSSProperties}
              >
                <span className="svc-stat-label">
                  <Icon name={icon} extra="xs" />
                  {text}
                </span>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
          {controlReason ? (
            <p className="svc-note" role="note">
              <Icon name="plug" extra="sm" />
              {controlReason}
            </p>
          ) : null}
          {!enabled ? (
            <p className="svc-note is-warn" role="status">
              <Icon name="alert" extra="sm" />
              {label(
                "Runtime 已禁用服务启动（launch.enabled）。",
                "Service launch is disabled in Runtime (launch.enabled).",
              )}
            </p>
          ) : null}
          {error && !form ? (
            <p role="alert" className="services-error">
              <Icon name="alert-c" extra="sm" />
              {error}
            </p>
          ) : null}
          {rows.some(row => row.scope) ? <div className="service-scope">
            <span className="seg" role="tablist" aria-label={label("范围", "Scope")}>
              {([["all", label("全部", "All")], ["session", label("当前会话", "Session")], ["project", label("当前项目", "Project")], ["global", label("全局守护进程", "Global daemon")]] as const).map(([id, text]) => {
                const count = id === "all" ? rows.length : rows.filter(row => row.scope === id).length;
                return <button key={id} type="button" role="tab" aria-selected={scope === id} className={scope === id ? "active" : undefined} disabled={id !== "all" && count === 0} onClick={() => { setScope(id); setConfirm(undefined); }}>
                  {text}<span className="service-scope-count">{count}</span>
                </button>;
              })}
            </span>
          </div> : null}
          <div className="service-table" role="list" key={scope}>
            {visibleRows.map((row, index) => {
              const isSelected = selected?.name === row.name;
              const locked = row.manageable === false;
              const confirming = confirm?.row.name === row.name ? confirm : undefined;
              return (
                <div
                  role="listitem"
                  className={`service-row${isSelected ? " selected" : ""}${locked ? " is-locked" : ""}`}
                  data-state={row.state}
                  key={row.name}
                  style={{ "--i": Math.min(index, 8) } as CSSProperties}
                >
                  <div className="svc-head">
                    <span className="svc-icon" data-state={row.state} aria-hidden="true">
                      <Icon name="server" extra="sm" />
                      <i className="svc-light" />
                    </span>
                    <button
                      className="service-name"
                      aria-expanded={isSelected}
                      onClick={() => setSelected(isSelected ? undefined : row)}
                    >
                      <span className="service-name-line"><b>{row.name}</b>{row.scope && <span className={`chip xs ${row.scope === "global" ? "purple" : row.scope === "project" ? "blue" : "gray"}`}>{{session:label("会话", "Session"), project:label("项目", "Project"), global:label("全局", "Global")}[row.scope]}</span>}{locked ? <span className="chip xs outline" data-tip={label("由其他进程管理，这里只读", "Managed elsewhere. Read-only here.")}><Icon name="lock" extra="xs" />{label("只读", "Read-only")}</span> : null}{row.adopted ? <span className="chip xs amber">{label("已接管", "Adopted")}</span> : null}</span>
                      <span className="svc-meta">
                        <WorkspaceStatus state={row.state} />
                        <span>{lifetimeLabel(row.mode)}</span>
                        <span>{label("重启", "restarts")} {row.restartCount}</span>
                        {row.pid ? <span>PID {row.pid}</span> : null}
                        <span>{label(`启动于 ${clock(row.startedAt)}`, `Started ${clock(row.startedAt)}`)}</span>
                        <span>{bytes(row.outputBytes)}</span>
                        {row.readyAt ? <span className="svc-ready"><Icon name="check" extra="xs" />{label("已就绪", "ready")}</span> : null}
                      </span>
                    </button>
                    <div className="svc-actions">
                      <AppSelect
                        aria-label={`${row.name} ${label("生命周期", "lifetime")}`}
                        className="select svc-mode"
                        value={row.mode}
                        disabled={
                          busy ||
                          locked || !canControl ||
                          stopped(row.state)
                        }
                        onChange={(event) =>
                          setConfirm({
                            kind: "services.mode.set",
                            row,
                            mode: event.target.value as StudioServiceRow["mode"],
                          })
                        }
                      >
                        <option value="session">{label("会话内", "Session")}</option>
                        <option value="persist">
                          {label("持久化", "Persistent")}
                        </option>
                        <option value="detached">
                          {label("脱离运行", "Detached")}
                        </option>
                      </AppSelect>
                      <button
                        className={`icon-btn${isSelected ? " active" : ""}`}
                        aria-label={`${label("日志", "Logs")} ${row.name}`}
                        aria-pressed={isSelected}
                        data-tip={isSelected ? label("收起日志", "Hide logs") : label("查看日志", "Show logs")}
                        onClick={() => setSelected(isSelected ? undefined : row)}
                      >
                        <Icon name="console" extra="sm" />
                      </button>
                      <button
                        className="icon-btn"
                        aria-label={`${label("重启", "Restart")} ${row.name}`}
                        data-tip={controlReason ?? (locked ? label("只读服务", "Read-only service") : label("重启", "Restart"))}
                        disabled={busy || locked || !canControl}
                        onClick={() => setConfirm({ kind: "services.restart", row })}
                      >
                        <Icon name="refresh" extra="sm" />
                      </button>
                      <button
                        className="icon-btn danger"
                        aria-label={`${label("停止", "Stop")} ${row.name}`}
                        data-tip={controlReason ?? (locked ? label("只读服务", "Read-only service") : stopped(row.state) ? label("服务已停止", "Already stopped") : label("停止", "Stop"))}
                        disabled={
                          busy ||
                          locked || !canControl ||
                          stopped(row.state)
                        }
                        onClick={() => setConfirm({ kind: "services.stop", row })}
                      >
                        <Icon name="stop" extra="sm" />
                      </button>
                    </div>
                  </div>
                  {confirming ? (
                    <div
                      className="service-confirm"
                      data-kind={confirming.kind}
                      role="alertdialog"
                      aria-label={label("确认服务操作", "Confirm service action")}
                    >
                      <Icon name={confirming.kind === "services.stop" ? "stop" : confirming.kind === "services.restart" ? "refresh" : "sliders"} extra="sm" />
                      <p>
                        <b>{confirming.row.name}</b> ·{" "}
                        {confirming.kind === "services.mode.set"
                          ? confirming.mode === "detached"
                            ? label(
                                "将重启为后台进程，关闭会话后继续运行，并释放 PTY。",
                                "Restart detached, release PTY, and continue after the session closes.",
                              )
                            : confirming.mode === "persist"
                              ? label(
                                  "会话结束后继续运行。",
                                  "Continue after the session closes.",
                                )
                              : label(
                                  "恢复为会话生命周期。",
                                  "Restore session lifetime.",
                                )
                          : confirming.kind === "services.stop"
                            ? label("停止此服务？", "Stop this service?")
                            : label("重启此服务？", "Restart this service?")}
                      </p>
                      <button
                        className="btn small"
                        onClick={() => setConfirm(undefined)}
                      >
                        {label("取消", "Cancel")}
                      </button>
                      <button
                        className={`btn small ${confirming.kind === "services.stop" ? "danger solid" : "primary"}`}
                        disabled={busy}
                        onClick={() => void confirmAction()}
                      >
                        {label("确认", "Confirm")}
                      </button>
                    </div>
                  ) : null}
                  <div
                    className="svc-fold"
                    data-open={isSelected ? "" : undefined}
                    aria-hidden={!isSelected || undefined}
                    inert={!isSelected ? true : undefined}
                  >
                    <div className="svc-fold-inner">
                      {shownLog === row.name ? (
                        <section className="service-log">
                          <header className="svc-log-head">
                            <span><Icon name="console" extra="xs" />{label("日志", "Logs")}</span>
                            <span className="svc-log-tail">{label("最近 300 行", "Last 300 lines")}</span>
                          </header>
                          <pre tabIndex={0}>{logs || label("暂无输出", "No output")}</pre>
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              if (!selected) return;
                              void run(async () => {
                                if (preview)
                                  setLogs((current) => current + "\n" + (marks ? "[demo] " : "") + input);
                                else
                                  await invoke("services.send", {
                                    name: selected.name,
                                    instanceId: selected.instanceId,
                                    text: input + "\r",
                                  });
                                setInput("");
                              });
                            }}
                          >
                            <span className="svc-prompt" aria-hidden="true">›</span>
                            <input
                              className="input mono"
                              aria-label={label("服务标准输入", "Service input")}
                              placeholder={label("向服务发送一行输入", "Send a line to the service")}
                              value={input}
                              onChange={(event) => setInput(event.target.value)}
                              maxLength={65535}
                            />
                            <button
                              className="btn small outline"
                              disabled={busy || !selected || selected.manageable === false || !canControl || !input}
                            >
                              <Icon name="send" extra="sm" />
                              {label("发送输入", "Send input")}
                            </button>
                          </form>
                        </section>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
            {!rows.length ? (
              <div className="svc-empty">
                <span className="svc-empty-icon" aria-hidden="true"><Icon name="server" /></span>
                <strong>{label("没有服务记录", "No service records")}</strong>
                <p>{label("新建一个服务，或从下方保存的配置启动。", "Create a service, or start one from a saved configuration below.")}</p>
              </div>
            ) : null}
          </div>
          <LeftoverProcesses client={client} available={available} capabilities={capabilities} visible={visible} sessionId={sessionId} onAdopted={service => service ? setRows(current => [...current, service]) : void refresh()} />
          <section className="svc-saved" aria-label={label("保存的配置", "Saved configurations")}>
            <header className="svc-section-head">
              <h4>
                <Icon name="save" extra="sm" />
                {label("保存的配置", "Saved configurations")}
                {definitions.length ? <span className="svc-count">{definitions.length}</span> : null}
              </h4>
              <p>{label("配置在本机加密保存；打开后可检查参数再启动。", "Encrypted on this device; open one to review it before starting.")}</p>
            </header>
            {!preview && !globalThis.ompStudioChrome?.saveServiceDefinition ? (
              <p className="svc-note" role="note">
                <Icon name="lock" extra="sm" />
                {label(
                  "此环境不提供加密配置存储。可以直接创建服务。",
                  "Encrypted configuration storage is unavailable here. You can start services directly.",
                )}
              </p>
            ) : null}
            {definitions.length ? (
              <ul className="svc-saved-list">
                {definitions.map((row, index) => (
                  <li className="svc-saved-row" key={row.id} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
                    <span className="svc-saved-icon" aria-hidden="true"><Icon name="file-code" extra="sm" /></span>
                    <button className="service-name" onClick={() => edit(row)}>
                      <b>{row.spec.name}</b>
                      <span className="svc-meta">
                        <code>{row.spec.command}</code>
                      </span>
                    </button>
                    <span className="svc-saved-tags">
                      <span className="chip xs gray">{lifetimeLabel(row.spec.mode)}</span>
                      <span className="chip xs outline">{restartLabel(row.spec.restart)}</span>
                    </span>
                    <span className="svc-saved-actions">
                      <button
                        className="btn small primary"
                        disabled={busy || !canControl || !enabled}
                        data-tip={controlReason}
                        onClick={() => {
                          edit(row);
                        }}
                      >
                        <Icon name="play" extra="sm" />
                        {label("打开 / 启动…", "Open / start…")}
                      </button>
                      <button
                        className="btn small danger"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            if (preview) {
                              setDefinitions((current) =>
                                current.filter((item) => item.id !== row.id),
                              );
                              return;
                            }
                            const result =
                              await globalThis.ompStudioChrome?.removeServiceDefinition?.(
                                {
                                  workspaceId: row.workspaceId,
                                  id: row.id,
                                  revision: row.revision,
                                },
                              );
                            if (!result?.ok)
                              throw new Error(result?.message ?? "Storage unavailable");
                            setDefinitions(result.definitions);
                          })
                        }
                      >
                        <Icon name="trash" extra="sm" />
                        {label("删除配置", "Delete configuration")}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="svc-saved-empty">
                <Icon name="save" extra="sm" />
                {label("还没有保存的配置。新建服务时选择「仅保存配置」即可留存。", "No saved configurations yet. Use “Save configuration only” when creating a service.")}
              </p>
            )}
          </section>
          {form && visible ? (
            <WorkspaceDialog
              title={
                editing
                  ? label("编辑服务配置", "Edit service configuration")
                  : label("新建服务", "New service")
              }
              onClose={() => setForm(false)}
            >
              <form
                className="service-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  try {
                    void start(draft());
                  } catch (cause) {
                    setError(hostErrorMessage(cause, "Invalid service"));
                  }
                }}
              >
                <label>
                  {label("名称", "Name")}
                  <input
                    required
                    className="input"
                    value={spec.name}
                    pattern="[A-Za-z0-9][A-Za-z0-9._-]{0,47}"
                    onChange={(event) =>
                      setSpec({ ...spec, name: event.target.value })
                    }
                  />
                </label>
                <label>
                  {label("工作区相对目录", "Workspace-relative directory")}
                  <input
                    className="input"
                    value={spec.cwd ?? "."}
                    onChange={(event) =>
                      setSpec({ ...spec, cwd: event.target.value })
                    }
                  />
                </label>
                <label className="service-wide">
                  {label("命令", "Command")}
                  <textarea
                    required
                    className="input mono"
                    value={spec.command}
                    onChange={(event) =>
                      setSpec({ ...spec, command: event.target.value })
                    }
                    rows={2}
                  />
                </label>
                <label>
                  {label("生命周期", "Lifetime")}
                  <AppSelect
                    className="select"
                    value={spec.mode}
                    onChange={(event) =>
                      setSpec({
                        ...spec,
                        mode: event.target.value as StudioServiceSpec["mode"],
                        pty: event.target.value !== "detached" && spec.pty,
                      })
                    }
                  >
                    <option value="session">
                      {label("会话内（默认）", "Session (default)")}
                    </option>
                    <option value="persist">
                      {label("持久化", "Persistent")}
                    </option>
                    <option value="detached">
                      {label("脱离运行", "Detached")}
                    </option>
                  </AppSelect>
                </label>
                <label>
                  {label("重启策略", "Restart policy")}
                  <AppSelect
                    className="select"
                    value={spec.restart}
                    onChange={(event) =>
                      setSpec({
                        ...spec,
                        restart: event.target
                          .value as StudioServiceSpec["restart"],
                      })
                    }
                  >
                    <option value="no">{label("不重启", "Never")}</option>
                    <option value="on-failure">
                      {label("失败时", "On failure")}
                    </option>
                    <option value="always">{label("总是", "Always")}</option>
                  </AppSelect>
                </label>
                <label className="service-wide">
                  <span>
                    <input
                      type="checkbox"
                      checked={spec.pty ?? true}
                      disabled={spec.mode === "detached"}
                      onChange={(event) =>
                        setSpec({ ...spec, pty: event.target.checked })
                      }
                    />{" "}
                    PTY
                  </span>
                </label>
                <label>
                  {label("就绪日志正则（可选）", "Ready log regex (optional)")}
                  <input
                    className="input"
                    value={spec.ready?.log ?? ""}
                    onChange={(event) => {
                      const ready = {
                        ...spec.ready,
                        timeoutMs: spec.ready?.timeoutMs ?? 30000,
                        log: event.target.value || undefined,
                      };
                      setSpec({
                        ...spec,
                        ready: ready.log || ready.port ? ready : undefined,
                      });
                    }}
                  />
                </label>
                <label>
                  {label("就绪端口（可选）", "Ready port (optional)")}
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={65535}
                    value={spec.ready?.port ?? ""}
                    onChange={(event) => {
                      const ready = {
                        ...spec.ready,
                        timeoutMs: spec.ready?.timeoutMs ?? 30000,
                        port: event.target.value
                          ? Number(event.target.value)
                          : undefined,
                      };
                      setSpec({
                        ...spec,
                        ready: ready.log || ready.port ? ready : undefined,
                      });
                    }}
                  />
                </label>
                {spec.ready ? (
                  <>
                    <label>
                      {label("就绪主机", "Ready host")}
                      <input
                        className="input"
                        value={spec.ready.host ?? "127.0.0.1"}
                        onChange={(event) =>
                          setSpec({
                            ...spec,
                            ready: { ...spec.ready!, host: event.target.value },
                          })
                        }
                      />
                    </label>
                    <label>
                      {label("等待毫秒数", "Readiness timeout (ms)")}
                      <input
                        className="input"
                        type="number"
                        min={50}
                        max={3600000}
                        value={spec.ready.timeoutMs}
                        onChange={(event) =>
                          setSpec({
                            ...spec,
                            ready: {
                              ...spec.ready!,
                              timeoutMs: Number(event.target.value),
                            },
                          })
                        }
                      />
                    </label>
                  </>
                ) : null}
                <details className="service-wide">
                  <summary>
                    {label(
                      "环境变量（本机加密保存）",
                      "Environment variables (encrypted on this device)",
                    )}
                  </summary>
                  <textarea
                    aria-label="Environment KEY=value"
                    className="input mono"
                    spellCheck={false}
                    autoComplete="off"
                    value={environment}
                    onChange={(event) => setEnvironment(event.target.value)}
                    rows={3}
                    placeholder="KEY=value"
                  />
                </details>
                {spec.mode !== "session" ? (
                  <p className="service-wide small">
                    {label(
                      "此服务将在会话结束后继续运行，需主动停止。脱离运行会关闭 PTY。",
                      "This service continues after the session closes until you stop it. Detached mode disables PTY.",
                    )}
                  </p>
                ) : null}
                <div className="service-wide services-toolbar">
                  <button
                    className="btn primary small"
                    disabled={busy || !canControl || !enabled}
                  >
                    {label("启动服务", "Start service")}
                  </button>
                  <button
                    type="button"
                    className="btn small outline"
                    disabled={
                      busy ||
                      (!preview &&
                        (!workspaceId ||
                          !globalThis.ompStudioChrome?.saveServiceDefinition))
                    }
                    onClick={() => void save()}
                  >
                    {label("仅保存配置", "Save configuration only")}
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => {
                      setForm(false);
                      setEnvironment("");
                      setSpec(emptySpec);
                    }}
                  >
                    {label("取消", "Cancel")}
                  </button>
                </div>
                {error ? (
                  <p role="alert" className="service-wide services-error">
                    {error}
                  </p>
                ) : null}
              </form>
            </WorkspaceDialog>
          ) : null}
        </div>
      ) : null}
    </WorkspaceSection>
  );
}
