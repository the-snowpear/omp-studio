import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { getBrowserRelayInstallRegistryFile, isEnoent, isRecord, VERSION } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../../session/agent-session";
import { resolveCliEntryCmd } from "../../../subprocess/worker-client";
import { probeCdpResponse } from "../../../tools/browser/attach";
import { discoverRelayEndpoints } from "../../../tools/browser/relay/discovery";
import { embeddedRelayExtensionBuild } from "../../../tools/browser/relay/embedded-extension";
import {
	defaultRelayExtensionDir,
	extensionIdForPath,
	installedRelayExtensionStamp,
	loadRelayExtension,
	unpackedExtensionId,
} from "../../../tools/browser/relay/extension-files";
import {
	readRelayInstallRegistry,
	readRelayInstalls,
	registeredRelayExtensionIds,
	type RelayInstallLocations,
} from "../../../tools/browser/relay/installs";
import {
	matchesRelayNativeHostLauncher,
	type RelayNativeHostOptions,
} from "../../../tools/browser/relay/native-host-manifest";
import { relayCdpClientsOf, requestRelayRestart } from "../../../tools/browser/relay/probe";
import { DISCARDED_TABS_PROTOCOL_VERSION, isOlderOmpVersion, NATIVE_HOST } from "../../../tools/browser/relay/protocol";
import {
	type ChromiumBrowser,
	type ChromiumLocations,
	type ChromiumProfileInstall,
	chromiumUserDataDirs,
	findUnpackedInstalls,
	installedChromiumBrowsers,
	lastUsedProfile,
	startBrowser,
	stopBrowser,
} from "../../../tools/browser/relay/chromium-profiles";
import { installRelayInChromeWithReport } from "../../../tools/browser/relay/chrome/install";
import { runtimeText } from "../../locale";
import { cfgBrowserRelay, cfgBrowserRelayUrl } from "../../../tools/browser/settings";
import type {
	ChromeRelayBrowserRow,
	ChromeRelayEndpointHealth,
	ChromeRelayExtensionInstallRow,
	ChromeRelayHealthStatus,
	ChromeRelayHostStatus,
	ChromeRelayNativeHostManifestRow,
	ChromeRelayNativeHostStatus,
	ChromeRelayPolicyDenial,
	ChromeRelayPolicyStatus,
	ChromeRelayProfileRow,
	ChromeRelayWindowsRegistryEntry,
} from "../../chrome-relay-host-protocol";

interface CommandOutput {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface ChromeRelayHostEnvironment {
	locations?: ChromiumLocations;
	installLocations?: RelayInstallLocations;
	hostDir?: string;
	command?: readonly string[];
	probeTimeoutMs?: number;
	runRegistry?: (args: readonly string[]) => Promise<CommandOutput>;
	runPlutil?: (filePath: string) => Promise<CommandOutput>;
	linuxPolicyDirs?: ReadonlyArray<{ browser: string; dir: string }>;
	macManagedPolicyDirs?: readonly string[];
	installInChrome?: typeof installRelayInChromeWithReport;
	findInstalledBrowsers?: (locations?: ChromiumLocations) => Promise<ChromiumBrowser[]>;
	stopBrowser?: typeof stopBrowser;
	startBrowser?: typeof startBrowser;
	probeRelay?: (url: string, options: { timeoutMs: number }) => Promise<{ status: number; body: string } | null>;
	restartRelay?: typeof requestRelayRestart;
}

const WIN_POLICY_TARGETS: ReadonlyArray<{ browser: string; subkey: string }> = [
	{ browser: "Google Chrome", subkey: "Software\\Policies\\Google\\Chrome" },
	{ browser: "Microsoft Edge", subkey: "Software\\Policies\\Microsoft\\Edge" },
	{ browser: "Chromium", subkey: "Software\\Policies\\Chromium" },
];

export const WIN_NATIVE_HOST_KEYS: ReadonlyArray<{ browser: string; key: string }> = [
	{ browser: "Google Chrome", key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST}` },
	{ browser: "Microsoft Edge", key: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST}` },
	{ browser: "Chromium", key: `HKCU\\Software\\Chromium\\NativeMessagingHosts\\${NATIVE_HOST}` },
	{
		browser: "Brave",
		key: `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${NATIVE_HOST}`,
	},
];

const MAC_POLICY_TARGETS: ReadonlyArray<{ browser: string; bundleId: string }> = [
	{ browser: "Google Chrome", bundleId: "com.google.Chrome" },
	{ browser: "Google Chrome Beta", bundleId: "com.google.Chrome.beta" },
	{ browser: "Google Chrome Dev", bundleId: "com.google.Chrome.dev" },
	{ browser: "Google Chrome Canary", bundleId: "com.google.Chrome.canary" },
	{ browser: "Microsoft Edge", bundleId: "com.microsoft.Edge" },
	{ browser: "Chromium", bundleId: "org.chromium.Chromium" },
];

const LINUX_POLICY_DIRS: ReadonlyArray<{ browser: string; dir: string }> = [
	{ browser: "Google Chrome", dir: "/etc/opt/chrome/policies/managed" },
	{ browser: "Chromium", dir: "/etc/chromium/policies/managed" },
	{ browser: "Chromium", dir: "/etc/chromium-browser/policies/managed" },
	{ browser: "Microsoft Edge", dir: "/etc/opt/edge/policies/managed" },
];

export const UNPACKED_LOCATION = 4;

export async function defaultRunRegistry(args: readonly string[]): Promise<CommandOutput> {
	const proc = Bun.spawn(["reg.exe", ...args], { stdout: "pipe", stderr: "pipe" });
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}

async function defaultRunPlutil(filePath: string): Promise<CommandOutput> {
	const proc = Bun.spawn(["plutil", "-convert", "json", "-o", "-", filePath], { stdout: "pipe", stderr: "pipe" });
	const [exitCode, stdout, stderr] = await Promise.all([
		proc.exited,
		new Response(proc.stdout).text(),
		new Response(proc.stderr).text(),
	]);
	return { exitCode, stdout, stderr };
}

export async function readJsonSafe(file: string): Promise<unknown> {
	try {
		return await Bun.file(file).json();
	} catch {
		return undefined;
	}
}

export function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
	const left = path.resolve(a);
	const right = path.resolve(b);
	return platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function stringList(value: unknown): string[] {
	if (Array.isArray(value))
		return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
	if (typeof value === "string" && value.trim()) return [value.trim()];
	return [];
}

function parseRegList(stdout: string): string[] {
	const entries: string[] = [];
	for (const line of stdout.split(/\r?\n/u)) {
		const match = /^\s*\S+\s+REG_(?:SZ|EXPAND_SZ|MULTI_SZ)\s+(.+?)\s*$/u.exec(line);
		if (!match) continue;
		const value = match[1]!.trim();
		if (value) entries.push(value);
	}
	return entries;
}

function parseRegDword(stdout: string, valueName: string): number | undefined {
	const escaped = valueName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const match = new RegExp(`${escaped}\\s+REG_DWORD\\s+(0x[0-9a-f]+|\\d+)`, "iu").exec(stdout);
	if (!match) return undefined;
	const raw = match[1]!;
	const parsed = raw.toLowerCase().startsWith("0x") ? Number.parseInt(raw.slice(2), 16) : Number.parseInt(raw, 10);
	return Number.isFinite(parsed) ? parsed : undefined;
}

export function parseRegDefaultSz(stdout: string): string | undefined {
	for (const line of stdout.split(/\r?\n/u)) {
		const match = /^\s*\([^)]+\)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+?)\s*$/u.exec(line);
		if (match) return match[1]!.trim();
	}
	return undefined;
}

function evaluatePolicyRecord(
	record: Record<string, unknown>,
	context: {
		browser: string;
		scope: "machine" | "user" | "managed";
		source: string;
		extensionIds: readonly string[];
	},
	denials: ChromeRelayPolicyDenial[],
): void {
	const extBlock = stringList(record.ExtensionInstallBlocklist);
	const extAllow = new Set(stringList(record.ExtensionInstallAllowlist));
	const wildcardExtBlocked = extBlock.includes("*") && !extAllow.has("*");
	const matchedBlockedExts = context.extensionIds.filter(
		id => (wildcardExtBlocked && !extAllow.has(id)) || (extBlock.includes(id) && !extAllow.has(id)),
	);
	if (matchedBlockedExts.length > 0 || (wildcardExtBlocked && context.extensionIds.length === 0)) {
		const targetDesc = matchedBlockedExts.length > 0 ? matchedBlockedExts.join(", ") : "unpacked extensions";
		denials.push({
			browser: context.browser,
			policy: "ExtensionInstallBlocklist",
			scope: context.scope,
			source: context.source,
			value: extBlock,
			reason: runtimeText(
				`${context.browser} 的 ExtensionInstallBlocklist 策略阻止 ${targetDesc}（${context.source}）。`,
				`${context.browser} ${context.scope} policy ExtensionInstallBlocklist blocks ${targetDesc} (${context.source}).`,
			),
		});
	}

	const hostBlock = stringList(record.NativeMessagingBlocklist);
	const hostAllow = new Set(stringList(record.NativeMessagingAllowlist));
	const hostWildcardBlocked = hostBlock.includes("*") && !hostAllow.has("*") && !hostAllow.has(NATIVE_HOST);
	const hostExplicitBlocked = hostBlock.includes(NATIVE_HOST) && !hostAllow.has(NATIVE_HOST);
	if (hostWildcardBlocked || hostExplicitBlocked) {
		denials.push({
			browser: context.browser,
			policy: "NativeMessagingBlocklist",
			scope: context.scope,
			source: context.source,
			value: hostBlock,
			reason: runtimeText(
				`${context.browser} 的 NativeMessagingBlocklist 策略拒绝 Native Host "${NATIVE_HOST}"（${context.source}）。`,
				`${context.browser} ${context.scope} policy NativeMessagingBlocklist denies Native Messaging host "${NATIVE_HOST}" (${context.source}).`,
			),
		});
	}

	const userLevelHosts = record.NativeMessagingUserLevelHosts;
	if (userLevelHosts === false || userLevelHosts === 0) {
		denials.push({
			browser: context.browser,
			policy: "NativeMessagingUserLevelHosts",
			scope: context.scope,
			source: context.source,
			value: userLevelHosts,
			reason: runtimeText(
				`${context.browser} 的 NativeMessagingUserLevelHosts 为 0，拒绝用户级 Native Host "${NATIVE_HOST}"（${context.source}）。`,
				`${context.browser} ${context.scope} policy NativeMessagingUserLevelHosts is disabled (0), blocking user-level Native Messaging host "${NATIVE_HOST}" (${context.source}).`,
			),
		});
	}
}

export class ChromeRelayPlatformProbe {
	constructor(
		readonly session: AgentSession,
		readonly environment: ChromeRelayHostEnvironment = {},
	) {}
	platform(): NodeJS.Platform {
		return this.environment.locations?.platform ?? process.platform;
	}

	#installPaths() {
		const custom = this.environment.installLocations;
		const registryFile = custom?.registryFile ?? getBrowserRelayInstallRegistryFile();
		const defaultDir =
			custom?.defaultDir ??
			(custom?.registryFile
				? path.join(path.dirname(custom.registryFile), "extension")
				: defaultRelayExtensionDir());
		return { registryFile, defaultDir };
	}

	async installLocations(): Promise<Required<RelayInstallLocations>> {
		const custom = this.environment.installLocations;
		const relayUrl =
			custom?.relayUrl !== undefined
				? custom.relayUrl
				: custom?.registryFile
					? null
					: ((await discoverRelayEndpoints())[0] ?? null);
		return { ...this.#installPaths(), relayUrl };
	}

	#hostDir(): string {
		if (this.environment.hostDir) return path.resolve(this.environment.hostDir);
		return path.dirname(this.#installPaths().registryFile);
	}

	hostOptions(): RelayNativeHostOptions {
		return {
			platform: this.platform(),
			home: this.environment.locations?.home,
			configHome: this.environment.locations?.configHome,
			dir: this.#hostDir(),
			command: this.environment.command,
		};
	}

	manifestPaths(): Array<{ browser?: string; path: string }> {
		const platform = this.platform();
		const dir = this.#hostDir();
		const file = `${NATIVE_HOST}.json`;
		if (platform === "win32") return [{ path: path.join(dir, file) }];
		return chromiumUserDataDirs(this.environment.locations).map(entry => ({
			browser: entry.browser,
			path: path.join(entry.dir, "NativeMessagingHosts", file),
		}));
	}

	launcherPath(): string {
		return path.join(this.#hostDir(), this.platform() === "win32" ? "native-host.cmd" : "native-host");
	}

	async #expectedBuild(): Promise<string | null> {
		if (embeddedRelayExtensionBuild) return embeddedRelayExtensionBuild;
		try {
			return (await loadRelayExtension()).build;
		} catch {
			return null;
		}
	}

	hasCustomInstallScope(): boolean {
		return Boolean(
			this.environment.installLocations?.registryFile ||
			this.environment.installLocations?.defaultDir ||
			this.environment.hostDir ||
			this.environment.locations?.platform ||
			this.environment.locations?.home ||
			this.environment.locations?.configHome ||
			this.environment.command ||
			this.environment.runRegistry,
		);
	}

	async #inspectPolicies(extensionIds: readonly string[]): Promise<ChromeRelayPolicyStatus> {
		const platform = this.platform();
		const denials: ChromeRelayPolicyDenial[] = [];
		const warnings: string[] = [];

		if (platform === "win32") {
			const runRegistry = this.environment.runRegistry ?? defaultRunRegistry;
			for (const hive of ["HKLM", "HKCU"] as const) {
				const scope = hive === "HKLM" ? "machine" : "user";
				for (const target of WIN_POLICY_TARGETS) {
					const baseKey = `${hive}\\${target.subkey}`;
					const record: Record<string, unknown> = {};
					let hasAny = false;
					try {
						for (const listKey of [
							"ExtensionInstallBlocklist",
							"ExtensionInstallAllowlist",
							"NativeMessagingBlocklist",
							"NativeMessagingAllowlist",
						] as const) {
							const res = await runRegistry(["query", `${baseKey}\\${listKey}`]);
							if (res.exitCode === 0) {
								const items = parseRegList(res.stdout);
								if (items.length > 0) {
									record[listKey] = items;
									hasAny = true;
								}
							}
						}
						const userHosts = await runRegistry(["query", baseKey, "/v", "NativeMessagingUserLevelHosts"]);
						if (userHosts.exitCode === 0) {
							const dword = parseRegDword(userHosts.stdout, "NativeMessagingUserLevelHosts");
							if (dword !== undefined) {
								record.NativeMessagingUserLevelHosts = dword;
								hasAny = true;
							}
						}
					} catch (error) {
						warnings.push(
							runtimeText(
								`无法检查策略 ${baseKey}: ${String(error)}`,
								`Policy check failed for ${baseKey}: ${String(error)}`,
							),
						);
					}
					if (hasAny) {
						evaluatePolicyRecord(
							record,
							{ browser: target.browser, scope, source: baseKey, extensionIds },
							denials,
						);
					}
				}
			}
		} else if (platform === "darwin") {
			const runPlutil = this.environment.runPlutil ?? defaultRunPlutil;
			const user = os.userInfo().username;
			const dirs = this.environment.macManagedPolicyDirs ?? [
				path.join("/Library", "Managed Preferences"),
				...(user ? [path.join("/Library", "Managed Preferences", user)] : []),
			];
			for (const [index, dir] of dirs.entries()) {
				const scope: "machine" | "managed" = index === 0 ? "machine" : "managed";
				for (const target of MAC_POLICY_TARGETS) {
					for (const ext of [".plist", ".json"] as const) {
						const candidate = path.join(dir, `${target.bundleId}${ext}`);
						try {
							await fs.access(candidate);
						} catch {
							continue;
						}
						try {
							let parsed: unknown;
							if (ext === ".json") {
								parsed = await Bun.file(candidate).json();
							} else {
								const converted = await runPlutil(candidate);
								if (converted.exitCode !== 0) {
									warnings.push(
										runtimeText(
											`无法读取 macOS 管理策略 ${candidate}: ${converted.stderr.trim()}`,
											`Could not read macOS managed preference ${candidate}: ${converted.stderr.trim()}`,
										),
									);
									continue;
								}
								parsed = JSON.parse(converted.stdout);
							}
							if (isRecord(parsed)) {
								evaluatePolicyRecord(
									parsed,
									{ browser: target.browser, scope, source: candidate, extensionIds },
									denials,
								);
							}
						} catch (error) {
							warnings.push(
								runtimeText(
									`无法检查策略 ${candidate}: ${String(error)}`,
									`Policy check failed for ${candidate}: ${String(error)}`,
								),
							);
						}
					}
				}
			}
		} else if (platform === "linux") {
			const dirs = this.environment.linuxPolicyDirs ?? LINUX_POLICY_DIRS;
			const byBrowser = new Map<string, { record: Record<string, unknown>; sources: Map<string, string> }>();
			for (const { browser, dir } of dirs) {
				let entries: string[];
				try {
					entries = await fs.readdir(dir);
				} catch {
					continue;
				}
				for (const file of entries.sort()) {
					if (!file.endsWith(".json")) continue;
					const fullPath = path.join(dir, file);
					try {
						const parsed: unknown = await Bun.file(fullPath).json();
						if (isRecord(parsed)) {
							let merged = byBrowser.get(browser);
							if (!merged) {
								merged = { record: {}, sources: new Map() };
								byBrowser.set(browser, merged);
							}
							for (const [key, value] of Object.entries(parsed)) {
								merged.record[key] = value;
								merged.sources.set(key, fullPath);
							}
						}
					} catch (error) {
						warnings.push(
							runtimeText(
								`无法检查策略 ${fullPath}: ${String(error)}`,
								`Policy check failed for ${fullPath}: ${String(error)}`,
							),
						);
					}
				}
			}
			for (const [browser, merged] of byBrowser) {
				evaluatePolicyRecord(
					merged.record,
					{ browser, scope: "managed", source: [...new Set(merged.sources.values())].join("; "), extensionIds },
					denials,
				);
			}
		}

		const extensionBlocked = denials.some(d => d.policy === "ExtensionInstallBlocklist");
		const nativeHostBlocked = denials.some(d => d.policy === "NativeMessagingBlocklist");
		const userLevelHostsDisabled = denials.some(d => d.policy === "NativeMessagingUserLevelHosts");
		return {
			checked: warnings.length === 0 && ["win32", "darwin", "linux"].includes(platform),
			platform,
			blocked: denials.length > 0,
			extensionBlocked,
			nativeHostBlocked,
			userLevelHostsDisabled,
			denials,
			warnings,
		};
	}

	async inspectNativeHost(extensionIds: readonly string[]): Promise<ChromeRelayNativeHostStatus> {
		const platform = this.platform();
		const launcherPath = this.launcherPath();
		const launcherText = await Bun.file(launcherPath)
			.text()
			.catch(() => null);
		const launcherExists = launcherText !== null;
		const launcherValid =
			launcherText !== null &&
			matchesRelayNativeHostLauncher(launcherText, platform, this.environment.command ?? resolveCliEntryCmd());

		const expectedOrigins = new Set(extensionIds.map(id => `chrome-extension://${id}/`));
		const manifests: ChromeRelayNativeHostManifestRow[] = [];
		for (const target of this.manifestPaths()) {
			let raw: string | null = null;
			try {
				raw = await Bun.file(target.path).text();
			} catch (error) {
				if (!isEnoent(error)) {
					manifests.push({
						...(target.browser ? { browser: target.browser } : {}),
						path: target.path,
						exists: true,
						valid: false,
						pathMatchesLauncher: false,
						allowedOrigins: [],
						missingExtensionIds: [...extensionIds],
						error: error instanceof Error ? error.message : String(error),
					});
					continue;
				}
			}
			if (raw === null) {
				manifests.push({
					...(target.browser ? { browser: target.browser } : {}),
					path: target.path,
					exists: false,
					valid: false,
					pathMatchesLauncher: false,
					allowedOrigins: [],
					missingExtensionIds: [...extensionIds],
				});
				continue;
			}
			try {
				const parsed: unknown = JSON.parse(raw);
				const obj = isRecord(parsed) ? parsed : {};
				const allowedOrigins = Array.isArray(obj.allowed_origins)
					? obj.allowed_origins.filter((entry): entry is string => typeof entry === "string")
					: [];
				const manifestPath = typeof obj.path === "string" ? obj.path : "";
				const pathMatchesLauncher = manifestPath !== "" && samePath(manifestPath, launcherPath, platform);
				const originSet = new Set(allowedOrigins);
				const missingExtensionIds = extensionIds.filter(id => !originSet.has(`chrome-extension://${id}/`));
				const valid =
					obj.name === NATIVE_HOST &&
					obj.type === "stdio" &&
					pathMatchesLauncher &&
					missingExtensionIds.length === 0 &&
					(expectedOrigins.size === 0 || allowedOrigins.length > 0);
				manifests.push({
					...(target.browser ? { browser: target.browser } : {}),
					path: target.path,
					exists: true,
					valid,
					pathMatchesLauncher,
					allowedOrigins,
					missingExtensionIds,
				});
			} catch (error) {
				manifests.push({
					...(target.browser ? { browser: target.browser } : {}),
					path: target.path,
					exists: true,
					valid: false,
					pathMatchesLauncher: false,
					allowedOrigins: [],
					missingExtensionIds: [...extensionIds],
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		const windowsRegistry: ChromeRelayWindowsRegistryEntry[] = [];
		if (platform === "win32") {
			const runRegistry = this.environment.runRegistry ?? defaultRunRegistry;
			const expectedManifest = manifests[0]?.path;
			for (const entry of WIN_NATIVE_HOST_KEYS) {
				try {
					const res = await runRegistry(["query", entry.key, "/ve"]);
					if (res.exitCode !== 0) {
						windowsRegistry.push({
							browser: entry.browser,
							key: entry.key,
							registered: false,
							matchesManifest: false,
						});
						continue;
					}
					const regPath = parseRegDefaultSz(res.stdout);
					const matchesManifest = Boolean(
						regPath && expectedManifest && samePath(regPath, expectedManifest, platform),
					);
					windowsRegistry.push({
						browser: entry.browser,
						key: entry.key,
						registered: true,
						...(regPath ? { manifestPath: regPath } : {}),
						matchesManifest,
					});
				} catch (error) {
					windowsRegistry.push({
						browser: entry.browser,
						key: entry.key,
						registered: false,
						matchesManifest: false,
						error: error instanceof Error ? error.message : String(error),
					});
				}
			}
		}

		const hasValidManifest = manifests.some(m => m.exists && m.valid);
		const winRegistered =
			platform !== "win32" || windowsRegistry.some(entry => entry.registered && entry.matchesManifest);
		const registered = launcherExists && launcherValid && hasValidManifest && winRegistered;
		const needsRepair =
			!launcherExists ||
			!launcherValid ||
			!hasValidManifest ||
			manifests.some(m => m.exists && !m.valid) ||
			(platform === "win32" && !winRegistered);

		return {
			hostName: NATIVE_HOST,
			platform,
			launcherPath,
			launcherExists,
			launcherValid,
			registered,
			needsRepair,
			manifests,
			windowsRegistry,
		};
	}

	async #inspectProfiles(
		extensionIds: readonly string[],
		primaryExtensionId: string,
	): Promise<ChromeRelayProfileRow[]> {
		const targetIds = extensionIds.length > 0 ? extensionIds : [primaryExtensionId];
		const rows: ChromeRelayProfileRow[] = [];
		// Wrap upstream `findUnpackedInstalls` for canonical detection, then enrich with `profileDir` and `disabled`.
		const baseByKey = new Map<string, ChromiumProfileInstall>();
		for (const item of await findUnpackedInstalls(primaryExtensionId, this.environment.locations)) {
			baseByKey.set(`${item.browser}\0${item.profile}`, item);
		}
		for (const { browser, dir } of chromiumUserDataDirs(this.environment.locations)) {
			const localState = await readJsonSafe(path.join(dir, "Local State"));
			const profiles =
				isRecord(localState) && isRecord(localState.profile) ? localState.profile.info_cache : undefined;
			if (!isRecord(profiles)) continue;
			for (const [profileDir, info] of Object.entries(profiles)) {
				const prefs = await readJsonSafe(path.join(dir, profileDir, "Preferences"));
				const secure = await readJsonSafe(path.join(dir, profileDir, "Secure Preferences"));
				let matchedId = primaryExtensionId;
				let settings: Record<string, unknown> | undefined;
				for (const candidateId of targetIds) {
					const found =
						(isRecord(secure) &&
						isRecord(secure.extensions) &&
						isRecord(secure.extensions.settings) &&
						isRecord(secure.extensions.settings[candidateId])
							? secure.extensions.settings[candidateId]
							: undefined) ??
						(isRecord(prefs) &&
						isRecord(prefs.extensions) &&
						isRecord(prefs.extensions.settings) &&
						isRecord(prefs.extensions.settings[candidateId])
							? prefs.extensions.settings[candidateId]
							: undefined);
					if (found) {
						matchedId = candidateId;
						settings = found;
						break;
					}
				}
				const profileName = isRecord(info) && typeof info.name === "string" ? info.name : profileDir;
				const upstream = baseByKey.get(`${browser}\0${profileName}`);
				const loaded =
					settings?.location === UNPACKED_LOCATION ||
					Boolean(upstream?.loaded && matchedId === primaryExtensionId);
				const reasons = settings?.disable_reasons;
				const disabledFlag =
					settings !== undefined
						? settings.state === 0 ||
							(Array.isArray(reasons) ? reasons.length > 0 : typeof reasons === "number" && reasons !== 0)
						: Boolean(loaded && !upstream?.enabled);
				const enabled = loaded && !disabledFlag;
				const devMode =
					(isRecord(secure) &&
					isRecord(secure.extensions) &&
					isRecord(secure.extensions.ui) &&
					typeof secure.extensions.ui.developer_mode === "boolean"
						? secure.extensions.ui.developer_mode
						: undefined) ??
					(isRecord(prefs) &&
					isRecord(prefs.extensions) &&
					isRecord(prefs.extensions.ui) &&
					typeof prefs.extensions.ui.developer_mode === "boolean"
						? prefs.extensions.ui.developer_mode
						: undefined) ??
					upstream?.developerMode ??
					false;
				rows.push({
					browser,
					profile: profileName,
					profileDir,
					extensionId: matchedId,
					loaded,
					enabled,
					disabled: loaded ? disabledFlag : false,
					developerMode: devMode,
					...(Array.isArray(reasons)
						? { disableReasons: reasons.filter((r): r is number => typeof r === "number") }
						: typeof reasons === "number"
							? { disableReasons: reasons }
							: {}),
				});
			}
		}
		return rows;
	}

	async probeHealth(probeHealth: boolean): Promise<ChromeRelayHealthStatus> {
		const settingEnabled = this.session.settings ? cfgBrowserRelay.get(this.session.settings) : false;
		const configuredUrl = this.session.settings
			? cfgBrowserRelayUrl.get(this.session.settings)?.trim() || undefined
			: undefined;
		const discoveredEndpoints = await discoverRelayEndpoints();
		const candidates = new Map<string, boolean>();
		if (configuredUrl) candidates.set(configuredUrl.replace(/\/+$/, ""), true);
		for (const url of discoveredEndpoints) {
			const normalized = url.replace(/\/+$/, "");
			if (!candidates.has(normalized)) candidates.set(normalized, false);
		}
		if (!probeHealth) {
			return {
				settingEnabled,
				...(configuredUrl ? { configuredUrl } : {}),
				discoveredEndpoints,
				endpoints: [],
				ready: false,
			};
		}

		const probe = this.environment.probeRelay ?? probeCdpResponse;
		const timeoutMs = this.environment.probeTimeoutMs ?? 500;
		const endpoints: ChromeRelayEndpointHealth[] = [];
		for (const [url, configured] of candidates.entries()) {
			const response = await probe(`${url}/json/version`, { timeoutMs }).catch(() => null);
			if (response === null) {
				endpoints.push({ url, configured, outcome: "unreachable" });
				continue;
			}
			let parsed: Record<string, unknown> | undefined;
			try {
				const raw: unknown = JSON.parse(response.body);
				if (isRecord(raw)) parsed = raw;
			} catch {
				parsed = undefined;
			}
			const relayVersion = typeof parsed?.ompRelayVersion === "string" ? parsed.ompRelayVersion : "";
			const relayInstance =
				parsed && typeof parsed.ompRelayInstance === "string" ? parsed.ompRelayInstance : undefined;
			const cdpClients = parsed ? relayCdpClientsOf(parsed) : null;
			const extensionVersion =
				parsed && typeof parsed.ompExtensionVersion === "string" ? parsed.ompExtensionVersion : undefined;

			let outcome: ChromeRelayEndpointHealth["outcome"];
			let notice: string | undefined;
			if (response.status >= 200 && response.status < 300) {
				if (!parsed || parsed.ompRelayDiscardedTabsProtocol !== String(DISCARDED_TABS_PROTOCOL_VERSION)) {
					outcome = "outdated-relay";
				} else if (parsed.ompExtensionDiscardedTabsProtocol !== String(DISCARDED_TABS_PROTOCOL_VERSION)) {
					outcome = relayVersion !== VERSION ? "outdated-relay" : "outdated-extension";
				} else if (isOlderOmpVersion(relayVersion, VERSION) && cdpClients === 0) {
					outcome = "idle-older-relay";
				} else {
					outcome = "ready";
					if (extensionVersion !== undefined && isOlderOmpVersion(extensionVersion, VERSION)) {
						const origin =
							extensionVersion === "" ? "an older omp" : `omp ${extensionVersion}; this is omp ${VERSION}`;
						notice = runtimeText(
							`扩展版本已过期（${origin}）。请同步更新，并在 Chrome 中重新加载。`,
							`The omp extension is out of date (installed by ${origin}). Sync/update and reload the extension in Chrome.`,
						);
					}
				}
			} else if (response.status === 503) {
				outcome = parsed && relayVersion !== VERSION ? "outdated-relay" : "no-extension";
			} else {
				outcome = "unreachable";
			}

			endpoints.push({
				url,
				configured,
				outcome,
				httpStatus: response.status,
				...(relayVersion ? { relayVersion } : {}),
				...(relayInstance ? { relayInstance } : {}),
				...(extensionVersion !== undefined ? { extensionVersion } : {}),
				...(cdpClients !== null ? { cdpClients } : {}),
				...(notice ? { notice } : {}),
			});
		}

		const ready = endpoints.some(ep => ep.outcome === "ready");
		const firstNotice = endpoints.find(ep => ep.notice)?.notice;
		return {
			settingEnabled,
			...(configuredUrl ? { configuredUrl } : {}),
			discoveredEndpoints,
			endpoints,
			ready,
			...(firstNotice ? { notice: firstNotice } : {}),
		};
	}

	async getStatus(options: { dir?: string; probeHealth?: boolean } = {}): Promise<ChromeRelayHostStatus> {
		const locations = this.#installPaths();
		const platform = this.platform();
		const registry = await readRelayInstallRegistry(locations.registryFile).catch(() => ({
			installs: [],
			lastSynced: undefined,
		}));
		const recordedByKey = new Map<string, string | null>();
		for (const row of registry.installs) {
			const key = platform === "win32" ? row.dir.toLowerCase() : row.dir;
			recordedByKey.set(key, row.ompVersion);
		}
		const panelInstalls = await readRelayInstalls(locations).catch(() => []);
		const dirs = new Set<string>(panelInstalls.map(row => row.dir));
		if (options.dir) dirs.add(path.resolve(options.dir));
		if (dirs.size === 0) dirs.add(path.resolve(locations.defaultDir));

		const expectedBuild = await this.#expectedBuild();
		const installs: ChromeRelayExtensionInstallRow[] = [];
		for (const candidateDir of dirs) {
			const exists = await Bun.file(path.join(candidateDir, "manifest.json")).exists();
			const canonical = exists
				? await fs.realpath(candidateDir).catch(() => path.resolve(candidateDir))
				: path.resolve(candidateDir);
			const computedId = (await unpackedExtensionId(canonical)) ?? extensionIdForPath(canonical, platform);
			const manifest = exists ? await readJsonSafe(path.join(canonical, "manifest.json")) : undefined;
			const installedVersion =
				isRecord(manifest) && typeof manifest.version_name === "string" ? manifest.version_name : "";
			const stamp = exists ? await installedRelayExtensionStamp(canonical) : null;
			const key = platform === "win32" ? canonical.toLowerCase() : canonical;
			const recordedVersion = recordedByKey.get(key) ?? null;
			const upToDate =
				exists &&
				installedVersion === VERSION &&
				stamp !== null &&
				stamp.ompVersion === VERSION &&
				(expectedBuild === null || stamp.ompBuild === expectedBuild);
			installs.push({
				dir: canonical,
				extensionId: computedId,
				exists,
				missing: !exists,
				recordedVersion,
				installedVersion,
				installedBuild: stamp?.ompBuild ?? null,
				expectedVersion: VERSION,
				expectedBuild,
				upToDate,
				isDefault: samePath(canonical, locations.defaultDir, platform),
			});
		}

		const defaultExtensionId =
			(await unpackedExtensionId(locations.defaultDir)) ??
			extensionIdForPath(path.resolve(locations.defaultDir), platform);
		const registeredIds = await registeredRelayExtensionIds(locations).catch(() => []);
		const allIds = [...new Set([...registeredIds, ...installs.filter(i => i.exists).map(i => i.extensionId)])];
		const primaryId =
			(options.dir ? installs.find(i => samePath(i.dir, options.dir!, platform))?.extensionId : undefined) ??
			allIds[0] ??
			defaultExtensionId;

		const findInstalledBrowsers = this.environment.findInstalledBrowsers ?? installedChromiumBrowsers;
		const discoveredBrowsers = await findInstalledBrowsers(this.environment.locations).catch(() => []);
		const browsers: ChromeRelayBrowserRow[] = await Promise.all(
			discoveredBrowsers.map(async b => ({
				name: b.name,
				userDataDir: b.dir,
				executable: b.executable,
				...(b.bundleId ? { bundleId: b.bundleId } : {}),
				lastUsedProfile: await lastUsedProfile(b.dir),
			})),
		);

		const [profiles, nativeHost, health, policy] = await Promise.all([
			this.#inspectProfiles(allIds, primaryId),
			this.inspectNativeHost(allIds),
			this.probeHealth(options.probeHealth !== false),
			this.#inspectPolicies(allIds.length ? allIds : [defaultExtensionId]),
		]);

		return {
			ompVersion: VERSION,
			expectedBuild,
			defaultExtensionDir: path.resolve(locations.defaultDir),
			defaultExtensionId,
			registryFile: locations.registryFile,
			...(registry.lastSynced ? { lastSynced: registry.lastSynced } : {}),
			installs,
			browsers,
			profiles,
			nativeHost,
			health,
			policy,
		};
	}
}
