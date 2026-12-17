import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parse, stringify } from "yaml";
import { gatewayCatalog, type ModelSource, type ProviderDefinition } from "../src/remote/gateway-catalog.js";
import { GatewayDecisions } from "../src/remote/gateway-decisions.js";
import { projectModels, type ModelCredentials } from "../src/remote/gateway-projection.js";
import { LocalCredentialVault } from "../src/remote/local-vault.js";
import type { GatewayChoice, RemoteConnectionProfile } from "../src/remote/shared.js";

const ssh = { id: "a", host: "dev", name: "Build", platform: "linux", networkMode: "local-only" } as const;
const url = "http://127.73.1.1:3425/prefix/v1";
function source(definition: ProviderDefinition): ModelSource {
  return { models: { providers: { magpie: { baseUrl: url, api: "openai-responses", ...definition } } }, settings: {} };
}
const creds: ModelCredentials = {
  value: async raw => raw.startsWith("!") ? "command-result" : raw,
  nativeKeys: async () => new Map([["magpie", "old-native"], ["cloud", "normal-cloud"]]),
};
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "gateway-policy-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "access.json");
  const store = new GatewayDecisions(path);
  async function decide(data: ModelSource, choice: GatewayChoice, profile: RemoteConnectionProfile = ssh, target = "installation") {
    const { review } = await store.resolve(profile, target, data);
    return store.resolve(profile, target, data, { version: review.version, decisions: [{ providerId: "magpie", choice }] });
  }
  return { dir, path, store, decide };
}

test("local endpoints, wildcard binds and mixed or sensitive configurations never silently fall through", async t => {
  const { decide, path, store } = await fixture(t);
  const data = source({});
  for (const raw of ["http://LOCALHOST.:80/v1/", "https://127.255.0.2/v1", "http://[::1]:3425"]) {
    assert.equal(gatewayCatalog(source({ baseUrl:raw }))[0]?.restriction, undefined);
  }
  assert.equal(gatewayCatalog(source({ baseUrl:"https://example.org" })).length, 0);
  for (const [id, baseUrl] of Object.entries({
    ipv4:"http://0.0.0.0:3425", ipv6:"http://[::]:3425", user:"http://user:secret@localhost/v1",
    query:"http://127.0.0.1/v1?key=secret", other:"http://localhost:8080",
  })) data.models.providers[id] = { baseUrl, api: id === "other" ? "anthropic-messages" : "openai-completions" };
  data.models.providers.mixed = { baseUrl:"https://outside.example/v1", models:[{ id:"local", baseUrl:url }] };
  const original = await store.resolve(ssh, "installation", data);
  assert(original.review.migration);
  assert(original.review.candidates.every(c => c.state === "pending" && c.choice === "disabled"));
  assert.deepEqual(original.review.candidates.map(item => item.restriction),
    [undefined, "wildcard", "wildcard", "unsafe-url", "unsafe-url", "protocol", "mixed"]);
  for (const id of ["user","query","mixed","ipv4","other"])
    await assert.rejects(store.resolve(ssh, "installation", data, { version:original.review.version, decisions:[{providerId:id, choice:"on-host"}] }));
  assert.doesNotMatch(JSON.stringify(original.review) + await readFile(path,"utf8"), /secret|user:|key=/);
  const explicit = await decide(data, "disabled");
  assert.equal(explicit.review.candidates[0]?.state, "disabled");
  assert.equal(explicit.review.candidates[1]?.state, "pending");
});

test("parallel targets keep choices, scopes, credential views and effective YAML independent", async t => {
  const { store, decide, path } = await fixture(t);
  const data = source({ apiKey:"!key", headers:{ "X-Tenant":"!tenant" }, authHeader:true,
    models:[{id:"one",preferWebsockets:true}, {id:"two",baseUrl:"https://[::1]:9443/v1/",headers:{"X-Token":"!two"}},
      {id:"three",headers:{"X-Token":"literal-a"}}, {id:"four",headers:{"X-Token":"literal-b"}}],
    modelOverrides: { "five":{headers:{"X-Token":"!five"},preferWebsockets:true} } });
  const b = { ...ssh, id:"b" }, wsl = { id:"wsl-Debian", host:"Debian", name:"Debian", kind:"wsl" } as const;
  const [aPlan,bPlan,wPlan] = await Promise.all([decide(data,"on-host"),decide(data,"on-target",b),decide(data,"disabled",wsl)]);
  let executions = 0;
  const [a, remote, off] = await Promise.all([projectModels(data,aPlan,creds),projectModels(data,bPlan,creds),
    projectModels(data,wPlan,{ ...creds, value:async () => { executions++; throw new Error("disabled command ran"); } })]);
  assert.equal(executions,0);
  assert.equal(a.hosts.size,5);
  assert.doesNotMatch(a.modelsYml, /!|apiKey: old-native|headers:|authHeader|literal-|127\.73|9443|:3425|command-result/);
  const def = parse(a.modelsYml).providers.magpie;
  assert.equal(def.auth,"none");
  assert.match(def.baseUrl,/^http:\/\/magpie-[a-f0-9]+\.gateway\.omp\.invalid\/prefix\/v1$/);
  assert.equal(def.baseUrl,def.models[0].baseUrl);
  assert.notEqual(def.models[2].baseUrl,def.models[3].baseUrl);
  for (const model of [...def.models,def.modelOverrides.five]) assert.equal(model.preferWebsockets,false);
  assert.equal(parse(remote.modelsYml).providers.magpie.headers["X-Tenant"],"command-result");
  assert.match(remote.modelsYml,/127\.73/);
  assert.equal(parse(off.modelsYml).providers.magpie,undefined);
  assert.deepEqual(off.settings.disabledProviders,["magpie"]);
  assert(!remote.blocked.has("magpie") && off.blocked.has("magpie") && a.blocked.has("magpie"));
  const second = await projectModels(data,await decide(data,"on-host",b),creds);
  assert.notEqual(parse(second.modelsYml).providers.magpie.baseUrl, def.baseUrl);
  const resumed = await new GatewayDecisions(path).resolve({ ...ssh, name:"New display name" }, "installation", data);
  assert.equal((await projectModels(data,resumed,creds)).configDigest,a.configDigest);
  assert.doesNotMatch(await readFile(path,"utf8"), /localhost|127\.73|!|literal-|gateway\.omp/);
  await store.forget(ssh.id);
  assert.equal((await store.resolve(ssh,"installation",data)).review.candidates[0]?.state,"pending");
  assert.equal((await store.resolve(b,"installation",data)).review.candidates[0]?.choice,"on-host");
});

test("secret rotation keeps the logical host, while a new source, endpoint, installation or work host cannot inherit approval", async t => {
  const { decide, store, dir } = await fixture(t);
  const initial = source({ apiKey:"raw-secret",headers:{"X-Scope":"TENANT_ONE"} });
  const approved = await decide(initial,"on-host");
  const prior = await projectModels(initial,approved,creds);
  const rotated = source({apiKey:"rotated-secret",baseUrl:url + "/",headers:{"X-Scope":"TENANT_ONE"}});
  const same = await store.resolve(ssh,"installation",rotated);
  assert.equal((await projectModels(rotated,same,creds)).configDigest,prior.configDigest);
  const newConfig = source({apiKey:"rotated-secret",headers:{"X-Scope":"TENANT_TWO"}});
  await assert.rejects(store.resolve(ssh,"installation",newConfig,{version:approved.review.version,decisions:[{providerId:"magpie",choice:"on-host"}]}));
  assert.equal((await store.resolve(ssh,"installation",newConfig)).review.candidates[0]?.state,"pending");
  assert.equal((await store.resolve(ssh,"installation",initial)).review.candidates[0]?.state,"pending");
  await decide(initial,"on-host");
  assert.equal((await store.resolve(ssh,"new-installation",initial)).review.candidates[0]?.state,"pending");
  const other = new GatewayDecisions(join(dir,"other.json"));
  const pending = await other.resolve(ssh,"installation",initial);
  const newHost = await other.resolve(ssh,"installation",initial,{version:pending.review.version,decisions:[{providerId:"magpie",choice:"on-host"}]});
  assert.notEqual((await projectModels(initial,newHost,creds)).configDigest,prior.configDigest);
  assert.equal((await other.resolve({...ssh,port:2201},"installation",initial)).review.candidates[0]?.state,"pending");
});

test("real YAML command and environment headers resolve only at the work-host request boundary", async t => {
  const { decide,dir } = await fixture(t);
  const key = "OMP_GATEWAY_SYNTHETIC_" + process.pid;
  process.env[key] = "tenant-one";
  t.after(() => { delete process.env[key]; });
  await writeFile(join(dir,"models.yml"), stringify(source({apiKey:"!echo key-probe",headers:{"X-Tenant":key},
    models:[{id:"special",headers:{"X-Model":"!echo model-probe"}}]}).models));
  const vault = new LocalCredentialVault({agentDirectory:() => dir,brokerFile:async () => "",runtimeExecutable:async () => ""});
  const data = await vault.readSource();
  const plan = await decide(data,"on-host");
  const projected = await projectModels(data,plan,{ nativeKeys:creds.nativeKeys, value:vault.value.bind(vault) });
  assert.doesNotMatch(projected.modelsYml,/echo|key-probe|X-Model|SYNTHETIC|tenant-one/);
  const model = parse(projected.modelsYml).providers.magpie.models[0];
  const slot = projected.hosts.get(new URL(model.baseUrl).hostname)!;
  const signal = new AbortController().signal;
  assert.deepEqual(await slot.headers(signal),{authorization:"Bearer key-probe","x-tenant":"tenant-one","x-model":"model-probe"});
  process.env[key] = "tenant-two";
  assert.equal((await slot.headers(signal))["x-tenant"],"tenant-two");
  vault.close();
});
