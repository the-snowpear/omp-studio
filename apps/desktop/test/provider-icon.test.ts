import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchProviderIcon, iconLinks, providerIconOrigins, singleIcoImage } from "../src/provider-icon.js";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test("provider icons never contact local, private or bare-IP hosts and try the parent of api hosts", () => {
  assert.deepEqual(providerIconOrigins("http://localhost:8317/v1"), []);
  assert.deepEqual(providerIconOrigins("http://165.154.23.36:6019"), []);
  assert.deepEqual(providerIconOrigins("http://[::1]:11434"), []);
  assert.deepEqual(providerIconOrigins("http://gpu-box.local/v1"), []);
  assert.deepEqual(providerIconOrigins("https://api-gateway.merge.dev/v1"), ["https://api-gateway.merge.dev", "https://merge.dev"]);
  assert.deepEqual(providerIconOrigins("https://aierxin.cc/v1"), ["https://aierxin.cc"]);
  assert.deepEqual(providerIconOrigins("https://foo.com.cn/v1"), ["https://foo.com.cn"]);
  assert.equal(providerIconOrigins("not a url"), undefined);
});

test("page icons rank large and vector icons first and skip Safari mask icons", () => {
  const html = `<head>
    <link rel="mask-icon" href="/mask.svg">
    <link rel="shortcut icon" href="/favicon.ico">
    <link rel='icon' sizes="32x32" href="icons/32.png">
    <link href="/touch.png?v=1&amp;x=2" rel="apple-touch-icon">
  </head>`;
  assert.deepEqual(iconLinks(html, "https://example.com/app/"), [
    "https://example.com/touch.png?v=1&x=2",
    "https://example.com/favicon.ico",
    "https://example.com/app/icons/32.png",
  ]);
});

test("the site's declared icon wins, and /favicon.ico is the fallback", async () => {
  const requests: string[] = [];
  const result = await fetchProviderIcon("https://api.example.com/v1", async (url) => {
    requests.push(url);
    if (url === "https://api.example.com/") return new Response("", { status: 404 });
    if (url === "https://example.com/") return new Response('<link rel="apple-touch-icon" href="/touch.png">', { headers: { "content-type": "text/html" } });
    if (url === "https://example.com/touch.png") return new Response(png);
    return new Response("", { status: 404 });
  }, () => new Uint8Array([7]));
  assert.deepEqual(result, { ok: true, icon: "data:image/png;base64,Bw==" });
  assert.deepEqual(requests, ["https://api.example.com/", "https://api.example.com/favicon.ico", "https://example.com/", "https://example.com/touch.png"]);
  assert.deepEqual(await fetchProviderIcon("http://localhost:1234/v1", async () => { throw new Error("must not fetch"); }), { ok: false, reason: "skipped" });
});

test("a declared icon on another origin falls back to the provider favicon", async () => {
  const requests: string[] = [];
  const result = await fetchProviderIcon("https://example.com/v1", async (url) => {
    requests.push(url);
    if (url === "https://example.com/") return new Response('<link rel="icon" href="https://other.example.org/icon.png">', { headers: { "content-type": "text/html" } });
    return new Response(png);
  });
  assert.equal(result.ok, true);
  assert.deepEqual(requests, ["https://example.com/", "https://example.com/favicon.ico"]);
});

test("multi-size .ico files keep their embedded PNG", () => {
  const ico = new Uint8Array(6 + 32 + png.length + 4);
  const view = new DataView(ico.buffer);
  view.setUint16(2, 1, true); view.setUint16(4, 2, true);
  ico[6] = 16; view.setUint32(6 + 8, 4, true); view.setUint32(6 + 12, 38, true);
  ico[22] = 0; view.setUint32(22 + 8, png.length, true); view.setUint32(22 + 12, 42, true);
  ico.set(png, 42);
  assert.deepEqual(singleIcoImage(ico), png);
});
