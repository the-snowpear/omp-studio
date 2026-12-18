import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { connectRemoteServices } from "../src/remote/connected-services.js";
import { LocalCredentialVault } from "../src/remote/local-vault.js";
import { RemotePeer, REMOTE_PROTOCOL_VERSION } from "../src/remote/wire.js";
import { SshRemoteTransport } from "../src/remote/transport.js";
import type { RemoteProvisioning } from "../src/remote/provisioning.js";
import { tmpdir } from "node:os";
import { test } from "node:test";
import type { WorkspaceId } from "@omp-studio/client-contract";
import { RemoteConnectionManager } from "../src/remote/manager.js";
import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";

test("saved SSH profiles survive restart without storing credentials or a live selection", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-profiles-"));
  try {
    const path = join(root, "connections.json");
    const manager = new RemoteConnectionManager(path, root);
    const profile = await manager.save({ name: "Windows build", host: "build", platform: "win32", port: 2222 });
    const next = new RemoteConnectionManager(path, root);
    const inventory = await next.list();
    assert.equal(inventory.profiles[0]?.host, "build");
    assert.equal(inventory.profiles[0]?.port, 2222);
    assert.equal(next.activeId, null);
    assert.throws(() => next.get(profile.id), /SSH is disconnected/);
    assert.equal((await readFile(path, "utf8")).includes("password"), false);
    await next.remove(profile.id);
    assert.equal((await new RemoteConnectionManager(path, root).list()).profiles.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SSH profiles reject inline passwords without persisting or reporting them", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-inline-auth-"));
  try {
    const path = join(root, "connections.json");
    const manager = new RemoteConnectionManager(path, root);
    for (const host of ["dev:example-secret@build", "ssh://dev:example-secret@[2001:db8::1]"]) {
      await assert.rejects(manager.save({ host, name: host }), (error: Error) => {
        assert.match(error.message, /cannot include passwords|不能带密码/);
        assert.equal(error.message.includes("example-secret"), false);
        return true;
      });
    }
    const supported = ["dev@build", "2001:db8::1", "dev@[2001:db8::1]", "ssh://dev@[2001:db8::1]:2222"];
    for (const host of supported) await manager.save({ host, name: host });
    assert.deepEqual((await manager.list()).profiles.map(profile => profile.host), supported);
    assert.equal((await readFile(path, "utf8")).includes("example-secret"), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("profile proxies cannot persist credentials or connect with a stripped legacy proxy", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-proxy-auth-"));
  const previousLocale = getDesktopLanguage();
  try {
    setDesktopLanguage("en");
    const path = join(root, "connections.json");
    const profile = { id: "build", host: "build", name: "Build", networkMode: "local-only" as const };
    const credentialsUrl = "socks5h://example-user:example-proxy-password@proxy.example:1080";
    const manager = new RemoteConnectionManager(path, root);
    const safeError = (error: Error) => {
      assert.match(error.message, /system proxy/);
      assert.equal(error.message.includes("example-proxy-password"), false);
      return true;
    };
    await assert.rejects(manager.save({ host: profile.host, name: profile.name, localProxyUrl: credentialsUrl }), safeError);
    assert.deepEqual((await manager.list()).profiles, []);

    await writeFile(path, JSON.stringify([{ ...profile, localProxyUrl: credentialsUrl }]));
    let networkAttempts = 0;
    const unexpectedConnection = async (): Promise<never> => {
      networkAttempts++;
      throw new Error("Unexpected connection attempt");
    };
    const services = { probeRemote: unexpectedConnection, deployRemote: unexpectedConnection, attachRemote: unexpectedConnection, createPasswordAuthentication: unexpectedConnection };
    const legacy = new RemoteConnectionManager(path, root, services);
    const loaded = await legacy.list();
    assert.equal(loaded.profiles[0]?.localProxyUrl, undefined);
    assert.equal(loaded.statuses[0]?.state, "failed");
    setDesktopLanguage("zh");
    assert.match((await legacy.list()).statuses[0]?.message ?? "", /系统代理/);
    setDesktopLanguage("en");
    assert.match((await legacy.list()).statuses[0]?.message ?? "", /system proxy/);
    setDesktopLanguage("zh");
    assert.match((await legacy.list()).statuses[0]?.message ?? "", /系统代理/);
    setDesktopLanguage("en");
    assert.equal((await readFile(path, "utf8")).includes("example-proxy-password"), false);
    await assert.rejects(legacy.connect(profile.id), safeError);

    const restarted = new RemoteConnectionManager(path, root, services);
    await assert.rejects(restarted.connect(profile.id), safeError);
    assert.equal(networkAttempts, 0);
    const safeUrl = "socks5h://proxy.example:1080";
    assert.equal((await restarted.save({ ...profile, localProxyUrl: safeUrl })).localProxyUrl, safeUrl);
    assert.equal((await restarted.list()).statuses[0]?.state, "disconnected");
  } finally {
    setDesktopLanguage(previousLocale);
    await rm(root, { recursive: true, force: true });
  }
});

test("remote bookmarks survive restart and profile edits until forgotten or the target changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-remote-bookmarks-"));
  try {
    const path = join(root, "connections.json");
    const ssh = { id: "build", name: "dev@build", host: "dev@build" };
    const wsl = { id: "wsl-Ubuntu", name: "Ubuntu", host: "Ubuntu", kind: "wsl", distro: "Ubuntu" };
    const sampleSecrets = {
      password: "example-ssh-password",
      privateKey: "example-ssh-key",
      askpassTicket: "example-askpass-ticket",
      token: "example-auth-token",
    };
    const legacyHost = "dev:example-inline-password@build";
    const bookmark = { workspaceId: "project" as WorkspaceId, name: "Compile Tools", root: "/srv/tools", lastOpenedAt: "2026-12-11T08:00:00.000Z" };
    await writeFile(path, JSON.stringify([
      { ...ssh, host: legacyHost, name: legacyHost, ...sampleSecrets },
      { ...wsl, workspaces: [
        { ...bookmark, ...sampleSecrets },
        { ...bookmark, name: "Duplicate" },
        { workspaceId: "missing-root", name: "Invalid" },
        { workspaceId: "relative", name: "Invalid", root: "relative/path" },
        null,
      ] },
    ]));
    const manager = new RemoteConnectionManager(path, root);
    const initial = await manager.list();
    assert.deepEqual(initial.profiles[0], { ...ssh, workspaces: [] });
    assert.deepEqual(initial.profiles[1]?.workspaces, [bookmark]);
    const migrated = await readFile(path, "utf8");
    for (const secret of [...Object.values(sampleSecrets), "example-inline-password"]) assert.equal(migrated.includes(secret), false);
    assert.deepEqual(JSON.parse(migrated), initial.profiles);
    const oldDate = new Date("2020-01-01T00:00:00.000Z");
    await utimes(path, oldDate, oldDate);
    const timestamp = (await stat(path)).mtimeMs;
    await new RemoteConnectionManager(path, root).list();
    assert.equal((await stat(path)).mtimeMs, timestamp);

    let changes = 0;
    manager.onChanged(() => { changes++; });
    const row = { ...bookmark, active: true, ...sampleSecrets };
    const model = { workspaces: [row], activeWorkspaceId: row.workspaceId };
    await manager.syncWorkspaces(ssh.id, model);
    await manager.syncWorkspaces(ssh.id, model);
    assert.equal(changes, 1);
    await manager.rememberDirectory(ssh.id, bookmark.root);
    await manager.save({ ...ssh, name: "Build (renamed)" });
    const contents = await readFile(path, "utf8");
    for (const secret of Object.values(sampleSecrets)) assert.equal(contents.includes(secret), false);

    const next = new RemoteConnectionManager(path, root);
    const inventory = await next.list();
    assert.deepEqual(inventory.profiles.map(profile => profile.workspaces), [[bookmark], [bookmark]]);
    assert.equal(next.profile(ssh.id).lastDirectory, bookmark.root);
    await next.save({ ...ssh, host: "other-host" });
    assert.deepEqual(next.profile(ssh.id).workspaces, []);
    assert.equal(next.profile(ssh.id).lastDirectory, undefined);

    const offline = new RemoteConnectionManager(path, root);
    await offline.forgetWorkspace(wsl.id, bookmark.workspaceId);
    const reloaded = new RemoteConnectionManager(path, root);
    assert.deepEqual((await reloaded.list()).profiles.map(profile => profile.workspaces), [[], []]);
    await reloaded.remove(wsl.id);
    assert.deepEqual((await new RemoteConnectionManager(path, root).list()).profiles.map(profile => profile.id), [ssh.id]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

for (const kind of ["ssh", "wsl"] as const) test(kind + " confirms and provisions before bootstrap; skipping and unattended reattachment stay usable", {timeout:15000}, async t => {
  const root = await mkdtemp(join(tmpdir(),"remote-managed-"));
  const calls: string[] = [];
  const snapshots: RemoteProvisioning[] = [];
  const peers: RemotePeer[] = [];
  let supported = true;
  const vault = new LocalCredentialVault({agentDirectory:() => root,brokerFile:async () => join(root,"broker.json"),runtimeExecutable:async () => ""});
  vault.nativeKeys = async () => new Map([["magpie","native-secret"]]);
  await writeFile(join(root,"models.yml"), JSON.stringify({providers:{
    magpie:{baseUrl:"http://127.0.0.1:3425/v1",api:"openai-responses",apiKey:"host-secret"},
    second:{baseUrl:"https://localhost:4555/api",api:"openai-completions"},
    public:{baseUrl:"https://public.example/v1",api:"openai-completions"},
  }}));
  const manager: RemoteConnectionManager = new RemoteConnectionManager(join(root,"profiles.json"),root,{
    probeRemote:async () => ({platform:"linux",arch:"x64",home:"/home/test",node:"/bin/node",version:"22",root:"/remote"}),
    deployRemote:async () => ({entry:"/remote/host.mjs",state:"/remote/state",bundleVersion:"test"}),
    attachRemote:async (_profile,_env,_installation,_signal,_auth,_attachment,network) => {
      calls.push(network ? "channel" : "control");
      const a = new PassThrough(), b = new PassThrough();
      const server = new RemotePeer(a,b);
      peers.push(server);
      const transport = new SshRemoteTransport(new RemotePeer(b,a));
      transport.hello = { protocolVersion:REMOTE_PROTOCOL_VERSION, platform:"linux", arch:"x64", bundleVersion:"test",
        instanceId:"running", remoteTargetId:"installed", capabilities:supported ? ["modelGateway.v1"] : [] };
      server.handle(async (method,input) => {
        calls.push(method);
        if (method === "provisioning.apply") {
          snapshots.push(input as RemoteProvisioning);
          return {applied:true,runtimeRefresh:"not-needed"};
        }
        return {};
      });
      return transport;
    },
    createPasswordAuthentication:async () => { throw new Error("not needed"); },
  },root,undefined,{ connected:(id,remote,signal,report) =>
    connectRemoteServices(manager,id,remote,signal,report,vault,async () => "DIRECT") });
  t.after(async () => {
    await manager.close(); vault.close(); for (const peer of peers) peer.close();
    await rm(root,{recursive:true,force:true});
  });
  const {id} = await manager.save({kind,host:"dev",name:"Dev",...(kind === "wsl" && {distro:"Ubuntu"})});
  const first = manager.connect(id,undefined,undefined,true);
  for (let i=0;i<150 && !(await manager.list()).statuses[0]?.gatewayPrompt;i++) await delay(10);
  const review = await manager.gatewayCandidates(id);
  assert.equal(review.candidates.length,2);
  assert(review.candidates.every(item => item.state === "pending"));
  assert.deepEqual(calls,["control","channel","network.configure","provisioning.apply"]);
  assert.deepEqual(snapshots[0]?.settings.disabledProviders,["magpie","second"]);
  assert.doesNotMatch(JSON.stringify(snapshots[0]),/host-secret|native-secret|3425|4555/);
  assert.match(snapshots[0]!.modelsYml,/public\.example/);
  await manager.gatewayDecide(id,{version:review.version,decisions:[]});
  await first;
  assert(calls.indexOf("bootstrap") > calls.indexOf("provisioning.apply"));
  assert.equal((await manager.list()).statuses[0]?.state,"connected");
  await manager.disconnect(id);
  await manager.connect(id);
  assert.equal((await manager.list()).statuses[0]?.gatewayPrompt,undefined);
  assert.equal((await manager.list()).statuses[0]?.gateway?.[0]?.state,"pending");

  const current = await manager.gatewayCandidates(id);
  const selected = await manager.gatewayDecide(id,{version:current.version,decisions:[
    {providerId:"magpie",choice:"on-host"},{providerId:"second",choice:"disabled"},
  ]});
  assert.equal(selected.candidates[0]?.choice,"on-host");
  assert.doesNotMatch(JSON.stringify(selected),/secret|routeId|brokerToken/);
  assert.match(snapshots.at(-1)!.modelsYml,/gateway\.omp\.invalid/);
  assert.doesNotMatch(snapshots.at(-1)!.modelsYml,/host-secret|native-secret|3425/);
  const previous = snapshots.at(-1)!;
  await manager.disconnect(id);
  await manager.connect(id,undefined,undefined,true);
  assert.equal(snapshots.at(-1)?.modelsYml,previous.modelsYml);
  assert.notEqual(snapshots.at(-1)?.bindings?.[0]?.routeId,previous.bindings?.[0]?.routeId);
  assert.notEqual(snapshots.at(-1)?.brokerToken,previous.brokerToken);

  // A stale dialog must not cancel the accepted revocation while another vault read is in flight.
  let started!: () => void, resume!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  const gate = new Promise<void>(resolve => { resume = resolve; });
  vault.nativeKeys = async () => { started(); await gate; return new Map(); };
  const { version } = await manager.gatewayCandidates(id);
  const revoke = manager.gatewayDecide(id, { version, decisions: [{providerId:"magpie", choice:"disabled"}] });
  await reading;
  try {
    await assert.rejects(manager.gatewayDecide(id, {version, decisions:[{providerId:"magpie",choice:"on-target"}]}));
  } finally { resume(); }
  await revoke;
  assert.deepEqual(snapshots.at(-1)?.settings.disabledProviders, ["magpie", "second"]);
  assert.deepEqual(snapshots.at(-1)?.bindings, []);
  await manager.disconnect(id);
  const count = snapshots.length;
  supported = false;
  await assert.rejects(manager.connect(id),/Host/);
  assert.equal(snapshots.length,count);
  // A legacy peer may still receive the original public-only configuration.
  vault.nativeKeys = async () => new Map();
  await writeFile(join(root, "models.yml"), JSON.stringify({
    providers: { public: { baseUrl: "https://public.example/v1", api: "openai-completions" } },
  }));
  await manager.connect(id);
  assert.match(snapshots.at(-1)!.modelsYml, /public\.example/);
  assert.equal(snapshots.at(-1)!.bindings, undefined);
  await manager.disconnect(id);
  await manager.remove(id);
  assert.doesNotMatch(await readFile(join(root,"model-gateway.json"),"utf8"),/magpie|installed/);
});
