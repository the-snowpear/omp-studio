# 应用内更新后台下载与架构收口技术方案

- **状态**：技术架构设计完成，待评审与实施
- **日期**：2026-12-11
- **决策依据**：[`doc/background-update-download-plan.md`](./background-update-download-plan.md)
- **安全基线**：[`docs/updates.md`](../docs/updates.md)
- **本地化基线**：[`docs/localization.md`](../docs/localization.md)
- **适用范围**：OMP Studio 桌面客户端（`apps/desktop` Main / Preload + `apps/renderer`）

---

## 1. 设计目标、原则与总体架构

### 1.1 核心设计原则

1. **非阻塞受理 + 单一事实源事件流**：
   `CHROME_UPDATES_CHANNELS.prepare` 仅做同步前置校验与任务占位后即返回当前 `UnifiedUpdateSnapshot`；下载、验签、取消、失败、就绪的完整生命周期统一由 Main 侧 `UpdateCoordinator` 通过 `snapshotChanged` 推送驱动，消除 Renderer 侧长挂起 RPC 与局部 `operation` 状态覆盖。
2. **状态层结构化拆分，交互层统一收口**：
   Renderer 保留 `UnifiedUpdateSnapshot` 原始的双组件粒度（`app` / `runtime`），避免字节与阶段压平导致的进度跳变和错误归因失真；用户侧仍由统一入口触发准备与重启，以守住 `studioProtocol` 联合兼容性校验。
3. **零新增顶层 Preload 方法，复用既有桌面基础设施**：
   `apps/desktop/src/chrome-api.ts` 保持现有方法签名表不变（零破坏 `preload.test.ts` 导出键集合），仅在 `chrome-notify-shared.ts` 扩展通知类型与深链聚焦目标，打通 OS 通知、收件箱、Toast 与 `ActivityCenter`。
4. **单处边界校验，不新增输出校验器**：
   严格遵循 `AGENTS.md` 规范：IPC 入口仅校验调用参数形状，不在 Preload / Renderer 增加 `validate*Result` 或 `validate*Event`。
5. **真实链路与 Preview 演示链路同构**：
   通过统一的预览更新 Store 驱动弹窗、`NavRail`、`SidebarFooter`、`AppSidebar` 菜单、`ActivityCenter` 与前台 Toast，完整支持 `?preview=1&marks=off` 与 `zh ↔ en` 已挂载热切换。

### 1.2 端到端分层架构

```mermaid
flowchart TB
  subgraph Main["Electron Main (apps/desktop)"]
    UC["UpdateCoordinator\n(activeTask + suppressedAutoDownloadKey)"]
    UIpc["unified-updates-ipc.ts\nprepare -> startPrepare() 非阻塞受理"]
    NS["DesktopNotificationService\n新增 kind='update' 策略 + 点击唤窗"]
    TB["TaskbarController & Tray\n仅 downloading/verifying/applying 驱动进度条"]
    BT["main.ts syncBackgroundThrottling\n下载期免节流，就绪后恢复"]
    UC -->|"snapshotChanged"| UIpc
    UIpc -->|"CHROME_UPDATES_CHANNELS.event"| Preload
    NS -->|"CHROME_SHELL_ACTION_CHANNEL"| Preload
  end

  subgraph Preload["Sandboxed Preload (chrome-api.ts)"]
    Bridge["ompStudioChrome\nprepareUpdates / subscribeUpdates / cancelUpdate / applyUpdate\nnotify / syncAttention / onShellAction"]
  end

  subgraph RendererStore["Renderer Root Stores (apps/renderer)"]
    AUS["settings/appUpdate.ts\n单一事实源 + components.{app,runtime}\n+ 派生 phase/progress/targetKey"]
    UDS["settings/updateDialogState.ts\n全局唯一弹窗开关 (MDI 单实例)"]
    PUS["preview/updatePreview.ts\nPreview 交互式模拟 Store (real/preview 隔离)"]
    AHub["notifications/activityStore.ts\nActivityUpdateEntry + Inbox + Attention 同步"]
    Bridge -->|"snapshot push"| AUS
    AHub -->|"syncAttention"| Bridge
  end

  subgraph RendererBridge["Global Root Hosts (App.tsx 根层单实例)"]
    DSB["DesktopShellBridge.tsx\n1. 状态投影到 activityHub\n2. 非ready->ready 跃迁检测与去重\n3. 弹窗已开/前台Toast/后台OS通知分流"]
    UDH["AppUpdateDialogHost.tsx\n根层唯一 AppUpdateDialog 渲染宿主"]
    GTS["GlobalToastStack (ToastHost.tsx)\n带「查看更新」action 短时 Toast"]
    AUS --> DSB
    UDS --> DSB
    DSB --> AHub
    DSB --> GTS
    DSB -->|"desktopNotice('update')"| Bridge
    UDS --> UDH
    AUS --> UDH
    PUS --> UDH
  end

  subgraph RendererUI["Global UI Anchors"]
    NR["NavRail.tsx\n左下角 4 态图标 + 进度环"]
    SF["SidebarFooter.tsx\n侧栏收起态同步承接"]
    SB["AppSidebar.tsx (.omp-menu)\n菜单内更新条与状态同步"]
    AC["ActivityCenter.tsx\n可点击卡片 + 下载中取消 + 顶栏徽标"]
    DP["DiagnosticsPage.tsx\nRuntime 更新改走非阻塞受理"]
    AUS --> NR
    AUS --> SF
    AUS --> SB
    AHub --> AC
    PUS --> NR
    PUS --> SF
    PUS --> SB
    PUS --> AC
    NR -->|"openAppUpdateDialog()"| UDS
    SF -->|"openAppUpdateDialog()"| UDS
    AC -->|"navigate(app-update)"| UDS
    GTS -->|"查看更新"| UDS
  end
```

### 1.3 核心交互时序图

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户
  participant Dialog as AppUpdateDialogHost
  participant Store as appUpdate Store
  participant IPC as unified-updates-ipc
  participant Coord as UpdateCoordinator (Main)
  participant Bridge as DesktopShellBridge
  participant UI as NavRail / ActivityCenter / Toast / OS

  User->>Dialog: 点击「下载更新」
  Dialog->>Store: downloadAndInstallAppUpdate()
  Store->>IPC: prepareUpdates("all")
  IPC->>Coord: startPrepare("all")
  Note over Coord: 同步前置校验、占位 activeTask="prepare"、清空 suppressedAutoDownloadKey 并置 phase="downloading"
  Coord-->>IPC: 立即返回 UnifiedUpdateSnapshot (downloading)
  IPC-->>Store: Promise resolve(snapshot)
  Store-->>Dialog: 渲染实时进度条，按钮「稍后提醒」->「后台下载」

  User->>Dialog: 点击「后台下载」/ X / Esc / 遮罩
  Dialog-->>UI: 关闭弹窗（下载不中断）

  loop Main 后台下载与校验
    Coord-->>Store: snapshotChanged (receivedBytes / totalBytes / method)
    Store-->>Bridge: 投影到 activityHub (updateProgress + progressRatio)
    Bridge-->>UI: NavRail 进度环 + ActivityCenter 进度卡 + OS 任务栏进度
  end

  alt 用户在 ActivityCenter 点击「取消」
    User->>UI: 点击卡片右侧「取消」(stopPropagation)
    UI->>Store: cancelAppUpdate()
    Store->>Coord: cancel()
    Note over Coord: abort controller 并记录 suppressedAutoDownloadKey，本会话 4h 定时器跳过同版本组合自动重拉
    Coord-->>Store: snapshotChanged (phase="cancelled")
    Store-->>UI: 清空任务栏进度，NavRail 回到 available
  else 下载校验完成 (app & runtime 均 ready)
    Coord-->>Store: snapshotChanged (phase="ready")
    Store-->>Bridge: 检测到 live transition: !ready -> allActionableReady
    Bridge->>UI: activityHub.setUpdateProgress(phase="ready", ratio=undefined)
    Note over Bridge: 任务栏 progressRatio 归 undefined 自动清零
    alt 弹窗已打开
      Bridge-->>Dialog: 仅更新弹窗内就绪态，不重复弹窗外提醒
    else 应用在前台且弹窗未打开
      Bridge->>UI: 写入 Inbox (kind="update") + pushGlobalToast("查看更新")
    else 应用在后台且弹窗未打开
      Bridge->>UI: desktopNotice("update", target={focusKind:"app-update"})
      Note over UI: 遵循 DND 与焦点策略发送 OS 通知
    end
    User->>UI: 点击 Toast / Inbox / OS 通知 / ActivityCenter / NavRail
    UI->>Dialog: activityHub.navigate({ focusKind: "app-update" }) -> 打开弹窗
  end
```

---

## 2. 核心状态机、数据契约与并发边界

本节同时完整回答 [`doc/background-update-download-plan.md`](./background-update-download-plan.md) §6.2 的第 1、4 项核查问题。

### 2.1 Main 进程 `UpdateCoordinator` 重构设计

文件：`apps/desktop/src/update-coordinator.ts`

#### 2.1.1 显式任务状态槽与内部 `runCheck` 抽离

当前 `UpdateCoordinator` 仅用 `this.controller: AbortController | undefined` 与 `this.applying: boolean` 区分并发任务，无法区分当前运行的是 `check`、`prepare` 还是 `rollback`，且 `prepare()` 内直接调用 `this.check()`。若外层提前占位 `this.controller`，内部调用 `this.check()` 会因 `if (this.controller) return this.state` 静默跳过。

**改造方案**：

1. 引入内部任务类型字段：
   ```ts
   type CoordinatorTask = "check" | "prepare" | "rollback" | "apply" | null;
   private activeTask: CoordinatorTask = null;
   private activePrepareTarget: UpdateComponent | "all" | null = null;
   private activePreparePromise: Promise<void> | undefined;
   private suppressedAutoDownloadKey: string | undefined;
   private disposing = false;
   ```
2. 抽离内部 `private async runCheck(controller: AbortController): Promise<UnifiedUpdateSnapshot>`，不自行创建/释放 `this.controller`，由外层调用方管理生命周期：
   - 公开 `check()`：若 `this.activeTask !== null || this.journalInvalid` 返回 `this.state`；否则占位 `activeTask = "check"`、`controller = new AbortController()`，调用 `runCheck(controller)`，在 `finally` 归零。
   - 内部 `runPrepare(target, controller)`：若 `!this.found.app && !this.found.runtime`，直接复用同一 `controller` 调用 `await this.runCheck(controller)`，保证检查阶段也可响应 `cancel()` 且绝不出现双层占位死锁。

#### 2.1.2 `startPrepare(target)` 非阻塞受理契约 vs `prepare(target)` 兼容保留

为了兼容既有 20+ 条 Desktop 单测（`apps/desktop/test/update-v2.test.ts`）和内部 `startBackground()` 顺序等待逻辑，保留 `prepare(target)` 作为 await 入口，新增面向 IPC 的非阻塞受理入口 `startPrepare(target)`：

```ts
export class UpdateCoordinator {
  /**
   * 面向 IPC 的非阻塞启动入口：
   * 1. 执行同步前置校验（不合法条件立即抛错给 IPC 调用方）；
   * 2. 同步占位并立即发出初始快照（downloading 或 checking）；
   * 3. 后台异步执行下载与校验，不再阻塞 IPC Promise；
   * 4. 同步返回最新 UnifiedUpdateSnapshot。
   */
  startPrepare(target: UpdateComponent | "all" = "all"): UnifiedUpdateSnapshot;

  /**
   * 等待型入口（供 startBackground 与既有单元测试使用）：
   * 内部复用 startPrepare 的前置校验与 runPrepare，await activePreparePromise 直到结束。
   */
  async prepare(target: UpdateComponent | "all" = "all"): Promise<void>;
}
```

**前置同步校验 vs 后台异步错误处理矩阵**（解答 §6.2 问题 1）：

| 条件 | 判定阶段 | `startPrepare(target)` 行为 | 快照与 UI 表现 |
|---|---|---|---|
| `target` 非 `"app" \| "runtime" \| "all"` | IPC 层同步 | 立即 reject `Error("Invalid update target")` | 不修改快照 |
| `this.journalInvalid === true` | 同步前置 | 立即 throw `Error(this.snapshot.error)` | 保持 `errorStage: "recovery"` |
| `this.journal.rollbackRequested === true` | 同步前置 | 立即 throw 既有多语言错误（桌面回滚已准备） | 保持 `rollbackAppPending: true` |
| `this.activeTask === "apply"` 或 `"rollback"` 或 `"check"` | 同步前置 | 立即 throw `desktopText("已有正在进行的更新任务", "An update task is already in progress")` | 保持现有运行任务快照 |
| `this.activeTask === "prepare"`（重复点击或与定时自动下载撞车） | 同步前置 | **幂等处理**：若当前任务已覆盖请求的 `target`（`activePrepareTarget === "all" \|\| activePrepareTarget === target`），直接返回 `this.state`（不报错、不打断下载）；否则 throw `"已有正在进行的更新任务"` | 前端收到当前 `downloading` 快照，无缝衔接正在进行的后台下载，无误报错 |
| 合法启动（无活跃任务） | 同步受理 | 1. 清除 `suppressedAutoDownloadKey`<br>2. 置 `activeTask = "prepare"`、`activePrepareTarget = target`、`controller = new AbortController()`<br>3. 清空陈旧的 `snapshot.error` / `errorStage`<br>4. 若已有对应 `found[kind]` 且未在 `pending` 校验通过，立即将对应待下载组件置 `phase = "downloading"`、`message = undefined`、`errorStage = undefined`；若 `!found.app && !found.runtime`，置 `snapshot.checking = true`<br>5. 调用 `this.emit()`<br>6. 异步拉起 `this.activePreparePromise = this.runPrepare(target, controller)` 并挂 `.catch(() => {})`（避免 UnhandledRejection，异常已写入快照并记日志）<br>7. 返回 `this.state` | 前端在 IPC resolve 瞬间即收到 `downloading: true` 或 `checking: true` 的真实快照，零空白闪烁 |
| `reconcile` / `runCheck` 失败 / 网络中断 / 验签失败 / `preflightDesktop` 失败 / `runtimeCompatibilityBlocker` 阻塞 / Linux deb 缺少恢复基线 | 后台异步阶段 | 写入 `snapshot.error` + `errorStage` 或 `snapshot[kind].phase = "failed"` + `message` + `errorStage = "prepare"`，调用 `this.emit()` 并记 `HostLog` | Renderer 通过 `subscribeUpdates` 立即收到失败状态并展示在弹窗与 `ActivityCenter`（后台失败不弹 Toast / OS 通知） |
| 取消下载（`cancel()`） | 后台异步阶段 | `controller.abort()` 触发 `catch`，活跃下载组件设为 `phase = "cancelled"`（不写入 `snapshot.error`），`this.emit()` | 若已有另一组件落入 `journal.pending` 且为 `ready`，保持其 `ready` 不被回退 |

> **关键优化（避免 4 小时自动轮询引起伪 `downloading → ready` 抖动）**：
> 在 `runPrepare` 遍历 `kind` 时，若 `this.journal.pending[kind]?.manifest[kind]?.file.sha256 === release.file.sha256`，先校验该组件是否已满足（bundled runtime 复用或 `await isVerifiedFile(cachedUpdatePath(this.cache, release.file), release.file)` 为 `true`）：
> - 若已校验完整：直接确保 `this.snapshot[kind].phase = "ready"` 且 **跳过进入 `"downloading"`**（无需重新触发下载与进度脉冲）。
> - 若磁盘缓存被删除或校验失败：回退走正常 `"downloading"` 重新下载并校验。
> 这同时保证了双组件中 `app` 已就绪、`runtime` 取消或失败后重试 `prepare("all")` 时，`app` 保持 `"ready"` 不闪烁，直接继续准备 `runtime`。

#### 2.1.3 手动取消与 4 小时自动重拉抑制（决策 #8）

**抑制键定义**：
仅在 `UpdateCoordinator` 内存维护 `private suppressedAutoDownloadKey: string | undefined`，**不写入 `transaction-v2.json`**（重启应用自然清空）。

```ts
private computeAutoDownloadKey(): string | undefined {
  const parts: string[] = [];
  for (const kind of ["app", "runtime"] as const) {
    if (kind === "app" && !this.options.installDesktop) continue;
    const release = this.found[kind]?.manifest[kind];
    if (!release) continue;
    // 若该版本已经在 pending 中准备就绪，不纳入“待自动下载”键，避免干扰新组件判断
    const pendingSha = this.journal.pending[kind]?.manifest[kind]?.file.sha256;
    if (pendingSha === release.file.sha256 && this.snapshot[kind].phase === "ready") continue;
    parts.push(`${kind}:${release.channel}:${release.version}:${release.file.sha256.slice(0, 12)}`);
  }
  return parts.length > 0 ? parts.join("|") : undefined;
}
```

**状态流转规则**：
1. **写入抑制键**：仅当用户在非退出场景调用 `cancel()` 且当前 `this.activeTask === "prepare"`（且 `!this.disposing`）时：
   ```ts
   cancel(): void {
     if (!this.disposing && this.activeTask === "prepare") {
       this.suppressedAutoDownloadKey = this.computeAutoDownloadKey();
     }
     this.controller?.abort(new Error("Update cancelled"));
   }
   ```
   > 取消 `check` 或应用退出调用 `dispose()` 均不会误记抑制键。
2. **命中抑制键（`startBackground()` 内）**：
   ```ts
   await this.check();
   const latestPrefs = await this.options.prefs.read();
   if (!this.snapshot.error && latestPrefs.autoCheck && latestPrefs.autoDownload !== false) {
     const candidateKey = this.computeAutoDownloadKey();
     if (!candidateKey) return;
     if (this.suppressedAutoDownloadKey !== undefined) {
       if (candidateKey === this.suppressedAutoDownloadKey) {
         this.options.log?.write("info", "update.autoDownload.suppressed", `key=${candidateKey}`);
         return;
       }
       // 上游发布新版本、切换通道或工件变化 -> 自动解除抑制
       this.suppressedAutoDownloadKey = undefined;
     }
     await this.prepare("all");
   }
   ```
3. **解除抑制键**：
   - 用户手动调用 `startPrepare(...)` / `prepare(...)`（显式清除 `this.suppressedAutoDownloadKey = undefined`）；
   - 上游发布更高版本 / 变更工件 / 切换 Runtime 通道导致 `candidateKey !== suppressedAutoDownloadKey`；
   - 重启应用（内存态自动清空）。

> 注：需注意 `startBackground()` 内部调用 `this.prepare("all")` 与手动调用 `startPrepare("all")` 的区分：可以给内部 `runPrepare` 传参数或在 `startPrepare` 清除 `suppressedAutoDownloadKey`，而 `startBackground()` 仅在判定未被抑制后才调用 `prepare("all")`，逻辑完全自洽。

#### 2.1.4 退出应用行为（决策 #9）

- `dispose()` 设置 `this.disposing = true`，依次 `clearTimeout(this.initialTimer)`、`clearInterval(this.timer)`、`this.cancel()`。
- `apps/desktop/src/composition.ts` 的 `requestQuit()` 保持现状：仅检查 `host.isBusy()`、未保存编辑器文件与定时提示词，**绝不**因后台更新下载中弹出挽留确认框。
- `apps/desktop/src/main.ts` 在 `mainWindow.dispose()`（L1358）已有 `updateCoordinator?.dispose()`，同步在 `beforeShutdown`（L1434）补一层幂等 `updateCoordinator?.dispose()`，确保任意退出路径均干净中断网络句柄。
- 断点续传继续复用现有 `apps/desktop/src/artifact-download.ts` 与 `differential-artifact.ts`：
  - 全量下载保留 `.part` 文件，重启后通过 `Range: bytes=<offset>-` 续传；
  - 差分下载在 `abort` 时由 `differential-artifact.ts` `finally` 清理 `.diff` 临时文件，下次重试基于已有基线重新差分，零损坏风险。

#### 2.1.5 状态转换总览

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> checking: check() / startPrepare(未发现)
  checking --> available: 发现新版本 (found)
  checking --> idle: 无更新 / 仅跳过版本
  checking --> failed: 网络/签名错误 (errorStage=check)

  available --> downloading: startPrepare() / 自动下载(未抑制)
  downloading --> ready: 全部目标下载+验签+落盘 journal.pending
  downloading --> cancelled: cancel() [记录 suppressedAutoDownloadKey]
  downloading --> failed: 网络/校验/兼容性失败 (errorStage=prepare)
  downloading --> idle: dispose() [应用退出静默中断]

  cancelled --> downloading: 用户手动再次 startPrepare() [清除抑制]
  failed --> downloading: 用户手动重试 startPrepare()
  ready --> applying: apply() [用户显式确认重启]
  applying --> ready: deferred (任务忙/待确认/取消定时暂停) 或安装器未接管失败
  applying --> [*]: installDesktop()+quit() / restart()
```

---

### 2.2 IPC、Preload 与通知通道契约

#### 2.2.1 `apps/desktop/src/unified-updates-ipc.ts`

```ts
bind(C.prepare, (value) => {
  if (value !== "app" && value !== "runtime" && value !== "all") {
    throw new Error("Invalid update target");
  }
  return coordinator.startPrepare(value);
});
```

- **Preload 签名零破坏**：`apps/desktop/src/chrome-api.ts` 中的 `prepareUpdates(target)` 返回类型仍为 `Promise<UnifiedUpdateSnapshot>`（`ipcRenderer.invoke` 天然返回 Promise），`chromeApi` 键列表零增删，`apps/desktop/test/preload.test.ts` L497-566 导出键集合断言完全兼容。

#### 2.2.2 `apps/desktop/src/chrome-notify-shared.ts` 与 `notification-service.ts`

> **关键发现（避免 DND 绕过缺陷）**：
> 现有 `notification-service.ts` L106 与 L231 及 `desktopNotice.ts` L111 对 `kind === "system"` 硬编码了特权——**跳过免打扰（DND）并跳过焦点策略**（用于“再次退出提示”和测试通知）。决策 #5 明确要求更新就绪 OS 通知必须**遵守既有焦点策略与免打扰设置**，因此 **不得复用 `kind: "system"`**。

**具体扩展**：

1. **`chrome-notify-shared.ts`**：
   - `DesktopNotificationKind` 新增 `"update"`（加入 `NOTIFICATION_KINDS` 集合）：
     ```ts
     export type DesktopNotificationKind =
       | "taskDone"
       | "error"
       | "confirm"
       | "pty"
       | "longTask"
       | "backgroundTask"
       | "download"
       | "update"
       | "system";
     ```
   - `DesktopNotificationFocusKind` 新增 `"app-update"`（加入 `FOCUS_KINDS` 集合）：
     ```ts
     export type DesktopNotificationFocusKind =
       | "interaction"
       | "plan"
       | "pty"
       | "background-task"
       | "download"
       | "diagnostics"
       | "settings"
       | "app-update";
     ```
2. **`notification-service.ts` 行为自动对齐**：
   - `kind === "update"` **不在** `URGENT_KINDS`（`confirm | pty | error`）中：
     - 免打扰开启（`notifyDoNotDisturb === true`）→ 静默拦截，不弹 OS 通知；
     - 窗口不在前台（`!isAppFocused()`，同时考虑主窗与所有原生 Pin 浮窗）→ 发送 OS 通知，点击通知触发 `onActivateWindow()` + `onShellAction({ kind: "navigate", target: { focusKind: "app-update" } })`；
     - 窗口在前台且 `notifyPolicy === "smart" | "unfocused"` → 不弹 OS 通知（前台场景本来就由 `DesktopShellBridge` 走 Toast，不调用 `chrome.notify`）；
     - 不会触发任务栏强闪烁（`onAttentionCue` 仅用于 `URGENT_KINDS`），契合决策 #3「温和提醒」。
3. **`apps/renderer/src/settings/desktopNotice.ts`**：
   - `DesktopNoticeKind` 新增 `"update"`，`WIRE_KIND.update = "update"`；
   - `"update"` 不受任务/错误等业务开关 `PREF_BY_KIND` 屏蔽（类似 `"system"`），但 **受 `notifyDoNotDisturb` 约束**（与 `"system"` 区分）：
     ```ts
     const UNGATED_KINDS = new Set<DesktopNoticeKind>(["system", "update"]);
     // L86: if (!options.force && !UNGATED_KINDS.has(kind) && settings[PREF_BY_KIND[kind]] !== true) return;
     // L111: if (!options.force && settings.notifyDoNotDisturb && kind !== "system") return;
     ```
   - 导出语义化辅助函数 `notifyUpdateReady(input: { zh: boolean; title: string; body: string; targetKey: string }): void`：
     - `dedupeKey: "app-update:" + input.targetKey`
     - `activeSession: false`
     - `target: { focusKind: "app-update", itemKey: input.targetKey }`
     - 自动写入 `activityHub` 收件箱并按 DND / 焦点策略调用 `ompStudioChrome.notify(...)`。

---

### 2.3 Renderer 状态模型重构（`apps/renderer/src/settings/appUpdate.ts`）

#### 2.3.1 消除模块级静态翻译烘焙（i18n 热切换修复）

现有 `appUpdate.ts` L131 在收到快照时调用 `updateCopy("appUpdate.downloadDifferential")` 将中文或英文拼死写入 `updateInfo.releaseNotes`。当用户在已挂载弹窗上执行 `zh → en → zh` 切换时，`releaseNotes` 中的下载方式标签不会刷新。

**改造**：
- Store 中只存**结构化组件快照数据**（`components: { app: ComponentUpdateState; runtime: ComponentUpdateState }`），不再在 `receiveUnifiedUpdate` 里把 `method` 翻译成固定语言拼进 `releaseNotes`。
- 弹窗和活动中心在渲染时通过 `useI18n()` 动态格式化组件名称、阶段文案与下载方式标签（差分 / 全量 / 复用内置工件）。
- 对兼容保留的 `updateInfo.releaseNotes`：在 unified 路径下保持 `undefined`（或由 `AppUpdateDialog` 在无自定义 releaseNotes 且为双组件时渲染结构化组件明细面板，不再伪造一段 Markdown 文本充当更新日志）；在 legacy / preview 路径下继续支持真实 Markdown 更新日志。

#### 2.3.2 升级后的 `AppUpdateState` 接口

保留既有全部字段以保证 `DesktopUpdateRecovery.tsx` 与旧单测零破坏，同时新增结构化组件字段与清晰派生状态：

```ts
import type { ComponentUpdateState, UnifiedUpdateSnapshot } from "@omp-studio/runtime-installer";

export type AppUpdateBadgePhase = "idle" | "available" | "downloading" | "ready" | "applying" | "error";

export interface AppUpdateComponents {
  readonly app: ComponentUpdateState;
  readonly runtime: ComponentUpdateState;
}

export interface AppUpdateState {
  /** 是否已完成首次 unified 快照水合（用于冷启动已有 ready 事务识别） */
  readonly hydrated: boolean;
  /** 是否运行在 unified v2 引擎（false 表示 legacy updates.ts 回退模式） */
  readonly unified: boolean;
  readonly checking: boolean;
  readonly downloading: boolean;
  readonly applying: boolean;
  readonly checkError: string | null;
  readonly downloadError: string | null;
  readonly applyError: string | null;
  readonly applyNotice: string | null;
  readonly cancelError: string | null;
  /** 至少有一个已就绪且可应用的组件（兼容现有 apply 与测试契约） */
  readonly readyToApply: boolean;
  /** 所有需自动准备的目标组件均已就绪且无失败/取消（用于就绪提醒触发判定） */
  readonly allTargetsReady: boolean;
  /** 是否存在任意需要展示给用户的可用更新（含待下载/下载中/就绪/失败） */
  readonly hasAvailableUpdate: boolean;
  /** 是否同时存在 app 与 runtime 两个组件的更新目标 */
  readonly hasDualComponents: boolean;
  /** 供 NavRail / SidebarFooter / AppSidebar 消费的统一主阶段 */
  readonly primaryPhase: AppUpdateBadgePhase;
  /** 当前正在下载/校验的活跃组件（单组件或双组件串行时指向当前组件） */
  readonly activeComponent: "app" | "runtime" | null;
  /** 0..1 聚合进度（仅 downloading/verifying 期间有值；无跳变算法见 2.3.3） */
  readonly progressRatio: number | undefined;
  /** 版本组合稳定键，如 "app:0.9.0|runtime:18.12.6-studio.1"，用于提醒去重 */
  readonly targetKey: string | null;
  /** 原始双组件状态（非 unified 路径下为 null） */
  readonly components: AppUpdateComponents | null;
  /** 回滚相关字段（保持与 DesktopUpdateRecovery.tsx 100% 兼容） */
  readonly rollbackVersion?: string | undefined;
  readonly rollbackReady?: boolean;
  readonly requiresSystemAuthorization?: boolean;
  readonly receivedBytes?: number | undefined;
  readonly totalBytes?: number | undefined;
  readonly updateInfo: AppUpdateInfo | null; // 与现有结构完全兼容
}
```

#### 2.3.3 双组件无跳变进度聚合与阶段派生规则

双组件（`app` + `runtime`）由 `UpdateCoordinator` 顺序准备（先 `app`，后 `runtime`）。旧实现将两者的 `receivedBytes` 与 `totalBytes` 直接求和，但 `runtime` 若为 `"reuse"`（`totalBytes = 0`）或某组件尚无 `totalBytes` 时，会出现总分母突增或跳回 0%。

**改进后的聚合公式**（纯函数 `deriveUnifiedState(snapshot: UnifiedUpdateSnapshot)`）：

1. **识别可自动准备的目标组件集合 `actionable`**：
   - `part.version !== undefined && !part.manualInstallUrl && !part.blockedReason`
2. **单组件进度 `componentRatio(part)`**：
   - `part.phase === "ready" || part.phase === "applying"` → `1`
   - `part.phase === "downloading" || part.phase === "verifying"`:
     - 若 `part.method === "reuse"` → `1`（瞬时复用）
     - 否则若 `totalBytes > 0 && receivedBytes !== undefined` → `clamp(receivedBytes / totalBytes, 0, 0.99)`
     - 否则 → `undefined`（不确定进度条）
   - 其他阶段 → `0`
3. **整体 `progressRatio`（仅 `downloading === true` 时计算，其余态恒为 `undefined`）**：
   - 若 `actionable.length === 1`：直接取 `componentRatio(actionable[0])`；
   - 若 `actionable.length === 2`：
     - 若两者均有已知 `totalBytes > 0`（非 `reuse`）：按字节加权 `clamp((doneApp + doneRuntime) / (app.totalBytes + runtime.totalBytes), 0, 0.99)`，其中已完成组件按 `totalBytes` 计满；
     - 否则（存在 `reuse` 或某一方 `totalBytes` 未知）：按已完成数量 + 活跃组件进度均分，即 `(readyCount + activeRatio) / actionable.length`（若活跃组件为 `undefined`，返回 `readyCount > 0 ? readyCount / actionable.length : undefined`）。
   - 该公式单调递增，彻底消除切换第二个组件时进度条倒退回 `0%` 的跳变问题。
4. **`primaryPhase` 派生优先级**：
   - 若 `rollbackReady` 为 `true` 且无正常更新目标：`primaryPhase = "idle"`（桌面回滚归属设置页恢复卡片，不在 NavRail/ActivityCenter 伪装成“发现新版本”）；
   - 否则按优先级：`applying` > `downloading`（含 `verifying`） > `error`（`downloadError || applyError || checkError` 且有可用更新） > `ready`（`readyToApply`） > `available`（`hasAvailableUpdate`） > `idle`。
5. **`allTargetsReady` 判定（供就绪通知使用）**：
   - `!rollbackReady && !downloading && !applying && readyToApply`
   - 且 `actionable.length > 0 && actionable.every(p => p.phase === "ready")`
   - 且无任何组件处于 `phase === "failed" || phase === "cancelled"`。
   > 当双组件更新中 `app` 已就绪但 `runtime` 失败或被取消时，`readyToApply` 仍为 `true`（兼容既有 `appUpdate.test.ts` L138 契约），但 `allTargetsReady` 为 `false`、`primaryPhase` 为 `"error"` / `"available"`，绝不误发“新版本已就绪”提醒！

#### 2.3.4 `downloadAndInstallAppUpdate()` 与 `prepareRuntimeUpdate()` 非阻塞改造

- **`downloadAndInstallAppUpdate()`**：
  - Unified 路径：
    1. 不再写 `finally { updateState({ downloading: false }); }`（这是旧代码过早清零下载态的根源！）；
    2. 仅在发出 IPC 前清理旧错误，调用 `const snap = await chrome.prepareUpdates("all")`，收到受理快照后调用 `receiveUnifiedUpdate(snap)` 即返回 `true`（表示已受理）；
    3. 若 `prepareUpdates` 同步前置拒绝（`catch`），尝试拉取 `getUpdateSnapshot()` 同步最新状态，若快照未含对应 stage 错误，则写入 `downloadError: message` 且确保 `downloading: false`，返回 `false`；
    4. 后续全部进度、取消、失败、就绪仅由 `subscribeUpdates` 推送更新。
  - Legacy 路径（未打包开发环境无 `getUpdateSnapshot` 或旧单测）：保持原 `await downloadUpdateToReady("app")` + `finally { updateState({ downloading: false }) }` 逻辑不变，确保 `appUpdate.test.ts` L36-56 零回归。
- **新增 `prepareRuntimeUpdate()` 供 `DiagnosticsPage.tsx` 复用**（关键隐藏断口修复）：
  - 现状排查发现 [`apps/renderer/src/DiagnosticsPage.tsx`](../apps/renderer/src/DiagnosticsPage.tsx#L560-L570) 直接调用了 `await chrome.prepareUpdates("runtime")` 并紧接着 toast `updates.readyToApply`。
  - 当 `prepare` 改为非阻塞后，该处若不改造会立刻清掉 `busy` 并误报“已就绪”！
  - **改造**：`DiagnosticsPage.tsx` L560-570 在 unified 路径下改为调用 `appUpdate.ts` 导出的 `prepareRuntimeUpdate()`（内部调用 `chrome.prepareUpdates("runtime")` 并更新 `appUpdate` Store），受理成功后 toast 提示“已开始后台下载 Runtime 更新”（`updates.backgroundDownloadStarted`），并提供跳转/自动打开更新弹窗或由 `NavRail` / `ActivityCenter` 跟踪进度，不再假定 `prepareUpdates` 返回时已下载完成。

#### 2.3.5 桌面回滚兼容性核查（解答 §6.2 问题 4）

核查 [`apps/renderer/src/settings/DesktopUpdateRecovery.tsx`](../apps/renderer/src/settings/DesktopUpdateRecovery.tsx) 后确认：
- 该组件仅消费 `rollbackVersion`、`rollbackReady`、`downloading`、`checking`、`applying`、`requiresSystemAuthorization`、`applyNotice`、4 类 `*Error` 及 `apply()` / `prepareRollback()`；
- `prepareDesktopRollback()` 走的是独立的 `CHROME_UPDATES_CHANNELS.rollback`（`coordinator.rollbackDesktop()`），仍为设置页内显式恢复操作，保持现有等待语义；
- `UpdateCoordinator.rollbackDesktop()` 改为占位 `this.activeTask = "rollback"`，防止与后台 `prepare` 冲突；
- `DesktopShellBridge` 明确判断 `if (state.rollbackReady)` 跳过「发现新版本已就绪」通知与 `ActivityCenter` 新版本卡片投影，保证回滚流程与常规更新完全正交、零回归。

---

### 2.4 更新弹窗全局单实例与 MDI 协同（解答 §6.2 问题 3）

现状问题：`showAppUpdateDialog` 目前定义为 `AppShell.tsx` L216 的 `useOwnerState(scope, false)`（每 MDI 文档独立一份），导致：
1. 切换活跃文档标签时弹窗消失或错窗；
2. 挂载在 `App.tsx` 根层的 `DesktopShellBridge` 无法感知弹窗是否已打开；
3. 尚未挂载 `ShellNavigator` 或多文档切换瞬间点击 OS 通知容易丢失。

**收口架构**：

1. **新增轻量全局弹窗状态 Store**：`apps/renderer/src/settings/updateDialogState.ts`（~35 行，无 React 外部重依赖）：
   ```ts
   export function isAppUpdateDialogOpen(): boolean;
   export function openAppUpdateDialog(): void;
   export function closeAppUpdateDialog(): void;
   export function useAppUpdateDialogOpen(): boolean;
   export function __resetAppUpdateDialogForTests(): void;
   ```
2. **新增根层唯一宿主组件**：`apps/renderer/src/AppUpdateDialogHost.tsx`，挂载于 `apps/renderer/src/App.tsx` 根层（与 `<FileCloseDialog />`、`<DesktopShellBridge />`、`<GlobalToastStack />` 平级）：
   - 订阅 `useAppUpdateDialogOpen()`、`usePreviewMode()`、`useAppUpdate()`、`usePreviewUpdate()`（Preview Store）；
   - 当 `open === false` 或无可展示的 `effectiveUpdate` 时返回 `null`；
   - `onOpenComponents` 统一调用 `closeAppUpdateDialog(); activityHub.openSettings("maintenance", "office-preview");`；
   - 移除 `AppShell.tsx` 内的局部 `showAppUpdateDialog` 状态与 `<AppUpdateDialog />` 渲染，`NavRail.onOpenUpdate` 和 `AppSidebar.onOpenAppUpdateDialog` 统一改为 `openAppUpdateDialog()`。
3. **集中深链路由**：
   - 在 `activityHub.navigate(target)` 与 `activityHub.handleDesktopAction(action)` 中，对 `target.focusKind === "app-update"` 直接执行已注册的全局处理器（或在 `DesktopShellBridge` 注册，也可直接调用 `openAppUpdateDialog()`），**不依赖 `this.#navigator` 是否就绪、不依赖当前活跃 MDI 文档**：
     - 点击 OS 系统通知 → Main `onActivateWindow()` 唤起主窗 → 发送 `{ kind: "navigate", target: { focusKind: "app-update" } }` → 唯一打开根层 `<AppUpdateDialogHost />`；
     - 点击 `ActivityCenter` 卡片、Inbox 条目或前台 Toast「查看更新」按钮 → 同走 `activityHub.navigate({ focusKind: "app-update" })` → 唯一打开根层 `<AppUpdateDialogHost />`。
   - MDI 下无论打开多少个会话窗口/文档，全局永远最多只存在 **1 个** `AppUpdateDialog`、**1 个** `DesktopShellBridge`、**1 份**提醒去重状态，彻底消除多文档重复 Toast / 重复入箱 / 错窗打开。

---

## 3. 后台全局承接、通知闭环与任务栏解耦

本节完整回答 [`doc/background-update-download-plan.md`](./background-update-download-plan.md) §6.2 的第 2、3 项核查问题。

### 3.1 `activityStore.ts` 升级与任务栏严格门控

文件：`apps/renderer/src/notifications/activityStore.ts`

1. **升级更新活动数据结构**：
   ```ts
   export type ActivityUpdatePhase = "downloading" | "verifying" | "applying" | "ready" | "failed";

   export interface ActivityUpdateProgress {
     readonly phase: ActivityUpdatePhase;
     readonly label: string;
     readonly detail?: string;
     readonly ratio?: number;
     readonly cancellable?: boolean;
     readonly version?: string;
   }
   ```
   - `setUpdateProgress` 对比全部 6 个字段（`phase`、`label`、`detail`、`ratio`、`cancellable`、`version`）再决定是否 `#commit()`，避免无关重渲染与无效 IPC 同步。
2. **OS 任务栏进度条严格门控**（解答 §6.2 问题 2）：
   - 在 `toDesktopAttentionSnapshot()` 中：
     ```ts
     const activeTaskbarUpdate = snap.updateProgress !== null
       && (snap.updateProgress.phase === "downloading"
         || snap.updateProgress.phase === "verifying"
         || snap.updateProgress.phase === "applying");
     const progressRatio = activeTaskbarUpdate ? snap.updateProgress.ratio : undefined;
     ```
   - 结论：
     - `downloading` / `verifying` / `applying` 且存在有限 `ratio` → 驱动任务栏进度条；
     - `ready` / `failed` → 卡片继续保留在 `ActivityCenter` 中并计入 `liveTotal`，但 `progressRatio` 强制为 `undefined`，`TaskbarController.sync()` 自动调用 `setProgressBar(-1)` 立即清空任务栏进度条，不会卡住。
3. **后台窗口下载期间的节流保障（`apps/desktop/src/main.ts` L795）**：
   - 在 `syncBackgroundThrottling()` 的 `hasActiveAttention` 条件中追加 `|| latestAttention.progressRatio !== undefined`：
     - 当窗口最小化到托盘或处于后台且更新正在下载时，渲染进程不被挂起，能及时接收 `snapshotChanged` 并在进入 `ready` 的瞬间立刻派发 OS 就绪通知并清空任务栏进度条；
     - 一旦进入 `ready` / `cancelled` / `failed`，`progressRatio` 归 `undefined`，`setBackgroundThrottling(true)` 立即恢复，零闲置功耗负担。

### 3.2 `DesktopShellBridge.tsx` 投影与就绪提醒分流状态机

文件：`apps/renderer/src/notifications/DesktopShellBridge.tsx`

`DesktopShellBridge` 作为 `App.tsx` 根层单实例，在 `useEffect` 中承担两项独立职责（Preview 模式下跳过真实 `appUpdate` 投影，避免污染真实 `activityHub`）：

#### 职责 A：实时投影更新状态到 `activityHub`

| `appUpdate.state` 条件 | `activityHub.setUpdateProgress(...)` 投影 |
|---|---|
| `rollbackReady === true` | `null`（不投影为常规更新） |
| `applying === true` | `{ phase: "applying", label: 正在重启更新 / 等待系统授权, detail: 组件摘要, cancellable: false }` |
| `downloading === true` | `{ phase: activePhase("downloading" \| "verifying"), label: 正在下载更新 vX.Y.Z, detail: 双组件摘要(如 "桌面应用已就绪 · Runtime 下载中 45%"), ratio: progressRatio, cancellable: true }` |
| `primaryPhase === "error"` 且有 `downloadError` / `applyError` | `{ phase: "failed", label: 更新准备失败, detail: 错误简述, cancellable: false }` |
| `readyToApply === true`（且 `!rollbackReady`） | `{ phase: "ready", label: 新版本 vX.Y.Z 已就绪, detail: 点击查看并重启更新(或双组件版本清单), cancellable: false }` |
| 其他（`idle` / 仅 `available` / `cancelled`） | `null` |

> 所有文案均从 `useI18n()` 动态计算，依赖 `[..., resolvedLanguage]`，语言切换瞬间 `activityHub` 中的卡片标题与副文案立刻热更新。

#### 职责 B：就绪跃迁检测、版本去重与三路通道分流（决策 #3、#5）

内部维护 3 个轻 ref（不触发多余渲染）：
- `baselineHydratedRef = useRef(false)`：记录首次水合是否已完成；
- `prevAllReadyRef = useRef(false)`：记录上一帧 `allTargetsReady` 值；
- `notifiedTargetKeysRef = useRef<Set<string>>(new Set())`：本会话已提醒过的 `targetKey` 集合。

**触发判定逻辑**：
```ts
useEffect(() => {
  if (preview) return;
  const { hydrated, unified, allTargetsReady, rollbackReady, targetKey } = appUpdate.state;
  // 1. 冷启动基线水合：若冷启动时从 transaction-v2.json 读到的首个快照已经是 ready，
  //    记录基线并标记已处理，绝不弹 Toast 或 OS 系统通知（解答 §6.2 问题 3）。
  if (unified && !hydrated) return;
  if (!baselineHydratedRef.current) {
    baselineHydratedRef.current = true;
    prevAllReadyRef.current = allTargetsReady;
    if (allTargetsReady && targetKey) notifiedTargetKeysRef.current.add(targetKey);
    return;
  }

  const becameReady = !prevAllReadyRef.current && allTargetsReady;
  prevAllReadyRef.current = allTargetsReady;
  if (!becameReady || rollbackReady || !targetKey) return;
  if (notifiedTargetKeysRef.current.has(targetKey)) return;
  notifiedTargetKeysRef.current.add(targetKey);

  // 2. 分流路径 1：弹窗已打开 -> 跳过 Toast、OS 通知与重复入箱
  if (isAppUpdateDialogOpen()) return;

  const title = buildUpdateReadyTitle(appUpdate.state, t);
  const body = buildUpdateReadyBody(appUpdate.state, t);
  const target: DesktopNotificationTarget = { focusKind: "app-update", itemKey: targetKey };

  // 3. 分流路径 2：应用在前台（可见且获焦）-> 入收件箱 + 短时 Toast（带「查看更新」action）
  const isForeground = typeof document !== "undefined"
    && document.visibilityState === "visible"
    && document.hasFocus();

  if (isForeground) {
    activityHub.pushNotification({ kind: "update", title, body, target });
    pushGlobalToast({
      message: title,
      icon: "update",
      durationMs: 8000,
      action: {
        label: t("appUpdate.viewUpdate"),
        onClick: () => activityHub.navigate(target),
      },
    });
    return;
  }

  // 4. 分流路径 3：应用在后台 -> 经 desktopNotice("update") 入收件箱 + 按 DND/焦点策略发 OS 通知
  notifyUpdateReady({ zh, title, body, targetKey });
}, [preview, appUpdate.state.hydrated, appUpdate.state.unified, appUpdate.state.allTargetsReady, appUpdate.state.rollbackReady, appUpdate.state.targetKey, zh, t]);
```

> **后台失败静默保证（决策 #3）**：上述逻辑仅监听 `!prevAllReady && allTargetsReady`，任何 `failed` 或 `cancelled` 跃迁均不会调用 `pushGlobalToast`、`pushNotification` 或 `desktopNotice`。

### 3.3 `ActivityCenter.tsx` 触发器与可点击更新卡片设计

文件：`apps/renderer/src/notifications/ActivityCenter.tsx` & `activityCenter.css`

1. **修复顶栏触发按钮对纯更新态的感知缺口**：
   - 现状 `ActivityCenter.tsx` L362-379 在仅有 `snapshot.updateProgress` 且无活跃会话时，触发按钮没有任何徽标和提示。
   - 改造后：
     - 定义 `updateState = snapshot.updateProgress`；
     - `isUpdateActive = updateState?.phase === "downloading" || updateState?.phase === "verifying" || updateState?.phase === "applying"`；
     - `isUpdateError = updateState?.phase === "failed"`；
     - `isUpdateReady = updateState?.phase === "ready"`；
     - 徽标优先级：`waitingTotal`（amber） > `errorCount + (isUpdateError ? 1 : 0)`（red） > `runningTotal + (isUpdateActive ? 1 : 0)`（green） > `isUpdateReady || unreadCount > 0`（accent 精细提示点）；
     - `tipParts` 追加更新实时摘要（如 `更新下载中 45%` / `更新已就绪` / `更新准备失败`）。
2. **浮层内更新卡片重构（决策 #2、#7）**：
   - 将原静态 `<div className="ac-progress-row">` 升级为可点击卡片容器 `.ac-update-card`（支持 `data-phase="downloading | verifying | applying | ready | failed"`）：
     - 卡片主体 `<button type="button" className="ac-update-card-main">` 点击后：`setOpen(false)` + 触发 `activityHub.navigate({ focusKind: "app-update" })`（Preview 模式下直接调用 `openAppUpdateDialog()`）；
     - 仅当 `updateProgress.cancellable === true`（`downloading` / `verifying`）时，在卡片头部右侧渲染独立取消按钮 `<button type="button" className="ac-update-cancel">`：点击时调用 `event.stopPropagation()` + `preview ? cancelPreviewUpdate() : void cancelAppUpdate()`（不关闭浮层、不打开弹窗）；
     - `ready` 态展示绿色就绪图标 + 标题 + 副文案（如 `点击查看并重启更新` 或双组件版本摘要）+ 右侧轻量箭头，**绝不**内联重启按钮；
     - `failed` 态展示红色告警图标 + 标题 + 错误简述，点击直达弹窗查看详情并重试；
     - 进度条仅在 `downloading | verifying` 阶段展示，`ratio === undefined` 时呈现平滑不确定态（使用 `motion.css` 已有动效 token）。
3. **收件箱 `KIND_META` 扩展**：
   - 新增 `update: { icon: "update", tone: "done" }`；
   - 点击 Preview 模式下新写入的更新收件箱条目时，若 `item.target?.focusKind === "app-update"`，标记已读、关闭浮层并打开更新弹窗（不再直接 `return` 丢弃）。

---

## 4. 弹窗、NavRail、侧栏与视觉/动效/本地化设计

### 4.1 `AppUpdateDialog.tsx` 锁定边界分离与双组件明细

文件：`apps/renderer/src/AppUpdateDialog.tsx` & `apps/renderer/src/styles/app-update.css`

1. **移除局部 `operation` 对下载态的覆盖，拆分锁定边界（决策 #4）**：
   - 将 `const busy = downloading || applying` 拆为两个显式变量：
     - `const lockClose = applying;`（**仅 `applying` 锁定关闭**）
     - `const actionDisabled = downloading || applying || submitting;`（防止重复点击）
   - `submitting` 仅为点击「下载更新 / 重启更新」到异步函数返回前的瞬时防重入标记（非阻塞 `prepareUpdates` 数毫秒即结束，随即由 store 的 `isDownloading` 接管），彻底移除用局部状态硬撑整个下载过程的旧逻辑。
   - **关闭交互解锁**：
     - 遮罩点击：`onMouseDown={lockClose ? undefined : onClose}`；
     - 键盘 `Esc`：`if (event.key !== "Escape" || lockClose) return;`；
     - 右上角关闭按钮：`{!lockClose && <button ... className="icon-btn upd-close" onClick={onClose} />}`；
     - 底部次按钮：
       ```tsx
       <button type="button" className="btn outline" disabled={lockClose} onClick={onClose}>
         {downloading ? t("appUpdate.downloadInBackground") : t("appUpdate.remindLater")}
       </button>
       ```
     - 「跳过此版本」按钮：`disabled={downloading || applying}`（下载中需先取消再跳过）；
     - 「管理可选组件」按钮：`disabled={lockClose}`（下载中允许跳转设置页，下载继续在后台跑）。
   - **移除弹窗内 `previewTimersRef` 与局部 `simulatedProgress`/`previewReady`**：
     - 弹窗在 `preview` 模式下改为完全消费由 `AppUpdateDialogHost` 注入的 Props（来源为共享 `preview/updatePreview.ts` Store）；
     - 为保证独立组件单元测试（如 `AppUpdateDialog.test.tsx` 直接渲染 `<AppUpdateDialog preview update={...} />` 而不经过 Host）继续无缝工作，若 `preview === true` 且未传入外部 `onDownloadAndInstall` / `isDownloading`，组件内部可直接订阅 `usePreviewUpdate()` 作为默认源！这样既统一了真实运行时与 Preview 共享状态，又 100% 兼容独立渲染单测。

2. **双组件联合更新分项展示（决策 #6）**：
   - 新增可选 Prop `components?: AppUpdateComponents | null`。
   - **单组件场景**（仅 `app` 或仅 `runtime` 有 `version`）：维持现有简洁进度条与元信息布局，不增加冗余卡片；若组件已有 `method`（差分 / 全量 / 复用），在进度条下方或元信息区以轻量标签展示（动态走 `useI18n()`）。
   - **双组件场景**（`app.version` 与 `runtime.version` 同时存在）：
     - 在 `.upd-body` 中进度区上方/内部渲染紧凑的 `.upd-components` 列表（两行：桌面应用 / Runtime）：
       - 左侧：组件名称 + 版本跨度 `v0.1.5 → v0.1.6`（`mono`）；
       - 中间：下载方式 chip（差分 / 全量 / 复用内置，仅当 `method` 存在时显示）；
       - 右侧：阶段状态（待下载 / 下载中 45% / 校验中 / 已就绪 / 已取消 / 失败）；
       - 行下附注：若该组件独立报错（`phase === "failed" && message`）或存在 `blockedReason` / `manualInstallUrl`，直接归因到对应组件行下，不再混成一条模糊错误。
     - 顶部总进度条使用无跳变聚合 `progressRatio`，副文案显示当前活跃组件字节数（如 `Runtime · 12.4 MB / 28.0 MB`）。

### 4.2 `NavRail.tsx`、`SidebarFooter.tsx` 与 `AppSidebar.tsx` 多态承接

1. **统一结构化 Update Badge Prop**（供三处共享，定义在 `settings/appUpdate.ts` 并导出）：
   ```ts
   export interface UpdateBadgeInfo {
     readonly state: "available" | "downloading" | "ready" | "error";
     readonly version?: string | undefined;
     readonly progressPct?: number | undefined; // 0..100，仅 downloading 且确定进度时有值
     readonly detail?: string | undefined;
   }
   ```
   导出纯派生函数 `toUpdateBadge(state: AppUpdateState): UpdateBadgeInfo | null`（Preview 模式下由 `toPreviewUpdateBadge(previewState)` 生成同样结构）。

2. **`NavRail.tsx` & `App.css` 视觉收敛规范（决策 #2 + §6.1 视觉收敛）**：
   - `AppNavRail` 的 `update` prop 扩展为 `UpdateBadgeInfo | null`（向后兼容只传 `{ version }` 的旧测试调用，缺省 `state` 视为 `"available"`）。
   - **视觉克制原则**：
     - 移除 `App.css` L418 原先将整只图标染色的 `.app-rail-update { color: var(--accent); }` 强染色；图标本体回归与其他导航项一致的中性墨色 `var(--text-2)`（hover 为 `var(--text)`）；
     - 通过右上角精细状态点 `.app-rail-notice` 与轻量 SVG 进度环 `.app-rail-progress-ring`（直径 `28px` 贴合按钮内部、`stroke-width: 1.75`、无彩色发光阴影）表达 4 种状态：
       - `data-state="available"`：中性图标 + 右上角低饱和提示点（`var(--accent)`，无发光阴影）；
       - `data-state="downloading"`：中性图标 + 外围轻量 SVG 圆环进度条（底轨 `var(--border-strong)`，进度弧 `var(--accent)`；不确定态走 `motion.css` 现有旋转 token，降级/L1 静帧）；
       - `data-state="ready"`：中性图标 + 右上角就绪提示点（`var(--green)`，双主题高对比度清晰可辨，带 `2px solid var(--surface)` 描边防融色）；
       - `data-state="error"`：中性图标 + 右上角告警点（`var(--red)`，同样带 `2px solid var(--surface)` 描边）。
     - 动态 `data-tip` / `aria-label`：
       - `available`：`发现新版本 vX.Y.Z`
       - `downloading`：`正在后台下载更新 45%`（不确定进度时 `正在后台下载更新…`）
       - `ready`：`新版本 vX.Y.Z 已就绪，点击重启更新`
       - `error`：`更新准备失败，点击查看详情`
       - 预览且 `marks === true` 时后缀 `（演示）` / `(Demo)`；`marks === false` 时完全不显示演示字样。

3. **`SidebarFooter.tsx`（Rail 折叠态承接）**：
   - 将 `hasUpdate: boolean` + `version?: string` 升级为 `update: UpdateBadgeInfo | null`（或保留兼容并支持新 prop）；
   - 按 `update.state` 映射状态行文案、色点（`available` → accent/green、`downloading` → 进度百分比文案、`ready` → 已就绪文案、`error` → red 告警文案）及 `aria-label`。

4. **`AppSidebar.tsx`（`.omp-menu` 弹窗内更新条同步修复）**：
   - 修复 L1078 现有问题：
     1. 去掉错误的 `(!preview || marks)` 条件（在 `?preview=1&marks=off` 启动预览版下该横幅原本会被误隐藏，实际应始终展示，只是不贴演示标记）；
     2. 去掉 L1131 硬编码的 `v0.82.2` 演示字符串，改为消费统一的 `updateBadge`；
     3. 用规范 CSS 类（写入 `styles/sidebar.css`，遵循中性克制风格与 `tokens.css` token）替换原 L1080-1104 的内联 `style={{ ... rgba(59,130,246...) }}`，并根据 `updateBadge.state` 动态展示「发现新版本 / 后台下载中 XX% / 已就绪待重启 / 准备失败」。

### 4.3 动效合规检查清单（`scripts/check-renderer-motion.mjs`）

所有新增/修改 CSS 严格遵守以下红线：
- 仅使用 `styles/tokens.css` 的 `--dur-fast` / `--dur-base` / `--dur-slow` 与 `--ease` / `--ease-out` / `--ease-loop`；
- 禁止字面时长（如 `0.2s`、`200ms`）、禁止裸 `ease` / `cubic-bezier(...)`、禁止 `transition: all`；
- 禁止在 `styles/motion.css` 之外编写 `@media (prefers-reduced-motion: ...)`；
- 进度环不确定旋转或不确定进度条动画复用 `styles/motion.css` 中已有 `@keyframes`（或统一沉淀到 `motion.css` 并确保不重复、无孤立定义），并被 `motion.css` 末段 `data-perf-tier~="L1"` 自动静止；
- TS 中所有涉及退场/动画时长判断必须调用 `motionReduced()`（`ToastHost` 已满足）。

### 4.4 国际化工整表（`apps/renderer/src/i18n/locales/{zh,en}.ts`）

所有新增键同步写入 `zh.ts` 与 `en.ts`，所有组件通过 `useI18n()` 运行时取词，确保已挂载页面 `zh → en → zh` 零残留、不中断下载进度：

| 键名 | 中文（`zh.ts`） | 英文（`en.ts`） | 使用位置 |
|---|---|---|---|
| `appUpdate.downloadInBackground` | `后台下载` | `Download in background` | `AppUpdateDialog` 下载态次按钮 |
| `appUpdate.downloadingInBackground` | `正在后台下载更新` | `Downloading update in background` | `NavRail` / `SidebarFooter` / `ActivityCenter` |
| `appUpdate.readyToRestartShort` | `更新已就绪，待重启` | `Update ready to restart` | `NavRail` / `SidebarFooter` / `AppSidebar` |
| `appUpdate.readyNotificationTitle` | `新版本 {version} 已就绪` | `Version {version} is ready` | 前台 Toast / Inbox / OS 通知标题 |
| `appUpdate.readyNotificationTitleGeneric` | `新版本更新已就绪` | `Update is ready to install` | 无单一版本号（双组件）时的标题 |
| `appUpdate.readyNotificationBody` | `点击查看更新详情并选择合适时机重启安装。` | `Click to review details and restart when ready.` | Inbox / OS 通知正文 |
| `appUpdate.viewUpdate` | `查看更新` | `View update` | 前台 Toast action 按钮 |
| `appUpdate.prepareFailedShort` | `更新准备失败` | `Update preparation failed` | `NavRail` / `SidebarFooter` / `ActivityCenter` |
| `appUpdate.prepareFailedHint` | `点击查看错误详情并重试` | `Click to inspect error and retry` | `ActivityCenter` 失败卡片副文案 |
| `appUpdate.readyClickToReview` | `点击查看详情并重启更新` | `Click to review and restart` | `ActivityCenter` 就绪卡片副文案 |
| `appUpdate.componentApp` | `桌面应用` | `Desktop app` | 双组件明细行 & 活动中心摘要 |
| `appUpdate.componentRuntime` | `Runtime` | `Runtime` | 双组件明细行 & 活动中心摘要 |
| `appUpdate.phasePending` | `待下载` | `Pending` | 双组件明细行状态 |
| `appUpdate.phaseDownloading` | `下载中` | `Downloading` | 双组件明细行状态 |
| `appUpdate.phaseVerifying` | `校验中` | `Verifying` | 双组件明细行状态 |
| `appUpdate.phaseReady` | `已就绪` | `Ready` | 双组件明细行状态 |
| `appUpdate.phaseCancelled` | `已取消` | `Cancelled` | 双组件明细行状态 |
| `appUpdate.phaseFailed` | `失败` | `Failed` | 双组件明细行状态 |
| `updates.backgroundDownloadStarted` | `已开始后台下载 Runtime 更新，可在活动中心查看进度。` | `Started downloading the Runtime update in the background. Track progress in Activity Center.` | `DiagnosticsPage` 触发后提示 |

---

## 5. Preview 演示模式闭环设计（决策 #10）

### 5.1 统一 Preview 更新 Store：`apps/renderer/src/preview/updatePreview.ts`

彻底取代原先散落在 `AppUpdateDialog.tsx` 里的局部 `useState` 定时器与 `notificationPreview.ts` 中写死的 `updateProgress: null`。

**数据与隔离约束（严格遵守 `AGENTS.md` 预览模式规范）**：
- 完全驻留于 `apps/renderer/src/preview/`，不触碰 Host / `client-contract` / `appUpdate.ts` 真实快照 / 真实 `ompStudioChrome` IPC；
- Store 内部只存结构化状态（不含预翻译中英文字符串），由消费方按 `useI18n()` 动态翻译，天然支持 `zh ↔ en` 热切换；
- 消费方严格通过 `usePreviewMode()` 读取 `preview` 与 `marks`：`marks === false`（`启动预览版.cmd` / `?preview=1&marks=off`）时不显示任何「演示 / Demo」标签或演示专用 toast 尾注。

**Store 状态与动作接口**：

```ts
export interface PreviewUpdateState {
  readonly phase: "available" | "downloading" | "ready" | "applying" | "failed";
  /** 双组件演示状态：app (0.82.1 -> 0.82.2, differential) + runtime (18.12.5-studio.1 -> 18.12.6-studio.1, reuse) */
  readonly components: AppUpdateComponents;
  readonly progressPct: number; // 0..100
  readonly demoAppliedNotice: boolean;
  readonly inboxItems: readonly PreviewUpdateInboxRecord[]; // 结构化记录，按语言动态渲染
}

export function usePreviewUpdate(): PreviewUpdateState;
export function startPreviewUpdateDownload(options?: { readonly marks?: boolean; readonly zh?: boolean }): void;
export function cancelPreviewUpdateDownload(): void;
export function applyPreviewUpdate(options?: { readonly marks?: boolean }): void;
export function markPreviewUpdateInboxRead(id: string): void;
export function clearPreviewUpdateInbox(): void;
export function resetPreviewUpdate(): void; // 供单元测试与退出 Preview 时清理定时器
```

**端到端演示时间线（兼容既有单测 `1600ms` / `600ms` 节拍）**：
- 点击「下载更新」：`phase = "downloading"`，`app` 进入 `downloading`（`20%`），`runtime` 为 `idle`；
  - `+600ms`：`app` 推进至 `60%`；
  - `+1200ms`：`app` 标记 `ready`（`differential`），`runtime` 进入 `downloading` / `reuse`（总进度 `100%`）；
  - `+1600ms`：双组件均 `ready`，`phase = "ready"`；
    - 此时检查 `isAppUpdateDialogOpen()`：
      - **若弹窗已关闭（用户点击了「后台下载」）**：向 Preview Store 写入 1 条结构化 `update` 收件箱记录（供 `ActivityCenter` Inbox 合并展示，带 `target: { focusKind: "app-update" }`），并调用 `pushGlobalToast(...)` 弹出带「查看更新」动作的短时 Toast，点击直接调用 `openAppUpdateDialog()`！
      - **若弹窗仍打开**：直接切为就绪态，不重复弹 Toast。
- 任意下载瞬间点击「后台下载」关闭弹窗：定时器归属于 Store 而非弹窗组件，**不会因弹窗卸载被清除**；`NavRail` 进度环、`SidebarFooter`、`AppSidebar` 菜单横幅与 `ActivityCenter` 实时同步推进。
- 在弹窗或 `ActivityCenter` 卡片点击「取消」：清除定时器，回到 `available` 态（若 `app` 已就绪可重置为 `available` 以便反复演示）。
- 在就绪态点击「重启更新」：`phase = "applying"`（此时锁定关闭），`+600ms` 恢复为 `available` 并置 `demoAppliedNotice = true`（`marks === true` 时展示模拟重启成功提示），完全兼容 `AppUpdateDialog.test.tsx` L174-188。
- 退出预览模式时（`PreviewContext` 监听 `preview: true → false`）：自动调用 `resetPreviewUpdate()` 清理未结束定时器，避免后台泄露。

---

## 6. 文件变更清单、分阶段实施计划与测试矩阵

### 6.1 精确文件变更清单

| 层级 | 文件路径 | 变更类型 | 核心改动摘要 |
|---|---|---|---|
| **Desktop Main** | `apps/desktop/src/update-coordinator.ts` | 修改 | 引入 `activeTask` / `runCheck` / 非阻塞 `startPrepare()`；添加 `suppressedAutoDownloadKey` 与取消抑制逻辑；优化已验证 `pending` 跳过重复 `downloading` 闪烁；`dispose()` 设 `disposing` 标记 |
| **Desktop IPC** | `apps/desktop/src/unified-updates-ipc.ts` | 修改 | `CHROME_UPDATES_CHANNELS.prepare` 改调同步非阻塞 `coordinator.startPrepare(value)` |
| **Desktop Notify** | `apps/desktop/src/chrome-notify-shared.ts` | 修改 | `DesktopNotificationKind` 新增 `"update"`；`DesktopNotificationFocusKind` 新增 `"app-update"` |
| **Desktop Main** | `apps/desktop/src/main.ts` | 修改 | `syncBackgroundThrottling()` 加入 `latestAttention.progressRatio !== undefined`；`beforeShutdown` 兜底调用 `updateCoordinator?.dispose()` |
| **Renderer Store** | `apps/renderer/src/settings/appUpdate.ts` | 修改 | 保留结构化 `components`；新增派生字段（`hydrated`、`allTargetsReady`、`hasDualComponents`、`primaryPhase`、`progressRatio`、`targetKey`、`toUpdateBadge`）；非阻塞 `downloadAndInstallAppUpdate()` 与新增 `prepareRuntimeUpdate()`；移除静态 `updateCopy` 烘焙 |
| **Renderer Store** | `apps/renderer/src/settings/updateDialogState.ts` | **新增** | 全局单实例更新弹窗开关 Store（`isAppUpdateDialogOpen` / `openAppUpdateDialog` / `closeAppUpdateDialog` / `useAppUpdateDialogOpen`） |
| **Renderer Host** | `apps/renderer/src/AppUpdateDialogHost.tsx` | **新增** | 挂载于 `App.tsx` 根层的唯一更新弹窗宿主，统一衔接 Real / Preview Store 与 `onOpenComponents` |
| **Renderer Notify** | `apps/renderer/src/settings/desktopNotice.ts` | 修改 | `DesktopNoticeKind` 新增 `"update"`（遵守 DND，不走任务开关）；新增 `notifyUpdateReady()` |
| **Renderer Hub** | `apps/renderer/src/notifications/activityStore.ts` | 修改 | 扩展 `ActivityUpdateProgress`（含 `phase` / `detail` / `cancellable` / `version`）；`toDesktopAttentionSnapshot()` 严格门控 `progressRatio`；支持 `focusKind: "app-update"` 全局直达打开弹窗 |
| **Renderer Bridge** | `apps/renderer/src/notifications/DesktopShellBridge.tsx` | 修改 | 投影下载/校验/应用/就绪/失败态到 `activityHub`；实现冷启动基线水合、`rollbackReady` 排除、版本组合去重与三路就绪提醒分流 |
| **Renderer UI** | `apps/renderer/src/App.tsx` | 修改 | 根层挂载 `<AppUpdateDialogHost />` |
| **Renderer UI** | `apps/renderer/src/workbench/AppShell.tsx` | 修改 | 移除局部 `showAppUpdateDialog` 与 `<AppUpdateDialog />`；接入 `openAppUpdateDialog()` 与 `toUpdateBadge`（含 Preview Store） |
| **Renderer UI** | `apps/renderer/src/AppUpdateDialog.tsx` & `styles/app-update.css` | 修改 | 拆分 `downloading` 与 `applying` 锁定边界；解锁下载态关闭与「后台下载」按钮；移除局部 `operation` 覆盖；新增双组件分项进度与错误归因区 |
| **Renderer UI** | `apps/renderer/src/NavRail.tsx` & `App.css` | 修改 | 扩展 `update: UpdateBadgeInfo \| null`；图标回归中性墨色 + 精细状态点 / 轻量 SVG 进度环；动态 tooltip 与 `aria-label` |
| **Renderer UI** | `apps/renderer/src/SidebarFooter.tsx` | 修改 | 接收 `UpdateBadgeInfo \| null`，收起态同步显示下载中 / 就绪 / 失败状态 |
| **Renderer UI** | `apps/renderer/src/sidebar/AppSidebar.tsx` & `styles/sidebar.css` | 修改 | `.omp-menu` 更新横幅接入 `UpdateBadgeInfo`，去掉硬编码 `v0.82.2`、修复 `marks=off` 隐藏问题并移除内联样式 |
| **Renderer UI** | `apps/renderer/src/notifications/ActivityCenter.tsx` & `activityCenter.css` | 修改 | 顶栏触发按钮感知更新态；升级更新卡片为可点击卡片 + 下载中「取消」按钮（阻止冒泡）+ `KIND_META.update`；Preview 模式接入 `updatePreview` 进度与收件箱 |
| **Renderer UI** | `apps/renderer/src/DiagnosticsPage.tsx` | 修改 | L560-570 改调非阻塞 `prepareRuntimeUpdate()`，提示后台下载已启动 |
| **Renderer Preview** | `apps/renderer/src/preview/updatePreview.ts` & `preview/PreviewContext.tsx` | **新增/修改** | 跨组件共享的 Preview 更新模拟 Store；退出 Preview 时自动清理定时器 |
| **Renderer i18n** | `apps/renderer/src/i18n/locales/zh.ts` & `en.ts` | 修改 | 对称补充 §4.4 全部中英文键 |

### 6.2 分阶段实施顺序（依赖拓扑）

| 阶段 | 范围 | 完成标志与验证命令 |
|---|---|---|
| **Phase 1：Main 引擎与 IPC 契约** | `update-coordinator.ts`、`unified-updates-ipc.ts`、`chrome-notify-shared.ts`、`main.ts` + Desktop 单测 | 非阻塞 `startPrepare`、抑制键与 `update`/`app-update` 契约编译通过；运行 `apps/desktop/test/{update-v2,preload,taskbar-notifications}.test.ts` 全绿 |
| **Phase 2：Renderer 状态层、弹窗宿主与诊断页** | `appUpdate.ts`、`updateDialogState.ts`、`AppUpdateDialogHost.tsx`、`AppUpdateDialog.tsx`、`app-update.css`、`App.tsx`、`AppShell.tsx`、`DiagnosticsPage.tsx`、`zh.ts`/`en.ts` | 下载态可随时关闭退回后台、`applying` 锁定、双组件分项显示、回滚兼容、`appUpdate.test.ts` 与 `AppUpdateDialog.test.tsx` 全绿 |
| **Phase 3：全局承接、通知闭环与任务栏解耦** | `desktopNotice.ts`、`activityStore.ts`、`DesktopShellBridge.tsx`、`ActivityCenter.tsx`、`activityCenter.css`、`NavRail.tsx`、`SidebarFooter.tsx`、`AppSidebar.tsx`、`App.css`、`sidebar.css` | 任务栏进度严格门控、冷启动与版本去重、前后台分流、NavRail/SidebarFooter/ActivityCenter 联动与取消测试全绿 |
| **Phase 4：Preview 演示闭环** | `preview/updatePreview.ts`、`PreviewContext.tsx`、接通 `AppUpdateDialogHost` / `NavRail` / `SidebarFooter` / `AppSidebar` / `ActivityCenter` | `启动预览版.cmd`（`marks=off`）与开发预览（`marks=on`）均可端到端跑通后台下载 → 取消 → 重下 → 就绪 Toast/入箱 → 点回弹窗，并支持 `zh → en → zh` |
| **Phase 5：全量门禁与文档对齐** | `scripts/check.mjs` + `doc/feature-index.md`（若新增文件需同步索引） | `npm run check -- --fast` + 定向 desktop/renderer 单测 + `i18n.test.ts` 全绿 |

---

### 6.3 详细测试与验证矩阵

#### 6.3.1 自动化单测清单

1. **Desktop 单测**：
   - [`apps/desktop/test/update-v2.test.ts`](../apps/desktop/test/update-v2.test.ts)：
     - `startPrepare` 同步前置校验失败（`journalInvalid`、`rollbackRequested`、`apply` 进行中）立即抛错；
     - `startPrepare` 正常受理时立刻返回 `downloading`（或 `checking`）快照，随后通过 `snapshotChanged` 推进至 `ready` / `failed` / `cancelled`；
     - 同一 `target` 进行中重复调用 `startPrepare` 幂等返回当前快照而不中断下载；
     - `cancel()` 中止下载后记录内存抑制键，4 小时定时器 `check()` 发现同版本组合时跳过自动 `prepare()`；
     - 抑制生效后：用户手动调用 `startPrepare()` 立即解除抑制；上游发布新版本组合时自动解除抑制；
     - `dispose()` 取消进行中的下载且不抛出未捕获异常；
     - 双组件准备中 `app` 已 `ready` 后取消 `runtime`，`app` 保持 `ready`，再次 `startPrepare("all")` 不将 `app` 回退至 `downloading` 而直接准备 `runtime`。
   - [`apps/desktop/test/taskbar-notifications.test.ts`](../apps/desktop/test/taskbar-notifications.test.ts)：
     - `kind: "update"` 遵守 `notifyDoNotDisturb`（免打扰开启时拦截）与焦点策略（非聚焦或 `always` 时发送，聚焦且 `smart` 时静默）；
     - 点击 `kind: "update"` 通知后唤起窗口并派发 `{ kind: "navigate", target: { focusKind: "app-update", itemKey } }`；
     - `progressRatio` 为 `undefined` 时任务栏清除进度条（`setProgressBar(-1)`）。
   - [`apps/desktop/test/preload.test.ts`](../apps/desktop/test/preload.test.ts)：
     - 确认导出 API 键集合零变更；`parseChromeNotifyInput` 放行 `kind: "update"` 与 `target.focusKind: "app-update"`。

2. **Renderer 单测**：
   - [`apps/renderer/src/settings/appUpdate.test.ts`](../apps/renderer/src/settings/appUpdate.test.ts)：
     - 既有全部用例保持通过（含 `legacy` 路径、`prepareDesktopRollback`、`app failed + runtime ready` 契约）；
     - 新增：非阻塞 `prepareUpdates("all")` 返回 `downloading` 后 `state.downloading` 保持 `true`，直到 `subscribeUpdates` 推送 `ready` / `cancelled` / `failed`；
     - 新增：双组件 `app` + `runtime` 进度聚合单调递增（含 `runtime` 为 `reuse` 场景），组件错误独立归因；
     - 新增：部分就绪（`app ready` + `runtime failed/cancelled`）时 `allTargetsReady === false`、`primaryPhase !== "ready"`。
   - [`apps/renderer/src/AppUpdateDialog.test.tsx`](../apps/renderer/src/AppUpdateDialog.test.tsx)：
     - 更新 L118 既有断言：下载态按钮文案由 `"稍后提醒"` 更新为 `"后台下载"` 且为可点击状态；
     - 新增：`downloading` 态点击右上角 `X`、遮罩、按 `Esc`、点击「后台下载」均触发 `onClose`；
     - 新增：`applying` 态隐藏 `X`、遮罩/Esc 无效、底部按钮禁用；
     - 新增：双组件 `components` 传入时分别展示桌面应用与 Runtime 各自阶段、下载方式标签与独立错误，且 `zh → en → zh` 实时热切换（不再停留在旧语言）。
   - [`apps/renderer/src/NavRail.test.tsx`](../apps/renderer/src/NavRail.test.tsx)：
     - 覆盖 `available` / `downloading`（带进度百分比与进度环）/ `ready` / `error` 四态 `data-state`、tooltip、`aria-label` 与 `zh ↔ en` 热切换。
   - [`apps/renderer/src/notifications/ActivityCenter.test.tsx`](../apps/renderer/src/notifications/ActivityCenter.test.tsx)：
     - 覆盖 `downloading` 卡片点击回弹窗与右侧「取消」按钮阻止冒泡；
     - 覆盖 `ready` / `failed` 卡片保留在活动列表且 `toDesktopAttentionSnapshot().progressRatio === undefined`；
     - 覆盖 `DesktopShellBridge`：冷启动已 `ready` 不弹窗外提醒、`rollbackReady` 不触发新版本提醒、同版本组合只提醒一次、弹窗已开跳过提醒、前台走 Toast（含「查看更新」action）+ Inbox、后台走 `ompStudioChrome.notify({ kind: "update", target: { focusKind: "app-update" } })`。
   - 字典门禁：运行现有 `i18n.test.ts` 验证中英文键对称与占位符完整。

#### 6.3.2 门禁与验收命令

> 注：若本机存在 `.tools/build-cache/run.cjs`，按 `AGENTS.md` 优先经 `node .tools/build-cache/run.cjs <cmd>` 执行。

```bash
# 1. 架构、选择器、动效、全量类型检查
npm run check -- --fast

# 2. Renderer 核心测试和更新相关的定向测试
npm run check -- --only renderer
npm run check -- --only renderer --suite appUpdate.test --suite AppUpdateDialog.test --suite NavRail.test --suite ActivityCenter.test --suite i18n.test

# 3. Desktop 定向单测
npm run check -- --only desktop --suite update-v2.test --suite taskbar-notifications.test --suite preload.test
```

#### 6.3.3 验收边界声明

| 验收层级 | 可覆盖项 | 边界说明 |
|---|---|---|
| **自动化单测 + 门禁** | 非阻塞状态机、取消抑制键、双组件聚合、任务栏门控、MDI 单实例、三路提醒分流、动效/架构/i18n 门禁 | 属于受控 mock 进程/计时器验证 |
| **开发预览验收**（`启动预览.cmd` & `启动预览版.cmd`） | 浅色/暗色双主题视觉对比度、弹窗→后台下载→NavRail/SidebarFooter/AppSidebar/ActivityCenter 联动→取消/重下→就绪 Toast/收件箱→点回弹窗、`zh → en → zh` 实时热切换、`marks=off` 无演示痕迹 | 依赖 Preview Store 模拟，不执行真实网络下载与安装包替换 |
| **打包态真机验证**（`启动生产版.cmd` 或安装包） | 真实 `UpdateCoordinator` 4 小时定时轮询抑制、真实网络差分下载与退出中断断点续传、窗口最小化/后台态 OS 原生通知点击唤窗、Linux deb 授权与真实重启应用 | 须在交付报告中与自动化单测和 Preview 验收分开注明 |
