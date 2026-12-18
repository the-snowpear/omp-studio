import type { Duplex } from "node:stream";
import { desktopText } from "../desktop-language-shared.js";
import { connectionCancelled, RemoteConnectionError } from "./errors.js";
import { gatewayCatalog } from "./gateway-catalog.js";
import type { GatewayDecisions } from "./gateway-decisions.js";
import { GatewayForwarder } from "./gateway-forwarder.js";
import { projectModels, withdrawManaged, type ProjectedModels } from "./gateway-projection.js";
import type { LocalCredentialVault } from "./local-vault.js";
import type { ModelDestination } from "./network-stream.js";
import type { ProvisioningReceipt, RemoteProvisioning } from "./provisioning.js";
import type { RemoteHello } from "./server.js";
import type {
  GatewayFailure,
  GatewayReview,
  GatewaySelection,
  GatewayStatus,
  RemoteConnectionProfile,
  RemoteConnectionStatus,
} from "./shared.js";
import type { RemotePeer } from "./wire.js";

/** One lifetime per authenticated attachment. The renderer only sees the review. */
export class GatewayAttachment {
  readonly #lifetime = new AbortController();
  readonly #forwarder = new GatewayForwarder((provider, error) => this.#outcome(provider, error));
  readonly #relay;
  readonly #targetId: string | undefined;
  #off?: () => void;
  #tail: Promise<unknown> = Promise.resolve();
  #revision = 0;
  #barrier = 0;
  #scheduled = false;
  #statuses: GatewayStatus[] = [];
  #prompt: (() => void) | undefined;
  #lastReview: GatewayReview | undefined;
  // While direct access is live, retain only the previously issued public
  // profile for a withdrawal during a credential outage.
  #withdrawal: { publicProfile: ProjectedModels; direct: string[] } | undefined;
  #scopes = new Map<string, string>();

  constructor(
    private readonly profile: RemoteConnectionProfile,
    hello: RemoteHello | undefined,
    private readonly vault: Pick<
      LocalCredentialVault,
      "readSource" | "createRelay" | "follow" | "value" | "nativeKeys"
    >,
    private readonly decisions: GatewayDecisions,
    private readonly peer: Pick<RemotePeer, "request">,
    private readonly report: (patch: Partial<RemoteConnectionStatus>) => void,
    private readonly existingProfile = false,
  ) {
    this.#relay = vault.createRelay();
    this.#targetId = hello?.capabilities?.includes("modelGateway.v1") ? hello.remoteTargetId : undefined;
  }

  accept(destination: ModelDestination | { service: "broker" }, stream: Duplex): void {
    if (destination.service === "broker") this.#relay.http.emit("connection", stream);
    else this.#forwarder.accept(destination, stream);
  }

  async #read(selection?: GatewaySelection) {
    const source = await this.vault.readSource();
    this.#lifetime.signal.throwIfAborted();
    if (!this.#targetId && gatewayCatalog(source).length)
      throw new RemoteConnectionError(
        "protocol",
        desktopText(
          "检测到回环模型。请先升级远端 Host，未发送旧版模型配置。",
          "Loopback models detected. Update the remote Host first. No legacy model configuration was sent.",
        ),
      );
    const plan = await this.decisions.resolve(
      this.profile,
      this.#targetId ?? "legacy",
      source,
      selection,
      this.existingProfile,
    );
    return { source, plan };
  }

  async candidates(): Promise<GatewayReview> {
    const { plan } = await this.#read();
    return this.#withOutcomes(plan.review);
  }

  async decide(selection: GatewaySelection): Promise<GatewayReview> {
    if (this.#prompt && this.#lastReview && selection?.decisions?.length === 0) {
      this.#prompt();
      return this.#lastReview;
    }
    // Stop the live grants before reading files or waiting behind an older sync.
    // The serialized decision writer still checks the latest source and version.
    const live = this.#lastReview?.version === selection.version ? this.#statuses : [];
    const withdrawing = new Set(
      live
        .filter(
          item =>
            item.choice !== "disabled" &&
            selection.decisions.some(change => change.providerId === item.providerId && change.choice !== item.choice),
        )
        .map(item => item.providerId),
    );
    if (withdrawing.size) {
      this.#barrier++;
      this.#forwarder.revoke(withdrawing);
      this.#relay.block([...withdrawing]);
    }
    const { plan } = await this.#read(selection);
    // A late dialog still carrying the prior version can no longer preempt this commit.
    this.#lastReview = plan.review;
    if (selection.decisions.length) await this.#enqueue();
    this.#prompt?.();
    return this.#withOutcomes(plan.review);
  }

  #withOutcomes(review: GatewayReview): GatewayReview {
    return {
      ...review,
      candidates: review.candidates.map(item => {
        const result = this.#statuses.find(
          status => status.providerId === item.providerId && status.choice === item.choice,
        );
        return result?.error ? { ...item, state: result.state, error: result.error } : item;
      }),
    };
  }

  #outcome(providerId: string, error?: GatewayFailure) {
    const previous = this.#statuses.find(item => item.providerId === providerId);
    if (this.#lifetime.signal.aborted || previous?.choice !== "on-host" || previous.error === error) return;
    this.#statuses = this.#statuses.map(item =>
      item === previous
        ? {
            providerId,
            choice: item.choice,
            state: error ? "unreachable" : "ready",
            ...(item.destinations && { destinations: item.destinations }),
            ...(error && { error }),
          }
        : item,
    );
    this.report({ gateway: this.#statuses });
  }

  async start(interactive: boolean): Promise<void> {
    const signal = this.#lifetime.signal;
    await this.peer.request("network.configure", { mode: this.profile.networkMode ?? "remote-first" }, 30_000, signal);
    this.#off = await this.vault.follow(() => {
      if (this.#scheduled || this.#lifetime.signal.aborted) return;
      this.#scheduled = true;
      void this.#enqueue(true).catch(() => {});
    });
    if (signal.aborted) {
      this.#off();
      signal.throwIfAborted();
    }
    // Provision pending items as disabled even while the owner is considering the dialog.
    await this.#enqueue();
    signal.throwIfAborted();
    if (interactive && this.#statuses.some(item => item.state === "pending")) {
      await new Promise<void>((resolve, reject) => {
        const cancel = () => reject(connectionCancelled());
        signal.addEventListener("abort", cancel, { once: true });
        this.#prompt = () => {
          signal.removeEventListener("abort", cancel);
          this.#prompt = undefined;
          this.report({ gatewayPrompt: false });
          resolve();
        };
        this.report({ gatewayPrompt: true });
      });
    }
  }

  #publish(projection: ProjectedModels, managed: string[], signal: AbortSignal) {
    const revision = ++this.#revision;
    const bindings = this.#forwarder.replace(projection.hosts, revision);
    this.#relay.replace(projection.blocked);
    const input: RemoteProvisioning = {
      modelsYml: projection.modelsYml,
      settings: projection.settings,
      brokerToken: this.#relay.token,
      ...(this.#targetId && {
        configDigest: projection.configDigest,
        revision,
        bindings,
        owner: projection.owner,
        direct: projection.direct,
        managed,
      }),
    };
    return this.peer.request<ProvisioningReceipt>("provisioning.apply", input, 60_000, signal);
  }

  #enqueue(watcher = false) {
    const run = this.#tail.then(async () => {
      if (watcher) this.#scheduled = false;
      const signal = this.#lifetime.signal;
      signal.throwIfAborted();
      const barrier = this.#barrier;
      const { source, plan } = await this.#read();
      if (barrier !== this.#barrier) return;
      const next = new Map(plan.providers.map(item => [item.providerId, item.endpointDigest]));
      const revoked = new Set<string>();
      for (const [id, key] of this.#scopes) {
        if (
          next.get(id) !== key ||
          !plan.review.candidates.some(item => item.providerId === id && item.choice === "on-host")
        )
          revoked.add(id);
      }
      this.#forwarder.revoke(revoked);
      this.#relay.block([
        ...plan.retired,
        ...plan.review.candidates.filter(c => c.choice !== "on-target").map(c => c.providerId),
      ]);
      let projectionError: unknown;
      const projection = await projectModels(source, plan, this.vault, signal).catch(error => {
        const previous = this.#withdrawal;
        if (
          !previous ||
          !previous.direct.some(
            id => !plan.review.candidates.some(item => item.providerId === id && item.choice === "on-target"),
          )
        )
          throw error;
        projectionError = error;
        return withdrawManaged(previous.publicProfile, [
          ...this.#scopes.keys(),
          ...next.keys(),
          ...plan.retired,
          ...((source.settings.disabledProviders as string[] | undefined) ?? []),
        ]);
      });
      signal.throwIfAborted();
      if (barrier !== this.#barrier) return;
      const receipt = await this.#publish(projection, [...next.keys()], signal);
      signal.throwIfAborted();
      if (!receipt.applied)
        throw new RemoteConnectionError(
          "replaced",
          desktopText("模型授权同步已被更新的连接取代", "A newer connection superseded the model access update."),
        );
      const direct = Object.keys(projection.direct);
      this.#withdrawal = direct.length ? { publicProfile: withdrawManaged(projection, direct), direct } : undefined;
      if (barrier !== this.#barrier) return;
      if (projectionError) {
        this.#statuses = plan.review.candidates.map(({ providerId, destinations }) => ({
          providerId,
          destinations,
          choice: "disabled",
          state: "disabled",
        }));
        throw projectionError;
      }
      this.#lastReview = plan.review;
      this.#statuses = plan.review.candidates.map(({ providerId, choice, state, destinations }) => {
        const previous = this.#statuses.find(item => item.providerId === providerId && item.choice === choice);
        return previous?.error && previous.error !== "sync" && !revoked.has(providerId)
          ? previous
          : { providerId, choice, state, destinations };
      });
      this.#scopes = next;
      this.report({ gateway: this.#statuses, gatewayRefresh: receipt.runtimeRefresh ?? "not-needed" });
    });
    this.#tail = run.catch(() => {
      if (this.#lifetime.signal.aborted) return;
      this.#forwarder.revoke();
      this.#relay.pause();
      this.#statuses = this.#statuses.map(item => ({ ...item, state: "unreachable", error: "sync" }));
      this.report({ gateway: this.#statuses, gatewayRefresh: "pending-verification" });
    });
    return run;
  }

  close(): void {
    this.#lifetime.abort();
    this.#withdrawal = undefined;
    this.#off?.();
    this.#forwarder.revoke();
    this.#relay.close();
  }
}
