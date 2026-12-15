import type {
  NativeArchiveSession,
  NativeArchiveText,
  NativeArchiveDetail,
} from "@omp-studio/studio-protocol";
import { isZh } from "../i18n";

export function previewArchiveSessions(zh = isZh()): NativeArchiveSession[] {
  return [
    {
      id: "sess-7c2e91",
      title: zh ? "完善消息队列的图片恢复" : "Fix image recovery in message queue",
      project: "omp-studio",
      created: "2026-10-07T08:30:00.000Z",
      modified: "2026-10-08T00:40:00.000Z",
      messages: 36,
      status: "complete",
      recap: zh ? "已完成排队与纠偏回归。下一步检查窗口切换后的附件保留。" : "Completed queue & steering regression checks. Next: verify attachment retention after switching panes.",
      truncated: false,
    },
    {
      id: "sess-4a8f20",
      title: zh ? "检查浏览器观察与人工接管" : "Verify browser observation & manual handoff",
      project: "omp-studio",
      created: "2026-10-07T09:00:00.000Z",
      modified: "2026-10-07T12:00:00.000Z",
      messages: 18,
      status: "interrupted",
      truncated: false,
    },
    {
      id: "sess-91d3b5",
      title: zh ? "统一设置页的运行时配置行" : "Unify runtime rows on the settings page",
      project: "omp-studio",
      created: "2026-10-06T02:10:00.000Z",
      modified: "2026-10-06T07:25:00.000Z",
      messages: 52,
      status: "complete",
      recap: zh ? "所有原生设置行已改用同一布局；列表值改为可展开编辑器，脏状态才显示应用与还原。" : "Every native setting row now shares one layout; list values open an inline editor with Apply and Revert only when dirty.",
      truncated: false,
    },
    {
      id: "sess-2be7c4",
      title: zh ? "排查统计面板在离线时的回退" : "Investigate the stats dashboard offline fallback",
      project: "omp-web",
      created: "2026-10-05T10:00:00.000Z",
      modified: "2026-10-05T10:48:00.000Z",
      messages: 11,
      status: "failed",
      recap: zh ? "本机统计服务未启动导致 iframe 空白；需要提供重试和在浏览器打开的入口。" : "The local stats service was down, leaving the iframe blank; needs Retry and Open-in-browser actions.",
      truncated: false,
    },
    {
      id: "sess-6f0a1e",
      title: zh ? "整理 0.2.17 发布说明" : "Draft the 0.2.17 release notes",
      project: "omp-studio",
      created: "2026-10-04T06:00:00.000Z",
      modified: "2026-10-04T06:40:00.000Z",
      messages: 9,
      status: "complete",
      truncated: false,
    },
  ];
}
export function previewArchiveTexts(
  view: string,
  query = "",
  zh = isZh(),
): NativeArchiveText[] {
  const rows: NativeArchiveText[] = [
    {
      text:
        view === "recaps"
          ? zh ? "队列恢复和图片附件已验证。仍需检查断连期间的实际状态。" : "Queue recovery and image attachments verified. Still need to check state during disconnects."
          : zh ? "请检查消息队列恢复后是否保留图片。" : "Verify whether images are preserved after queue recovery.",
      at: "2026-10-08T00:40:00.000Z",
      sessionId: "sess-7c2e91",
      project: "omp-studio",
      ...(view === "prompts" ? { uses: 2 } : {}),
      truncated: false,
    },
    {
      text:
        view === "recaps"
          ? zh ? "浏览器观察已接入同一原生目标，等待多会话验收。" : "Browser observation wired to the same native target; awaiting multi-session verification."
          : zh ? "检查浏览器人工接管和租约释放。" : "Check browser manual handoff and lease release.",
      at: "2026-10-07T12:00:00.000Z",
      sessionId: "sess-4a8f20",
      project: "omp-studio",
      truncated: false,
    },
    {
      text:
        view === "recaps"
          ? zh ? "设置行统一为左侧说明、右侧控件；配置键可复制。" : "Setting rows now put the description left and the control right; config keys are copyable."
          : zh ? "把所有运行时设置行统一成同一个行系统。" : "Bring every runtime setting row onto one row system.",
      at: "2026-10-06T07:25:00.000Z",
      sessionId: "sess-91d3b5",
      project: "omp-studio",
      ...(view === "prompts" ? { uses: 3 } : {}),
      truncated: false,
    },
    {
      text:
        view === "recaps"
          ? zh ? "统计服务离线时显示原因与重试入口。" : "Show the reason and a Retry action when the stats service is offline."
          : zh ? "统计面板打不开时给出原因和重试。" : "Explain why the stats dashboard fails to open and offer a retry.",
      at: "2026-10-05T10:48:00.000Z",
      sessionId: "sess-2be7c4",
      project: "omp-web",
      truncated: false,
    },
  ];
  return rows.filter(
    (row) => !query || row.text.toLowerCase().includes(query.toLowerCase()),
  );
}
export function previewArchiveDetail(id: string, zh = isZh()): NativeArchiveDetail {
  const sessions = previewArchiveSessions(zh);
  return {
    session:
      sessions.find((row) => row.id === id) ??
      sessions[0]!,
    recaps: previewArchiveTexts("recaps", "", zh).filter((row) => row.sessionId === id),
    prompts: previewArchiveTexts("prompts", "", zh).filter(
      (row) => row.sessionId === id,
    ),
    truncated: false,
  };
}

export function previewArchiveTranscript(id: string, zh: boolean): import("@omp-studio/studio-protocol").NativeArchiveTranscript {
 const row = previewArchiveDetail(id, zh);
 return { turns: 3, records: 12, omitted: 0, detail: { user: "full", assistant: "normal", thinking: "brief", call: "normal", result: "brief" },
 text: zh ? `#1 · 用户\n${row.prompts[0]?.text ?? "检查会话状态"}\n\n助手\n已检查会话状态与图片身份。\n\n#2 · bash\nnpm run check -- --only renderer\n\n结果：检查通过。` : `#1 · User\n${row.prompts[0]?.text ?? "Check session state"}\n\nAssistant\nVerified session state and image identities.\n\n#2 · bash\nnpm run check -- --only renderer\n\nResult: checks passed.` };
}
export function previewArchiveActivity(view: "calls" | "grep" | "stats", zh: boolean): import("@omp-studio/studio-protocol").NativeArchiveCall[] | import("@omp-studio/studio-protocol").NativeArchiveGrepHit[] | import("@omp-studio/studio-protocol").ArchiveQueryResultMap["archive.stats.read"]["rows"] {
 if (view === "stats") return [{ key: "read", calls: 18, errors: 0 }, { key: "bash", calls: 6, errors: 1 }, { key: "edit", calls: 4, errors: 0 }];
 const origin = { session: "sess-7c2e91", agent: "Reviewer", project: "omp-studio", at: "2026-10-08T00:40:00.000Z", tool: "bash" };
 if (view === "grep") return [{ ...origin, source: "result", text: zh ? "队列图片恢复检查通过。" : "Queue image recovery checks passed.", match: zh ? "通过" : "passed" }];
 return [{ ...origin, callId: "archive-call-1", args: { command: "npm run check -- --only renderer" }, result: zh ? "检查通过" : "Checks passed", isError: false, model: "default" }];
}
