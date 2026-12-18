import type { ChildProcess } from "node:child_process";
import { spawn, runShell } from "../platform/shell-process.js";
import { createServer } from "node:net";
import { CredentialRelay, brokerCredentials } from "./credential-relay.js";
import type { ModelSource } from "./gateway-catalog.js";
import { credentialError, type ModelCredentials } from "./gateway-projection.js";
import { parseModelsYml } from "@omp-studio/host-client-api/models";
import { readFile, watch, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "yaml";
import { MIRRORED_MODEL_SETTINGS } from "./provisioning.js";
import { desktopText } from "../desktop-language-shared.js";
import { terminateProcessTree } from "../platform/process-tree.js";

export interface LocalVaultOptions {
  agentDirectory: () => string;
  brokerFile: () => Promise<string>;
  runtimeExecutable: () => Promise<string>;
}
export class LocalCredentialVault implements ModelCredentials {
  private owned: ChildProcess | undefined;
  private opening: Promise<{ url: string; token: string }> | undefined;
  private closed = false;
  constructor(readonly options: LocalVaultOptions) {}
  async endpoint(): Promise<{ url: string; token: string }> {
    if (this.closed) throw new Error(desktopText("本机凭证服务已关闭", "Local credential service is closed"));
    try {
      const value = JSON.parse(await readFile(await this.options.brokerFile(), "utf8")) as { url: string; token: string };
      if ((await fetch(`${value.url}/v1/healthz`, { signal: AbortSignal.timeout(1500) })).ok) return value;
    } catch { /* No local resident: start the native headless vault, with no model call. */ }
    if (this.closed) throw new Error(desktopText("本机凭证服务已关闭", "Local credential service is closed"));
    return this.opening ??= this.start().catch(error => { this.opening = undefined; throw error; });
  }
  private async start(): Promise<{ url: string; token: string }> {
    const directory = this.options.agentDirectory();
    const config = parse(await readFile(join(directory, "config.yml"), "utf8").catch(error => { if (error.code === "ENOENT") return "{}"; throw error; })) as { auth?: { broker?: { url?: string; token?: string } } };
    if (config?.auth?.broker?.url && config.auth.broker.token) return { url: config.auth.broker.url, token: config.auth.broker.token };
    const [port, executable] = await Promise.all([
      new Promise<number>((resolve, reject) => { const server = createServer(); server.once("error", reject); server.listen(0, "127.0.0.1", () => { const port = (server.address() as import("node:net").AddressInfo).port; server.close(() => resolve(port)); }); }),
      this.options.runtimeExecutable(),
    ]);
    if (this.closed) throw new Error(desktopText("本机凭证服务已关闭", "Local credential service is closed"));
    const url = `http://127.0.0.1:${port}`;
    const child = spawn(executable, ["auth-broker", "serve", `--bind=127.0.0.1:${port}`], { windowsHide: true, stdio: "ignore", env: { ...process.env, OMP_AGENT_DIR: directory, PI_CODING_AGENT_DIR: directory } });
    if (this.closed) {
      terminateProcessTree(child, "SIGKILL");
      throw new Error(desktopText("本机凭证服务已关闭", "Local credential service is closed"));
    }
    this.owned = child;
    let failure: Error | undefined; child.once("error", error => { failure = error; });
    for (let attempt = 0; attempt < 100; attempt++) {
      if (this.closed) {
        terminateProcessTree(child, "SIGKILL");
        throw new Error(desktopText("本机凭证服务已关闭", "Local credential service is closed"));
      }
      if (failure) throw failure;
      if (child.exitCode !== null) throw new Error(desktopText("本机凭证服务启动失败，请检查 Runtime 的 Auth Broker 支持", "Failed to start local credential service; please check Runtime Auth Broker support"));
      try {
        if ((await fetch(`${url}/v1/healthz`, { signal: AbortSignal.timeout(500) })).ok) {
          const token = (await readFile(join(dirname(directory), "auth-broker.token"), "utf8")).trim();
          return { url, token };
        }
      } catch { /* The native service is still opening its credential store. */ }
      await delay(100);
    }
    terminateProcessTree(child, "SIGKILL");
    throw new Error(desktopText("本机凭证服务启动超时", "Local credential service startup timed out"));
  }
  async readSource(): Promise<ModelSource> {
    const read = (file: string) => readFile(join(this.options.agentDirectory(), file), "utf8").catch(error => {
      if (error.code === "ENOENT") return "{}";
      throw error;
    });
    const [text, configuration] = await Promise.all([read("models.yml"), read("config.yml")]);
    try {
      const models = parseModelsYml(text || "{}") as ModelSource["models"];
      models.providers ??= {};
      const config = parse(configuration, { prettyErrors: false }) ?? {};
      const settings = Object.fromEntries(MIRRORED_MODEL_SETTINGS.filter(key => key !== "auth" &&
        Object.hasOwn(config, key)).map(key => [key, config[key]]));
      return { models, settings };
    } catch {
      // YAML parser messages can contain a source line, including a secret.
      throw new Error(desktopText("无法读取本机模型配置，请检查 YAML 格式", "Cannot read local model configuration. Check the YAML syntax."));
    }
  }

  async value(raw: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    if (!raw.startsWith("!")) return Object.keys(process.env).includes(raw) ? process.env[raw] || raw : raw;
    try {
      const { stdout } = await runShell(raw.slice(1), { timeout: 10_000, maxBuffer: 1024 * 1024, windowsHide: true, ...(signal && { signal }) });
      if (stdout.trim()) return stdout.trim();
    } catch { /* Never propagate a shell command, its stderr or a partially resolved secret. */ }
    throw credentialError();
  }

  async nativeKeys(signal?: AbortSignal): Promise<Map<string, string>> {
    const keys = new Map<string, string>();
    for (const row of await brokerCredentials(await this.endpoint(), signal)) {
      if (row.credential.type === "api_key" && row.credential.key && !row.provider.startsWith("mcp:") && !keys.has(row.provider))
        keys.set(row.provider, row.credential.key);
    }
    return keys;
  }

  createRelay(): CredentialRelay {
    return new CredentialRelay(() => this.endpoint());
  }

  async follow(changed: () => void): Promise<() => void> {
    const directory = this.options.agentDirectory();
    await mkdir(directory, { recursive: true });
    const controller = new AbortController(); let timer: NodeJS.Timeout | undefined;
    const schedule = () => { clearTimeout(timer); timer = setTimeout(changed, 300); };
    void (async () => {
      for await (const event of watch(directory, { signal: controller.signal })) if (!event.filename || ["models.yml", "config.yml"].includes(String(event.filename))) schedule();
    })().catch(() => {});
    void (async () => {
      const file = await this.options.brokerFile();
      for await (const event of watch(dirname(file), { signal: controller.signal })) if (String(event.filename) === "auth-broker.json") schedule();
    })().catch(() => {});
    return () => { controller.abort(); clearTimeout(timer); };
  }
  close(): void {
    this.closed = true;
    if (this.owned) terminateProcessTree(this.owned, "SIGKILL");
    this.owned = undefined;
    this.opening = undefined;
  }
}
