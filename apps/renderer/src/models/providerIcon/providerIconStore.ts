/**
 * Provider icons are a local display preference: choices, uploads and fetched
 * site icons live in this machine's localStorage only. They never reach the
 * Host, `models.yml` or the Runtime.
 *
 * The directory remembers each provider's name and URLs, so places that only
 * know a provider id (pickers, plan tiers) can still draw its monogram or
 * site icon. A site icon is fetched once per origin, the first time a
 * provider shows up with it (a new provider or a changed URL); misses are
 * retried after a week, or on demand from the provider editor.
 */

import { useSyncExternalStore } from "react";
import { usePreviewMode } from "../../preview/PreviewContext";
import { siteIconKey, siteIconUrl, wantsSiteIcon, type ProviderIconPref, type ProviderIconSubject } from "./providerIconModel";

export interface SiteIconEntry {
  readonly status: "found" | "none" | "skipped";
  readonly icon?: string;
  readonly at: number;
}

export interface ProviderDirectoryEntry {
  readonly name: string;
  readonly website?: string;
  readonly endpointUrl?: string;
}

export interface ProviderIconState {
  readonly prefs: Readonly<Record<string, ProviderIconPref>>;
  readonly sites: Readonly<Record<string, SiteIconEntry>>;
  readonly directory: Readonly<Record<string, ProviderDirectoryEntry>>;
  /** Origins with a lookup in flight. */
  readonly fetching: Readonly<Record<string, true>>;
}

export const PROVIDER_ICON_STORAGE_KEY = "omp.providerIcons";
const MISS_RETRY_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SITES = 48;
const EMPTY: ProviderIconState = { prefs: {}, sites: {}, directory: {}, fetching: {} };

type SiteFetcher = (url: string) => Promise<{ ok: true; icon: string } | { ok: false; reason: "skipped" | "not-found" | "invalid" }>;

function desktopFetcher(): SiteFetcher | undefined {
  const fetch = globalThis.ompStudioChrome?.fetchProviderIcon;
  return fetch ? (url) => fetch({ url }) : undefined;
}

function readStorage(): ProviderIconState {
  try {
    const raw = globalThis.localStorage?.getItem(PROVIDER_ICON_STORAGE_KEY);
    if (!raw) return EMPTY;
    const parsed = JSON.parse(raw) as Partial<ProviderIconState>;
    return { prefs: parsed.prefs ?? {}, sites: parsed.sites ?? {}, directory: parsed.directory ?? {}, fetching: {} };
  } catch {
    return EMPTY;
  }
}

export class ProviderIconStore {
  #state: ProviderIconState;
  readonly #listeners = new Set<() => void>();
  readonly #persist: boolean;
  readonly #fetcher: () => SiteFetcher | undefined;
  readonly #inFlight = new Map<string, Promise<SiteIconEntry | undefined>>();

  constructor(options: { persist: boolean; seed?: ProviderIconState; fetcher?: () => SiteFetcher | undefined }) {
    this.#persist = options.persist;
    this.#fetcher = options.fetcher ?? desktopFetcher;
    this.#state = options.seed ?? (options.persist ? readStorage() : EMPTY);
    if (options.persist && typeof window !== "undefined") {
      window.addEventListener("storage", (event) => {
        if (event.key !== PROVIDER_ICON_STORAGE_KEY) return;
        this.#state = { ...readStorage(), fetching: this.#state.fetching };
        this.#emit();
      });
    }
  }

  readonly getSnapshot = (): ProviderIconState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  get canFetch(): boolean {
    return this.#fetcher() !== undefined;
  }

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }

  #pendingWrite?: ReturnType<typeof setTimeout>;

  #set(next: ProviderIconState, persist = true): void {
    this.#state = next;
    if (persist && this.#persist) {
      clearTimeout(this.#pendingWrite);
      this.#persistState();
    }
    this.#emit();
  }

  #persistState(): void {
    try {
      const { prefs, sites, directory } = this.#state;
      globalThis.localStorage?.setItem(PROVIDER_ICON_STORAGE_KEY, JSON.stringify({ prefs, sites, directory }));
    } catch {
      // Storage full or unavailable: the choice still applies for this session.
    }
  }

  seedSites(sites: ProviderIconState["sites"]) {
    if (!this.#persist) this.#set({ ...this.#state, sites });
  }

  setPref(id: string, pref: ProviderIconPref | null): void {
    if (!id) return;
    const prefs = { ...this.#state.prefs };
    if (pref === null || (pref.mode === "auto" && !pref.upload && !pref.letters && !pref.color)) delete prefs[id];
    else prefs[id] = pref;
    this.#set({ ...this.#state, prefs });
  }

  /** Record the providers a read model just returned, then look up site icons for new origins. */
  remember(providers: ReadonlyArray<ProviderIconSubject & { readonly name: string }>): void {
    let directory = this.#state.directory;
    for (const provider of providers) {
      const entry: ProviderDirectoryEntry = {
        name: provider.name,
        ...(provider.website ? { website: provider.website } : {}),
        ...(provider.endpointUrl ? { endpointUrl: provider.endpointUrl } : {}),
      };
      const known = directory[provider.id];
      if (known?.name === entry.name && known.website === entry.website && known.endpointUrl === entry.endpointUrl) continue;
      if (directory === this.#state.directory) directory = { ...directory };
      (directory as Record<string, ProviderDirectoryEntry>)[provider.id] = entry;
    }
    if (directory !== this.#state.directory) this.#set({ ...this.#state, directory });
    if (!this.canFetch) return;
    const now = Date.now();
    for (const provider of providers) {
      const url = siteIconUrl(provider);
      const key = siteIconKey(url);
      if (!url || !key || !wantsSiteIcon(provider, this.#state.prefs[provider.id])) continue;
      const entry = this.#state.sites[key];
      if (entry && (entry.status !== "none" || now - entry.at < MISS_RETRY_MS)) continue;
      void this.fetchSite(url);
    }
  }

  /** Look up a site's icon now; concurrent calls for one origin share a request. */
  fetchSite(url: string): Promise<SiteIconEntry | undefined> {
    const key = siteIconKey(url);
    const fetcher = this.#fetcher();
    if (!key || !fetcher) return Promise.resolve(undefined);
    const running = this.#inFlight.get(key);
    if (running) return running;
    this.#set({ ...this.#state, fetching: { ...this.#state.fetching, [key]: true } }, false);
    const request = fetcher(url).then(
      (result): SiteIconEntry | undefined => {
        if (!result.ok && result.reason === "invalid") return undefined;
        return result.ok
          ? { status: "found", icon: result.icon, at: Date.now() }
          : { status: result.reason === "skipped" ? "skipped" : "none", at: Date.now() };
      },
      () => ({ status: "none", at: Date.now() }) as SiteIconEntry,
    ).then((entry) => {
      this.#inFlight.delete(key);
      const fetching = { ...this.#state.fetching };
      delete fetching[key];
      let sites = this.#state.sites;
      if (entry) {
        sites = { ...sites, [key]: entry };
        const keys = Object.keys(sites);
        if (keys.length > MAX_SITES) {
          const oldest = keys.sort((a, b) => sites[a]!.at - sites[b]!.at).slice(0, keys.length - MAX_SITES);
          sites = Object.fromEntries(Object.entries(sites).filter(([origin]) => !oldest.includes(origin)));
        }
      }
      this.#set({ ...this.#state, sites, fetching }, false);
      if (entry && this.#persist) {
        clearTimeout(this.#pendingWrite);
        this.#pendingWrite = setTimeout(() => this.#persistState(), 200);
      }
      return entry;
    });
    this.#inFlight.set(key, request);
    return request;
  }
}

let realStore: ProviderIconStore | undefined;
let previewStore: ProviderIconStore | undefined;

export function providerIconStore(preview: boolean): ProviderIconStore {
  if (preview) {
    // Preview edits stay in memory and fetch nothing; the fixture supplies site icons.
    if (!previewStore) {
      const store = previewStore = new ProviderIconStore({ persist: false, fetcher: () => undefined });
      void import("../../preview/modelConfigFixtures").then(module => store.seedSites(module.previewProviderIconSeed().sites));
    }
    return previewStore;
  }
  realStore ??= new ProviderIconStore({ persist: true });
  return realStore;
}

/** Test helper: drop the module stores so the next read starts fresh. */
export function __resetProviderIconStoresForTests(): void {
  realStore = undefined;
  previewStore = undefined;
}

export function useProviderIcons(): { readonly store: ProviderIconStore; readonly state: ProviderIconState } {
  const { preview } = usePreviewMode();
  const store = providerIconStore(preview);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { store, state };
}
