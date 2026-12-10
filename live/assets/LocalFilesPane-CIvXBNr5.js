const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./ResourceMarkdown-D5jLQQbN.js","./App-oj_3gL9H.js","./app-CWWuqqXu.js","./app-DKtR3NCW.css","./index-D89MHSAx.js","./index-D1BNiXrW.js","./appSettings-CBza3kuE.js","./index-CMdzljdu.js","./receipt-selectors-vGyB5orl.js","./conversation-DB0mHaod.js","./startupNotice-BRvUgFNZ.js","./onboardingState-CanM0_Nh.js","./client-CGmauEVi.js","./App-DsQ7yYnE.css"])))=>i.map(i=>d[i]);
import{i as We,a as Re,u as Be,bo as Ze,bp as Ge,bq as He,E as ze,ax as Pe,j as e,Z as h,br as Oe,h as re,a0 as Qe,a3 as Ue,bs as Ke,_ as ae}from"./App-oj_3gL9H.js";import{r as a,_ as Ye}from"./app-CWWuqqXu.js";import{u as _e,F as Xe,m as Je,M as Ie}from"./markdownView-DjRB2rQ2.js";import qe from"./FileTextEditor-BjK6AslX.js";const Ne="/workspace/.omp/sessions/demo/local",ie={uri:"local://notes.md",version:"0".repeat(64),text:`# Session notes

This is a local preview resource.`};function $e(n){return[{name:"PLAN.md",modifiedAt:"2026-10-28T10:00:00Z",text:n?`# 实施计划

## 目标

为当前会话整理实现步骤与验证记录。

## 实现步骤

- [x] 确认会话身份与工作区边界
- [x] 梳理资源读取与版本校验
- [ ] 验证队列和附件
- [ ] 复核保存前后的文件内容

## 验收

切换会话不携带旧请求；外部修改不覆盖草稿。
`:`# Implementation plan

## Goal

Organize implementation steps and verification notes for the current session.

## Steps

- [x] Confirm session identity and workspace boundary
- [x] Review resource reading and version checks
- [ ] Verify queue and attachments
- [ ] Re-check file contents before and after saving

## Acceptance

Switching sessions does not carry stale requests; external edits do not overwrite drafts.
`},{name:"notes.md",modifiedAt:"2026-10-28T09:42:00Z",text:ie.text},{name:"1.log",modifiedAt:"2026-10-28T09:44:00Z",text:["$ \x1B[36mnpm run check -- --only renderer\x1B[0m","","build: compiling workspace packages","  PASS  studio-protocol","  \x1B[1;32mPASS\x1B[0m  client-contract","  PASS  client","  PASS  renderer","  WARN  source map missing for one worker chunk","test: running renderer suites","  PASS  conversation/markdown.test.tsx","  PASS  composer/command-manifest.test.ts","  PASS  dock/windows.test.ts","  PASS  capabilities/ResourcesWorkspace.test.tsx","","build: complete",""].join(`
`)},{name:"review.md",modifiedAt:"2026-10-27T15:20:00Z",text:`# Review notes

## Scope

The session owns its local files. Project files stay in the workspace.

## Checks

1. Read the complete file before editing.
2. Save against the version that was opened.
3. Keep the draft if the source changes externally.
4. Reopen the latest source before resolving a conflict.

## Follow-up

Review the attachment and record any remaining UI issues.
`},{name:"context-preview.ts",modifiedAt:"2026-10-27T13:00:00Z",text:["interface ContextSnapshot {","  readonly usedTokens: number;","  readonly limit: number;","  readonly capturedAt: string;","}","","export function contextPercent(snapshot: ContextSnapshot): number {","  const { usedTokens, limit } = snapshot;","  if (limit <= 0) return 0;","  return Math.round((usedTokens / limit) * 100);","}","","const snapshot: ContextSnapshot = {","  usedTokens: 220_400,","  limit: 1_000_000,","  capturedAt: '2026-10-27T13:00:00Z',","};","","console.log(`Context usage: ${contextPercent(snapshot)}%`);",""].join(`
`)},{name:"verify.py",modifiedAt:"2026-10-27T11:35:00Z",text:`from pathlib import Path


def inspect_notes(root: Path) -> list[str]:
    return sorted(path.name for path in root.glob('*.md'))


if __name__ == '__main__':
    for name in inspect_notes(Path.cwd()):
        print(name)
`}]}function oe(n=We()){return $e(n).map((d,A)=>({name:d.name,uri:`local://${d.name}`,text:d.text,bytes:new TextEncoder().encode(d.text).byteLength,modifiedAt:Date.parse(d.modifiedAt),version:String(A).repeat(64)}))}const lt={git:"git://",session:"session://",local:ie.uri,omp:"omp://docs",attachment:"attachment://1",conflict:"conflict://1/ours",mr:"mr://gitlab.example.com/studio/tools/omp-studio/47"},Ve=`# OMP documentation

Built-in documentation available to the runtime.

## Getting started

- Sessions and conversation history
- Tools and command reference
- Configuration and model roles

## Working with resources

local:// - files owned by the active session
omp://docs - built-in documentation index
attachment://1 - an image attached to this session
conflict://1/ours - one side of a registered conflict

## Editing local files

Open an existing UTF-8 text file, edit its contents, and save
against the version returned when the file was opened.

External changes require reopening the original file.
`,ke={"conflict://1":`<<<<<<< ours
const resourceScope = 'session';
||||||| base
const resourceScope = 'default';
=======
const resourceScope = 'workspace';
>>>>>>> theirs`,"conflict://1/ours":"const resourceScope = 'session';","conflict://1/theirs":"const resourceScope = 'workspace';","conflict://1/base":"const resourceScope = 'default';"},et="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";function tt(n,d=0,A,x=We()){let v,m;if(n==="artifact://1")return{...tt("local://1.log",d,A,x),uri:n};if(n.startsWith("git://"))v=n==="git://"?x?`# Git 状态

当前工作区干净。

- 分支：main
- 最近提交：\`git://commit/abcdef123456\`
- 分支详情：\`git://branch/main\`
`:`# Git status

The current workspace is clean.

- Branch: main
- Latest commit: \`git://commit/abcdef123456\`
- Branch details: \`git://branch/main\`
`:x?`# Git 资源

地址：\`${n}\`

请在真实模式中读取 Runtime 返回的仓库内容。`:`# Git resource

Address: \`${n}\`

The Runtime supplies the repository content in real mode.`,m="a".repeat(64);else if(n.startsWith("session://"))v=n==="session://"?x?`# 最近会话

- 会话：\`session://01JDEMO0000000000000000000\` · Workspace migration
`:`# Recent sessions

- Session: \`session://01JDEMO0000000000000000000\` · Workspace migration
`:x?`# 会话记录

地址：\`${n}\`

此记录只读。`:`# Session transcript

Address: \`${n}\`

This transcript is read-only.`,m="b".repeat(64);else if(n.startsWith("local://")){const M=oe(x).find(P=>P.uri===n);if(!M)throw new Error(x?"没有此本地资源":"Local resource not found");v=M.text,m=n===ie.uri?ie.version:M.version}else if(n==="omp://"||n==="omp://docs")v=Ve,m="d".repeat(64);else{if(n==="attachment://1")return{uri:n,version:"e".repeat(64),offset:0,total:1,text:"Session attachment · workspace wireframe",truncated:!1,image:{mimeType:"image/png",data:et}};if(n.startsWith("mr://"))v=n.includes("/diff")?"```diff\n--- a/src/theme.ts\n+++ b/src/theme.ts\n@@ -1 +1 @@\n-export const theme = 'light';\n+export const theme = getTheme();\n```":x?`# !47 修复 Mermaid 主题切换

合并到 main

**审批**：通过`:`# !47 Fix Mermaid theme switching

Merges into main

**Approval**: approved`,m="c".repeat(64);else if(Object.hasOwn(ke,n))v=ke[n],m="f".repeat(64);else throw new Error(x?"找不到此资源，请检查地址":"Resource not found; check the URI")}if(A&&A!==m)throw new Error(x?"资源版本已变更，请重新读取":"Resource changed; read it again");const j=v.split(`
`),o=Math.min(d+8,j.length);return{uri:n,version:m,offset:d,total:j.length,text:j.slice(d,o).join(`
`),truncated:o<j.length,...o<j.length?{nextOffset:o}:{}}}const st=a.lazy(()=>Ye(()=>import("./ResourceMarkdown-D5jLQQbN.js"),__vite__mapDeps([0,1,2,3,4,5,6,7,8,9,10,11,12,13]),import.meta.url));function nt({uri:n,text:d,label:A,readOnly:x,onChange:v,onSave:m,log:j}){const o=Re().resolvedLanguage==="zh",{preview:M}=Be(),{prefs:P,setFont:t,toggleWrap:Q}=Ze(M),y=n.startsWith("artifact://")?`${n.slice(11)}.log`:n.slice(8),U=!!v&&Ge(y)==="markdown",F=He(y,o),[D,Z]=a.useState("source"),[S,R]=a.useState(!1),c=a.useRef(null),W=a.useRef(null),L=a.useMemo(()=>j&&ze.decorations.of(Pe.set(j.marks.map(({from:f,to:B,style:N})=>Pe.mark({attributes:{style:N}}).range(f,B)),!0)),[j]),{markdownRef:G,previewScroll:K,followEditor:$}=_e(W);a.useLayoutEffect(()=>{if(!U)return;const f=c.current,B=()=>R(f.clientWidth>=Ie);B();const N=new ResizeObserver(B);return N.observe(f),()=>N.disconnect()},[U]);const p=D==="split"&&!S?"preview":D,b=o?"查找":"Find",V=o?"跳转到行":"Go to line",Y=o?"自动换行":"Word wrap";return e.jsxs("div",{className:"resource-text-view",ref:c,children:[e.jsxs("div",{className:"resource-text-tools",children:[U?e.jsx(Xe,{modes:Je(o,S),mode:p,onMode:Z}):e.jsx("span",{className:"resource-language",children:F.label}),p!=="preview"&&e.jsxs("div",{className:"resource-text-actions",children:[e.jsx("button",{type:"button",className:"icon-btn file-tool","aria-label":b,"data-tip":b,onClick:()=>W.current?.search(),children:e.jsx(h,{name:"search",extra:"sm"})}),e.jsx("button",{type:"button",className:"icon-btn file-tool","aria-label":V,"data-tip":V,onClick:()=>W.current?.gotoLine(),children:e.jsx(h,{name:"arrow-r",extra:"sm"})}),e.jsx("button",{type:"button",className:`icon-btn file-tool${P.wrap?" is-active":""}`,"aria-label":Y,"aria-pressed":P.wrap,"data-tip":Y,onClick:Q,children:e.jsx(h,{name:"wrap",extra:"sm"})}),e.jsxs("span",{className:"resource-editor-zoom",children:[e.jsx("button",{type:"button","aria-label":o?"缩小字号":"Decrease font size",onClick:()=>t(-1),children:"−"}),e.jsx("button",{type:"button","aria-label":o?"重置字号":"Reset font size","data-tip":o?"重置字号":"Reset font size",onClick:()=>t(null),children:P.fontSize}),e.jsx("button",{type:"button","aria-label":o?"放大字号":"Increase font size",onClick:()=>t(1),children:"+"})]})]})]}),e.jsxs("div",{className:`resource-text-body${p==="split"?" file-split":""}`,children:[e.jsx("div",{hidden:p==="preview",className:"resource-text-source",children:e.jsx(qe,{descriptor:{path:y},value:j?.text??d,displayExtension:L,label:A,readOnly:x,...v?{onChange:v}:{},...m?{onSave:m}:{},wrap:P.wrap,fontSize:P.fontSize,commands:{onReady:f=>{W.current=f},onFontSize:t,onToggleWrap:Q},onScrollRatio:p==="split"?$:void 0})}),p!=="source"&&e.jsx("div",{className:"file-markdown",ref:G,onScroll:p==="split"?K:void 0,children:e.jsx(a.Suspense,{fallback:e.jsx("span",{className:"muted",children:o?"正在加载预览…":"Loading preview…"}),children:e.jsx(st,{text:d})})})]})]})}const O=512*1024;function Ce(n){return n<1024?`${n} B`:`${(n/1024).toLocaleString(void 0,{maximumFractionDigits:1})} KiB`}const De=n=>n.startsWith("local://")?n:`local://${n}`;function Te(n){return/\.md$/i.test(n)?"markdown":/\.py$/i.test(n)?"python":/\.(?:c|cpp|cc|h|hpp)$/i.test(n)?"cpp":"text"}function rt({client:n,sessionId:d,available:A,initialName:x,requestId:v,windowed:m=!1}){const j=Oe(),{preview:o,marks:M}=Be(),{resolvedLanguage:P}=Re(),t=P==="zh",[Q,y]=a.useState([]),[U,F]=a.useState(!1),[D,Z]=a.useState(""),[S,R]=a.useState(""),[c,W]=a.useState(),[L,G]=a.useState(""),[K,$]=a.useState(""),[p,b]=a.useState(null),[V,Y]=a.useState(!1),[f,B]=a.useState(!1),[N,H]=a.useState(""),[ge,ce]=a.useState(!1),[Fe,_]=a.useState(!1),[g,z]=a.useState(),[le,X]=a.useState(x?"editor":"files"),u=a.useRef(0),E=a.useRef(!1),k=a.useRef(oe(t)),de=a.useRef(new Map),C=a.useMemo(()=>({name:x,requestId:v}),[x,v]),ee=a.useRef(C),te=a.useRef(C);ee.current=C;const T=!!c&&L!==c.text,ue=a.useMemo(()=>new TextEncoder().encode(L).byteLength,[L]),me=ue>O,ve=Q.filter(s=>`${s.name} ${s.uri}`.toLocaleLowerCase().includes(K.trim().toLocaleLowerCase()));async function pe(){if(o)return{localRootPath:Ne,files:k.current.map(({text:l,version:r,...i})=>i),truncated:!1};if(!d)throw new Error(t?"尚未选择活动会话":"No active session");const s=await n.command("resource.local.list",{sessionId:d});return(await ae(n,s.requestId)).result}async function fe(s){if(o){const r=k.current.find(i=>i.uri===s);if(!r)throw new Error(t?"找不到此文件":"File not found");return{uri:r.uri,version:r.version,text:r.text}}if(!d)throw new Error(t?"尚未选择活动会话":"No active session");const l=await n.command("resource.local.open",{sessionId:d,uri:s});return(await ae(n,l.requestId)).result}function J(s){W(s),G(s?.text??""),_(!1),ce(!1)}a.useEffect(()=>{const s=++u.current;return Z(""),R(""),Y(!1),E.current=!0,de.current.clear(),k.current=oe(t),te.current=ee.current,y([]),F(!1),J(void 0),$(""),H(""),z(void 0),B(!1),b(o||A&&d?"checking":null),(async()=>{try{if(!o&&(!A||!d))return;const l=o?void 0:await n.query("capabilities.get",{});if(s!==u.current)return;const r=q=>o||l?.capabilities.some(Me=>Me.id===q&&Me.grade!=="unavailable")===!0,i=r("resource.local.list");if(Y(r("resource.local.ensureDir")),B(i),!i)return;b("listing");const w=await pe();if(s!==u.current)return;Z(w.localRootPath??""),y(w.files),F(w.truncated),te.current=ee.current;const I=ee.current.name,Ee=I?De(I):w.files.find(q=>q.bytes<=O)?.uri;if(X(I?"editor":"files"),Ee){b("opening");const q=await fe(Ee);s===u.current&&J(q)}}catch(l){s===u.current&&H(re(l,t?"无法读取本地会话文件":"Could not load session-local files"))}finally{s===u.current&&(E.current=!1,b(null))}})(),()=>{u.current++}},[n,d,A,o]);const we=a.useRef(c);we.current=c;const je=a.useRef(L);je.current=L,a.useEffect(()=>{if(!o)return;k.current=oe(t).map(i=>de.current.get(i.uri)??i),y(k.current.map(({text:i,version:w,...I})=>I));const s=we.current;if(!s)return;const l=k.current.find(i=>i.uri===s.uri);if(!l)return;const r=je.current===s.text;W({uri:l.uri,version:l.version,text:l.text}),r&&G(l.text)},[o,t]);async function Ae(s){if(E.current||!f)return;const l=u.current;E.current=!0,b(s.kind==="refresh"?"listing":"opening"),H(""),z(void 0);try{if(s.kind==="open"){const r=await fe(s.uri);l===u.current&&J(r)}else{const r=await pe();if(l!==u.current)return;Z(r.localRootPath??""),y(r.files),F(r.truncated);const i=r.files.find(w=>w.uri===c?.uri)??r.files.find(w=>w.bytes<=O);if(i&&i.bytes<=O){b("opening");const w=await fe(i.uri);l===u.current&&J(w)}else J(void 0)}}catch(r){l===u.current&&H(re(r,t?"读取失败，请重试；当前内容已保留":"Could not read the file. Your current content is preserved."))}finally{l===u.current&&(E.current=!1,b(null))}}function se(s){E.current||g||(T?z(s):Ae(s))}a.useEffect(()=>{C===te.current||p||g||!f||(te.current=C,X(C.name?"editor":"files"),se(C.name?{kind:"open",uri:De(C.name)}:{kind:"refresh"}))},[C,p,g,f]);async function he(){if(E.current||g||!c||!T||me||!f)return;const s=u.current,l=L;E.current=!0,b("saving"),H(""),_(!1),ce(!1);try{let r;if(o)r={uri:c.uri,version:c.version==="a".repeat(64)?"b".repeat(64):"a".repeat(64),saved:!0};else{if(!d)throw new Error(t?"尚未选择活动会话":"No active session");const i=await n.command("resource.local.save",{sessionId:d,uri:c.uri,version:c.version,text:l});r=(await ae(n,i.requestId)).result}if(s!==u.current)return;if(W({uri:r.uri,version:r.version,text:l}),_(!0),o)k.current=k.current.map(i=>{if(i.uri!==r.uri)return i;const w={...i,text:l,version:r.version,bytes:ue,modifiedAt:Date.now()};return de.current.set(i.uri,w),w}),y(k.current);else try{const i=await pe();s===u.current&&(y(i.files),F(i.truncated))}catch{}}catch(r){s===u.current&&(ce(!0),H(re(r,t?"保存失败，文件可能已被外部修改":"Save failed; the file may have changed externally")))}finally{s===u.current&&(E.current=!1,b(null))}}const be=!o&&!d?t?"选择一个活动会话后查看它的 local:// 文件。":"Select an active session to view its local:// files.":!o&&!A?t?"连接 Runtime 后可以读取和编辑本地会话文件。":"Connect the Runtime to read and edit session-local files.":f?t?"这些文件属于当前会话，不会复制到工作区。":"These files belong to this session and are not copied into the workspace.":t?"当前 Runtime 没有本地文件编辑接口。":"Local editing is not available in this Runtime.",ne=Q.find(s=>s.uri===c?.uri);async function ye(s){const l=u.current;try{let r=Ne;if(!o){const i=await n.command("resource.local.ensureDir",{sessionId:d});r=(await ae(n,i.requestId)).result.localRootPath}if(l!==u.current)return;if(Z(r),s==="copy")await navigator.clipboard.writeText(r),l===u.current&&R("copied");else if(o)R(r);else{const i=await globalThis.ompStudioChrome?.systemFileOpen({path:r});l===u.current&&R(i?.status==="failed"?i.message:"")}}catch(r){l===u.current&&R(re(r,t?"目录操作失败":"Directory action failed"))}}const xe=t?"放弃未保存的修改？":"Discard unsaved changes?",Se={label:t?"本地文件正文":"Local file content",readOnly:!!p||!!g||!f,onChange:s=>{!E.current&&!g&&(G(s),_(!1))}},Le=g&&e.jsxs(e.Fragment,{children:[e.jsx("p",{className:"resources-confirm-copy",children:t?"继续后将重新读取文件，当前草稿会被替换。":"Continuing reloads the file and replaces your current draft."}),e.jsx("code",{className:"resources-confirm-uri",children:c?.uri}),e.jsxs("div",{className:"resources-confirm-actions",children:[e.jsx("button",{type:"button",className:"btn ghost",autoFocus:m,onClick:()=>z(void 0),children:t?"继续编辑":"Keep editing"}),e.jsx("button",{type:"button",className:"btn primary",onClick:()=>void Ae(g),children:t?"放弃草稿并继续":"Discard and continue"})]})]});return e.jsxs("section",{className:`resources-local${m?" resources-window":""}`,"aria-label":t?"本地会话文件":"Session-local files","data-view":le,onKeyDown:s=>{m&&g&&s.key==="Escape"&&(s.preventDefault(),s.stopPropagation(),z(void 0))},children:[!m&&e.jsxs("div",{className:"resources-local-intro",children:[e.jsx(h,{name:"folder"}),e.jsxs("p",{children:[t?"原位编辑会话文件":"Edit session files in place",e.jsx("span",{children:t?"UTF-8 文本 · 最大 512 KiB · 保存校验版本":"UTF-8 text · up to 512 KiB · version-checked saves"})]}),o&&M?e.jsx("span",{className:"resources-demo",children:t?"演示":"Demo"}):null]}),f&&V&&e.jsxs("div",{className:"resources-root",children:[e.jsx(h,{name:"folder",extra:"sm"}),e.jsx("span",{className:"resources-root-label",children:t?"会话目录":"Session folder"}),e.jsx("code",{title:D||void 0,children:e.jsx("bdi",{children:D||"local://"})}),S&&(M||S!==D)?e.jsx("span",{role:"status",className:`resources-root-status${S==="copied"||S===D?"":" is-error"}`,children:S==="copied"?e.jsxs(e.Fragment,{children:[e.jsx(h,{name:"check",extra:"xs"}),t?"已复制":"Copied"]}):S===D?t?"演示：不打开文件管理器":"Demo: file manager not opened":S}):null,e.jsx("button",{type:"button",className:"icon-btn","aria-label":t?"复制目录路径":"Copy local path","data-tip":t?"复制目录路径":"Copy local path",onClick:()=>void ye("copy"),children:e.jsx(h,{name:"copy"})}),e.jsx("button",{type:"button",className:"icon-btn","aria-label":t?"打开目录":"Open folder","data-tip":j.kind!=="local"&&!o?t?"目录位于远端运行环境":"The directory is on the remote runtime":t?"在文件管理器中打开":"Open in file manager",disabled:!o&&(j.kind!=="local"||!globalThis.ompStudioChrome?.systemFileOpen),onClick:()=>void ye("open"),children:e.jsx(h,{name:"external"})})]}),m&&e.jsxs("div",{className:"resources-view-switch",role:"group","aria-label":t?"文件视图":"File view",children:[e.jsxs("button",{type:"button","aria-pressed":le==="files",onClick:()=>X("files"),children:[e.jsx(h,{name:"folder",extra:"sm"}),t?"文件列表":"File list"]}),e.jsxs("button",{type:"button","aria-pressed":le==="editor",onClick:()=>X("editor"),children:[e.jsx(h,{name:"file-code",extra:"sm"}),t?"编辑器":"Editor"]})]}),m&&g&&e.jsxs("aside",{className:"resources-inline-confirm",role:"group","aria-label":xe,children:[e.jsx("strong",{children:xe}),Le]}),e.jsxs("div",{className:"resources-split",children:[e.jsxs("aside",{className:"resources-sidebar","aria-label":t?"文件导航":"File navigation",children:[e.jsxs("header",{className:"resources-sidebar-head",children:[e.jsx("h3",{children:t?"本地文件":"Local files"}),m&&o&&M&&e.jsx("span",{className:"resources-demo",children:t?"演示":"Demo"}),e.jsx("button",{type:"button",className:"icon-btn","aria-label":t?"刷新本地文件":"Refresh local files","data-tip":t?"刷新本地文件":"Refresh local files",disabled:!!p||!f||!!g,onClick:()=>se({kind:"refresh"}),children:e.jsx(h,{name:"refresh"})})]}),e.jsxs("div",{className:"resources-search",children:[e.jsx(h,{name:"search"}),e.jsx("input",{"aria-label":t?"搜索本地文件":"Search local files",placeholder:t?"搜索文件名…":"Search filenames…",value:K,onChange:s=>$(s.target.value)})]}),e.jsxs("nav",{className:"resources-file-list","aria-label":t?"本地文件列表":"Local file list",children:[ve.map(s=>e.jsxs("button",{type:"button",className:`resources-file${c?.uri===s.uri?" is-selected":""}`,"aria-current":c?.uri===s.uri?"true":void 0,disabled:!!p||!!g||s.bytes>O,"data-tip":s.bytes>O?t?"超出 512 KiB 文本编辑上限":"Exceeds the 512 KiB editing limit":s.uri,onClick:()=>{X("editor"),c?.uri!==s.uri&&se({kind:"open",uri:s.uri})},children:[e.jsx(h,{name:"file-code"}),e.jsxs("span",{className:"resources-file-info",children:[e.jsx("strong",{children:s.name}),e.jsxs("span",{children:[Ce(s.bytes),e.jsx("span",{"aria-hidden":"true",children:" · "}),e.jsx("time",{dateTime:new Date(s.modifiedAt).toISOString(),children:new Date(s.modifiedAt).toLocaleDateString(t?"zh-CN":"en-US",{month:"short",day:"numeric"})})]})]}),c?.uri===s.uri&&T?e.jsx("span",{className:"resources-dirty-dot","aria-label":t?"未保存":"Unsaved"}):null]},s.uri)),ve.length?null:e.jsx("p",{className:"resources-list-empty",role:"status",children:p?t?"正在读取文件…":"Loading files…":K?t?"没有匹配的文件":"No matching files":f?t?"没有 local:// 文件":"No local:// files":be})]}),e.jsxs("footer",{className:"resources-sidebar-foot",children:[e.jsx("code",{children:"local://"}),e.jsx("span",{children:U?t?"仅显示部分文件":"Partial listing":t?"当前会话":"Current session"})]})]}),e.jsx("div",{className:"resources-document","aria-busy":!!p,children:c?e.jsxs(e.Fragment,{children:[e.jsxs("header",{className:"resources-document-head",children:[e.jsxs("div",{className:"resources-document-title",children:[e.jsx(h,{name:"file-code"}),e.jsx("h3",{children:ne?.name??c.uri.slice(8)}),e.jsx("span",{className:`resources-state${T?" is-dirty":""}`,role:"status",children:p==="saving"?t?"保存中…":"Saving…":T?t?"未保存":"Unsaved":Fe?t?"已保存到原文件":"Saved in place":t?"已打开":"Opened"})]}),e.jsx("code",{className:"resources-uri",children:c.uri})]}),N?e.jsxs("div",{className:"resources-notice is-error",role:"alert",children:[e.jsx(h,{name:"alert-c"}),e.jsxs("div",{children:[e.jsx("strong",{children:ge?t?"保存未完成，草稿已保留":"Not saved. Your draft is preserved.":t?"读取未完成":"Read failed"}),e.jsx("p",{children:N}),ge?e.jsx("p",{children:t?"若文件已被外部修改，请先复制需要保留的草稿，再重新打开最新文件；不会覆盖外部版本。":"If the file changed externally, copy any draft you need before reopening the latest file. The external version has not been overwritten."}):null]})]}):null,m?e.jsx(nt,{uri:c.uri,text:L,...Se,onSave:()=>void he()},c.uri):e.jsx(Qe,{value:L,language:Te(c.uri),...Se,onSubmit:()=>void he(),className:"resources-text-editor"},c.uri),me?e.jsx("p",{className:"resources-limit",role:"alert",children:t?"草稿超过 512 KiB，请缩短后保存。":"This draft exceeds 512 KiB. Shorten it before saving."}):null,e.jsxs("div",{className:"resources-editor-actions",children:[e.jsxs("button",{type:"button",className:"btn primary",disabled:!!p||!!g||!T||me||!f,onClick:()=>void he(),children:[e.jsx(h,{name:"check"}),t?"保存到原文件":"Save in place"]}),e.jsx("button",{type:"button",className:"btn ghost",disabled:!!p||!!g||!T,onClick:()=>{G(c.text),_(!1)},children:t?"撤销草稿":"Revert draft"}),e.jsxs("button",{type:"button",className:"btn ghost",disabled:!!p||!!g||!f,onClick:()=>se({kind:"open",uri:c.uri}),children:[e.jsx(h,{name:"refresh"}),t?"重新打开":"Reopen"]})]}),e.jsxs("footer",{className:"resources-document-foot",children:[e.jsxs("span",{children:["UTF-8 ",e.jsx("span",{"aria-hidden":"true",children:"·"})," ",Ce(ue)]}),e.jsxs("span",{children:[t?"版本":"Version"," ",e.jsx("code",{"data-tip":c.version,children:c.version.slice(0,8)})]}),ne?e.jsxs("time",{dateTime:new Date(ne.modifiedAt).toISOString(),children:[t?"修改于 ":"Modified ",new Date(ne.modifiedAt).toLocaleString(t?"zh-CN":"en-US")]}):null]})]}):e.jsxs(e.Fragment,{children:[e.jsx(Ue,{icon:"file-code",title:p?t?"正在读取会话文件":"Loading session files":t?"选择文件，开始编辑":"Choose a file to edit",children:be}),N?e.jsxs("div",{className:"resources-notice is-error",role:"alert",children:[e.jsx(h,{name:"alert-c"}),e.jsx("p",{children:N})]}):null]})})]}),!m&&g&&e.jsx(Ke,{title:xe,onClose:()=>z(void 0),children:Le})]})}const dt=Object.freeze(Object.defineProperty({__proto__:null,LocalFilesPane:rt,resourceLanguage:Te},Symbol.toStringTag,{value:"Module"}));export{rt as L,ie as P,nt as R,Te as a,lt as b,dt as c,tt as r};
