import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { desktopText } from "../desktop-language-shared.js";
import { digest, gatewayCatalog, type GatewayProvider, type ModelSource } from "./gateway-catalog.js";
import type { GatewayChoice, GatewayReview, GatewaySelection, RemoteConnectionProfile } from "./shared.js";

interface Decision {
  providerId: string;
  endpointDigest: string;
  choice: GatewayChoice;
}
interface SavedTarget {
  targetId: string;
  remoteTargetId: string;
  connectionDigest: string;
  decisions: Decision[];
  managed: string[];
  migration: boolean;
}
interface SavedAccess {
  workHostId: string;
  targets: SavedTarget[];
}
export interface GatewayPlan {
  owner: string;
  providers: GatewayProvider[];
  retired: string[];
  review: GatewayReview;
}

function connectionDigest(profile: RemoteConnectionProfile) {
  return digest([profile.kind ?? "ssh", profile.host, profile.user, profile.port, profile.installRoot, profile.distro]);
}

function plan(workHostId: string, target: SavedTarget, providers: GatewayProvider[]): GatewayPlan {
  const owner = digest([workHostId, target.targetId, target.remoteTargetId, target.connectionDigest]);
  const candidates = providers.map(({ providerId, endpointDigest, destinations, apis, restriction, canUseTarget }) => {
    const saved = target.decisions.find(
      item => item.providerId === providerId && item.endpointDigest === endpointDigest,
    );
    const choice = saved?.choice ?? "disabled";
    const state = !saved ? "pending" : choice === "disabled" ? "disabled" : "ready";
    return {
      providerId,
      destinations,
      apis,
      choice,
      state,
      canUseTarget,
      ...(restriction && { restriction }),
    } as const;
  });
  const version = digest([owner, providers.map(item => [item.providerId, item.endpointDigest]), target.decisions]);
  const retired = target.managed.filter(id => !providers.some(provider => provider.providerId === id));
  return { owner, providers, retired, review: { version, candidates, migration: target.migration } };
}

function staleReview(): Error {
  return new Error(
    desktopText(
      "模型配置或授权已变更，请重新核对",
      "Model configuration or permissions changed. Review the current selection.",
    ),
  );
}

/** A single writer for the small, non-secret consent file shared by independent connections. */
export class GatewayDecisions {
  #writes: Promise<unknown> = Promise.resolve();
  #state?: SavedAccess;
  constructor(readonly path: string) {}

  #edit<T>(edit: (state: SavedAccess) => T): Promise<T> {
    const run = this.#writes.then(async () => {
      if (!this.#state) {
        this.#state = await readFile(this.path, "utf8").then(
          text => JSON.parse(text) as SavedAccess,
          error => {
            if (error.code !== "ENOENT") throw error;
            return { workHostId: randomUUID(), targets: [] };
          },
        );
      }
      const next = structuredClone(this.#state);
      const result = edit(next);
      if (JSON.stringify(next) !== JSON.stringify(this.#state)) {
        await mkdir(dirname(this.path), { recursive: true });
        const temp = this.path + ".tmp";
        await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
        await rename(temp, this.path);
        this.#state = next;
      }
      return result;
    });
    this.#writes = run.catch(() => {});
    return run;
  }

  async savedInstallation(profile: RemoteConnectionProfile): Promise<string | undefined> {
    return this.#edit(
      state =>
        state.targets.find(
          target => target.targetId === profile.id && target.connectionDigest === connectionDigest(profile),
        )?.remoteTargetId,
    );
  }

  forget(targetId: string): Promise<void> {
    return this.#edit(state => {
      state.targets = state.targets.filter(target => target.targetId !== targetId);
    });
  }

  resolve(
    profile: RemoteConnectionProfile,
    remoteTargetId: string,
    source: ModelSource,
    selection?: GatewaySelection,
    existingProfile = true,
  ): Promise<GatewayPlan> {
    const providers = gatewayCatalog(source);
    return this.#edit(state => {
      const key = connectionDigest(profile);
      let target = state.targets.find(item => item.targetId === profile.id);
      // A removed loopback definition must not spring back as a native broker
      // credential. Keep only its ID until an explicit definition replaces it.
      const managed = [
        ...(target?.managed ?? []).filter(id => !Object.hasOwn(source.models.providers, id)),
        ...providers.map(provider => provider.providerId),
      ].sort();
      if (!target || target.remoteTargetId !== remoteTargetId || target.connectionDigest !== key) {
        const migration =
          existingProfile &&
          !target &&
          Boolean(profile.lastDirectory || profile.workspaces?.length || profile.platform);
        state.targets = state.targets.filter(item => item.targetId !== profile.id);
        target = { targetId: profile.id, remoteTargetId, connectionDigest: key, migration, decisions: [], managed };
        state.targets.push(target);
      } else target.managed = managed;
      // Remove superseded consents permanently. Switching an endpoint back is a new grant.
      target.decisions = target.decisions.filter(saved =>
        providers.some(
          provider => provider.providerId === saved.providerId && provider.endpointDigest === saved.endpointDigest,
        ),
      );
      const current = plan(state.workHostId, target, providers);
      if (!selection) return current;
      if (selection.version !== current.review.version || !Array.isArray(selection.decisions)) throw staleReview();
      const changed = new Set<string>();
      for (const { providerId, choice } of selection.decisions) {
        const candidate = providers.find(item => item.providerId === providerId);
        if (
          !candidate ||
          changed.has(providerId) ||
          !["disabled", "on-host", "on-target"].includes(choice) ||
          (choice === "on-host" && candidate.restriction) ||
          (choice === "on-target" && !candidate.canUseTarget)
        )
          throw staleReview();
        changed.add(providerId);
        target.decisions = target.decisions.filter(item => item.providerId !== providerId);
        target.decisions.push({ providerId, endpointDigest: candidate.endpointDigest, choice });
      }
      if (changed.size) target.migration = false;
      return plan(state.workHostId, target, providers);
    });
  }
}
