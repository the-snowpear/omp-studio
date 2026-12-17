import type { StudioClient, ClientBootstrap, DiagnosticReadModel, EnvironmentReadModel, SessionHistoryReadModel, WorkspaceListReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { OperatorCommandManifest } from "@omp-studio/studio-protocol";
import { queryWithTimeout } from "./updateCheck";
import { recentHistoryPage } from "./conversationWorkspace/projectReads";
import type { Locale } from "./i18n/types";

export interface ShellModel {
  environment?: EnvironmentReadModel;
  capabilities?: ClientBootstrap["capabilityManifest"];
  commandManifest?: OperatorCommandManifest;
  diagnostics?: DiagnosticReadModel;
  history?: SessionHistoryReadModel;
  workspaces?: WorkspaceListReadModel;
}

export interface ShellModelScope {
  authority: string;
  workspace: string;
  runtime: string;
  environment: string;
  locale?: Locale | undefined;
  workspaceId?: WorkspaceId | undefined;
  connecting?: boolean;
}

export function createShellModelLoader(client: StudioClient, options?: { readonly coalesce?: boolean; readonly isCurrent?: () => boolean }) {
  const pending = new Map<string, Promise<ShellModel>>();
  const committed = new Map<string, string>();
  const selected = new Map<string, string>();
  function once(scope: string, name: string, load: () => Promise<ShellModel>) {
    const key = `${scope}:${name}`;
    let request = pending.get(key);
    if (!request) {
      request = load().finally(() => { if (pending.get(key) === request) pending.delete(key); });
      pending.set(key, request);
    }
    return request;
  }
  return {
    async load(scope: ShellModelScope, route: string, publish: (value: ShellModel) => void | boolean, projectsSettled: () => void) {
      const requests: Promise<unknown>[] = [];
      const queued = new Map<string, { key: string; value: ShellModel }>();
      let flushPromise: Promise<void> | undefined;
      const deliver = (name: string, key: string, value: ShellModel) => {
        if (!options?.coalesce) {
          if (publish(value) !== false) committed.set(name, key);
          return;
        }
        queued.set(name, { key, value });
        if (!flushPromise) {
          flushPromise = Promise.resolve().then(() => Promise.resolve()).then(() => {
            flushPromise = undefined;
            const batch = [...queued].filter(([domain, entry]) => selected.get(domain) === entry.key);
            queued.clear();
            if (batch.length && publish(Object.assign({}, ...batch.map(([, entry]) => entry.value))) !== false) {
              for (const [domain, entry] of batch) committed.set(domain, entry.key);
            }
          });
        }
      };
      const add = (name: string, key: string, load: () => Promise<ShellModel>) => {
        selected.set(name, key);
        if (committed.get(name) === key) return Promise.resolve();
        // A transient timeout must not leave a domain permanently empty: retry
        // once, then say so instead of swallowing the failure in allSettled.
        const attempt = (retry: boolean): Promise<void> =>
          once(key, name, load).then(value => {
            if (selected.get(name) !== key || options?.isCurrent?.() === false) return;
            deliver(name, key, value);
          }).catch(error => {
            // A closed document no longer has a client to retry against.
            if (selected.get(name) !== key || options?.isCurrent?.() === false) return;
            if (retry) return attempt(false);
            console.warn(`[omp-studio] shell model ${name} failed`, error);
          });
        const request = attempt(true);
        requests.push(request);
        return request;
      };
      const localeSuffix = scope.locale ? `:${scope.locale}` : "";
      void add("projects", scope.authority, async () => ({ workspaces: await client.query("projects.list", {}) })).then(projectsSettled, projectsSettled);
      if (!scope.connecting) {
        add("capabilities", `${scope.runtime}${localeSuffix}`, async () => ({ capabilities: await client.query("capabilities.get", {}) }));
        add("commands", `${scope.runtime}${localeSuffix}`, async () => ({ commandManifest: await client.query("commands.getManifest", {}) }));
      }
      add("history", `${scope.workspace}${localeSuffix}`, async () => ({
        history: await recentHistoryPage(client, scope.workspaceId, scope.locale ?? "en").refresh(),
      }));
      if (!scope.connecting) add("environment", `${scope.environment}${localeSuffix}`, async () => ({ environment: await queryWithTimeout(() => client.query("environment.get", {})) }));
      if (route === "diagnostics") add("diagnostics", `${scope.environment}${localeSuffix}`, async () => ({ diagnostics: await client.query("diagnostics.get", {}) }));
      await Promise.allSettled(requests);
      if (flushPromise) await flushPromise;
    },
    async page(scope: ShellModelScope, route: string, publish: (value: ShellModel) => void) {
      const localeSuffix = scope.locale ? `:${scope.locale}` : "";
      const run = async (name: string, key: string, load: () => Promise<ShellModel>) => {
        try {
          publish(await once(key, name, load));
        } catch (error) {
          // Page loads are optional; a failure should not surface as an
          // unhandled rejection from the fire-and-forget caller.
          console.warn(`[omp-studio] shell model ${name} failed`, error);
        }
      };
      if (route === "diagnostics") await run("diagnostics", `${scope.environment}${localeSuffix}`, async () => ({ diagnostics: await client.query("diagnostics.get", {}) }));
    },
  };
}
