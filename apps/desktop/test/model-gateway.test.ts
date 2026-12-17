import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer as httpsServer } from "node:https";
import { createServer as tcpServer, type AddressInfo, type Socket } from "node:net";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { getMobileCertificate } from "../src/mobile-certificate.js";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { gzipSync, gunzipSync } from "node:zlib";
import { GatewayForwarder } from "../src/remote/gateway-forwarder.js";
import { RemoteNetworkProxy } from "../src/remote/network-proxy.js";
import { NetworkStreams } from "../src/remote/network-stream.js";
import { RemotePeer } from "../src/remote/wire.js";
import type { GatewayFailure, RemoteNetworkMode } from "../src/remote/shared.js";

const work = "127.73.2.1", target = "127.73.2.2", logical = "probe-one.gateway.omp.invalid";
const base = "/prefix/v1";
const address = "http://" + logical + base;

function via(url: string, proxyUrl: string, method = "GET", headers: Record<string,string> = {}, body = "") {
  return new Promise<IncomingMessage>((resolve, reject) => {
    const proxy = new URL(proxyUrl);
    const auth = Buffer.from(proxy.username + ":" + proxy.password).toString("base64");
    const req = request({ host:proxy.hostname, port:proxy.port, path:url, method, agent:false,
      headers:{ host:new URL(url).host, "proxy-authorization":"Basic " + auth, ...headers } }, resolve);
    req.once("error", reject);
    req.end(body);
  });
}

async function receive(response: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function fixture(t: TestContext, timeouts: ConstructorParameters<typeof GatewayForwarder>[1] = {}) {
  const calls: { path: string; headers: IncomingHttpHeaders; body: string }[] = [];
  let targetCalls = 0;
  const reports: (GatewayFailure | undefined)[] = [];
  const egress: string[] = [];
  let reply = (res: ServerResponse) => { res.end("work"); };
  const local = createServer(async (req,res) => {
    let body = "";
    try { for await (const chunk of req) body += chunk; }
    catch (error) { if (req.aborted) return; throw error; }
    calls.push({path:req.method + " " + req.url, headers:req.headers, body});
    reply(res);
  });
  const other = createServer((_,res) => { targetCalls++; res.end("target"); });
  const a = new PassThrough(), b = new PassThrough();
  const host = new RemotePeer(a,b), remote = new RemotePeer(b,a);
  const forwarder = new GatewayForwarder((_id, error) => reports.push(error), timeouts);
  const workStreams = new NetworkStreams(host, async (destination, stream) => {
    if (destination.service === "model-gateway") return forwarder.accept(destination,stream);
    throw new Error("Unexpected public dial");
  });
  const targetStreams = new NetworkStreams(remote);
  const proxy = new RemoteNetworkProxy(async () => { throw new Error("Unexpected target dial"); });
  proxy.report = route => egress.push(route);
  t.after(async () => {
    forwarder.revoke();
    host.close(); remote.close();
    await proxy.close();
    for (const server of [local,other]) { server.closeAllConnections(); server.close(); }
  });
  local.listen(3425,work); await once(local,"listening");
  other.listen(3425,target); await once(other,"listening");
  await proxy.start();
  proxy.attach(targetStreams);
  proxy.report = route => egress.push(route);
  let revision = 0;
  function bind(api = "openai-responses", url = new URL("http://" + work + ":3425" + base)) {
    const bindings = forwarder.replace(new Map([[logical, {providerId:"probe",api,url,
      headers:async () => ({ authorization:"Bearer approved","x-tenant":"approved-tenant" })}]]), ++revision);
    proxy.replaceGateways(bindings, revision);
    return {service:"model-gateway",routeId:bindings[0]!.routeId,revision} as const;
  }
  const original = bind();
  const get = (path = "/models", method = "GET", headers?:Record<string,string>, body?:string) =>
    via(address + path,proxy.modelProxyUrl,method,headers,body);
  return { proxy, forwarder, targetStreams, workStreams, original, bind, reports, egress, calls, get,
    targetCalls:() => targetCalls, respond: (next:typeof reply) => { reply = next; } };
}

test("all public modes honor dedicated credentials, exact paths, per-request headers and scoped route revisions", async t => {
  const f = await fixture(t);
  const modes: RemoteNetworkMode[] = ["local-only","remote-first","remote-only"];
  for (const mode of modes) {
    f.proxy.configure(mode);
    f.bind();
    const before = f.calls.length;
    assert.equal((await receive(await f.get())).toString(),"work");
    assert.equal((await via(address + "/models",f.proxy.proxyUrl)).statusCode,403);
    f.proxy.replaceGateways([],2);
    assert.equal((await f.get()).statusCode,403);
    assert.equal(f.calls.length,before+1);
    assert.equal(f.targetCalls(),modes.indexOf(mode));
    const direct = await fetch("http://" + target + ":3425" + base + "/models");
    assert.equal(await direct.text(),"target");
    assert.equal(f.targetCalls(),modes.indexOf(mode)+1);
  }
  f.bind();
  await assert.rejects(f.targetStreams.open(f.original));
  const forbidden = ["/../../admin", "/%2e%2e/admin", "/responses/x%2fy", "/manage", "/responses?path=admin", "/responses/compact"];
  for (const path of forbidden) assert.equal((await f.get(path)).statusCode,403);
  assert.equal((await f.get("/models","POST")).statusCode,403);
  assert.equal(f.calls.length,3);
  const inbound = {authorization:"Bearer incoming","x-api-key":"incoming",cookie:"incoming","x-forwarded-for":"incoming",
    forwarded:"incoming","x-tenant":"incoming","proxy-connection":"keep-alive","content-type":"application/json"};
  for (const [path,method] of [["/responses","POST"],["/responses/resp_7","GET"],["/responses/compact","POST"]] as const)
    assert.equal((await receive(await f.get(path,method,inbound,method === "POST" ? "body" : ""))).toString(),"work");
  f.bind("openai-completions");
  assert.equal((await f.get("/responses","POST")).statusCode,403);
  assert.equal((await receive(await f.get("/chat/completions","POST",inbound,"hello"))).toString(),"work");
  assert.deepEqual(f.calls.slice(3).map(x => x.path),["POST /prefix/v1/responses","GET /prefix/v1/responses/resp_7",
    "POST /prefix/v1/responses/compact","POST /prefix/v1/chat/completions"]);
  for (const {headers} of f.calls.slice(3)) {
    assert.equal(headers.authorization,"Bearer approved");
    assert.equal(headers["x-tenant"],"approved-tenant");
    assert.equal(headers["proxy-authorization"],undefined);
    assert.doesNotMatch(JSON.stringify(headers),/incoming|gateway\.omp/);
  }
  assert.equal(f.calls.at(-1)?.body,"hello");
  assert.deepEqual(f.egress,[]);
});

test("no redirects or retries, content encoding survives and failures stay local to the provider", async t => {
  const f = await fixture(t);
  for (const status of [401,429,503,307]) {
    f.respond(res => { res.writeHead(status,{location:"http://" + target + ":3425/admin","set-cookie":"upstream-secret"}).end("fault"); });
    const response = await f.get("/responses","POST");
    assert.equal(response.statusCode,status);
    assert.equal(response.headers.location,undefined);
    assert.equal(response.headers["set-cookie"],undefined);
    assert.equal((await receive(response)).toString(),"fault");
  }
  assert.equal(f.calls.length,4);
  assert.deepEqual(f.reports,["unauthorized","rate-limit","upstream","upstream"]);
  const compressed = gzipSync("model-list");
  f.respond(res => { res.writeHead(200,{"content-encoding":"gzip","content-length":compressed.length}).end(compressed); });
  const response = await f.get();
  assert.equal(response.headers["content-encoding"],"gzip");
  assert.equal(gunzipSync(await receive(response)).toString(),"model-list");
  f.bind("openai-responses",new URL("http://127.73.2.9:3425" + base));
  assert.equal((await f.get()).statusCode,502);
  assert.equal(f.reports.at(-1),"unreachable");
  assert.equal(f.targetCalls(),0);
  assert.deepEqual(f.egress,[]);
});

test("first SSE byte precedes completion, cancellation and revocation release both ends without replay", {timeout:10000}, async t => {
  const f = await fixture(t);
  for (const action of ["cancel","revoke","disconnect"]) {
    let stop!: () => void;
    const closed = new Promise<void>(resolve => { stop = resolve; });
    f.respond(res => {
      res.once("close",stop);
      res.writeHead(200,{"content-type":"text/event-stream"});
      res.write("data: first\n\n");
    });
    const response = await f.get("/responses","POST");
    assert.match(String((await once(response,"data"))[0]),/first/);
    response.on("error",()=>{});
    if (action === "cancel") response.destroy();
    if (action === "revoke") f.forwarder.revoke(new Set(["probe"]));
    if (action === "disconnect") f.proxy.detach();
    await closed;
    for (let i=0;i<100 && (f.workStreams.streams.size || f.targetStreams.streams.size);i++) await delay(10);
    assert.equal(f.workStreams.streams.size + f.targetStreams.streams.size,0);
    if (action === "revoke") { assert.equal((await f.get()).statusCode,502); f.bind(); }
  }
  assert.equal(f.calls.length,3);
  assert.equal(f.targetCalls(),0);
});

test("first response and idle deadlines are separate and a broken SSE does not become a completed result", {timeout:10000}, async t => {
  const f = await fixture(t,{firstByte:180,idle:90});
  f.respond(() => {});
  assert.equal((await f.get()).statusCode,504);
  f.respond(res => { res.write("first"); });
  const response = await f.get("/responses","POST");
  await assert.rejects(receive(response));
  assert.deepEqual(f.reports,["timeout","interrupted"]);
  assert.equal(f.calls.length,2);
});


test("TLS verifies both the trusted CA and the authorized hostname, while IPv6 preserves the path", async t => {
  const f = await fixture(t);
  const root = await mkdtemp(join(tmpdir(),"gateway-test-ca-"));
  const material = await getMobileCertificate(root,"127.0.0.1");
  const previous = getCACertificates();
  const paths: string[] = [];
  const tls = httpsServer({key:material.key,cert:material.cert},(req,res) => {
    paths.push(req.url!); res.end("TLS");
  });
  const ipv6 = createServer((req,res) => { paths.push(req.url!); res.end("IPv6"); });
  t.after(async () => {
    setDefaultCACertificates(previous);
    tls.closeAllConnections(); tls.close(); ipv6.closeAllConnections(); ipv6.close();
    await rm(root,{recursive:true,force:true});
  });
  tls.listen(0,"127.0.0.1"); await once(tls,"listening");
  const port = (tls.address() as AddressInfo).port;
  f.bind("openai-responses",new URL("https://127.0.0.1:" + port + base));
  assert.equal((await f.get()).statusCode,502);
  setDefaultCACertificates([material.authority]);
  assert.equal((await receive(await f.get())).toString(),"TLS");
  f.bind("openai-responses",new URL("https://localhost:" + port + base));
  assert.equal((await f.get()).statusCode,502);
  ipv6.listen(0,"::1"); await once(ipv6,"listening");
  f.bind("openai-responses",new URL("http://[::1]:" + (ipv6.address() as AddressInfo).port + base));
  assert.equal((await receive(await f.get())).toString(),"IPv6");
  assert.deepEqual(paths,[base + "/models",base + "/models"]);
});

test("TLS handshake and incomplete uploads expire independently of the model thinking budget", {timeout:10000}, async t => {
  const f = await fixture(t,{receive:400,connect:120,firstByte:4000});
  const sockets = new Set<Socket>();
  const stalled = tcpServer(socket => { sockets.add(socket); socket.once("close",() => sockets.delete(socket)); });
  t.after(() => { for (const socket of sockets) socket.destroy(); stalled.close(); });
  stalled.listen(0,"127.0.0.1"); await once(stalled,"listening");
  f.bind("openai-responses",new URL("https://127.0.0.1:" + (stalled.address() as AddressInfo).port + base));
  assert.equal((await f.get()).statusCode,504);
  assert.deepEqual(f.reports,["timeout"]);
  const dest = f.bind();
  const upload = await f.targetStreams.open(dest);
  const closed = new Promise<void>(resolve => upload.once("close", resolve));
  upload.write("POST " + base + "/responses HTTP/1.1\r\nHost: " + logical + "\r\nContent-Length: 1000\r\n\r\npartial");
  await closed;
  assert.equal(f.workStreams.streams.size,0);
  assert.deepEqual(f.reports,["timeout","timeout"]);
  assert.equal(f.targetCalls(),0);
});

test("a stream cannot change its API, upgrade or claim another gateway by spoofing Host", async t => {
  const f = await fixture(t);
  const forbidden = [
    "GET /admin HTTP/1.1\r\nHost: " + logical,
    "GET " + base + "/models HTTP/1.1\r\nHost: unrelated.gateway.omp.invalid",
    "GET " + base + "/../v1/models HTTP/1.1\r\nHost: " + logical,
    "CONNECT 127.0.0.1:3425 HTTP/1.1\r\nHost: " + logical,
    "GET " + base + "/models HTTP/1.1\r\nHost: " + logical + "\r\nConnection: Upgrade\r\nUpgrade: websocket",
  ];
  for (const request of forbidden) {
    const stream = await f.targetStreams.open(f.original);
    const closed = new Promise<void>(resolve => stream.once("close", resolve));
    stream.resume(); stream.end(request + "\r\n\r\n");
    await closed;
  }
  assert.equal(f.calls.length,0);
  assert.equal(f.targetCalls(),0);
});
