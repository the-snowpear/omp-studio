import{i as l}from"./App-DYVbLRvd.js";import"./app-BDs6mmAp.js";import"./index-CBQ_qLbi.js";import"./index-DvXiUsEH.js";import"./appSettings-BJHIAvQq.js";import"./index-BgAqav4E.js";import"./worktree-launch-VH7b8xX1.js";import"./conversation-B3bMCWKc.js";import"./startupNotice-BZbVtnbj.js";import"./onboardingState-o-kAw2cF.js";import"./client-B1klspRz.js";function d(e){return[{name:"review-change",description:e?"检查变更中的行为、验证和风险":"Review behavior, verification, and risks in changes",source:"(project)",content:e?`{# 只审查指定范围 #}
{% if arguments %}
检查以下变更：{{ arguments | trim }}
{% else %}
检查当前工作区的变更。
{% endif %}

说明可观察行为、已有验证和需要补充的测试。`:`{# Review only the requested scope #}
{% if arguments %}
Review the following changes: {{ arguments | trim }}
{% else %}
Review the current workspace changes.
{% endif %}

Explain observable behavior, existing verification, and tests to add.`,render:t=>e?`${t.length?`检查以下变更：${t.join(" ").trim()}`:"检查当前工作区的变更。"}

说明可观察行为、已有验证和需要补充的测试。`:`${t.length?`Review the following changes: ${t.join(" ").trim()}`:"Review the current workspace changes."}

Explain observable behavior, existing verification, and tests to add.`},{name:"write-tests",description:e?"为指定模块补齐用户行为测试":"Add user-behavior tests for a specified module",source:"(project:frontend)",content:e?`为 $1 编写测试。
{% if args[1] %}
重点验证：$@[2:]
{% endif %}

优先覆盖用户可观察行为，并说明如何运行测试。`:`Write tests for $1.
{% if args[1] %}
Focus on verifying: $@[2:]
{% endif %}

Prioritize user-observable behavior and explain how to run the tests.`,render:t=>e?`为 ${t[0]??""} 编写测试。${t.length>1?`
重点验证：${t.slice(1).join(" ")}`:""}

优先覆盖用户可观察行为，并说明如何运行测试。`:`Write tests for ${t[0]??""}.${t.length>1?`
Focus on verifying: ${t.slice(1).join(" ")}`:""}

Prioritize user-observable behavior and explain how to run the tests.`},{name:"explain-code",description:e?"解释模块职责、调用链与关键设计":"Explain module responsibilities, call chains, and key design",source:"(user)",content:e?`解释 $1 的职责与调用链。

结合代码说明关键设计，并给出一个简短的使用示例。`:`Explain the responsibilities and call chain of $1.

Highlight key design choices against the code and provide a brief usage example.`,render:t=>e?`解释 ${t[0]??""} 的职责与调用链。

结合代码说明关键设计，并给出一个简短的使用示例。`:`Explain the responsibilities and call chain of ${t[0]??""}.

Highlight key design choices against the code and provide a brief usage example.`},{name:"session-notes",description:e?"整理本次会话的结论和后续工作":"Summarize conclusions and next steps from this session",source:"(user)",content:e?`整理本次会话的关键结论、已完成工作和下一步。
{% for item in args %}
- {{ item | trim }}
{% endfor %}

保留必要的文件与验证信息。`:`Summarize key conclusions, completed work, and next steps from this session.
{% for item in args %}
- {{ item | trim }}
{% endfor %}

Keep essential file and verification details.`,render:t=>[e?"整理本次会话的关键结论、已完成工作和下一步。":"Summarize key conclusions, completed work, and next steps from this session.",...t.map(n=>`- ${n.trim()}`),"",e?"保留必要的文件与验证信息。":"Keep essential file and verification details."].join(`
`)},{name:"legacy-template",description:e?"旧模板错误与回退说明（Jinja2 子集）":"Legacy template error and fallback guidance (Jinja2 subset)",source:"(user)",content:`# Review
{{#if arguments}}
$ARGUMENTS
{{/if}}`,render:t=>{throw f()}}]}function u(e=l()){return d(e).map((t,n)=>({id:n===0?"demo-template":`demo-template-${n}`,name:t.name,description:t.description,source:t.source,version:String(n).repeat(64)}))}function x(e,t=l()){const n=d(t),o=u(t);return n[o.findIndex(r=>r.id===e)].content}function p(e){const t=[];let n="";for(let o=0;o<e.length;o++){const r=e[o];if((r==='"'||r==="'")&&(!n||n.endsWith("="))){let i=o+1;for(;i<e.length&&!(e[i]===r&&(i+1===e.length||e[i+1]===" "||e[i+1]==="	"));)i++;i<e.length?(n+=e.slice(o+1,i),o=i):n+=r}else r===" "||r==="	"?(n&&t.push(n),n=""):n+=r}return n&&t.push(n),t}function P(e,t,n=l()){const o=u(n).findIndex(r=>r.id===e);return d(n)[o].render(p(t))}function f(){return Object.assign(new Error("Handlebars syntax is no longer supported: write `{% if x %}…{% endif %}`, `{% for x in xs %}…{% endfor %}` and `{{ value }}` (line 2:3: {{#if arguments}})"),{name:"TemplateError",line:2,column:3})}const j=`You are a coding assistant.

{# Available tools #}
{% for tool in tools %}
- {{ tool.name }}
{% endfor %}

Work in {{ cwd | trim }}.
`,s=(e,t,n,o)=>({name:`mcp_${e}_${t}`,mcpServerName:e,mcpToolName:t,description:n,readOnlyHint:o});function m(e){return[s("filesystem","read_file",e?"读取文件内容":"Read file contents",!0),s("filesystem","read_multiple_files",e?"批量读取文件":"Read multiple files",!0),s("filesystem","write_file",e?"创建文件或写入内容":"Create or write a file",!1),s("filesystem","edit_file",e?"按文本片段编辑文件":"Edit a file by text snippet",!1),s("filesystem","create_directory",e?"创建目录":"Create a directory",!1),s("filesystem","list_directory",e?"查看目录内容":"List directory contents",!0),s("filesystem","directory_tree",e?"查看目录结构":"Inspect directory tree",!0),s("filesystem","move_file",e?"移动文件或目录":"Move a file or directory",!1),s("filesystem","search_files",e?"按名称搜索文件":"Search files by name",!0),s("filesystem","get_file_info",e?"读取文件元信息":"Read file metadata",!0),s("filesystem","list_allowed_directories",e?"查看已授权的目录":"List allowed directories",!0)]}function g(e){return{filesystem:m(e),github:[s("github","get_pull_request",e?"读取 Pull Request":"Read Pull Request",!0),s("github","list_issues",e?"查看仓库 Issue":"List repository issues",!0),s("github","get_file_contents",e?"读取仓库文件":"Read repository file",!0),s("github","create_issue",e?"创建 Issue":"Create an issue",!1)],docs:[s("docs","search_docs",e?"搜索项目文档":"Search project documentation",!0),s("docs","read_document",e?"读取文档正文":"Read document contents",!0)]}}function S(e=l()){return{available:!0,startupTimeoutMs:250,shared:!0,idleStopMinutes:5,ready:!1,settled:!1,total:7,servers:[{name:"temporary-tools",scope:"dynamic",availability:"connected",state:"ready",transport:"stdio",tools:0},{name:"restricted-server",scope:"configured",availability:"disallowed",state:"disconnected",transport:"http",tools:0},{name:"other-platform",scope:"configured",availability:"platform_skipped",state:"disconnected",transport:"stdio",tools:0},{name:"node_repl",replacedByBuiltin:"node_repl",state:"disconnected",transport:"stdio",tools:0},{name:"filesystem",evalNamespaceUri:"help://eval/filesystem",runtime:{era:"modern",state:"running",pid:18420,links:3},state:"ready",transport:"stdio",source:{providerName:"OMP",level:"project"},tools:11,toolInfo:m(e)},{name:"github",state:"pending",transport:"http",source:{providerName:"OMP",level:"user"},tools:0},{name:"docs",runtime:{era:"modern",state:"running",pid:18460,links:2},authChallenge:{name:"docs",status:"pending",authChallenge:{kind:"insufficient_scope",requiredScopes:["docs:read"],wwwAuthenticate:[]},requiredScopes:["docs:read"],updatedAt:0},state:"failed",transport:"sse",source:{providerName:"OMP",level:"project"},tools:0,error:e?"服务器要求重新授权 docs:read 范围。":"The server requires re-authorization for the docs:read scope."}]}}function C(e,t,n=l()){if(!["authorized","connected","removed"].includes(t.status))return e;const o=g(n),r=e.servers.map(i=>{if(i.name!==t.name)return i;const c=t.status==="removed"?[]:o[i.name]??i.toolInfo??[],a={...i,state:t.status==="removed"?"disconnected":"ready",tools:c.length,toolInfo:c};return delete a.error,t.status==="authorized"&&a.authChallenge&&(a.authChallenge={...a.authChallenge,status:"authorized"}),t.status==="removed"&&delete a.authChallenge,a});return{...e,servers:r,ready:r.every(i=>i.state==="ready"),settled:!r.some(i=>i.state==="pending")}}export{j as PREVIEW_JINJA_SYSTEM_TEMPLATE_CONTENT,C as applyPreviewMcpAction,S as getPreviewMcpRuntime,x as getPreviewTemplateContent,u as getPreviewTemplates,P as preparePreviewTemplate,f as previewTemplateError};
