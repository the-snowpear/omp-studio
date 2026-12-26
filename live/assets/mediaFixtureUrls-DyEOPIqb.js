import{bO as n,bP as i}from"./App-DYVbLRvd.js";function d(e){return globalThis.OMP_STUDIO_WEB_ENTRY?`/api/artifacts/${encodeURIComponent(e)}`:`omp-artifact://library/${encodeURIComponent(e)}`}const a={"scene.obj":`v 0 0 0
v 1 0 0
v 0 1 0
v 0 0 1
f 1 3 2
f 1 2 4
f 2 3 4
f 3 1 4
`,"scene.x3dv":`#X3D V3.3 utf8
PROFILE Interchange
Shape { appearance Appearance { material Material { diffuseColor 0.55 0.4 0.85 } } geometry Box { size 2 2 2 } }`},s=[...Object.keys(a).map((e,t)=>({artifactId:"demo-graphic-"+t,kind:"graphic",name:e,mimeType:"model/obj",bytes:new TextEncoder().encode(a[e]).byteLength,createdAt:"2026-10-07T10:00:00Z",sha256:"0".repeat(64)})),{artifactId:"demo-recording",kind:"recording",name:"shell-build.studiocast",mimeType:"application/x-studio-terminalcast",bytes:460,createdAt:"2026-09-24T09:15:00Z",sha256:"0".repeat(64)},{artifactId:"demo-annotation",kind:"annotation",name:"annotations-v2.json",mimeType:"application/json",bytes:new TextEncoder().encode(JSON.stringify(n)).byteLength,createdAt:"2026-09-24T09:10:00Z",sha256:"0".repeat(64)},{artifactId:"demo-image",kind:"image",name:"workspace-preview.png",mimeType:"image/png",bytes:184320,createdAt:"2026-09-24T09:00:00Z",sha256:"0".repeat(64)},{artifactId:"demo-audio",kind:"audio",name:"review-notes.wav",mimeType:"audio/wav",bytes:983040,createdAt:"2026-09-24T08:50:00Z",sha256:"0".repeat(64)},{artifactId:"artifact-4e7a",kind:"judgment",name:"review-results.json",mimeType:"application/json",bytes:2400,createdAt:"2026-09-24T08:40:00Z",sha256:"0".repeat(64)}],r=""+new URL("preview-tone-NLBkPTuT.wav",import.meta.url).href;function c(e){return e==="image"?i:e==="audio"?r:void 0}export{s as P,a,d as b,c as p};
