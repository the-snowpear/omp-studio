import { useEffect, useState } from "react";
import { SearchPicker } from "../deck/ExtensionSearchCard";
import { GraphicPreview } from "../graphics/GraphicPreview";
import { useI18n } from "../i18n";
import { ContentView } from "../content";
import type { ConversationSourceClient } from "../conversation/conversationSource";
import { TranscriptContentProvider, TruncatedBlockBar, UserContentView } from "../content";
import { CONTENT_GALLERY_GRAPHICS, contentGalleryGlb } from "./contentGalleryGraphics";
import { usePreviewMode } from "./PreviewContext";
import { PREVIEW_MERMAID_LARGE, PREVIEW_MERMAID_WIDE } from "./mermaidPreview";

function getStreamingSamples(zh: boolean) {
  return [
    [
      zh ? "普通正文与未完成段落" : "Plain prose and unfinished paragraph",
      zh
        ? "## 流式正文\n\n- 已收到的列表项\n- 第二项\n\n接下来的段落正在逐字输出，**尚未闭合的强调"
        : "## Streaming prose\n\n- Received list item\n- Second item\n\nThe following paragraph is streaming token by token, **unclosed emphasis",
    ],
    [
      zh ? "未闭合 TypeScript 围栏" : "Unclosed TypeScript fence",
      zh
        ? "正文前缀已经完成。\n\n```tsx\nconst Result = () => <strong>正在输出…</strong>;\n"
        : "Prose prefix finished.\n\n```tsx\nconst Result = () => <strong>Streaming…</strong>;\n",
    ],
    [
      zh ? "未闭合 Bash 命令" : "Unclosed Bash command",
      "```bash\nreport_dir=\"docs/check reports\"\nprintf '%s\\n' \"$report_dir\"\n",
    ],
    [
      zh ? "未闭合 PowerShell 命令" : "Unclosed PowerShell command",
      "```pwsh\n$root = Get-Location\nGet-ChildItem -LiteralPath $root |\n  Select-Object -First 5\n",
    ],
    [
      zh ? "流式 Mermaid 以源码展示" : "Streaming Mermaid shown as source",
      zh
        ? "```mermaid\nflowchart LR\n  A[用户消息] --> B[工具链]\n"
        : "```mermaid\nflowchart LR\n  A[User message] --> B[Tool chain]\n",
    ],
    [
      zh ? "流式 SVG 图形" : "Streaming SVG graphic",
      "```svg\n" + CONTENT_GALLERY_GRAPHICS[0].source,
    ],
  ] as const;
}

function getDocumentSamples(zh: boolean) {
  const headings = zh
    ? ["构建报告", "交付检查", "结果核对", "输出与注释", "兼容性", "补充说明"]
    : ["Build report", "Delivery checks", "Review results", "Output and notes", "Compatibility", "Further reading"];
  const notes = zh
    ? ["保留构建日志，方便下次比较。", "用快捷键查找输出中的文件名。", "确认提交和分支一致。", "清理缓存后首次构建会变慢。", "删除本地记录前，请先导出副本。"]
    : ["Keep a log for the next comparison.", "Search the output by file name.", "Check the commit and branch together.", "The first build after clearing the cache takes longer.", "Export a copy before deleting local records."];
  const messages = ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"].map((kind, i) => "> [!" + kind + "]\n> " + notes[i]);
  return [
    headings.map((heading, i) => "#".repeat(i + 1) + " " + heading).join("\n\n"),
    zh ? "使用 **中文标点（含括号）**、~~旧设置~~与 <mark>当前配置</mark>。按 <kbd>Ctrl</kbd> + <kbd>F</kbd> 查找关键字。[^output]"
      : "Compare **build settings**, ~~old defaults~~ and the <mark>active configuration</mark>. Press <kbd>Ctrl</kbd> + <kbd>F</kbd> to search.[^output]",
    zh ? "- [x] 确认构建产物\n- [ ] 核对日志\n  - 查看同一轮的重试记录" : "- [x] Check artifacts\n- [ ] Inspect logs\n  - Include retries from the same run",
    zh ? "> 每项任务只计入一次。[^output]" : "> Each task is counted once.[^output]",
    zh ? "[^output]: 可在 [构建日志](local://3.log) 中查看每一步。" : "[^output]: See the [build log](local://3.log) for each step.",
    ...messages,
  ].join("\n\n");
}

function getTableSample(zh: boolean) {
  const rows = zh ? ["阶段", "任务数", "耗时 (s)", "编译", "验证", "导出"] : ["Stage", "Tasks", "Time (s)", "Compile", "Verify", "Export"];
  const table = [rows.slice(0, 3).join(" | "), ":--- | :---: | ---:", ...rows.slice(3).map((name, i) => name + [" | 18 | 24.0", " | 26 | 36.5", " | 12 | 10.0"][i])];
  return [
    table.join("\n"),
    zh ? "平均耗时用 $t_i$ 和任务数 $n$ 计算。" : "Use task durations $t_i$ and the number of tasks $n$ to find the mean.",
    "$$\n\\bar{t} = \\frac{1}{n} \\sum_{i=1}^n t_i\n$$",
  ].join("\n\n");
}

function getDetailsSample(zh: boolean) {
  return "<details><summary>" + (zh ? "统计范围" : "What is included") + "</summary>\n\n" +
      (zh ? "包含本地任务，不计入等候时间。" : "Local tasks are included. Queue time is excluded.") + "\n\n</details>";
}

const galleryDiff = [
  "~~~diff file=build/report.ts", "@@ -1,3 +1,3 @@", "-const mode = 'draft';", "+const mode = 'release';",
  ...Array.from({ length: 42 }, (_, i) => " export const stage" + (i + 1) + " = trackBuildStep(" + (i + 1) + ", mode);"), "~~~",
].join("\n");

function getResourceSamples(zh: boolean) {
  return [
    zh ? "## 资源与附件" : "## Resources and attachments",
    "local://notes.md · local://3.log · artifact://7 · omp://docs · attachment://1 · conflict://1/ours · git://status · proc://build/streams/0",
    "session://t15 · agent://reviewer · skill://design · pr://team/project/7 · issue://42 · mr://gitlab.example.com/team/project/12",
    zh ? "[扩展操作](studio-demo:details/1) · [未启用的扩展](studio-inactive:details/1)" : "[Extension action](studio-demo:details/1) · [Inactive extension](studio-inactive:details/1)",
    zh ? "![构建时间分布](https://example.org/build.png)" : "![Build times](https://example.org/build.png)",
  ].join("\n\n");
}

async function searchPullRequests(query: string, more: boolean) {
  const rows = [
    { id: "#41", description: "workbench/keep-branch-drafts" },
    { id: "#58", description: "fix/workspace-filter" },
    { id: "#73", description: "feat/export-transcripts" },
  ].filter(({ id, description }) => `${id} ${description}`.includes(query.toLowerCase()));
  return {
    options: rows.slice(more ? 2 : 0, more ? undefined : 2).map(row => ({ ...row, label: row.id, icon: "pull-request" })),
    more: !more && rows.length > 2,
  };
}

function SearchSample({ zh }: { zh: boolean }) {
  const [selected, setSelected] = useState<string>();
  return <SearchPicker title={zh ? "选择合并请求" : "Choose a pull request"} read={searchPullRequests} demo disabled={false}
    search={{ debounceMs: 250 }} onSelect={setSelected} onCancel={() => setSelected(undefined)}
    retryNote={selected && <p className="extension-search-note">{zh ? "已选择" : "Selected"} {selected}</p>} />;
}

function UserSample({ zh }: { zh: boolean }) {
  const [pending, setPending] = useState(true);
  return <div className="ev ev-user" data-item-id="content-gallery-user">
    <UserContentView richText={[
      zh ? "请对照 **运行记录** 和 " : "Please compare the **run log** with ", { type: "image", n: 1, ref: 1 },
      zh ? "，检查以下数据。" : " and check the values below.",
      "\n\n~~~ts file=report.ts\nconst stages = ['compile', 'verify', 'export'];\n~~~",
    ]} status={pending ? (zh ? "等待发送" : "Waiting to send") : (zh ? "已取消" : "Cancelled")}
      cancelAction={<button type="button" className="btn small ghost" onClick={() => setPending(!pending)}>
        {pending ? (zh ? "取消" : "Cancel") : (zh ? "重试" : "Retry")}
      </button>} />
  </div>;
}

const galleryLog = Array.from({ length: 72 }, (_, index) => "[build " + (index + 1) + "] report.ts  OK").join("\n");
const galleryRef = { part: "output", source: "archive", totalBytes: galleryLog.length, ref: "t15-log", version: "1" } as const;
// This fixture owns a separate read source. It never issues requests on the mounted session's client.
const galleryClient: ConversationSourceClient = {
  query: (async () => ({ ...galleryRef, text: galleryLog, offset: 0, truncated: false })) as ConversationSourceClient["query"],
  subscribe: () => () => {},
};
function OmissionSamples({ zh }: { zh: boolean }) {
  return <TranscriptContentProvider client={galleryClient} sessionId="t15-log" live={false} visible loadContent={async () => {}}>
    <ContentView preset="demo-preview" text={zh ? "## 工具输出与全文回读" : "## Tool output and full text"} />
    <TruncatedBlockBar fields={[{ location: { itemId: "build", part: "output" }, omission: { state: "deferred", ref: galleryRef } }]}>
      <pre className="md-expanded-field">{galleryLog.split("\n", 2).join("\n") + "\n…"}</pre>
    </TruncatedBlockBar>
    <TruncatedBlockBar fields={[
      { location: { itemId: "build", part: "arguments" }, omission: { state: "redacted" } },
      { location: { itemId: "build", part: "data" }, omission: { state: "unavailable", reason: "source_missing" } },
    ]} />
  </TranscriptContentProvider>;
}

/** Additional parser examples use the same product components, without a live Host turn. */
export function ContentGallerySamples() {
  const { marks } = usePreviewMode();
  const zh = useI18n().resolvedLanguage === "zh";
  const [glbUrl, setGlbUrl] = useState<string>();
  const streamingSamples = getStreamingSamples(zh);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([contentGalleryGlb()], { type: "model/gltf-binary" }));
    setGlbUrl(url);
    return () => URL.revokeObjectURL(url);
  }, []);
  return <>
    <div className="ev ev-assistant" data-item-id="content-gallery-prose">
      {marks && <span className="chip gray xs">{zh ? "演示" : "Demo"}</span>}
      <ContentView preset="demo-preview" text={getDocumentSamples(zh)} />
      <ContentView preset="demo-preview" text={getTableSample(zh)} />
      <ContentView preset="demo-preview" text={getDetailsSample(zh)} />
      <ContentView preset="demo-preview" text={zh
        ? "::::tabs 对比结果\n:::tab 检查\n:::steps\n- ✓ 解析文档\n- ✓ 保留草稿\n- ○ 复核变更\n:::\n:::\n:::tab 用量\n:::stats\n- **31** · 模型请求\n- **92%** · 缓存命中率\n:::\n:::\n::::"
        : "::::tabs Comparison\n:::tab Checks\n:::steps\n- ✓ Parse document\n- ✓ Preserve draft\n- ○ Review changes\n:::\n:::\n:::tab Usage\n:::stats\n- **31** · Requests\n- **92%** · Cache hits\n:::\n:::\n::::"} />
      <SearchSample zh={zh} />
    </div>
    <UserSample zh={zh} />
    <div className="ev ev-assistant" data-item-id="content-gallery-resources">
      <ContentView preset="demo-preview" text={getResourceSamples(zh)} />
      <ContentView preset="demo-preview" text={galleryDiff} />
      <OmissionSamples zh={zh} />
    </div>
    <div className="ev ev-assistant" data-item-id="content-gallery-mermaid">
      <ContentView preset="demo-preview" text={zh ? "## 大型 Mermaid 图表\n\n打开图表浮窗，以原尺寸阅读，再用滚轮缩放、拖动平移。" : "## Large Mermaid diagrams\n\nOpen the diagram window to read at actual size, then scroll to zoom and drag to pan."} />
      {marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      <ContentView preset="demo-preview" text={"```mermaid\n" + PREVIEW_MERMAID_LARGE + "\n```"} />
      <ContentView preset="demo-preview" text={"```mermaid\n" + PREVIEW_MERMAID_WIDE + "\n```"} />
    </div>
    <div className="ev ev-assistant" data-item-id="content-gallery-glb">
      <ContentView preset="demo-preview"
        text={
          zh
            ? "## 二进制图形 · GLB\n\n与 glTF 样例相同的三角形，使用完整二进制数据进入图形解析器。"
            : "## Binary graphic · GLB\n\nThe same triangle as the glTF sample, passed to the graphics parser as full binary data."
        }
      />
      {marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      {glbUrl ? <GraphicPreview name="triangle.glb" src={glbUrl} /> : null}
    </div>
    <div className="ev ev-assistant" data-item-id="content-gallery-streaming">
      <ContentView preset="demo-preview"
        text={
          zh
            ? "## 流式格式图鉴\n\n下方保留未完成输出，用于检查正文切块、未闭合围栏及流式图形。"
            : "## Streaming format gallery\n\nIncomplete output is preserved below to inspect prose chunking, unclosed fences, and streaming graphics."
        }
      />
      {marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      {streamingSamples.map(([title, source], index) => <div key={index}>
        <ContentView preset="demo-preview" text={`### ${title}`} />
        <ContentView preset="demo-preview" text={source} streaming />
      </div>)}
    </div>
  </>;
}
