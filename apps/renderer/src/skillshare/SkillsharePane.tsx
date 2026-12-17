import { SlidingTabs } from "../SlidingTabs";
import { AppSelect } from "../AppSelect";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type AnimationEvent,
  type CSSProperties,
} from "react";
import { Icon, type IconName } from "../icons";
import { motionReduced } from "../motion";
import { WorkspaceDialog } from "../workspaces/Workspace";
import type { CommandInput, StudioClient } from "@omp-studio/client-contract";
import {
  isWorkbenchViewKind,
  type SkillshareAction,
  type SkillshareActionState,
  type SkillshareResultMap,
  type SkillshareReview,
} from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { readWorkbench } from "../workbenchRead";
import {
  getPreviewSkillsharePackage,
  getPreviewSkillshareSearch,
  getPreviewSkillshareTokens,
  PREVIEW_SKILLSHARE_INSTALLED,
  PREVIEW_SKILLSHARE_STATUS,
} from "../preview/skillsharePreview";
import "./skillshare.css";

const ACTION_LABELS: Record<
  SkillshareAction["type"],
  readonly [string, string]
> = {
  install: ["安装技能", "Install skills"],
  update: ["更新技能", "Update skills"],
  uninstall: ["移除技能", "Remove skills"],
  publish: ["发布技能包", "Publish package"],
  import: ["导入注册表配置", "Import registry configuration"],
  version: ["更新包版本", "Update package version"],
  "tag.set": ["设置版本标签", "Set version tag"],
  "tag.remove": ["移除版本标签", "Remove version tag"],
  yank: ["修改版本可用性", "Change version availability"],
  deprecate: ["修改弃用说明", "Change deprecation notice"],
  "owner.add": ["添加维护者", "Add maintainer"],
  "owner.remove": ["移除维护者", "Remove maintainer"],
  "token.create": ["新建发布令牌", "Create publishing token"],
  "token.revoke": ["撤销发布令牌", "Revoke publishing token"],
  reload: ["重新加载技能", "Reload skills"],
};
const ACTION_STATES: Record<
  SkillshareActionState["state"],
  readonly [string, string]
> = {
  ready: ["等待确认", "Ready"],
  running: ["执行中", "Running"],
  completed: ["已完成", "Completed"],
  failed: ["失败", "Failed"],
  uncertain: ["结果待核实", "Outcome unknown"],
};

function SkillshareRequestSummary({
  action,
  zh,
}: {
  action: SkillshareAction;
  zh: boolean;
}) {
  const t = (cn: string, en: string) => (zh ? cn : en);
  const rows: Array<[string, string]> = [];
  if (
    action.type === "install" ||
    action.type === "update" ||
    action.type === "uninstall"
  ) {
    rows.push([
      t("范围", "Scope"),
      action.scope === "project"
        ? t("当前项目", "Current project")
        : t("当前用户", "Current user"),
    ]);
    rows.push([
      t("技能包", "Packages"),
      (action.type === "install" ? action.specs : action.names).join(", ") ||
        t("按原生清单处理", "Use the native manifest"),
    ]);
  } else if ("package" in action) {
    rows.push([t("技能包", "Package"), action.package]);
    if ("version" in action) rows.push([t("版本", "Version"), action.version]);
    if ("tag" in action) rows.push([t("标签", "Tag"), action.tag]);
    if ("username" in action)
      rows.push([t("维护者", "Maintainer"), action.username]);
    if ("message" in action)
      rows.push([
        t("弃用说明", "Deprecation notice"),
        action.message ?? t("清除说明", "Clear notice"),
      ]);
    if ("yanked" in action)
      rows.push([
        t("版本可用性", "Version availability"),
        action.yanked
          ? t("撤回此版本", "Withdraw version")
          : t("恢复此版本", "Restore version"),
      ]);
  } else if (action.type === "publish" || action.type === "version") {
    rows.push([t("目录", "Directory"), action.directory]);
    if (action.type === "publish") {
      rows.push([t("发布范围", "Publishing scope"), action.scope]);
      rows.push([t("标签", "Tag"), action.tag ?? "latest"]);
    } else rows.push([t("版本变更", "Version change"), action.bump]);
  } else if (action.type === "import")
    rows.push([t("导入文件", "Import file"), action.file]);
  else if (action.type === "token.create") {
    rows.push([t("名称", "Name"), action.name]);
    rows.push([
      t("允许发布的包", "Allowed packages"),
      action.packages.join(", ") || t("全部", "All packages"),
    ]);
    rows.push([
      t("有效期", "Validity"),
      action.expiresInDays === undefined
        ? t("沿用原生默认", "Native default")
        : action.expiresInDays + t(" 天", " days"),
    ]);
  } else if (action.type === "token.revoke")
    rows.push([t("令牌", "Token"), action.id]);
  return rows.length ? (
    <dl className="skillshare-request-summary">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  ) : null;
}

export function SkillsharePane({
  client,
  sessionId,
  available,
  visible = true,
}: {
  client: StudioClient;
  sessionId?: string | undefined;
  available: boolean;
  visible?: boolean;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const t = (cn: string, en: string) => (zh ? cn : en);
  const [tab, setTab] = useState<"browse" | "installed" | "manage" | "tokens">(
    "browse",
  );
  const secretView = useRef("");
  secretView.current = visible ? tab : "";
  const [status, setStatus] =
    useState<SkillshareResultMap["skillshare.status"]>();
  const [search, setSearch] =
    useState<SkillshareResultMap["skillshare.search"]>();
  const [detail, setDetail] =
    useState<SkillshareResultMap["skillshare.package"]>();
  const [installed, setInstalled] =
    useState<SkillshareResultMap["skillshare.installed"]>();
  const [tokens, setTokens] =
    useState<SkillshareResultMap["skillshare.tokens"]>();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"relevance" | "downloads" | "recent">(
    "relevance",
  );
  const [scope, setScope] = useState<"project" | "user">("project");
  const [specs, setSpecs] = useState("");
  const [packageName, setPackageName] = useState("");
  const [actionType, setActionType] =
    useState<SkillshareAction["type"]>("publish");
  const [directory, setDirectory] = useState(".");
  const [publishScope, setPublishScope] = useState("");
  const [tag, setTag] = useState("latest");
  const [version, setVersion] = useState("");
  const [bump, setBump] = useState("patch");
  const [username, setUsername] = useState("");
  const [message, setMessage] = useState("");
  const [yanked, setYanked] = useState(true);
  const [tokenName, setTokenName] = useState("");
  const [tokenPackages, setTokenPackages] = useState("");
  const [expiry, setExpiry] = useState("");
  const [review, setReview] = useState<SkillshareReview>();
  const [allowScripts, setAllowScripts] = useState(false);
  const [allowSecrets, setAllowSecrets] = useState(false);
  const [action, setAction] = useState<SkillshareActionState>();
  const [secret, setSecret] = useState<{ token: string; name: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  const lock = useRef(false);
  const confirm = useRef<HTMLButtonElement>(null);
  const enabled = preview || (available && !!sessionId);
  const invoke = useCallback(
    async <K extends keyof SkillshareResultMap>(
      kind: K,
      input: CommandInput<K>,
    ): Promise<SkillshareResultMap[K]> => {
      if (isWorkbenchViewKind(kind)) {
        return await readWorkbench(client, kind, input as never, undefined, 90000) as SkillshareResultMap[K];
      }
      const handle = await client.command(kind, input);
      return (
        await waitReceipt<{ result: SkillshareResultMap[K] }>(
          client,
          handle.requestId,
          90000,
        )
      ).result;
    },
    [client],
  );
  const run = async (fn: (generation: number) => Promise<void>) => {
    if (lock.current) return;
    const generation = epoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn(generation);
    } catch (cause) {
      if (generation === epoch.current)
        setError(hostErrorMessage(cause, "Skillshare request failed"));
    } finally {
      if (generation === epoch.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  const load = useCallback(async () => {
    const generation = epoch.current;
    if (preview) {
      setStatus(PREVIEW_SKILLSHARE_STATUS);
      setSearch(getPreviewSkillshareSearch(zh));
      setInstalled(PREVIEW_SKILLSHARE_INSTALLED);
      setTokens(getPreviewSkillshareTokens());
      return;
    }
    if (!available || !sessionId || !visible) return;
    const [state, inventory] = await Promise.all([
      invoke("skillshare.status", { sessionId }),
      invoke("skillshare.installed", { sessionId }),
    ]);
    if (generation === epoch.current) {
      setStatus(state);
      setInstalled(inventory);
    }
  }, [preview, available, sessionId, invoke, visible, zh]);
  useEffect(() => {
    ++epoch.current;
    lock.current = false;
    setBusy(false);
    setStatus(undefined);
    setSearch(undefined);
    setDetail(undefined);
    setInstalled(undefined);
    setTokens(undefined);
    setReview(undefined);
    setAction(undefined);
    setSecret(undefined);
    setError("");
    return () => {
      epoch.current++;
    };
  }, [preview, available, sessionId, invoke]);
  useEffect(() => {
    const generation = epoch.current;
    if (visible)
      void load().catch((cause) => {
        if (generation === epoch.current)
          setError(hostErrorMessage(cause, "Registry unavailable"));
      });
    else setSecret(undefined);
  }, [load, visible]);
  useEffect(() => {
    const hide = () => {
      if (document.hidden) setSecret(undefined);
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, []);
  useEffect(() => {
    setSecret(undefined);
  }, [tab]);
  useEffect(() => {
    if (review) {
      setAllowScripts(false);
      setAllowSecrets(false);
      confirm.current?.focus();
    }
  }, [review]);
  useEffect(() => {
    if (
      preview ||
      !sessionId ||
      !visible ||
      !action ||
      action.state !== "running"
    )
      return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const value = await invoke("skillshare.action", {
          sessionId,
          id: action.id,
        });
        if (!alive) return;
        setAction(value.action);
        if (value.action.state === "running")
          timer = setTimeout(() => void poll(), 1500);
        else await load();
      } catch (cause) {
        if (alive)
          setError(
            hostErrorMessage(
              cause,
              "Action result is unknown; inspect the registry before submitting again",
            ),
          );
      }
    };
    void poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [action?.id, action?.state, preview, sessionId, invoke, load, visible]);
  const prepare = (request: SkillshareAction) =>
    void run(async (generation) => {
      setSecret(undefined);
      if (preview) {
        const id = crypto.randomUUID();
        const scripts = ["install", "publish", "update"].includes(request.type)
          ? ["scripts/check.sh"]
          : [];
        setReview({
          id,
          digest: "0".repeat(64),
          expiresAt: Date.now() + 600000,
          action: request,
          registry: PREVIEW_SKILLSHARE_STATUS.registry,
          remoteWrite: ![
            "install",
            "update",
            "uninstall",
            "version",
            "reload",
          ].includes(request.type),
          changes:
            "package" in request
              ? [{ package: request.package, to: "1.2.0" }]
              : [],
          files:
            request.type === "publish"
              ? getPreviewSkillsharePackage(zh).selected!.files
              : [],
          filesTotal: request.type === "publish" ? 2 : 0,
          scripts,
          secrets: [],
          warnings: marks
            ? [
                t(
                  "演示操作只更新此界面。",
                  "Demo actions update only this surface.",
                ),
              ]
            : [],
        });
        return;
      }
      const value = await invoke("skillshare.prepare", {
        sessionId: sessionId!,
        action: request,
      });
      if (generation === epoch.current) setReview(value.review);
    });
  const submit = () =>
    void run(async (generation) => {
      if (!review) return;
      if (preview) {
        setAction({
          id: review.id,
          type: review.action.type,
          state: "completed",
          message: marks
            ? t(
                "演示操作已完成；没有写入本机或注册表。",
                "Demo completed; no local or registry writes occurred.",
              )
            : t("操作已完成。", "Completed."),
        });
        setReview(undefined);
        return;
      }
      const value = await invoke("skillshare.execute", {
        sessionId: sessionId!,
        id: review.id,
        digest: review.digest,
        allowScripts,
        allowSecrets,
      });
      if (generation === epoch.current) {
        setAction(value.action);
        setReview(undefined);
      }
    });
  const readPackage = (
    name: string,
    requestedVersion?: string,
    offset?: number,
  ) =>
    void run(async (generation) => {
      if (preview) {
        const previewPkg = getPreviewSkillsharePackage(zh, name, requestedVersion, marks);
        setDetail(previewPkg);
        setPackageName(previewPkg.package);
        return;
      }
      const value = await invoke("skillshare.package", {
        sessionId: sessionId!,
        package: name,
        ...(requestedVersion ? { version: requestedVersion } : {}),
        ...(offset !== undefined ? { offset } : {}),
      });
      if (generation === epoch.current) {
        setDetail(value);
        setPackageName(name);
      }
    });
  const find = (page = 0) =>
    void run(async (generation) => {
      if (preview) {
        const base = getPreviewSkillshareSearch(zh);
        const needle = query.trim().toLowerCase();
        const hits = needle
          ? base.hits.filter((hit) =>
              `${hit.package} ${hit.description}`.toLowerCase().includes(needle),
            )
          : base.hits;
        setSearch({ ...base, hits, total: hits.length });
        return;
      }
      const value = await invoke("skillshare.search", {
        sessionId: sessionId!,
        query,
        sort,
        page,
      });
      if (generation === epoch.current) setSearch(value);
    });
  const actionLabel = (type: SkillshareAction["type"]) =>
    ACTION_LABELS[type][zh ? 0 : 1];
  const stateLabel = (state: SkillshareActionState["state"]) =>
    ACTION_STATES[state][zh ? 0 : 1];
  const words = (value: string) => value.split(/[\s,]+/u).filter(Boolean);
  const manage = () => {
    const request: SkillshareAction =
      actionType === "publish"
        ? {
            type: "publish",
            directory,
            scope: publishScope,
            ...(tag ? { tag } : {}),
          }
        : actionType === "version"
          ? { type: "version", directory, bump }
          : actionType === "import"
            ? { type: "import", file: directory }
            : actionType === "tag.set"
              ? { type: "tag.set", package: packageName, tag, version }
              : actionType === "tag.remove"
                ? { type: "tag.remove", package: packageName, tag }
                : actionType === "yank"
                  ? { type: "yank", package: packageName, version, yanked }
                  : actionType === "deprecate"
                    ? {
                        type: "deprecate",
                        package: packageName,
                        version,
                        message: message || null,
                      }
                    : actionType === "owner.add" ||
                        actionType === "owner.remove"
                      ? { type: actionType, package: packageName, username }
                      : { type: "reload" };
    prepare(request);
  };
  const explore = () =>
    void run(async (generation) => {
      if (preview) {
        const base = getPreviewSkillshareSearch(zh);
        const needle = query.trim().toLowerCase();
        const hits = needle
          ? base.hits.filter((hit) =>
              `${hit.package} ${hit.description}`.toLowerCase().includes(needle),
            )
          : base.hits;
        setSearch({ ...base, hits, total: hits.length });
        return;
      }
      const home = await invoke("skillshare.home", {
        sessionId: sessionId!,
      });
      if (generation === epoch.current)
        setSearch({
          hits: [
            ...new Map(
              [...home.trending, ...home.popular, ...home.recent].map((hit) => [
                hit.package,
                hit,
              ]),
            ).values(),
          ],
          total: home.stats.packages,
          page: 0,
          perPage: 150,
        });
    });
  const installForm = useRef<HTMLInputElement>(null);
  const fillInstallForm = (spec: string) => {
    setSpecs((current) => {
      const existing = words(current);
      return existing.includes(spec) ? current : [...existing, spec].join(" ");
    });
    installForm.current?.focus({ preventScroll: true });
    installForm.current?.scrollIntoView?.({
      block: "nearest",
      behavior: motionReduced() ? "auto" : "smooth",
    });
  };
  const disabledReason = !enabled
    ? t(
        "连接活动 Runtime 后可使用注册表。",
        "Connect an active Runtime to use the registry.",
      )
    : "";
  const tokenChannelMissing =
    !preview &&
    (!status?.privateTokenChannel ||
      !globalThis.ompStudioChrome?.revealSkillshareToken);
  const privateChannelReady = Boolean(
    status?.privateTokenChannel &&
      (preview || globalThis.ompStudioChrome?.revealSkillshareToken),
  );
  const pageCount = search
    ? Math.max(1, Math.ceil(search.total / Math.max(1, search.perPage)))
    : 1;
  const numberFormat = useMemo(
    () =>
      new Intl.NumberFormat(zh ? "zh-CN" : "en-US", {
        notation: "compact",
        maximumFractionDigits: 1,
      }),
    [zh],
  );
  const dateFormat = (at: number) =>
    new Date(at).toLocaleDateString(zh ? "zh-CN" : "en-US", {
      ...(new Date(at).getFullYear() === new Date().getFullYear()
        ? {}
        : { year: "numeric" }),
      month: "short",
      day: "numeric",
    });
  const scopeLabel = (value: "project" | "user") =>
    value === "project" ? t("当前项目", "Project") : t("当前用户", "User");
  const tabOrder = ["browse", "installed", "manage", "tokens"] as const;
  const [tabAnim, setTabAnim] = useState<"" | "fwd" | "back">("");
  const switchTab = (next: (typeof tabOrder)[number]) => {
    if (next === tab) return;
    setTabAnim(tabOrder.indexOf(next) >= tabOrder.indexOf(tab) ? "fwd" : "back");
    setTab(next);
  };
  const clearTabAnim = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && event.animationName === "omp-enter") {
      setTabAnim("");
    }
  };
  const actionTone = (state: SkillshareActionState["state"]) =>
    state === "completed"
      ? "green"
      : state === "failed"
        ? "red"
        : state === "uncertain"
          ? "amber"
          : "purple";
  const manageGroups = useMemo<
    Array<{
      id: string;
      title: string;
      items: Array<{
        id: SkillshareAction["type"];
        icon: IconName;
        label: string;
        hint: string;
      }>;
    }>
  >(
    () => [
      {
        id: "workspace",
        title: zh ? "本地目录" : "Local workspace",
        items: [
          { id: "publish", icon: "export", label: zh ? "发布本地目录" : "Publish directory", hint: zh ? "打包并发布工作区内的技能目录" : "Pack and publish a skill directory" },
          { id: "version", icon: "tag", label: zh ? "修改本地版本号" : "Bump local version", hint: zh ? "只改本地清单，不写注册表" : "Edits the local manifest only" },
          { id: "import", icon: "download", label: zh ? "导入并发布 .skill" : "Import and publish .skill", hint: zh ? "从 .skill 归档发布" : "Publish from a .skill archive" },
        ],
      },
      {
        id: "registry",
        title: zh ? "注册表版本" : "Registry versions",
        items: [
          { id: "tag.set", icon: "tag", label: zh ? "设置版本标签" : "Set tag", hint: zh ? "把标签指向某个版本" : "Point a dist-tag at a version" },
          { id: "tag.remove", icon: "x", label: zh ? "移除版本标签" : "Remove tag", hint: zh ? "删除一个 dist-tag" : "Delete a dist-tag" },
          { id: "yank", icon: "archive", label: zh ? "撤回 / 恢复版本" : "Yank / restore version", hint: zh ? "控制版本是否可被安装" : "Control whether a version installs" },
          { id: "deprecate", icon: "alert", label: zh ? "弃用 / 取消弃用" : "Deprecate / clear", hint: zh ? "给版本附加弃用说明" : "Attach a deprecation notice" },
        ],
      },
      {
        id: "owners",
        title: zh ? "维护者与运行时" : "Owners and runtime",
        items: [
          { id: "owner.add", icon: "user", label: zh ? "添加维护者" : "Add owner", hint: zh ? "授予发布权限" : "Grant publishing rights" },
          { id: "owner.remove", icon: "user", label: zh ? "移除维护者" : "Remove owner", hint: zh ? "收回发布权限" : "Revoke publishing rights" },
          { id: "reload", icon: "refresh", label: zh ? "重新加载技能" : "Refresh skills", hint: zh ? "让 Runtime 重新读取技能" : "Make the Runtime re-read skills" },
        ],
      },
    ],
    [zh],
  );
  const manageActionOrder = useMemo(
    () => manageGroups.flatMap((group) => group.items.map((item) => item.id)),
    [manageGroups],
  );
  const manageRadioGroup = useRef<HTMLDivElement>(null);
  const manageMeta = manageGroups
    .flatMap((group) => group.items)
    .find((item) => item.id === actionType);
  const manageMissing =
    actionType === "publish"
      ? !directory.trim()
        ? t("填写工作区内技能目录", "Enter a skill directory in the workspace")
        : !publishScope.trim()
          ? t("填写发布命名空间", "Enter a publishing scope")
          : ""
      : actionType === "version"
        ? !directory.trim()
          ? t("填写工作区内技能目录", "Enter a skill directory in the workspace")
          : !bump.trim()
            ? t("填写版本递增方式或精确版本", "Enter a bump kind or exact version")
            : ""
        : actionType === "import"
          ? !directory.trim()
            ? t("填写工作区内 .skill 文件路径", "Enter a .skill file path")
            : ""
          : actionType === "tag.set"
            ? !packageName.trim()
              ? t("填写注册表包名", "Enter a registry package")
              : !tag.trim()
                ? t("填写版本标签", "Enter a dist-tag")
                : !version.trim()
                  ? t("填写精确版本", "Enter an exact version")
                  : ""
            : actionType === "tag.remove"
              ? !packageName.trim()
                ? t("填写注册表包名", "Enter a registry package")
                : !tag.trim()
                  ? t("填写版本标签", "Enter a dist-tag")
                  : ""
              : actionType === "yank" || actionType === "deprecate"
                ? !packageName.trim()
                  ? t("填写注册表包名", "Enter a registry package")
                  : !version.trim()
                    ? t("填写精确版本", "Enter an exact version")
                    : ""
                : actionType === "owner.add" || actionType === "owner.remove"
                  ? !packageName.trim()
                    ? t("填写注册表包名", "Enter a registry package")
                    : !username.trim()
                      ? t("填写维护者用户名", "Enter an owner username")
                      : ""
                  : "";
  return (
    <section className="skillshare-pane" aria-label="Skillshare">
      <header className="sks-hero" data-online={enabled && status ? "" : undefined}>
        <span className="sks-hero-icon" aria-hidden="true">
          <Icon name="package" />
        </span>
        <div className="sks-hero-main">
          <div className="sks-hero-title">
            <h3>Skillshare</h3>
            {preview && marks ? (
              <span className="chip gray xs">{t("演示", "Demo")}</span>
            ) : null}
          </div>
          <div className="sks-registry">
            <span
              className={`sks-live-dot${enabled && status ? " is-on" : ""}`}
              aria-hidden="true"
            />
            <code title={status?.registry}>
              {status?.registry ?? t("未连接", "Disconnected")}
            </code>
          </div>
          <div className="sks-pills" aria-label={t("认证状态", "Authentication")}>
            {(
              [
                [t("账户认证", "Account authentication"), status?.accountAuthenticated, "user", t("未登录", "Not signed in")],
                [t("发布认证", "Publishing authentication"), status?.publishAuthenticated, "export", t("未登录", "Not signed in")],
                [t("私有令牌通道", "Private token channel"), privateChannelReady, "shield-key", t("不可用", "Unavailable")],
              ] as const
            ).map(([label, ok, icon, offLabel]) => (
              <span
                key={label}
                className="sks-pill"
                data-state={status ? (ok ? "ok" : "off") : "unknown"}
              >
                <Icon name={icon as IconName} extra="xs" />
                {label}
                <b>
                  {!status
                    ? "—"
                    : ok
                      ? t("已就绪", "Ready")
                      : offLabel}
                </b>
              </span>
            ))}
          </div>
        </div>
        <span className="sks-tip-wrap sks-hero-refresh" data-tip={disabledReason || undefined}>
          <button
            className="btn small outline"
            disabled={busy || !enabled}
            onClick={() => void run(async () => load())}
          >
            <Icon name="refresh" extra="sm" />
            {t("刷新状态", "Refresh status")}
          </button>
        </span>
        <p className="sks-hero-note">
          <Icon name="shield" extra="xs" />
          <span>
            {t(
              "安装与发布复用 OMP 原生注册表。远程写入必须先检查确认单；脚本不会在安装时执行。",
              "Uses the native OMP registry. Review every remote write before confirming; installation does not execute package scripts.",
            )}{" "}
            {status
              ? t(
                  "在模型凭据中登录 Stencil；发布也可沿用 Runtime 的 SKILLS_TOKEN。",
                  "Sign into Stencil in model credentials; publishing also honors the Runtime SKILLS_TOKEN.",
                )
              : null}
          </span>
        </p>
      </header>
      {!enabled ? (
        <div className="sks-offline" role="note">
          <span className="sks-tile" data-tone="gray" aria-hidden="true">
            <Icon name="plug" extra="sm" />
          </span>
          <div>
            <strong>{t("注册表未连接", "Registry offline")}</strong>
            <p>{disabledReason}</p>
          </div>
        </div>
      ) : null}
      <SlidingTabs ariaLabel={t("注册表视图", "Registry view")} value={tab} orientation="horizontal" className="workspace-tabs skillshare-tabs"
        items={tabOrder.map(id => ({ id, icon: ({ browse: "search", installed: "package", manage: "wrench", tokens: "key" } as const)[id], label: { browse: t("发现与安装", "Discover / install"), installed: t("已安装", "Installed"), manage: t("发布与维护", "Publish / maintain"), tokens: t("发布令牌", "Publish tokens") }[id], buttonId: `skillshare-tab-${id}`, panelId: `skillshare-${id}` }))}
        onChange={switchTab} />
      <div
        key={tab}
        className={`sks-panel${tabAnim ? ` tab-pane-enter-${tabAnim}` : ""}`}
        onAnimationEnd={clearTabAnim}
        role="tabpanel"
        id={`skillshare-${tab}`}
        aria-labelledby={`skillshare-tab-${tab}`}
      >
      {tab === "browse" ? (
        <>
          <div className="sks-search">
            <label className="sks-search-field">
              <Icon name="search" extra="sm" />
              <input
                aria-label={t("搜索 Skillshare", "Search Skillshare")}
                placeholder="owner:scope / keyword:review"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && !busy && enabled) find();
                }}
              />
            </label>
            <AppSelect
              className="select sks-sort"
              aria-label={t("搜索排序", "Search order")}
              value={sort}
              onChange={(event) => setSort(event.target.value as typeof sort)}
            >
              <option value="relevance">{t("相关性", "Relevance")}</option>
              <option value="downloads">{t("下载量", "Downloads")}</option>
              <option value="recent">{t("最近更新", "Recent")}</option>
            </AppSelect>
            <span className="sks-tip-wrap" data-tip={disabledReason || undefined}>
              <button
                className="btn small primary"
                disabled={busy || !enabled}
                onClick={() => find()}
              >
                {t("搜索", "Search")}
              </button>
            </span>
            <span className="sks-tip-wrap" data-tip={disabledReason || undefined}>
              <button
                className="btn small outline"
                disabled={busy || !enabled}
                onClick={explore}
              >
                <Icon name="sparkles" extra="sm" />
                {t("浏览热门与新发布", "Explore registry")}
              </button>
            </span>
          </div>
          {search ? (
            <div className="sks-results-head">
              <span>
                {search.perPage === 150
                  ? t("热门与新发布", "Trending and recent")
                  : t("搜索结果", "Results")}
              </span>
              <b>{search.hits.length}</b>
              <span className="sks-results-total">
                {search.perPage === 150 || !query.trim()
                  ? t(`注册表共 ${search.total} 个包`, `${search.total} packages in registry`)
                  : t(`匹配 ${search.total} 个包`, `${search.total} matching packages`)}
              </span>
            </div>
          ) : null}
          {search && search.hits.length ? (
            <div className="sks-hits">
              {search.hits.map((hit, index) => {
                const at = hit.package.lastIndexOf("/");
                const scopePart = at > 0 ? hit.package.slice(0, at + 1) : "";
                const base = at > 0 ? hit.package.slice(at + 1) : hit.package;
                return (
                  <article
                    className={`sks-hit${hit.deprecated ? " is-deprecated" : ""}`}
                    key={hit.package}
                    style={{ "--i": Math.min(index, 8) } as CSSProperties}
                  >
                    <button
                      className="sks-hit-open"
                      onClick={() => readPackage(hit.package, hit.version)}
                      aria-label={`${hit.package} ${hit.version}`}
                    />
                    <div className="sks-hit-head">
                      <span className="sks-tile" data-tone={hit.deprecated ? "amber" : "accent"} aria-hidden="true">
                        {base.slice(0, 1).toUpperCase()}
                      </span>
                      <div className="sks-hit-name">
                        <strong>
                          {scopePart ? <span>{scopePart}</span> : null}
                          {base}
                        </strong>
                        <span className="sks-ver">v{hit.version}</span>
                      </div>
                    </div>
                    <p className="sks-hit-desc">{hit.description}</p>
                    {hit.deprecated ? (
                      <p className="sks-hit-warn">
                        <Icon name="alert" extra="xs" />
                        {hit.deprecated}
                      </p>
                    ) : null}
                    <div className="sks-hit-foot">
                      <span className="sks-hit-stats">
                        <span data-tip={`${hit.downloads} ${t("周下载", "weekly downloads")}`}>
                          <Icon name="download" extra="xs" />
                          {numberFormat.format(hit.downloads)}
                          <small>{t("/ 周", "/ wk")}</small>
                        </span>
                        <span data-tip={t("最近发布", "Last published")}>
                          <Icon name="clock" extra="xs" />
                          {dateFormat(hit.updatedAt)}
                        </span>
                      </span>
                      <button
                        className="btn small outline sks-hit-install"
                        disabled={busy || !enabled}
                        onClick={() => fillInstallForm(`${hit.package}@${hit.version}`)}
                      >
                        <Icon name="plus" extra="sm" />
                        {t("加入安装", "Add to install")}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="sks-empty">
              <span className="sks-tile is-lg" data-tone="accent" aria-hidden="true">
                <Icon name={search ? "search" : "package"} />
              </span>
              <strong>
                {search
                  ? t("没有匹配的技能", "No matching skills")
                  : t("探索技能注册表", "Explore the skill registry")}
              </strong>
              <p>
                {search
                  ? t("换一个关键词，或用 owner:scope 限定发布者。", "Try another keyword, or narrow by owner:scope.")
                  : t(
                      "搜索或浏览注册表以查看可安装的技能。",
                      "Search or explore the registry for skills.",
                    )}
              </p>
            </div>
          )}
          {search && search.perPage !== 150 ? (
            <nav className="sks-pager" aria-label={t("分页", "Pagination")}>
              <button
                className="btn small outline"
                disabled={busy || search.page === 0}
                onClick={() => find(search.page - 1)}
              >
                <Icon name="chevron-l" extra="sm" />
                {t("上一页", "Previous")}
              </button>
              <span className="sks-pager-pos">
                {t(
                  `第 ${search.page + 1} / ${pageCount} 页 · 共 ${search.total} 个`,
                  `Page ${search.page + 1} of ${pageCount} · ${search.total} total`,
                )}
              </span>
              <button
                className="btn small outline"
                disabled={
                  busy || (search.page + 1) * search.perPage >= search.total
                }
                onClick={() => find(search.page + 1)}
              >
                {t("下一页", "Next")}
                <Icon name="chevron-r" extra="sm" />
              </button>
            </nav>
          ) : null}
          <section className="sks-card sks-install" aria-labelledby="sks-install-title">
            <header className="sks-card-head">
              <span className="sks-tile" data-tone="green" aria-hidden="true">
                <Icon name="download" extra="sm" />
              </span>
              <div>
                <h4 id="sks-install-title">{t("安装技能", "Install skills")}</h4>
                <p>
                  {t(
                    "生成确认单后才会写入；包含脚本的文件需要单独勾选接受。",
                    "Nothing is written until you confirm the review; script-bearing files need explicit acceptance.",
                  )}
                </p>
              </div>
            </header>
            <div className="sks-fields">
              <label className="sks-field">
                <span>
                  {t(
                    "安装包（空格分隔，留空恢复 manifest / lock）",
                    "Package specs (space separated; blank restores manifest / lock)",
                  )}
                </span>
                <input
                  ref={installForm}
                  className="input mono"
                  placeholder="@scope/name@^1.0.0"
                  value={specs}
                  onChange={(event) => setSpecs(event.target.value)}
                />
              </label>
              <label className="sks-field">
                <span>{t("安装范围", "Install scope")}</span>
                <AppSelect
                  className="select"
                  value={scope}
                  onChange={(event) =>
                    setScope(event.target.value as typeof scope)
                  }
                >
                  <option value="project">{t("当前项目", "Project")}</option>
                  <option value="user">{t("当前用户", "User")}</option>
                </AppSelect>
              </label>
            </div>
            <footer className="sks-card-foot">
              <span className="sks-foot-hint">
                {!enabled ? (
                  <>
                    <Icon name="lock" extra="xs" />
                    {disabledReason}
                  </>
                ) : specs.trim() ? (
                  t(`将检查 ${words(specs).length} 个包`, `${words(specs).length} package(s) to review`)
                ) : (
                  t("留空时按 manifest / lock 恢复", "Blank restores from manifest / lock")
                )}
              </span>
              <button
                className="btn small primary"
                disabled={busy || !enabled}
                onClick={() =>
                  prepare({ type: "install", specs: words(specs), scope })
                }
              >
                {t("检查安装请求", "Review installation")}
              </button>
            </footer>
          </section>
        </>
      ) : null}
      {tab === "installed" ? (
        <>
          <div className="sks-toolbar">
            <AppSelect
              className="select sks-sort"
              aria-label={t("更新范围", "Update scope")}
              value={scope}
              onChange={(event) => setScope(event.target.value as typeof scope)}
            >
              <option value="project">{t("当前项目", "Project")}</option>
              <option value="user">{t("当前用户", "User")}</option>
            </AppSelect>
            <span className="spacer" />
            <span className="sks-tip-wrap" data-tip={disabledReason || undefined}>
              <button
                className="btn small outline"
                disabled={busy || !enabled}
                onClick={() => prepare({ type: "reload" })}
              >
                <Icon name="refresh" extra="sm" />
                {t("检查技能重载请求", "Review skill refresh")}
              </button>
            </span>
            <span className="sks-tip-wrap" data-tip={disabledReason || undefined}>
              <button
                className="btn small primary"
                disabled={busy || !enabled}
                onClick={() => prepare({ type: "update", names: [], scope })}
              >
                <Icon name="update" extra="sm" />
                {t("检查该范围全部更新", "Review all updates in scope")}
              </button>
            </span>
          </div>
          {installed?.skills.length ? (
            <ul className="sks-list">
              {installed.skills.map((row, index) => (
                <li
                  className={`sks-row${row.stored ? "" : " needs-restore"}`}
                  key={row.scope + row.package}
                  style={{ "--i": Math.min(index, 8) } as CSSProperties}
                >
                  <span className="sks-tile" data-tone={row.stored ? "accent" : "amber"} aria-hidden="true">
                    <Icon name="package" extra="sm" />
                  </span>
                  <div className="sks-row-main">
                    <button
                      className="sks-row-name"
                      onClick={() => readPackage(row.package, row.version)}
                    >
                      {row.package}
                    </button>
                    <span className="sks-row-meta">
                      <span className={`chip xs ${row.scope === "project" ? "blue" : "purple"}`}>
                        {scopeLabel(row.scope)}
                      </span>
                      <span className="sks-ver">{row.version ? "v" + row.version : "—"}</span>
                      <span className="sks-range">
                        {t("范围", "Range")} {row.range ?? "—"}
                      </span>
                      {row.stored ? null : (
                        <span className="chip xs amber">
                          <Icon name="alert" extra="xs" />
                          {t("需要恢复文件", "Needs restore")}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="sks-row-actions">
                    <button
                      className="btn small outline"
                      disabled={busy || !enabled}
                      onClick={() =>
                        prepare({
                          type: "update",
                          names: [row.package],
                          scope: row.scope,
                        })
                      }
                    >
                      {t("更新", "Update")}
                    </button>
                    <button
                      className="btn small danger"
                      disabled={busy || !enabled}
                      onClick={() =>
                        prepare({
                          type: "uninstall",
                          names: [row.package],
                          scope: row.scope,
                        })
                      }
                    >
                      {t("卸载", "Uninstall")}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className="sks-empty">
              <span className="sks-tile is-lg" data-tone="gray" aria-hidden="true">
                <Icon name="package" />
              </span>
              <strong>{t("还没有通过 Skillshare 安装的技能", "No Skillshare installations yet")}</strong>
              <p>
                {t(
                  "此处仅列出原生 Skillshare manifest / lock 中的安装。",
                  "Only native Skillshare manifest / lock installations appear here.",
                )}
              </p>
              <button className="btn small outline" onClick={() => switchTab("browse")}>
                <Icon name="search" extra="sm" />
                {t("去发现技能", "Discover skills")}
              </button>
            </div>
          )}
          {installed?.nextOffset !== undefined ? (
            <button
              className="btn small outline sks-more"
              disabled={busy}
              onClick={() =>
                void run(async (generation) => {
                  const value = await invoke("skillshare.installed", {
                    sessionId: sessionId!,
                    offset: installed.nextOffset!,
                  });
                  if (generation === epoch.current)
                    setInstalled((previous) => ({
                      ...value,
                      skills: [...(previous?.skills ?? []), ...value.skills],
                    }));
                })
              }
            >
              {t("加载更多安装", "Load more installations")}
            </button>
          ) : null}
        </>
      ) : null}
      {tab === "manage" ? (
        <div className="sks-steps">
          <section className="sks-step">
            <header className="sks-step-head">
              <span className="sks-step-num">1</span>
              <div>
                <h4>{t("选择维护动作", "Choose an action")}</h4>
                <p>{t("本地动作只改工作区；其余动作写入注册表。", "Local actions touch the workspace only; the rest write to the registry.")}</p>
              </div>
            </header>
            <div
              ref={manageRadioGroup}
              className="sks-actions"
              role="radiogroup"
              aria-label={t("维护动作", "Maintenance action")}
              onKeyDown={(event) => {
                const count = manageActionOrder.length;
                if (!count) return;
                const current = Math.max(0, manageActionOrder.indexOf(actionType));
                let nextIndex = -1;
                if (event.key === "ArrowRight" || event.key === "ArrowDown") {
                  nextIndex = (current + 1) % count;
                } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
                  nextIndex = (current - 1 + count) % count;
                } else if (event.key === "Home") {
                  nextIndex = 0;
                } else if (event.key === "End") {
                  nextIndex = count - 1;
                }
                if (nextIndex < 0) return;
                event.preventDefault();
                setActionType(manageActionOrder[nextIndex]!);
                manageRadioGroup.current
                  ?.querySelectorAll<HTMLButtonElement>("[role=radio]")
                  [nextIndex]?.focus();
              }}
            >
              {manageGroups.map((group) => (
                <div className="sks-action-group" key={group.id}>
                  <span className="sks-action-group-title">{group.title}</span>
                  <div className="sks-action-grid">
                    {group.items.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="radio"
                        aria-checked={actionType === item.id}
                        tabIndex={actionType === item.id ? 0 : -1}
                        className={`sks-action${actionType === item.id ? " is-on" : ""}`}
                        onClick={() => setActionType(item.id)}
                      >
                        <Icon name={item.icon} extra="sm" />
                        <span>{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section className="sks-step">
            <header className="sks-step-head">
              <span className="sks-step-num">2</span>
              <div>
                <h4>{manageMeta?.label}</h4>
                <p>{manageMeta?.hint}</p>
              </div>
            </header>
            <div className="sks-fields" key={actionType}>
              {["publish", "version", "import"].includes(actionType) ? (
                <label className="sks-field">
                  <span>
                    {actionType === "import"
                      ? t("工作区内 .skill 文件", ".skill path in workspace")
                      : t("工作区内技能目录", "Skill directory in workspace")}
                  </span>
                  <input
                    className="input mono"
                    value={directory}
                    onChange={(event) => setDirectory(event.target.value)}
                  />
                </label>
              ) : actionType !== "reload" ? (
                <label className="sks-field">
                  <span>{t("注册表包", "Registry package")}</span>
                  <input
                    className="input mono"
                    placeholder="@scope/name"
                    value={packageName}
                    onChange={(event) => setPackageName(event.target.value)}
                  />
                </label>
              ) : (
                <p className="sks-field-note">
                  <Icon name="info" extra="xs" />
                  {t("这个动作不需要参数，确认后 Runtime 会重新扫描技能目录。", "No parameters; after confirmation the Runtime rescans skill folders.")}
                </p>
              )}
              {actionType === "publish" ? (
                <label className="sks-field">
                  <span>{t("发布命名空间", "Publishing scope")}</span>
                  <input
                    className="input mono"
                    placeholder="username"
                    value={publishScope}
                    onChange={(event) => setPublishScope(event.target.value)}
                  />
                </label>
              ) : null}
              {["publish", "tag.set", "tag.remove"].includes(actionType) ? (
                <label className="sks-field">
                  <span>{t("版本标签", "Dist-tag")}</span>
                  <input
                    className="input mono"
                    value={tag}
                    onChange={(event) => setTag(event.target.value)}
                  />
                </label>
              ) : null}
              {["tag.set", "yank", "deprecate"].includes(actionType) ? (
                <label className="sks-field">
                  <span>{t("精确版本", "Exact version")}</span>
                  <input
                    className="input mono"
                    placeholder="1.2.3"
                    value={version}
                    onChange={(event) => setVersion(event.target.value)}
                  />
                </label>
              ) : null}
              {actionType === "version" ? (
                <label className="sks-field">
                  <span>{t("版本递增方式或精确版本", "Bump kind or exact version")}</span>
                  <input
                    className="input mono"
                    placeholder="patch / minor / major / 1.2.3"
                    value={bump}
                    onChange={(event) => setBump(event.target.value)}
                  />
                </label>
              ) : null}
              {actionType === "deprecate" ? (
                <label className="sks-field is-wide">
                  <span>
                    {t(
                      "弃用说明（留空取消弃用）",
                      "Deprecation message (blank clears)",
                    )}
                  </span>
                  <input
                    className="input"
                    maxLength={500}
                    value={message}
                    onChange={(event) => setMessage(event.target.value)}
                  />
                </label>
              ) : null}
              {actionType === "yank" ? (
                <label className="sks-check is-wide">
                  <input
                    type="checkbox"
                    checked={yanked}
                    onChange={(event) => setYanked(event.target.checked)}
                  />
                  {t(
                    "撤回该版本（取消勾选则恢复）",
                    "Yank this version (uncheck to restore)",
                  )}
                </label>
              ) : null}
              {actionType.startsWith("owner.") ? (
                <label className="sks-field">
                  <span>{t("维护者用户名", "Owner username")}</span>
                  <input
                    className="input"
                    value={username}
                    onChange={(event) => setUsername(event.target.value)}
                  />
                </label>
              ) : null}
            </div>
          </section>
          <section className="sks-step is-last">
            <header className="sks-step-head">
              <span className="sks-step-num">3</span>
              <div>
                <h4>{t("生成确认单", "Prepare the review")}</h4>
                <p>
                  {t(
                    "确认单会列出变更、文件、脚本与疑似敏感信息；确认前不会执行。",
                    "The review lists changes, files, scripts and suspected secrets; nothing runs before you confirm.",
                  )}
                </p>
              </div>
            </header>
            <footer className="sks-card-foot">
              <span className="sks-foot-hint">
                {!enabled ? (
                  <>
                    <Icon name="lock" extra="xs" />
                    {disabledReason}
                  </>
                ) : manageMissing ? (
                  <>
                    <Icon name="info" extra="xs" />
                    {manageMissing}
                  </>
                ) : (
                  <>
                    <Icon name="check" extra="xs" />
                    {t("参数已填写", "Ready to review")}
                  </>
                )}
              </span>
              <button
                className="btn small primary"
                disabled={busy || !enabled}
                onClick={manage}
              >
                {t("生成维护确认单", "Prepare maintenance review")}
              </button>
            </footer>
          </section>
        </div>
      ) : null}
      {tab === "tokens" ? (
        <>
          <div className="sks-toolbar">
            <p className="sks-toolbar-note">
              <Icon name="shield-key" extra="sm" />
              {t(
                "令牌列表只显示元数据。新令牌通过桌面私有通道仅展示一次，需手动复制；不会自动保存。",
                "Lists contain metadata only. New tokens are revealed once through the private desktop channel; copy manually. No automatic saving.",
              )}
            </p>
            <span className="sks-tip-wrap" data-tip={disabledReason || undefined}>
              <button
                className="btn small outline"
                disabled={busy || !enabled}
                onClick={() =>
                  void run(async (generation) => {
                    if (preview) {
                      setTokens(getPreviewSkillshareTokens());
                      return;
                    }
                    const value = await invoke("skillshare.tokens", {
                      sessionId: sessionId!,
                    });
                    if (generation === epoch.current) setTokens(value);
                  })
                }
              >
                <Icon name="refresh" extra="sm" />
                {t("读取发布令牌", "List publish tokens")}
              </button>
            </span>
          </div>
          {tokens?.tokens.length ? (
            <ul className="sks-list">
              {tokens.tokens.map((token, index) => {
                const expired = token.expiresAt !== undefined && token.expiresAt < Date.now();
                return (
                  <li
                    className="sks-row skillshare-token"
                    key={token.id}
                    style={{ "--i": Math.min(index, 8) } as CSSProperties}
                  >
                    <span className="sks-tile" data-tone={expired ? "red" : "amber"} aria-hidden="true">
                      <Icon name="key" extra="sm" />
                    </span>
                    <div className="sks-row-main">
                      <span className="sks-row-title">
                        <strong>{token.name}</strong>
                        <code className="sks-ver">{token.id}</code>
                      </span>
                      <span className="sks-row-meta">
                        <span>
                          <Icon name="package" extra="xs" />
                          {token.packages.join(", ") ||
                            t("管理的所有包", "All managed packages")}
                        </span>
                        <span className={expired ? "is-bad" : undefined}>
                          <Icon name="clock" extra="xs" />
                          {expired ? t("已过期", "Expired") : t("过期", "Expires")}{" "}
                          {token.expiresAt
                            ? dateFormat(token.expiresAt)
                            : t("无期限", "No expiry")}
                        </span>
                      </span>
                    </div>
                    <div className="sks-row-actions">
                      <button
                        className="btn small danger"
                        disabled={busy || !enabled}
                        onClick={() => prepare({ type: "token.revoke", id: token.id })}
                      >
                        {t("检查撤销请求", "Review revocation")}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="sks-empty is-compact">
              <span className="sks-tile is-lg" data-tone="gray" aria-hidden="true">
                <Icon name="key" />
              </span>
              <strong>
                {tokens
                  ? t("还没有发布令牌", "No publishing tokens")
                  : t("尚未读取令牌", "Tokens not loaded")}
              </strong>
              <p>
                {tokens
                  ? t("在下方新建一个只限指定包的令牌，用于 CI 发布。", "Create one below, limited to specific packages, for CI publishing.")
                  : t("点击「读取发布令牌」从注册表读取元数据。", "Use List publish tokens to read metadata from the registry.")}
              </p>
            </div>
          )}
          <section className="sks-card" aria-labelledby="sks-token-title">
            <header className="sks-card-head">
              <span className="sks-tile" data-tone="amber" aria-hidden="true">
                <Icon name="plus" extra="sm" />
              </span>
              <div>
                <h4 id="sks-token-title">{t("新建发布令牌", "Create publishing token")}</h4>
                <p>
                  {t(
                    "确认后令牌明文只显示一次；离开页面即清除。",
                    "The plaintext is shown once after confirmation and cleared when you leave.",
                  )}
                </p>
              </div>
            </header>
            <div className="sks-fields is-three">
              <label className="sks-field">
                <span>{t("令牌名称", "Token name")}</span>
                <input
                  className="input"
                  placeholder="release-ci"
                  value={tokenName}
                  onChange={(event) => setTokenName(event.target.value)}
                />
              </label>
              <label className="sks-field">
                <span>
                  {t(
                    "允许发布的包（留空为全部）",
                    "Allowed packages (blank means all)",
                  )}
                </span>
                <input
                  className="input mono"
                  placeholder="@scope/name"
                  value={tokenPackages}
                  onChange={(event) => setTokenPackages(event.target.value)}
                />
              </label>
              <label className="sks-field">
                <span>
                  {t(
                    "有效天数（留空沿用上游默认）",
                    "Expiry days (blank uses native default)",
                  )}
                </span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={3650}
                  placeholder="90"
                  value={expiry}
                  onChange={(event) => setExpiry(event.target.value)}
                />
              </label>
            </div>
            <footer className="sks-card-foot">
              <span className="sks-foot-hint">
                {!enabled ? (
                  <>
                    <Icon name="lock" extra="xs" />
                    {disabledReason}
                  </>
                ) : tokenChannelMissing ? (
                  <>
                    <Icon name="lock" extra="xs" />
                    {t(
                      "需要桌面私有通道才能安全显示新令牌。",
                      "A private desktop channel is required to reveal new tokens.",
                    )}
                  </>
                ) : (
                  <>
                    <Icon name="shield" extra="xs" />
                    {t("令牌通过私有通道一次性显示", "Revealed once through the private channel")}
                  </>
                )}
              </span>
              <button
                className="btn small primary"
                disabled={busy || !enabled || tokenChannelMissing}
                onClick={() =>
                  prepare({
                    type: "token.create",
                    name: tokenName,
                    packages: words(tokenPackages),
                    ...(expiry ? { expiresInDays: Number(expiry) } : {}),
                  })
                }
              >
                {t("检查新建令牌请求", "Review token creation")}
              </button>
            </footer>
          </section>
        </>
      ) : null}
      </div>
      {detail && visible ? (
        <WorkspaceDialog
          title={detail.package}
          onClose={() => setDetail(undefined)}
        >
          <section className="skillshare-detail">
            <div className="sks-detail-head">
              <p>{detail.description}</p>
              <button
                className="btn small primary"
                onClick={() => {
                  setSpecs(
                    detail.package +
                      (detail.selected
                        ? "@" + detail.selected.version.version
                        : ""),
                  );
                  setTab("browse");
                  setTabAnim("");
                  setDetail(undefined);
                }}
              >
                <Icon name="download" extra="sm" />
                {t("放入安装表单", "Use in install form")}
              </button>
            </div>
            <dl className="sks-detail-facts">
              <div>
                <dt>{t("维护者", "Owners")}</dt>
                <dd>{detail.owners.join(", ") || "—"}</dd>
              </div>
              <div>
                <dt>{t("标签", "Tags")}</dt>
                <dd className="sks-tags">
                  {Object.entries(detail.tags).map(([name, value]) => (
                    <span className="sks-ver" key={name}>
                      {name} → {value}
                    </span>
                  ))}
                </dd>
              </div>
              {detail.keywords.length ? (
                <div>
                  <dt>{t("关键词", "Keywords")}</dt>
                  <dd className="sks-tags">
                    {detail.keywords.map((keyword) => (
                      <span className="chip xs gray" key={keyword}>{keyword}</span>
                    ))}
                  </dd>
                </div>
              ) : null}
            </dl>
            <div className="sks-versions" role="group" aria-label={t("版本", "Versions")}>
              {detail.versions.map((row) => (
                <button
                  className={`sks-version${detail.selected?.version.version === row.version ? " is-on" : ""}`}
                  key={row.version}
                  aria-pressed={detail.selected?.version.version === row.version}
                  disabled={busy}
                  onClick={() => {
                    setVersion(row.version);
                    readPackage(detail.package, row.version);
                  }}
                >
                  <b>{row.version}</b>
                  {row.yanked ? <span className="chip xs red">{t("已撤回", "yanked")}</span> : null}
                  {row.deprecated ? <span className="chip xs amber">{t("已弃用", "deprecated")}</span> : null}
                  {row.hasScripts ? <span className="chip xs blue">{t("含脚本", "scripts")}</span> : null}
                </button>
              ))}
              {detail.nextOffset !== undefined ? (
                <button
                  className="btn small outline"
                  disabled={busy}
                  onClick={() =>
                    readPackage(detail.package, undefined, detail.nextOffset)
                  }
                >
                  {t("更多版本", "More versions")}
                </button>
              ) : null}
            </div>
            {detail.selected ? (
              <div className="sks-detail-files" key={detail.selected.version.version}>
                <p className="sks-detail-prov">
                  <Icon name="shield" extra="xs" />
                  {detail.selected.publisher} · {detail.selected.provenance}
                </p>
                <code className="skillshare-integrity">
                  {detail.selected.version.integrity}
                </code>
                <div className="skillshare-file-list">
                  {detail.selected.files.map((file) => (
                    <div key={file.path}>
                      <code>
                        <Icon name={file.executable ? "terminal" : "file"} extra="xs" />
                        {file.path}
                      </code>
                      <span>
                        {file.size} B{file.executable ? " · executable" : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        </WorkspaceDialog>
      ) : null}
      {status?.actions.length ? (
        <div className="sks-history">
          <span className="sks-history-label">
            <Icon name="history" extra="xs" />
            {t("当前会话的操作记录", "Actions in this session")}
          </span>
          {status.actions.map((item) => (
            <span className="sks-history-item" key={item.id} data-tone={actionTone(item.state)}>
              <button
                className="sks-history-open"
                disabled={busy}
                onClick={() => setAction(item)}
              >
                <i aria-hidden="true" />
                {actionLabel(item.type)} · {stateLabel(item.state)}
              </button>
              <button
                className="icon-btn small"
                aria-label={t("丢弃操作记录", "Discard action record")}
                data-tip={t("丢弃操作记录", "Discard action record")}
                disabled={busy || item.state === "running"}
                onClick={() =>
                  void run(async () => {
                    if (!preview)
                      await invoke("skillshare.discard", {
                        sessionId: sessionId!,
                        id: item.id,
                      });
                    await load();
                  })
                }
              >
                <Icon name="x" extra="xs" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {action ? (
        <section className="skillshare-action sks-result" role="status" data-tone={actionTone(action.state)}>
          <span className="sks-tile" data-tone={actionTone(action.state)} aria-hidden="true">
            {action.state === "running" ? (
              <span className="spinner" />
            ) : (
              <Icon
                name={
                  action.state === "completed"
                    ? "check"
                    : action.state === "failed"
                      ? "alert-c"
                      : action.state === "uncertain"
                        ? "alert"
                        : "clock"
                }
                extra="sm"
              />
            )}
          </span>
          <div className="sks-result-main">
            <strong>
              {actionLabel(action.type)} · {stateLabel(action.state)}
            </strong>
            {action.message ? <p>{action.message}</p> : null}
          </div>
          <div className="sks-row-actions">
          {action.link ? (
            <button
              className="btn small outline"
              disabled={!globalThis.ompStudioChrome?.openUrl}
              onClick={() => {
                if (!preview)
                  void globalThis.ompStudioChrome?.openUrl({
                    url: action.link!,
                  });
              }}
            >
              <Icon name="external" extra="sm" />
              {t("在浏览器查看", "View in browser")}
            </button>
          ) : null}
          {action.secretId ? (
            <button
              className="btn small primary"
              disabled={
                busy || !globalThis.ompStudioChrome?.revealSkillshareToken
              }
              onClick={() =>
                void run(async (generation) => {
                  const view = secretView.current;
                  const value = await globalThis.ompStudioChrome!
                    .revealSkillshareToken!({
                    sessionId: sessionId!,
                    secretId: action.secretId!,
                  });
                  if (!value.ok || !value.token)
                    throw new Error(value.message ?? "Secret unavailable");
                  if (generation === epoch.current) {
                    if (view && view === secretView.current && !document.hidden)
                      setSecret({ token: value.token, name: value.name ?? "" });
                    else
                      setError(
                        t(
                          "令牌已读取，但页面已隐藏；请撤销未保存的令牌。",
                          "The token was read while this view was hidden; revoke it if it was not saved.",
                        ),
                      );
                    setAction((previous) => {
                      if (!previous) return previous;
                      const { secretId: _, ...rest } = previous;
                      return rest;
                    });
                  }
                })
              }
            >
              <Icon name="eye" extra="sm" />
              {t("一次性显示新令牌", "Reveal new token once")}
            </button>
          ) : null}
          </div>
        </section>
      ) : null}
      {secret ? (
        <section className="skillshare-secret sks-secret">
          <header className="sks-card-head">
            <span className="sks-tile" data-tone="amber" aria-hidden="true">
              <Icon name="key" extra="sm" />
            </span>
            <div>
              <h4>{secret.name}</h4>
              <p>
                {t(
                  "离开页面或隐藏窗口会清除此处的明文。请现在手动复制；无法再次获取时应撤销该令牌。",
                  "Leaving or hiding clears this plaintext. Copy it now; revoke the token if it was not received.",
                )}
              </p>
            </div>
          </header>
          <input
            className="input mono"
            readOnly
            aria-label={t("新建令牌明文", "New token secret")}
            value={secret.token}
          />
          <footer className="sks-card-foot">
            <span className="spacer" />
            <button className="btn small outline" onClick={() => setSecret(undefined)}>
              {t("清除明文", "Clear plaintext")}
            </button>
            <button
              className="btn small primary"
              onClick={() =>
                void navigator.clipboard
                  .writeText(secret.token)
                  .catch((cause) =>
                    setError(hostErrorMessage(cause, "Copy failed")),
                  )
              }
            >
              <Icon name="copy" extra="sm" />
              {t("复制令牌", "Copy token")}
            </button>
          </footer>
        </section>
      ) : null}
      {review ? (
        <section
          className="skillshare-review"
          data-remote={review.remoteWrite ? "" : undefined}
          aria-label={t("Skillshare 确认单", "Skillshare review")}
        >
          <header className="sks-card-head">
            <span className="sks-tile" data-tone={review.remoteWrite ? "amber" : "accent"} aria-hidden="true">
              <Icon name="shield" extra="sm" />
            </span>
            <div>
              <h4>
                {actionLabel(review.action.type)}
                <span className={`chip xs ${review.remoteWrite ? "amber" : "blue"}`}>
                  {review.remoteWrite
                    ? t("远程写入", "Remote write")
                    : t("本地变更", "Local change")}
                </span>
              </h4>
              <p>
                <code>{review.registry}</code> · {t("到期", "Expires")}{" "}
                {new Date(review.expiresAt).toLocaleTimeString()}
              </p>
            </div>
          </header>
          <SkillshareRequestSummary action={review.action} zh={zh} />
          {review.changes.length ? (
            <ul className="sks-changes">
              {review.changes.map((change, index) => (
                <li key={index}>
                  <code>{change.package}</code>
                  <span className="sks-ver">{change.from ?? "—"}</span>
                  <Icon name="arrow-r" extra="xs" />
                  <span className="sks-ver is-to">
                    {change.to ?? t("移除 / 维护", "Remove / maintain")}
                  </span>
                  {change.range ? <span className="sks-range">{change.range}</span> : null}
                  {change.integrity ? (
                    <code className="skillshare-integrity">{change.integrity}</code>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {review.sourceDigest ? (
            <code className="skillshare-integrity">
              SHA256 {review.sourceDigest}
            </code>
          ) : null}
          {review.files.length ? (
            <div className="skillshare-file-list">
              {review.files.map((file) => (
                <div key={file.path}>
                  <code>{file.path}</code>
                  <span>{file.size} B</span>
                </div>
              ))}
            </div>
          ) : null}
          {review.warnings.map((warning, index) => (
            <p className="sks-warning" key={index}>
              <Icon name="info" extra="xs" />
              {warning}
            </p>
          ))}
          {review.scripts.length ? (
            <div className="sks-gate">
              <pre>{review.scripts.join("\n")}</pre>
              <label className="sks-check">
                <input
                  type="checkbox"
                  checked={allowScripts}
                  onChange={(event) => setAllowScripts(event.target.checked)}
                />
                {t(
                  "已检查并接受这些包含脚本的文件",
                  "I reviewed and accept these script-bearing files",
                )}
              </label>
            </div>
          ) : null}
          {review.secrets.length ? (
            <div className="sks-gate" data-tone="red">
              <pre>
                {review.secrets
                  .map((row) => `${row.path}:${row.line} · ${row.kind}`)
                  .join("\n")}
              </pre>
              <label className="sks-check">
                <input
                  type="checkbox"
                  checked={allowSecrets}
                  onChange={(event) => setAllowSecrets(event.target.checked)}
                />
                {t(
                  "我已检查疑似敏感信息，并明确允许发布这些内容",
                  "I inspected the suspected secrets and explicitly allow publishing them",
                )}
              </label>
            </div>
          ) : null}
          <details className="sks-raw">
            <summary>{t("请求详情", "Request details")}</summary>
            <pre>{JSON.stringify(review.action, null, 2)}</pre>
          </details>
          <footer className="sks-card-foot">
            <span className="sks-foot-hint">
              {(!!review.scripts.length && !allowScripts) ||
              (!!review.secrets.length && !allowSecrets) ? (
                <>
                  <Icon name="lock" extra="xs" />
                  {t("先勾选上方的接受项", "Accept the items above first")}
                </>
              ) : null}
            </span>
            <button
              className="btn small outline"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (!preview)
                    await invoke("skillshare.discard", {
                      sessionId: sessionId!,
                      id: review.id,
                    });
                  setReview(undefined);
                })
              }
            >
              {t("取消确认单", "Discard review")}
            </button>
            <button
              ref={confirm}
              className="btn small primary"
              disabled={
                busy ||
                !enabled ||
                (!!review.scripts.length && !allowScripts) ||
                (!!review.secrets.length && !allowSecrets)
              }
              onClick={submit}
            >
              {t("确认执行此请求", "Confirm this request")}
            </button>
          </footer>
        </section>
      ) : null}
      {busy ? (
        <p role="status" className="sks-busy">
          <span className="spinner" aria-hidden="true" />
          {t("正在读取 / 准备…", "Reading / preparing…")}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="skillshare-error">
          <Icon name="alert-c" extra="sm" />
          {error}
        </p>
      ) : null}
    </section>
  );
}
