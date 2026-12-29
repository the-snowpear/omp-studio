/** Real Electron acceptance with isolated profiles and no model requests. */
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {findBun} from './omp-tooling.mjs';
import {defaultRuntimeKeysDirectory} from './runtime-signing-keys.mjs';
import {resolveTargetPlatform} from './target-platform.mjs';
import {mkdir,mkdtemp,readFile,writeFile,appendFile,readdir,realpath} from 'node:fs/promises';
import {isHostLogBasename} from '../apps/desktop/dist/src/chrome-logs-shared.js';
import {resolveDesktopPaths} from '../apps/desktop/dist/src/platform/desktop-paths.js';
import {moveToApplicationsMarkerPath} from '../apps/desktop/dist/src/platform/app-lifecycle.js';
import {homedir,tmpdir} from 'node:os';
import {dirname,join,relative} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {RUNTIME_QUEUE_KINDS} from '@omp-studio/studio-protocol';
const root=fileURLToPath(new URL('..',import.meta.url));
const require=createRequire(import.meta.url);
const { _electron }=require(process.env.PLAYWRIGHT_MODULE??'playwright');
// macOS sun_path is 104 bytes; the native prediction broker appends its socket name.
const temp=await mkdtemp(join(process.platform==='darwin'?'/tmp':tmpdir(),process.platform==='darwin'?'osg-':'omp-full-gui-'));
const output=process.env.OMP_E2E_OUTPUT_DIR??join(root,'outputs','full-gui-e2e');
const startupOnly=process.argv.includes('--startup-only');
const earlySession=process.argv.includes('--early-session');
const dirtyWorktree=process.argv.includes('--dirty-worktree');
const worktreeOnly=dirtyWorktree||process.env.OMP_E2E_WORKTREE_ONLY==='1';
const report={status:'running',modelCalls:0,checks:[],profile:temp};
let app,page,logsRoot;
const query=async(name,input={})=>{const r=await page.evaluate(async({name,input})=>{
 let timer;
 try{return await Promise.race([window.ompStudio.query({queryName:name,input}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Query timeout: '+name)),45000);})]);}
 finally{clearTimeout(timer);}
},{name,input});if(!r.ok)throw Error(JSON.stringify(r.error));return r.result;};
async function until(read,accept,label,timeoutMs=90000){const end=Date.now()+timeoutMs;let last;while(Date.now()<end){try{const value=await read();if(accept(value))return value;}catch(e){last=e;}await new Promise(r=>setTimeout(r,300));}throw Error(label+': '+last);}
const command=async(name,input={},timeoutMs=45000,contextId)=>page.evaluate(({name,input,timeoutMs,contextId})=>{
 const requestId=crypto.randomUUID();return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>{off();reject(Error('Receipt timeout: '+name));},timeoutMs);
  const off=window.ompStudio.subscribe({scope:'command',requestId},event=>{
   if(event.kind!=='command.receipt'||!['completed','failed','rejected','outcome_unknown'].includes(event.receipt.status))return;
   clearTimeout(timer);off();if(event.receipt.status==='completed')resolve(event.receipt.result);else reject(Error(JSON.stringify(event.receipt)));
  },contextId);
  window.ompStudio.command({commandName:name,input,requestId,idempotencyKey:requestId},contextId).catch(error=>{clearTimeout(timer);off();reject(error);});
 });
},{name,input,timeoutMs,contextId});
async function waitForStartup() {
 // Startup can navigate away from the boot screen. Read each snapshot in the current document.
 const snapshot = await until(
  () => page.evaluate(() => window.ompStudioStartup?.getSnapshot()),
  state => state?.stage === 'settled' || state?.stage === 'failed',
  // A fresh Windows profile also copies and verifies the signed binary before probing it.
  'Desktop startup', 210_000,
 );
 report.startup={stage:snapshot.stage,history:snapshot.history,observedAfterMs:Date.now()-snapshot.startedAt};
 if(snapshot.stage==='failed')throw Error('Desktop startup failed after '+snapshot.history.at(-1));
}
async function capture(name){await page.screenshot({path:join(output,name+'.png')});}
async function predictionDiagnostics(directory,depth=0){
 if(depth>6)return [];
 const lines=[];
 for(const entry of await readdir(directory,{withFileTypes:true}).catch(()=>[])){
  const path=join(directory,entry.name);
  if(entry.isDirectory())lines.push(...await predictionDiagnostics(path,depth+1));
  else if(entry.isFile()&&entry.name.endsWith('.log')){
   const text=await readFile(path,'utf8').catch(()=>'');
   lines.push(...text.split('\n').filter(line=>/text-predict:|Failed to acquire lock/.test(line)).map(line=>line.slice(0,1000)));
  }
 }
 return lines.slice(-20);
}

const dirtyFile = 'uncommitted-review.md';
const dirtyText = 'Preserve this uncommitted change on shutdown.\n';
async function checkWorktreeExit(directory) {
 if (!dirtyWorktree) {
  if (existsSync(directory)) throw Error('Native clean-worktree exit policy did not remove the isolated checkout');
  report.checks.push('native clean-worktree exit cleanup');
  return;
 }
 if (await readFile(join(directory,dirtyFile),'utf8') !== dirtyText) throw Error('Worktree changes were lost on exit');
 // Forced termination preserves the file too. Require an orderly exit from every resident.
 const files=(await readdir(logsRoot)).filter(isHostLogBasename).sort();
 const logs=await Promise.all(files.map(file=>readFile(join(logsRoot,file),'utf8')));
 const lines=logs.join('\n').split(/\r?\n/);
 const stops=lines.filter(line=>line.includes(' runtime.stop ') && line.includes('alive=true reason=host-stop'));
 const exits=lines.filter(line=>line.includes(' runtime.process.exit ') && line.includes('afterReady=true'));
 if (!stops.length || exits.length<stops.length || exits.some(line=>!line.includes('code=0 signal=none'))) {
  throw Error('A resident Runtime did not exit cleanly with a modified worktree');
 }
 report.checks.push('changed worktree preserved and all resident Runtimes exited normally');
}

async function run(){
 await Promise.all(['workspace','user-data','isolated-home'].map(p=>mkdir(join(temp,p),{recursive:true})));
 // Match Desktop's canonical workspace identity before calling the low-level
 // SessionManager fixture API (Bun sync realpath retains Windows 8.3 names).
 const workspace=await realpath(join(temp,'workspace')), transferFile=join(temp,'session-transfer.tar');
 await writeFile(join(workspace,'fixture.txt'),'Isolated Studio GUI acceptance workspace.\n');
 for(const args of [['init','-q','-b','main'],['add','.'],['commit','-qm','acceptance fixture']])execFileSync('git',['-c','user.name=Studio Acceptance','-c','user.email=acceptance@example.test',...args],{cwd:workspace,windowsHide:true,stdio:'pipe'});
 await mkdir(output,{recursive:true});
 const desktop=join(root,'apps/desktop');
 const version=JSON.parse(await readFile(join(root,'omp-patch/patches/series.json'),'utf8')).patchsetVersion;
 const upstreamVersion=JSON.parse(await readFile(join(root,'omp-patch/vendor/oh-my-pi/packages/coding-agent/package.json'),'utf8')).version;
 const runtime=upstreamVersion+'-'+version;
 const keys=defaultRuntimeKeysDirectory();
 const trustedPublicKey=process.env.OMP_RUNTIME_TRUSTED_PUBLIC_KEY??join(keys,'trusted-public.pem');
 const signingKeyId=process.env.OMP_RUNTIME_SIGNING_KEY_ID??(await readFile(join(keys,'key-id.txt'),'utf8')).trim();
 const platform=resolveTargetPlatform();
 const isolatedHome=join(temp,'isolated-home');
 // Windows shell known-folder APIs resolve through USERPROFILE, not APPDATA.
 // Packaged Electron must see the same existing directories as the Host.
 const roaming=process.platform==='win32'?join(isolatedHome,'AppData','Roaming'):join(temp,'roaming');
 const local=process.platform==='win32'?join(isolatedHome,'AppData','Local'):join(temp,'local');
 const knownFolders=process.platform==='win32'?['Desktop','Documents','Downloads','Pictures']:[];
 await Promise.all([roaming,local,...knownFolders.map(name=>join(isolatedHome,name))].map(path=>mkdir(path,{recursive:true})));
 report.platform=platform;
 if(process.platform==='darwin'&&process.env.OMP_E2E_PACKAGED_EXE){
  const paths=resolveDesktopPaths({platform:'darwin',homedir:isolatedHome});
  await mkdir(paths.stateRoot,{recursive:true});
  await writeFile(moveToApplicationsMarkerPath(paths.stateRoot),'acceptance: Not Now');
  report.firstInstallScope='Normal Not Now preference seeded in isolated profile; native move dialog excluded';
 }
 await writeFile(join(temp,'bootstrap.cjs'),[
  "const {app,dialog}=require('electron');",
  'app.getAppPath=()=>'+JSON.stringify(desktop)+';',
  "app.setPath('appData',"+JSON.stringify(roaming)+');',
  "app.setPath('userData',"+JSON.stringify(join(temp,'user-data'))+');',
  ...knownFolders.map(name=>'app.setPath('+JSON.stringify(name.toLowerCase())+','+JSON.stringify(join(isolatedHome,name))+');'),
  'dialog.showOpenDialog=async(...args)=>({canceled:false,filePaths:[args.at(-1)?.properties?.includes("openDirectory")?'+JSON.stringify(workspace)+':'+JSON.stringify(transferFile)+']});',
  'dialog.showSaveDialog=async()=>({canceled:false,filePath:'+JSON.stringify(transferFile)+'});',
  'import('+JSON.stringify(pathToFileURL(join(desktop,'dist/src/main.js')).href)+');',
 ].join('\n'));
 await writeFile(join(temp,'package.json'),JSON.stringify({name:'omp-gui-acceptance',version:'0.1.7',main:'bootstrap.cjs'}));
 const env={...process.env,HOME:isolatedHome,USERPROFILE:isolatedHome,APPDATA:roaming,LOCALAPPDATA:local,PI_CONFIG_DIR:relative(isolatedHome,join(temp,'native-config')),XDG_CONFIG_HOME:join(temp,'xdg-config'),XDG_DATA_HOME:join(temp,'xdg-data'),XDG_CACHE_HOME:join(temp,'xdg-cache'),XDG_STATE_HOME:join(temp,'xdg-state'),OMP_ARTIFACT_DIR:process.env.OMP_ARTIFACT_DIR??join(root,'packages/runtime-installer/dist/artifacts',platform,runtime),OMP_RUNTIME_TRUSTED_PUBLIC_KEY:trustedPublicKey,OMP_RUNTIME_SIGNING_KEY_ID:signingKeyId,DO_NOT_TRACK:'1'};
 for(const key of ['ELECTRON_RUN_AS_NODE','OMP_SIGNING_SECRET','OMP_RUNTIME_SIGNING_KEY','OMP_RUNTIME_SIGNING_PRIVATE_KEY','GH_TOKEN','GITHUB_TOKEN','OMP_RENDERER_DEV_URL','PI_CODING_AGENT_DIR','OMP_DAEMON_DIR','OMP_DAEMON_TCP'])delete env[key];
 delete env.OMP_PRODUCTION_PREVIEW_STATE;
 env.OMP_WORKTREE_DIR=join(temp,'worktrees');
 logsRoot=resolveDesktopPaths({platform:process.platform,homedir:isolatedHome,env}).logsRoot;
 // Populate a disposable native transcript without making a model request.
 const seedSource=[
  'import {SessionManager} from '+JSON.stringify(pathToFileURL(join(root,'omp-patch/vendor/oh-my-pi/packages/coding-agent/src/session/session-manager.ts')).href)+';',
  'const m=SessionManager.create('+JSON.stringify(workspace)+',undefined,undefined,{studioOrigin:"studio-host"});',
  'm.appendMessage({role:"user",content:"Private acceptance fixture 87419",timestamp:Date.now()});',
  'm.appendMessage({role:"assistant",content:[{type:"text",text:"Acceptance fixture reply"}],api:"openai-completions",provider:"test",model:"fixture",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:"stop",timestamp:Date.now()});',
  'await m.flush();await m.setSessionName("Session transfer acceptance","user");await m.flush();const id=m.getSessionId();await m.close();process.stdout.write(id);',
 ].join('\n');
 const transferSessionId=startupOnly?undefined:execFileSync(findBun(),['-e',seedSource],{cwd:join(root,'omp-patch/vendor/oh-my-pi'),env,encoding:'utf8',windowsHide:true}).trim();
 if(!startupOnly&&!/^[a-zA-Z0-9_-]+$/.test(transferSessionId))throw Error('Invalid acceptance session identity');
 const packaged=process.env.OMP_E2E_PACKAGED_EXE;
 if(packaged)delete env.OMP_ARTIFACT_DIR;
 console.log('Launching Electron for '+platform);
 app=await _electron.launch({executablePath:packaged??require('electron'),args:packaged?['--user-data-dir='+join(temp,'user-data')]:[temp],cwd:join(temp,'workspace'),env,timeout:60000});
 let loggedBytes=0;for(const stream of [app.process().stdout,app.process().stderr])stream?.on('data',chunk=>{loggedBytes+=chunk.length;if(loggedBytes<=2*1024*1024)void appendFile(join(output,'electron.log'),chunk).catch(()=>{});});
 page=await app.firstWindow({timeout:30000});page.setDefaultTimeout(20000);
 await page.setViewportSize({width:1024,height:684});
 report.viewport='1024x684, panels open';
 console.log('Electron window ready');
 if(packaged)await app.evaluate(({dialog},{workspace,transferFile})=>{
  dialog.showOpenDialog=async(...args)=>({canceled:false,filePaths:[args.at(-1)?.properties?.includes('openDirectory')?workspace:transferFile]});
  dialog.showSaveDialog=async()=>({canceled:false,filePath:transferFile});
 },{workspace,transferFile});
 await page.waitForFunction(()=>!!window.ompStudio&&document.readyState==='complete'&&!!document.getElementById('root'));
 await page.evaluate(()=>{localStorage.setItem('omp.appSettings',JSON.stringify({language:'zh',startupPage:'home'}));localStorage.setItem('omp.previewMode','0');localStorage.setItem('omp.startupNotice.dismissed','incomplete-v1');localStorage.setItem('omp.onboarding.completed','workbench-0.2.0');});
 await page.reload();
 // The workbench can be interactive while the bundled Runtime is still being verified.
 if(!earlySession)await waitForStartup();
 await page.getByRole('button',{name:/打开本地文件夹|Open local folder/i}).first().click({timeout:120000});
 const projects=await until(()=>query('projects.list'),r=>r.workspaces.some(w=>w.active),'workspace');
 // The picker belongs to the mounted conversation. The acceptance commands
 // below use their own root view, which also needs an explicit selection.
 await command('workspace.open',{workspaceId:projects.activeWorkspaceId});
 report.sessionStartStage=await page.evaluate(async()=>(await window.ompStudioStartup.getSnapshot())?.stage);
 const requested=Date.now();
 // Only the deliberate cold-start race uses the application's normal 120s receipt budget.
 await command('session.create',{},earlySession?120000:undefined);
 report.sessionReceiptMs=Date.now()-requested;
 if(earlySession)await waitForStartup();
 const environment=await until(()=>query('environment.get'),r=>r.runtime.status==='connected','Runtime');
 if(environment.runtime.runtimeVersion!==runtime||environment.runtime.classification!=='managed')throw Error('Wrong Runtime');
 report.runtime=environment.runtime.runtimeVersion;
 console.log('Authenticated Runtime '+report.runtime);
 if(packaged){
  const terminal=await page.evaluate(()=>window.ompStudioTerminal.create({cols:80,rows:24}));
  await page.evaluate(id=>window.ompStudioTerminal.dispose(id),terminal.id);
  report.checks.push('packaged application and native PTY creation/disposal');
 }
 if(startupOnly){
  report.checks.push('project, session and managed Runtime handshake');
  await capture('startup');
  return;
 }
 const session=await query('session.state');
 const forSession=(sessionId,contextId)=>(name,input={})=>command(name,{sessionId,...input},undefined,contextId);
 const invoke=forSession(session.sessionId);
 if(!worktreeOnly){
 const caps=await query('capabilities.get');
 const required = [
  'disassembler.status', 'resource.read', ...RUNTIME_QUEUE_KINDS, 'session.tier.get', 'session.skills.list', 'agent.btw.read',
  'preferences.features.get', 'accounts.pool.options', 'models.compaction.preview', 'session.portability.prepare', 'maintenance.compression.scan',
  'worktrees.session.create', 'mode.plan.review.details', 'composer.predictions',
  'mode.precise.enter', 'mode.precise.exit', 'composer.audio', 'composer.attachment.read', 'btw.aside', 'models.presets.clear',
  'interaction.search.read', 'live.webrtc.connect', 'live.audio.prepare',
  'session.modelRoles.get', 'models.doses.get', 'models.instructions.list', 'accounts.reset.redeem', 'agent.stop', 'session.handoff.local.save',
 ];
 const available = new Set(caps.capabilities.filter(cap => cap.grade !== 'unavailable').map(cap => cap.id));
 const missing = required.filter(id => !available.has(id));
 if (missing.length) throw Error('Missing Runtime capabilities: ' + missing.join(', '));
 report.checks.push('signed managed Runtime handshake and capability negotiation');
 const featureSettings=(await invoke('preferences.features.get')).result;
 if(featureSettings.settings.find(row=>row.key==='composer.predictions')?.value!==false)throw Error('Message prediction must default to off');
 await invoke('preferences.features.set',{key:'retry.fallbackOn',value:'usage-limit',scope:'session'});
 await invoke('preferences.features.clearOverride',{key:'retry.fallbackOn'});
 await invoke('accounts.pool.options');await invoke('mode.plan.review.details');await invoke('maintenance.compression.scan');
 report.checks.push('new settings, opt-in prediction default, account inventory and non-mutating compression scan');
 const worktree=(await invoke('worktrees.session.create',{branch:'wt/gui-acceptance',keepChanges:false})).result;
 const removal=(await invoke('worktrees.session.remove.prepare',{id:worktree.worktree.id})).result;
 if(!(await invoke('worktrees.session.remove.apply',{token:removal.token})).result.removed)throw Error('Isolated worktree was not removed');
 report.checks.push('native worktree creation, desktop workspace registration, reviewed removal');
 const packed=(await invoke('session.portability.pack',{targetSessionId:transferSessionId})).result;
 const saved=await page.evaluate(artifactId=>window.ompStudioChrome.exportArtifact({artifactId}),packed.asset.artifactId);
 if(!saved.ok||saved.cancelled)throw Error('Cannot export acceptance session archive');
 const picked=await page.evaluate(sessionId=>window.ompStudioChrome.importArtifact({kind:'export',sessionId}),session.sessionId);
 if(!picked.ok||!picked.artifact)throw Error('Cannot select acceptance session archive');
 const importPreview=(await invoke('session.portability.prepare',{artifactId:picked.artifact.artifactId})).result;
 if(!importPreview.conflicts)throw Error('Archive collision was not detected');
 const imported=(await invoke('session.portability.import',{token:importPreview.token})).result;
 if(imported.mode!=='forked'||imported.sessionId===transferSessionId||!imported.workspaceId)throw Error('Import did not preserve the source as a separate session');
 const recovered=(await invoke('session.portability.status')).result;
 if(recovered.imported?.workspaceId!==imported.workspaceId)throw Error('Import result was not recoverable after refresh');
 await invoke('session.portability.anonymize',{targetSessionId:transferSessionId});
 report.checks.push('native archive export, private desktop transfer, collision-preserving import, recoverable result and anonymous export');
 for(const name of ['disassembler.status','session.queue.get','session.tier.get','session.skills.list']){const value=await invoke(name);if(name==='disassembler.status')report.disassembler=value;report.checks.push(name);}
 await invoke('resource.read',{uri:'omp://'});
 const dashboard=await query('stats.dashboard');
 if(!dashboard.available||!dashboard.url)throw Error(dashboard.reason??'Statistics dashboard unavailable');
 report.checks.push('resources and live statistics dashboard');
 const editor=page.locator('.composer-region [contenteditable="true"]').first();await editor.fill('unsent draft ');
 const cdp=await page.context().newCDPSession(page);
 await cdp.send('Input.imeSetComposition',{text:'中文输入',selectionStart:4,selectionEnd:4});
 await cdp.send('Input.insertText',{text:'中文输入'});
 if(!(await editor.innerText()).includes('中文输入'))throw Error('Composition lost');
 await editor.press('Escape');if((await query('session.state')).isStreaming)throw Error('Draft submitted');
 report.checks.push('Chromium IME composition and Escape; unsent draft did not submit');await capture('real-composer');
 for(const preview of [false,true])for(const route of ['statistics','capabilities','settings','model-config','agent-hub','history','diagnostics','evaluation']){
  console.log((preview?'Preview ':'Real ')+route);
  await page.evaluate(({preview,route})=>{localStorage.setItem('omp.previewMode',preview?'1':'0');localStorage.setItem('omp.lastRoute',route);},{preview,route});
  const routeUrl=new URL(page.url());routeUrl.search=preview?'?preview=1':'';
  await page.goto(routeUrl.href);await page.waitForFunction(()=>!!window.ompStudio);await page.waitForTimeout(800);
  if(preview){
   await page.locator('html[data-preview]').waitFor({state:'attached'});
   if(await page.locator('html').getAttribute('data-preview')!=='on')throw Error('Expected an isolated preview surface');
  }
  if(route==='agent-hub'){
   // Home and tool-free Chat do not have the Agent workbench toolbar.
   await page.locator('.app-rail-btn[data-route="home"]').waitFor();
   await page.keyboard.press('ControlOrMeta+k');
   await page.locator('.cmdk [role="combobox"]').fill('Agent Hub');
   await page.locator('[data-cmdk-id="page-hub"]').click();
   await page.locator('.page-body[data-route="agent-hub"]').waitFor();
  }else{
   await page.getByRole('button',{name:/^统计$|^Statistics$/}).click();
   if(route!=='statistics'){
    if(['capabilities','settings','model-config','history'].includes(route))await page.locator('.app-rail-btn[data-route="'+route+'"]').click();
    else await page.locator('nav.page-nav [data-nav="'+route+'"]:not([aria-hidden="true"])').click();
   }
  }
  if(route==='statistics'){
   if(preview)await page.locator('.stats-demo').waitFor();
   else{
    await page.locator('iframe.stats-frame-body').waitFor();
    await page.locator('.stats-overlay').waitFor({state:'hidden'});
    if(!(await query('stats.dashboard',{probeOnly:true})).available)throw Error('Statistics dashboard stopped responding');
   }
  }
  if(route==='model-config'){
   await page.locator('#mcTabRoles').click();
   await page.getByRole('region',{name:/模型压缩阈值|Model compaction thresholds/}).scrollIntoViewIfNeeded();
   await capture((preview?'preview-':'real-')+'model-compaction');
   await page.locator('#mcTabSubagents').click();
   await page.locator('#mcPanelSubagents .sa-card-main').filter({has:page.getByText('reviewer',{exact:true})}).click();
   await page.getByRole('region',{name:/账号使用策略|Account rules/}).scrollIntoViewIfNeeded();
  }
  if(route==='settings'){
   await page.locator('#setTab-tasks').click();
   await page.getByRole('region',{name:/^会话 Worktree$|^Session worktrees$/}).scrollIntoViewIfNeeded();
  }
  if(route==='history'){
   await page.getByRole('tab',{name:/迁移与导出|Transfer & export/}).click();
   if(preview){await page.getByRole('button',{name:/选择 OMP 会话包|Choose an OMP archive/}).click();await page.getByRole('button',{name:/^确认导入$|^Confirm import$/}).waitFor();}
  }
  if(route==='diagnostics'){
   await page.getByRole('tab',{name:/会话与维护|Sessions and maintenance/}).click();
   await page.getByRole('region',{name:/会话存储压缩|Session storage compression/}).scrollIntoViewIfNeeded();
   if(preview){await page.getByRole('button',{name:/扫描候选文件|Scan candidates/}).click();await page.getByRole('button',{name:/压缩这些文件|Compress these files/}).waitFor();}
  }
  if(route==='evaluation')await page.getByRole('tab',{name:/模型评判|Judgments/}).click();
  if(route==='capabilities'){
   await page.locator('#capTab-disassembler').click();
   await page.getByRole('heading',{name:/Disassembler|反汇编/}).waitFor();
   if(preview){
    await page.getByRole('button',{name:/^修改数据库$|^Edit database$/}).click();
    await page.getByRole('combobox',{name:/IDA 操作|IDA action/}).click();
    await page.getByRole('option',{name:/^保存数据库$|^Save database$/}).click();
    await page.getByRole('button',{name:/^检查操作$|^Review operation$/}).click();
    const review=page.getByRole('dialog',{name:/确认反汇编操作|Confirm disassembler operation/});
    await review.getByRole('button',{name:/^返回$|^Back$/}).click();
    await page.getByRole('dialog',{name:/^修改数据库$|^Edit database$/}).getByRole('button',{name:/^返回$|^Back$/}).click();
   }
  }
  await capture((preview?'preview-':'real-')+route);report.checks.push((preview?'preview':'real')+' '+route);
 }
 const previewUrl=new URL(page.url());previewUrl.search='?preview=1';await page.goto(previewUrl.href);
 await page.locator('.app-rail-btn[data-route="workbench"]').click();
 // Only visible rows of the project directory are mounted at the compact viewport.
 const directory = page.locator('#projectList');
 const reviewThread = directory.getByRole('button', { name: /Mermaid 全屏缩放计划与交互确认|Mermaid fullscreen zoom plan/ }).first();
 await directory.getByRole('button', { name: /omp-web/ }).first().waitFor();
 while (!(await reviewThread.count())) {
  const advanced = await directory.evaluate(async list => {
   const start = list.scrollTop;
   list.scrollBy({ top: list.clientHeight * 0.75, behavior: 'instant' });
   await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
   return list.scrollTop > start;
  });
  if (!advanced) break;
 }
 await reviewThread.click();
 const deck=page.getByRole('region',{name:'待处理的审批与提问（演示）'});
 await deck.getByRole('button',{name:/批准并执行|Approve and execute/}).click();
 const note=deck.getByRole('textbox',{name:/^附注：做成设置项/});
 const removeImage=deck.getByRole('button',{name:'移除图片 1',exact:true});
 const addNote=async text=>{
  await deck.getByRole('button',{name:/^添加附注：做成设置项/}).click();
  await note.fill(text);
  // Native forms accept pasted files on the selected option's note.
  await note.evaluate(element=>{
   const bytes=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5V8AAAAASUVORK5CYII='),c=>c.charCodeAt(0));
   const clipboardData=new DataTransfer();
   clipboardData.items.add(new File([bytes],'note.png',{type:'image/png'}));
   element.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,clipboardData}));
  });
  await removeImage.waitFor();
 };
 await addNote('First question note @pack');
 await page.getByRole('option', { name: 'package.json', exact: true }).waitFor();
 await note.press('Tab');
 const firstNote = await note.inputValue();
 if (firstNote.trim() !== 'First question note @package.json') throw Error('File completion did not preserve the note');
 const deckBox=await deck.boundingBox();const nextBox=await deck.getByRole('button',{name:'下一个请求',exact:true}).boundingBox();
 if(!deckBox||!nextBox||nextBox.x<deckBox.x-1||nextBox.x+nextBox.width>deckBox.x+deckBox.width+1||nextBox.y<deckBox.y-1)throw Error('Ask navigation is outside the visible deck');
 await deck.getByRole('button',{name:'下一个请求',exact:true}).click();
 await deck.locator('.dk-cell-out').waitFor({state:'detached'});
 await addNote('Second question note');
 await deck.getByRole('button',{name:'上一个请求',exact:true}).click();
 await deck.locator('.dk-cell-out').waitFor({state:'detached'});
 if(await note.inputValue()!==firstNote)throw Error('Ask ownership mismatch');
 await removeImage.click();
 await removeImage.waitFor({state:'hidden'});
 await capture('preview-ask-images');report.checks.push('Electron form image paste, file completion, per-question notes, navigation and removal');
 await page.evaluate(()=>localStorage.setItem('omp.previewMode','0'));
 const realUrl=new URL(page.url());realUrl.search='';await page.goto(realUrl.href);
 await page.locator('html:not([data-preview="on"])').waitFor({state:'attached'});
 }
 // The original workspace is already registered, including when startup restored the workbench.
 await page.locator('.app-rail-btn[data-route="workbench"]').first().click();
 await invoke('preferences.features.set',{key:'worktree.onStart',value:'ask',scope:'global'});
 report.worktreeStartPolicy=(await invoke('worktrees.session.startPolicy')).result;
 if(report.worktreeStartPolicy.policy!=='ask')throw Error('Worktree start policy did not persist');
 const project = page.locator('#projectList .project-head-row').filter({ has: page.locator('.p-name', { hasText: /^workspace$/ }) });
 // A new chat stays a local draft until it needs a session. Attaching a
 // short silent WAV binds it to the Runtime without submitting a model request.
 // PCM, 16 kHz mono, 100 ms of silence after the 44-byte header.
 const wav = Buffer.alloc(44 + 3200);
 Buffer.from('52494646a40c000057415645666d74201000000001000100803e0000007d00000200100064617461800c0000','hex').copy(wav);
 const composer = page.locator('.composer-region:visible .chip-composer').filter({has:page.locator('#composerInput')});
 const audio = composer.locator('.cm-chip-audio[data-chip]');
 const choice = page.getByRole('dialog',{name:/新会话工作区|New session workspace/});
 async function prepareDraft(name) {
  await project.hover();
  await project.getByRole('button', {name:/在此项目下新建会话|New chat in this project/}).click();
  await page.locator('.ctx-project-switch:visible').filter({hasText:'workspace'}).waitFor();
  await page.locator('.ctx-git-switch:visible').filter({hasText:'main'}).waitFor();
  await audio.waitFor({state:'hidden'});
  await composer.locator('input[type=file]').setInputFiles({name, mimeType:'audio/wav',buffer:wav});
  await choice.waitFor({timeout:150000});
 }
 await prepareDraft('current.wav');
 await capture('real-worktree-start-choice');
 await choice.getByRole('button',{name:/留在当前工作区|Stay in this workspace/}).click();
 await audio.waitFor({timeout:90000});
 await page.locator('.ctx-git-switch:visible').filter({hasText:'main'}).waitFor();
 await page.locator('#projectList').getByText('current.wav',{exact:true}).first().waitFor();
 await capture('real-audio-draft');
 await prepareDraft('isolated.wav');
 await choice.getByRole('button',{name:/创建并进入|Create and open/}).click();
 await choice.waitFor({state:'hidden'});
 await page.locator('.ctx-git-switch:visible').filter({hasText:/wt\//}).waitFor({timeout:150000});
 await audio.waitFor({timeout:30000});
 const created = await invoke('worktrees.session.list');
 const owned = created.result.worktrees.find(row => !row.missing && row.branch.startsWith('wt/'));
 if (!owned || owned.dirty || !existsSync(owned.directory)) throw Error('New worktree session is not an isolated clean checkout');
 const registered = (await query('projects.list')).workspaces.find(row => relative(row.root,owned.directory) === '');
 if (!registered) throw Error('New worktree was not registered as a workspace');
 await page.locator('.ctx-project-switch:visible').filter({hasText:registered.name}).waitFor();
 await page.locator('.ctx-git-switch:visible').filter({hasText:owned.branch}).waitFor();
 // The original project can list the worktree without owning its active session.
 const resident = await until(
  async () => (await query('residents.list')).residents.find(row => row.workspaceId === registered.workspaceId),
  row => row?.phase === 'idle', 'idle worktree session',
 );
 const {workspaceId,sessionId} = resident;
 const contextId = await page.evaluate(scope => window.ompStudio.openContext(scope), {workspaceId,sessionId});
 try {
  await page.evaluate(id => window.ompStudio.bootstrap(id), contextId);
  const inWorktree = forSession(sessionId,contextId);
  const current = (await inWorktree('worktrees.session.list')).result;
  if (!current.worktrees.some(row => row.current && row.id === owned.id && !row.dirty)) throw Error('Active session does not own the new worktree');
  if ((await inWorktree('worktrees.session.startPolicy')).result.eligible !== false) throw Error('New worktree would recursively create another worktree');
  await inWorktree('preferences.features.set',{key:'worktree.onExit',value:'remove',scope:'global'});
 } finally {
  await page.evaluate(id => window.ompStudio.close(id), contextId);
 }
 report.checks.push('worktree project selection and branch display match the active Runtime workspace');
 if (dirtyWorktree) {
  const target = await realpath(owned.directory);
  if (dirname(target) !== await realpath(env.OMP_WORKTREE_DIR)) throw Error('Expected an isolated test worktree');
  await writeFile(join(target,dirtyFile),dirtyText,{flag:'wx'});
 }
 report.worktreeExitPath=owned.directory;
 await capture('real-worktree-session');
 report.checks.push('fresh-session worktree prompt, continue-here choice, create/open flow, audio draft and recursion guard');
 if(!worktreeOnly)report.imeScope='CDP composition integration; physical OS IME not manually tested';
}
try{
 await run();
 report.status='passed';
}catch(error){report.status='failed';report.error=String(error);process.exitCode=1;if(page)await capture('failure').catch(()=>{});}
finally{
 if(app){let timer;const child=app.process();try{await Promise.race([app.close().catch(error=>{report.status='failed';report.cleanupError=String(error);process.exitCode=1;}),new Promise(resolve=>{timer=setTimeout(()=>{report.status='failed';report.cleanupError='Electron did not close within 10 seconds';process.exitCode=1;child.kill('SIGKILL');resolve();},10000);})]);}finally{clearTimeout(timer);}}
 if(report.status==='passed'&&report.worktreeExitPath) {
  try { await checkWorktreeExit(report.worktreeExitPath); }
  catch(error) { report.status='failed';report.cleanupError=String(error);process.exitCode=1; }
 }
 if(report.status==='failed')report.predictionDiagnostics=await predictionDiagnostics(temp);
 await writeFile(join(output,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}
