# 工作台视图生命周期与跨会话状态重置清单

冻结基线为 `4b8dd88`。以下列出 P1b 实施和独立审查使用的契约。阶段报告另行记录验证结果。

| 操作 | 视图生命周期 | 文档数据与资源 |
| --- | --- | --- |
| 主区 A → B | 同一 `view.id` 和同一编辑器 DOM | 将文档绑定替换为 B，保存 A 的草稿和阅读位置，结束 A 的订阅和异步写入权限 |
| `float(id)` / `native(id)` | 同一视图和编辑器移入目标容器 | 根据目标 Document 重新绑定事件，继续使用原文档 |
| `dock(id)` | 停靠的视图成为主视图，释放被替换主视图的壳 | 来自旧文档的独立工具仍归原文档 |
| `startDraftInView` | 同一视图切到新草稿文档 | 沿用原有工具布局、终端与文件缓冲转移逻辑 |
| 草稿获得 sessionId | 继续使用原文档和编辑器 | 保留编辑、图片、锁芯片及首发预设重试 |
| 关闭视图 | 释放正文与编辑器；仍有独立工具时保留该视图的挂载键和工具 DOM | 仅保留工具所需的文档 owner/client，最后一个工具关闭后统一释放 host、监听和计时器 |

视图挂载键由预览/真实模式和 view.id 组成。异步操作绑定 mode、target、workspace 及 document，语言可以在同一归属内变化。每个文档使用独立 client。显示数据与读取上下文复用沿用 P1a 的连接作用域。

Store 提供 `mountedViews()`，条目为 `{key, document, view?}`。视图关闭且仍有独立工具时，条目保留原 `view:<id>` 挂载键、移除 `view` 字段，直到最后一个工具关闭后回收；主视图换文档后旧工具使用独立 `tools:<documentId>` 所有者。DocumentHosts 在提交阶段通过 `bindView(viewId, documentId)` 绑定视图，通过 `retainView(viewId)` 取得带所有者校验的释放函数；旧 documentId 不能指到新文档的宿主。Dock 复用 `switchScope`，`bindWindows(manager, documentId, title, {scope, preview})` 将新 owner 与 scope 一次发布，预设差异在读取时计算。上述签名若需因真实调用约束调整，应同步记录。

## 实施与审查规则

A. render读取必须按owner选择初值/快照；owner变化在任何用户可见提交前不再显示旧瞬态。局部owner state hook/小reducer可以实现，但不把全部组件重key。
B. 每次owner更换生成generation/AbortController；异步启动捕获 {owner, generation, client, originalTarget}，每个await之后及catch/finally写UI之前核验。发送前发现已换owner必须停止后续命令；已经送出的操作仍属于旧client，不能回写新壳。
C. ref区分：DOM宿主保留；只存旧data/Range/interaction/Promise的ref清空或换成新owner对象；latest callback ref更新不等于异步安全（旧回调调用latest ref会指向新会话）。旧操作必须捕获旧target而不是await后读取新的ref。
D. useTargetMemory现update闭包绑定旧memory却读全局current.current；必须隔离每个memory/key的current槽，过期setter可以更新原身份数据但不可setSlot污染当前视图，更不能拿新值计算旧memory。
E. Composer handoff顺序：旧owner getSnapshot→旧draftBook.set→park队列编辑→失效附件/secret/prediction/语音/Range→切执行与事件context→用新owner draftBook精确setSnapshot→恢复focus按新owner意图。空草稿也必须执行恢复清空。语言变化只relabel，不走handoff。
F. runtime snapshot/interaction短暂旧值不可留给新doc：TargetApp在client变化render即派生新loading/cached project初态；订阅旧client canceled；同docadopt不清空。


## App.tsx

- LegacyWorkbench.store：旧非MDI兼容路径独立，不改；只在真正窗口关闭dispose。
- tRef/zhRef：随语言更新，保留，不计会话重置。
- connectionRevision/previousConnectionStatus：client/target变化重设，不能把上一SSH同步代次套到新target。
- committedModelScope/projectsSettled：owner/client变化立即null/false，随后来自新scope load；不能沿用旧readiness。
- state/reduce：新owner初态loading=true，model仅新target/workspace项目缓存；bootstrap、clientState、error、hostError、events全部新owner。ready/state/event/model只能当前client代次dispatch。
- targetRoute/selectedHistoryId：useTargetMemory重绑document memory；selectedHistoryId由新document.ref或其原有memory恢复，不保留旧doc值。
- routeRef/hostRouteRef/reportedRouteRef：重绑当前route；hostRouteRef清空，防旧embed回执抑制新route通知。
- sessionRestoreTried：document变化按新document重置/标记显式选择已恢复；应用首次启动恢复不可在每个新doc重跑。
- modelLoader(useMemo client)：旧load/page的cancelled保留；新client清缓存归属，onWorkspacesChange/changeHistory/onSelectThread回调捕获owner防旧操作修改新reducer。
- client.subscribe/onState/bootstrap、remote resync、modelLoader.load/page、embed onSetRoute：client/owner解绑并取消；旧bootstrap错误不能解除新项目loading。
- RemoteScopeNotice/OnboardingHost应用态可保留；ShellReadinessContext必须新owner真值。


## AppShell.tsx

S1 保留的UI/应用资源：composerRef、paletteRef、railAvatarRef、footerAvatarRef、footerBoxRef为常驻DOM ref；localAppVersion/profile/appUpdate/appSettings/prevEmbedThemeRef为应用偏好或版本；zhRef为动态语言；localRailCollapsed以及共享sidebar布局由全局或dock设置持有，可保留。
S2 需清空会话/项目瞬态：evaluationIntent；showAppUpdateDialog、skillsOpen、paletteOpen、paletteQuery、openMenu、ompMenuOpen、ompMenuAnchorRef、dialog、composerFocusPending、composerInsertion；paletteGate复位；paletteInventory按target/workspace/locale清空重读；skillsEnabledCount按当前skills计算。菜单关闭不能触发旧anchor.focus到新editor。
S3 项目/导航：explorerOpen、projectListExpanded允许壳偏好保留但selectedProject必须由新document.workspaceId推导；projectList(useMemo)、expandedProjects/projectThreadLimits/sharedSidebarMemory按target + preview重绑，不全清用户展开记录。trail/trailAt/lastPageRoute/lastWorkbenchMode按新doc恢复或从其route重新初始化；capNonce/settingsNonce/mcNonce/createProjectNonce重置为0（旧命令意图不能重播）。
S4 document memory：draftPreset、selectedProvisionalSessionId、dockSelection、composerDraftBook跟新doc execution memory重绑；dockSelectionRef同步新值，initialDockSelection重置以当前doc为准；freshView不能作为ChipComposer卸载键；previewRef更新。composerDraftBook.set旧draft必须在memory切换前，onComposerDraftChange不能用新doc ID清掉旧doc条目。
S5 草稿技能：draftSkills、usedSkills清空/从恢复doc计算；usedSkillsIdentityRef换owner；精确草稿存储不产生逐字shell重渲。
S6 预览：hiddenPreviewThreads/localPreviewDeletes是preview目录操作记录应按preview workspace存储，不能带入real；previewProjectId/previewThreadId每次新doc从ref同步；previewDeckWait按fixture重置；btwDemoRound按preview doc重置，zh变化不重置用户操作。
S7 删除归档：sidebarDelete、sidebarDeleting、sidebarDeleteBusy、sidebarDeleteError、archivePending、archiveBusy、archiveBusyRef、archiveError清空；pendingFinalHidesRef清除旧owner等待；archiveRevision/telemetryRefreshToken重置（或按新scope读）；historyWorkspaceRef、historyCatalog仅取新workspace；unarchiveBusyThreadIdsRef按target归属不能跨目标复用。已发送删除仍用捕获旧target完成目录更新，不新弹错误/隐藏当前新会话。
S8 会话操作：sessionActionError、creatingSession、sessionCreateWaitRef、shellNotice、compactPending清空；compactTokenRef递增失效旧finally，compactCancelledTokensRef清旧token；workspaceActionQueue新owner新实例，旧队列尚未发的工作须代次检查；navigationGate.next()失效旧resume流程。ownProvisionalStore是standalone fallback，新scope清/重建；真实共享provisionalStore保持原target归属。
S9 BTW/审批：deletionView、btwTargetRef、btwOnBranchedRef、previousBtw按owner重绑/清空；useBtwSession必须client+session+preview+doc归属重置，清pendingRef与旧branch/injection token；prepareBtwTarget await前后检查完整owner（只比较sessionId不足）；pendingInteraction由新TargetApp快照决定；useFormInteractionLifecycle释放旧lease；SecondaryInteractionDeck/重命名等易残留子树按owner/interactionId隔离。
S10 telemetry与标题：streamingSinceRef、residentStartedAtRef、residentLongNotifiedRef、previousResidentsRef、previousResidentPhasesRef按target/authority重置；recoveryHistoryRefresh/titleRefresh/historyModelRef/refreshSessionTitlesRef更新当前绑定；sessionTitleRefreshTimers取消全部旧定时器；订阅回调先capturedOwner校验。共享后台residents数据仍由连接缓存持有。
S11 项目操作：shellAction、removeProjectFor/removeProjectBusy/removeProjectError、moveProjectFor/moveProjectBusy/moveProjectError清空。useSessionRename的renameOpen/renameBusy/renameValue/renameError及未决submit按owner重置；useWorkspaceFileActions里的pending/error同样按workspace+target重绑。runMenuCommand总指当前提交的handler，旧menu已关闭。
S12 其他已重绑hook：useProjectHistories(client,target shared)、usePersistedSessionAgents、useModelConnection、useLiveBrowserReopen、hubFileIndex/followWorkspaceFileIndex、useWorkbenchLayout、useDeferredKey、identityFlight。前四类验证取消旧请求；DOM测量/布局hook保留但依赖surface/当前layout。useShellProps最新回调仍要保证旧异步流程不再进入新handler。
S13 所有异步写UI清单（各函数均需owner/generation检查，原操作可以完成但不得新doc写入）：setApprovalMode/forgetApprovals/setRuntimeSetting；project目录loadMore/refreshHistoryModels/refreshHistoryAfterTitle/refreshPinnedHistory；openWorkspaceWithNavigation/selectProject/pickProject/ensureWorkspaceActive；archiveThread/confirmArchive/unarchiveThread/withDeletionClient/refreshAfterDeletion/delete与confirmSidebarDelete；rename/fork/startHandoff/compactThread/exportThread/runThreadRowAction；runSessionCreate(adoptCreated/catch/finally)/ensureNewSession/retryDraftPreset/startNewChat/startNewChatInProject/openManagedWorktree；runSlashFromShell/onTyped/onBtw；openHistoryEntry/resolveProvisionalHistoryEntry/selectProvisional/selectBranchedSession；runProjectShellAction/confirmMoveProject/confirmRemoveProject/fileViewerActions.openProjectPath；onImportedOpen/onNativeResume；appUpdate.skip返回仅更新应用dialog，不误改session。
S14 timer/event：openPalette setTimeout focus、title refresh timers、resident notification timers、keydown、omp:dock-reveal-workbench、session/connection订阅，owner更换取消或依赖重绑；全局语言/设置订阅保留，不重复注册。


## WorkbenchCanvas.tsx

C0 OperatorCommandForm内selected/args/invalidJson：子组件key owner，切会话清除未提交JSON；不能让旧命令在新manifest执行。
C1 保留DOM引用：composerInputRef(=props composerRef)、composerBarRef、convoScrollerRef、computerApprovalRef、readingColumnRef、bottomRevealRef、scheduleRef（实际组件归属变更时清handle）；zhRef始终最新；layout/resizer/width hook继续复用并在surface变化重绑事件。
C2 草稿：draft(useTargetMemory composer-current-draft)、composerDraftRef、draftLive/publishDraft/commitDraft、applyingDraft、composerViewRef、lastComposerOwnerRef按handoff顺序重绑；queuedMessages(useTargetMemory composer-queue)、queuedMessagesRef从原doc memory存取；queueEdit/queueEditRef在离开时park回原owner队列，不能把原编辑草稿塞新owner；pendingComposerFillRef取消旧填充；queueViewRef附完整owner而非只sessionId/preview。
C3 发送/错误：terminalBindingError、submittedPrompt、busy、sending、optimisticPrompt/optimisticPromptRef、composerError、statusToast、toastedStatusIds、lastStatusToast、composerSubmitted清空；composerExpanded默认按新draft+运行态求值；modeCapsulesPresent从新DOM重算；promptUnsub释放；promptDispatchGate换owner或abort旧gate。旧receipt不得trackPending/settle到convoRef.current的新engine。
C4 用户界面瞬态：contextProjectMenuOpen/contextProjectQuery、createProjectOpen/createProjectName/createProjectBusy/createProjectError、previewCreatedProject；magicKeyword、modelMenuNonce、modeMenuNonce、modeOpenToggles、scheduleOpen、changesFocus、commitIntent；spill/localRequest、agentBtwIntent、computerFrameIntent全部clear/rederive；previewApprovalMode/previewSpeeds按preview doc隔离；真实runtime不取preview值。
C5 plan/dialog/promise：planSaveBusy/planSaveBusyRef清false；remotePlanSave.resolve(null)后undefined；remotePlanPath默认PLAN.md；planDialogOpen/rememberedPlan/selectedPlanDoc/planDialogOriginRef/planReviewRef/planViewRef清除或按当前review重绑。useNativePlanReview、PlanWorkspace、PlanCard/PlanExecutionPicker按owner+reviewId隔离；await pickPlanSaveTarget后必须复核owner再发送saveAndQuit。worktreeWait需resolve或abort以解除旧待决链，同时旧dispatch signal失效，worktreeGated复位。
C6 Ask/approval：partialAsk、lastAskDeckRef、askDeckLeaving清空；旧ASK_GENIE_HOLD timer取消；pendingInteraction只来自当前快照；InteractionDeck/QueuedDeck/FormCard/AskCard以owner+interactionId+leaseGeneration确保不能继承旧答卷/图片/approval choice；readForm闭包捕获旧client并在返回后确认owner。
C7 预览状态：previewSkip、previewDeckKind、previewQueue、previewQueueRef、previewQueueSeqRef按demo文档保存/恢复或重播fixture；语言变化只翻译fixture未编辑部分，不能每次zh切换覆盖用户编辑队列。
C8 身份/运行状态ref：usedSkillScanRef、draftSkillKeyRef、convoRef、selectedTargetRef、compactReloadHold、wasCompactPending、reloadConversation、abortGeneration、btwAnchors按owner重置/重绑；runStreaming/useAwaitingTurn/useActivityRetry/useRunWindow检查其内状态按runWindowKey/client变更；convo useConversation重建engine且释放旧订阅，不重挂ConversationPane以保持painted.current旧正文淡出。
C9 滚动：surfaceWelcome必须保持与ConversationPane实际在屏held旧正文一致，不能owner变化时立即改新欢迎布尔；jumpPill/jumpPillRef清除旧jump函数，等新Pane发布；reading memory切换之前保存旧anchor、after switch恢复新anchor，不保留DOM。
C10 Git hook：useWorkbenchBranches 返回contextBranchMenuOpen/branchListState/branchSwitchName/branchNotice/pendingBranchAction/createBranchOpen/createBranchName/createBranchBusy/createBranchError/switchBlock/switchCommitMessage/switchCommitBusy/switchCommitError均按workspace+target清空；同项目不同会话也应关闭确认与菜单，目录只保留共享cache。useGitRepository按新workspace绑定。
C11 其它hook：useUserMessageTreeConfirm、useWorkspaceInputPreferences、useInputConfirmation(viewIdentity)、useComposerDraft、useComposerCollisionCollapse、useWorkbenchResizers、useRunStreaming/useAwaitingTurn/useActivityRetry需检查闭包与pending promise在owner切换取消；仅动态props不足以清旧dialog。
C12 异步函数完整关注集：readForm/revealComputerAction/createProject/run/respond/respondPlanReview/pickPlanSaveTarget/savePlanAndQuit/runModelPreference/invokeTreeCommand/retryLastTurn/continueTurn/branchUserMessage/prepareComposerSession/dispatchPrompt/sendPrompt/steerPastApproval/sendFollowUp/sendQueuedNow/fetchMentions/predictDraft/runSlashCommand/stopTurn/escapeComposer/clearComposer；prepareSecrets prop、新建Btw/menu点击async与focus rAF；compactReloadHold finally、terminalStore.rebindConversation catch、prompt receipt subscribe、queue flush effect、worktree gate await都必须epoch保护。


## ChipComposer.tsx

E1 身份输入：建议新增ownerKey string prop，包含mode+target+workspace+document；语言、session.create adopt不能改变ownerKey。秘密通道另以channel(client,sessionId)+generation隔离。
E2 需失效/清理：secretScopeRef.version递增且换channel，secretNaming/secretPasteFailed清；githubPreview/sessionPreview/pastePreview/image preview/annotatingId关闭；savedCaret=null（旧Range会保留旧节点）；plainPasteRef=false；fileRef.value清空；demoPasteCounterRef按owner恢复或重置。
E3 附件：attachmentEpoch++；activeLoadsRef逐个abort并删除loading chip；pendingAttachments旧Promise不串到新附件队列；largePaste/largePasteRef.resolve(cancel)，清paste dialog；旧file读取/图像转换/annotation promise迟到不回填新imagesRef；imagesRef必须从新snapshot重建且保留chip.id/atom identity/[图N] serialization。
E4 语音与输入法：composingRef=false，dictationEditorRef.invalidate，dictationKeyboardRef取消held key/绑定事务；dictationBindingRef=null/rebind新owner，dictationBindingActive、dictationSpanActive、committingDictationRef复位；emitRef更新，keyboardBlockedRef按新菜单/disabled算。不能dispose整个editor DOM，只dispose/recreate表面相关键盘监听（native surface移动需Document/Window dependencies，现[]绑定存在风险）。
E5 缓存和预测：chipSignatureRef/imageChipKeyRef新doc重算；truncationFrame取消；documentVersion递增使旧预测失效，predictionVersion++、predictionBusy=false、legacyPrediction=null；useWordPrediction(scope/client/owner)使旧result不写新ghost；不能只取版本号因为不同owner可出现相同version。
E6 菜单/显示：empty/thumbs由恢复snapshot emit派生；mention/candidates/activeIndex清；slashSource/detachedCommand/commandDismissed/commandIndex/hadLeadingSlash重置再解析新doc。旧mention await需要owner+query generation，旧annotation确认还需image identity一致。
E7 DOM引用保留：editorRef/rootRef/fileRef；dropActions更新、dropTargetRef按document/session/fileScope重新registerComposerDrop（释放旧caret+监听），owner切换立刻清data-capsule-over；savedCaret必须清。
E8 现clear()/setSnapshot()已有attachmentEpoch、abortActiveLoads、largePaste cancel、部分预览关闭及DictationEditor.invalidate，需统一补遗漏：secretNaming/failed、githubPreview、savedCaret、composing、plainPaste、predictionBusy、mention/candidates/slash/menu、pendingAttachments。同一reset helper供owner切换与clear/setSnapshot，不为普通emit做全清。
E9 zh→en→zh保留DOM、snapshot、chip.id/secret atom/key、imagesRef，现relabel effect可复用；不得通过ownerKey或key引发重置。PreviewSurface双树归属保持，真实草稿不能被demo fixture替换。


## 跨组件 Hook

useTargetMemory：当前slot/current/异步setter跨memory问题必须修，补old setter执行时原memory计算、当前screen值不变回归。
useBtwSession：client/session/preview effect已newTopic并generation++，但pending/pendingRef未清；ask/abort/branch/inject/copy的finally与onBranchedRef最新回调不能作用新owner。全部question/composerDraft/pending/error/notice/startedAt/branchToken/tokenEphemeralId/branchedId/injectionStates/topics/turns/selectedTopicId/historySnapshot/historyLoading/questionImages/demoSnapshot/newTopicDraft均对应owner。demoHistory/demoSequence/seenRoundRef/expectedRoundRef/selectionGeneration/pendingRef重置或递增。语言只翻译尚未编辑fixture，不清draft。


## 验收矩阵

1. 主A→B→A只1个editor DOM、同一DOM引用，A/B正文/草稿精确恢复；图片与锁芯片id不变；A语言zh→en→zh并经B往返仍正确。
2. A未决bootstrap/command/Plan-save/Form read/附件/secret/BTW/预测，在切B后完成：不得弹A错误、改Bdraft、打开A dialog、发送B命令；A已发结果仍归A。
3. /new同view新doc仅清新草稿，终端/文件缓冲沿旧约定迁移；草稿create后重试thinking/approval不再create，沿P1a真实回归。
4. float→native→dock含minimize/close：保留incoming editor身份；不同view草稿独立；关闭后engine/client/terminal/RO/listener/host全部回收，real.detachedNodes=0。
5. A旧tool windows仍存在时main切B，旧工具归属不被重绑；关闭旧独立tool window不关闭B主editor。
6. preview/real往返保持真实draft与fixture独立，marks=off不出现演示标；语言热切无draft丢失、锁/图身份不变。
7. resource recorder补view shell/host/client counts与owner pending；不使用假零detachedNodes，生产Electron实测另报。
