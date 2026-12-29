import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, isRecord, VERSION } from "@oh-my-pi/pi-utils";
import {
	extensionIdForPath,
	installedRelayExtensionStamp,
	loadRelayExtension,
	unpackedExtensionId,
} from "../../../tools/browser/relay/extension-files";
import {
	installRelayExtension,
	readRelayInstallRegistry,
	registeredRelayExtensionIds,
	syncRelayInstalls,
} from "../../../tools/browser/relay/installs";
import {
	registerRelayNativeHost,
	type RelayNativeHostFailure,
	writeRelayNativeHost,
} from "../../../tools/browser/relay/native-host-manifest";
import { requestRelayRestart } from "../../../tools/browser/relay/probe";
import { isOlderOmpVersion } from "../../../tools/browser/relay/protocol";
import {
	chromiumUserDataDirs,
	findUnpackedInstalls,
	installedChromiumBrowsers,
	lastUsedProfile,
	startBrowser,
	stopBrowser,
} from "../../../tools/browser/relay/chromium-profiles";
import { installRelayInChromeWithReport } from "../../../tools/browser/relay/chrome/install";
import { unregisterUnpackedExtensions } from "../../../tools/browser/relay/chrome/secure-store";
import { runtimeText } from "../../locale";
import type {
	ChromeRelayHostInstallResult,
	ChromeRelayHostRepairResult,
	ChromeRelayHostSyncItem,
	ChromeRelayHostSyncResult,
	ChromeRelayHostUninstallResult,
	ChromeRelayHostUpdateResult,
	ChromeRelayProfileInstallReport,
} from "../../chrome-relay-host-protocol";
import {
	ChromeRelayPlatformProbe,
	WIN_NATIVE_HOST_KEYS,
	UNPACKED_LOCATION,
	defaultRunRegistry,
	samePath,
	parseRegDefaultSz,
	readJsonSafe,
} from "./platform-probe";
function manifestWarnings(failures: RelayNativeHostFailure[]): string[] {
	return failures.map(({ manifest, error }) => {
		const message = error instanceof Error ? error.message : String(error);
		return runtimeText(
			`无法写入浏览器清单 ${manifest}：${message}`,
			`Could not write browser manifest ${manifest}: ${message}`,
		);
	});
}

export class ChromeRelayMutations {
	constructor(readonly probe: ChromeRelayPlatformProbe) {}
	async #registerNativeHost(
		extensionIds: readonly string[],
	): Promise<{ manifestPaths: string[]; registryUpdated: boolean; warnings: string[] }> {
		const platform = this.probe.platform();
		if (platform === "win32" && !this.probe.hasCustomInstallScope()) {
			const failures = await registerRelayNativeHost(extensionIds);
			return {
				manifestPaths: this.probe.manifestPaths().map(row => row.path),
				registryUpdated: true,
				warnings: manifestWarnings(failures),
			};
		}
		const { manifests: manifestPaths, failures } = await writeRelayNativeHost(extensionIds, this.probe.hostOptions());
		const warnings = manifestWarnings(failures);
		if (platform !== "win32" || manifestPaths.length === 0)
			return { manifestPaths, registryUpdated: false, warnings };
		const runRegistry = this.probe.environment.runRegistry ?? defaultRunRegistry;
		for (const { key } of WIN_NATIVE_HOST_KEYS) {
			const result = await runRegistry(["add", key, "/ve", "/t", "REG_SZ", "/d", manifestPaths[0]!, "/f"]);
			if (result.exitCode !== 0) {
				throw new Error(
					runtimeText(
						`无法注册 Native Host：${result.stderr.trim()}`,
						`Could not register the omp native messaging host: ${result.stderr.trim()}`,
					),
				);
			}
		}
		return { manifestPaths, registryUpdated: true, warnings };
	}

	async #restartOutdatedRelays(): Promise<string[]> {
		const restart = this.probe.environment.restartRelay ?? requestRelayRestart;
		const health = await this.probe.probeHealth(true);
		const restarted: string[] = [];
		for (const endpoint of health.endpoints) {
			if (
				endpoint.outcome === "idle-older-relay" ||
				(endpoint.relayVersion && isOlderOmpVersion(endpoint.relayVersion, VERSION))
			) {
				const ok = await restart(endpoint.url, { idleOnly: true }).catch(() => false);
				if (ok) restarted.push(endpoint.url);
			}
		}
		return restarted;
	}

	async #installProfile(
		dir: string,
		options: { browser?: string; profile?: string },
	): Promise<ChromeRelayProfileInstallReport[]> {
		const findBrowsers = this.probe.environment.findInstalledBrowsers ?? installedChromiumBrowsers;
		const browsers = await findBrowsers(this.probe.environment.locations);
		const name = options.browser?.toLowerCase();
		const browser = name
			? browsers.find(browser => browser.name.toLowerCase().includes(name))
			: (browsers.find(browser => browser.name === "Google Chrome") ?? browsers[0]);
		if (!browser) return [];
		const profile = options.profile ?? (await lastUsedProfile(browser.dir));
		const install = this.probe.environment.installInChrome ?? installRelayInChromeWithReport;
		const { profileDir, authenticators, restarted } = await install(dir, {
			browser,
			profileDir: path.join(browser.dir, profile),
		});
		return [{ browser: browser.name, profileDir, authenticators, restarted }];
	}

	async install(
		options: {
			dir?: string;
			browser?: string;
			profile?: string;
			registerChrome?: boolean;
		} = {},
	): Promise<ChromeRelayHostInstallResult> {
		const locations = await this.probe.installLocations();
		const targetDir = path.resolve(options.dir ?? locations.defaultDir);
		const canonicalDir = await installRelayExtension(targetDir, locations);
		const extensionIds = await registeredRelayExtensionIds(locations);
		const { manifestPaths, warnings } = await this.#registerNativeHost(extensionIds);
		const extensionId = extensionIdForPath(canonicalDir, this.probe.platform());

		let profileInstalls: ChromeRelayProfileInstallReport[] = [];
		let profileInstallError: string | undefined;
		if (options.registerChrome !== false) {
			const existingProfiles = await findUnpackedInstalls(extensionId, this.probe.environment.locations);
			const alreadyLoaded =
				!options.profile &&
				existingProfiles.some(
					row =>
						row.loaded && (!options.browser || row.browser.toLowerCase().includes(options.browser.toLowerCase())),
				);
			if (!alreadyLoaded) {
				try {
					profileInstalls = await this.#installProfile(canonicalDir, options);
				} catch (error) {
					profileInstallError = error instanceof Error ? error.message : String(error);
					warnings.push(
						runtimeText(
							`无法向 Chrome Profile 注册扩展：${profileInstallError}`,
							`Could not register extension in Chrome profile: ${profileInstallError}`,
						),
					);
				}
			}
		}

		const status = await this.probe.getStatus({ dir: canonicalDir });
		for (const denial of status.policy.denials) warnings.push(denial.reason);
		return {
			action: "install",
			dir: canonicalDir,
			extensionId,
			ompVersion: VERSION,
			manifestPaths,
			registeredNativeHost: true,
			profileInstalls,
			...(profileInstallError ? { profileInstallError } : {}),
			warnings,
			status,
		};
	}

	async sync(options: { restartOutdatedRelay?: boolean } = {}): Promise<ChromeRelayHostSyncResult> {
		const locations = await this.probe.installLocations();
		const rawResults = await syncRelayInstalls({
			mode: "explicit",
			...locations,
			nativeHost: this.probe.hostOptions(),
		});
		const warnings = rawResults.filter(r => r.status === "failed").map(r => `${r.dir}: ${r.error}`);
		const restartedEndpoints = options.restartOutdatedRelay ? await this.#restartOutdatedRelays() : [];
		const status = await this.probe.getStatus();
		warnings.push(...status.policy.denials.map(d => d.reason));
		return {
			action: "sync",
			results: rawResults as ChromeRelayHostSyncItem[],
			restartedEndpoints,
			warnings,
			status,
		};
	}

	async update(options: { dir?: string; restartOutdatedRelay?: boolean } = {}): Promise<ChromeRelayHostUpdateResult> {
		const locations = await this.probe.installLocations();
		const registry = await readRelayInstallRegistry(locations.registryFile).catch(() => ({ installs: [] }));
		if (
			registry.installs.length === 0 &&
			(options.dir || (await Bun.file(path.join(locations.defaultDir, "manifest.json")).exists()))
		) {
			const installedDir = await installRelayExtension(path.resolve(options.dir ?? locations.defaultDir), locations);
			const ids = await registeredRelayExtensionIds(locations);
			const { warnings } = await this.#registerNativeHost(ids);
			const restartedEndpoints = options.restartOutdatedRelay !== false ? await this.#restartOutdatedRelays() : [];
			const status = await this.probe.getStatus({ dir: installedDir });
			return {
				action: "update",
				results: [{ dir: installedDir, status: "written", ompVersion: VERSION }],
				restartedEndpoints,
				warnings: [...warnings, ...status.policy.denials.map(d => d.reason)],
				status,
			};
		}
		const rawResults = await syncRelayInstalls({
			mode: "explicit",
			...locations,
			nativeHost: this.probe.hostOptions(),
		});
		const ids = await registeredRelayExtensionIds(locations).catch(() => []);
		let hostWarnings: string[] = [];
		if (ids.length > 0) {
			const hostStatus = await this.probe.inspectNativeHost(ids);
			if (hostStatus.needsRepair) hostWarnings = (await this.#registerNativeHost(ids)).warnings;
		}
		const restartedEndpoints = options.restartOutdatedRelay !== false ? await this.#restartOutdatedRelays() : [];
		const status = await this.probe.getStatus({ dir: options.dir });
		const warnings = [
			...hostWarnings,
			...rawResults.filter(r => r.status === "failed").map(r => `${r.dir}: ${r.error}`),
			...status.policy.denials.map(d => d.reason),
		];
		return {
			action: "update",
			results: rawResults as ChromeRelayHostSyncItem[],
			restartedEndpoints,
			warnings,
			status,
		};
	}

	async repair(
		options: {
			browser?: string;
			profile?: string;
			repairProfile?: boolean;
			installIfMissing?: boolean;
		} = {},
	): Promise<ChromeRelayHostRepairResult> {
		const locations = await this.probe.installLocations();
		let extensionIds = await registeredRelayExtensionIds(locations).catch(() => []);
		if (extensionIds.length === 0 && options.installIfMissing !== false) {
			await installRelayExtension(locations.defaultDir, locations);
			extensionIds = await registeredRelayExtensionIds(locations);
		}
		const syncResults =
			extensionIds.length > 0
				? ((await syncRelayInstalls({
						mode: "explicit",
						...locations,
						nativeHost: this.probe.hostOptions(),
					})) as ChromeRelayHostSyncItem[])
				: [];
		if (options.installIfMissing !== false) {
			for (const [index, item] of syncResults.entries()) {
				if (item.status !== "missing") continue;
				try {
					// An explicit repair may recreate a registered folder; ordinary sync deliberately does not.
					const dir = await installRelayExtension(item.dir, locations);
					syncResults[index] = { dir, status: "written", ompVersion: VERSION };
				} catch (error) {
					syncResults[index] = {
						dir: item.dir,
						status: "failed",
						error: error instanceof Error ? error.message : String(error),
					};
				}
			}
			extensionIds = await registeredRelayExtensionIds(locations);
		}
		const idsToRegister =
			extensionIds.length > 0
				? extensionIds
				: [extensionIdForPath(path.resolve(locations.defaultDir), this.probe.platform())];
		const { manifestPaths, registryUpdated, warnings: hostWarnings } = await this.#registerNativeHost(idsToRegister);

		const warnings = syncResults.flatMap(item =>
			item.status === "failed"
				? [`${item.dir}: ${item.error}`]
				: item.status === "missing"
					? [runtimeText(`扩展目录仍缺失：${item.dir}`, `Extension directory is still missing: ${item.dir}`)]
					: [],
		);
		let profileInstalls: ChromeRelayProfileInstallReport[] = [];
		let profileInstallError: string | undefined;
		warnings.push(...hostWarnings);
		if (options.repairProfile) {
			const registry = await readRelayInstallRegistry(locations.registryFile).catch(() => ({ installs: [] }));
			const targetDir = registry.installs[0]?.dir ?? locations.defaultDir;
			if (await Bun.file(path.join(targetDir, "manifest.json")).exists()) {
				try {
					profileInstalls = await this.#installProfile(targetDir, options);
				} catch (error) {
					profileInstallError = error instanceof Error ? error.message : String(error);
					warnings.push(
						runtimeText(
							`无法修复 Chrome Profile 扩展注册：${profileInstallError}`,
							`Could not repair Chrome profile registration: ${profileInstallError}`,
						),
					);
				}
			} else {
				profileInstallError = runtimeText(
					`扩展文件缺失，无法修复 Profile 注册：${targetDir}`,
					`Extension files are missing; cannot repair profile registration: ${targetDir}`,
				);
				warnings.push(profileInstallError);
			}
		}

		const status = await this.probe.getStatus();
		for (const denial of status.policy.denials) warnings.push(denial.reason);
		return {
			action: "repair",
			extensionIds: idsToRegister,
			manifestPaths,
			registryUpdated,
			syncResults,
			profileInstalls,
			...(profileInstallError ? { profileInstallError } : {}),
			warnings,
			status,
		};
	}

	async uninstall(
		options: {
			removeProfileRegistrations?: boolean;
			removeExtensionFiles?: boolean;
		} = {},
	): Promise<ChromeRelayHostUninstallResult> {
		const platform = this.probe.platform();
		const locations = await this.probe.installLocations();
		const warnings: string[] = [];

		const registry = await readRelayInstallRegistry(locations.registryFile).catch(() => ({ installs: [] }));
		const registeredIds = await registeredRelayExtensionIds(locations).catch(() => []);
		const defaultId =
			(await unpackedExtensionId(locations.defaultDir)) ??
			extensionIdForPath(path.resolve(locations.defaultDir), platform);
		const candidateIds = new Set<string>([...registeredIds, defaultId]);

		const removedManifestPaths: string[] = [];
		for (const target of this.probe.manifestPaths()) {
			try {
				await fs.unlink(target.path);
				removedManifestPaths.push(target.path);
			} catch (error) {
				if (!isEnoent(error)) {
					warnings.push(
						runtimeText(
							`无法移除清单 ${target.path}: ${String(error)}`,
							`Failed to remove manifest ${target.path}: ${String(error)}`,
						),
					);
				}
			}
		}

		let removedLauncherPath: string | undefined;
		const launcher = this.probe.launcherPath();
		try {
			await fs.unlink(launcher);
			removedLauncherPath = launcher;
		} catch (error) {
			if (!isEnoent(error)) {
				warnings.push(
					runtimeText(
						`无法移除启动文件 ${launcher}: ${String(error)}`,
						`Failed to remove launcher ${launcher}: ${String(error)}`,
					),
				);
			}
		}

		const removedRegistryKeys: string[] = [];
		if (platform === "win32") {
			const runRegistry = this.probe.environment.runRegistry ?? defaultRunRegistry;
			const expectedManifest = this.probe.manifestPaths()[0]?.path;
			for (const entry of WIN_NATIVE_HOST_KEYS) {
				try {
					const query = await runRegistry(["query", entry.key, "/ve"]);
					if (query.exitCode !== 0) continue;
					const registeredPath = parseRegDefaultSz(query.stdout);
					const isOurs =
						registeredPath !== undefined &&
						expectedManifest !== undefined &&
						samePath(registeredPath, expectedManifest, platform);
					if (!isOurs) continue;
					const del = await runRegistry(["delete", entry.key, "/f"]);
					if (del.exitCode === 0) removedRegistryKeys.push(entry.key);
					else
						warnings.push(
							runtimeText(
								`无法移除注册表项 ${entry.key}: ${del.stderr.trim()}`,
								`Failed to remove registry key ${entry.key}: ${del.stderr.trim()}`,
							),
						);
				} catch (error) {
					warnings.push(
						runtimeText(
							`无法移除注册表项 ${entry.key}: ${String(error)}`,
							`Failed to inspect/remove registry key ${entry.key}: ${String(error)}`,
						),
					);
				}
			}
		}

		const removedProfileRegistrations: Array<{ browser: string; profileDir: string; extensionId: string }> = [];
		if (options.removeProfileRegistrations !== false) {
			const findInstalledBrowsers = this.probe.environment.findInstalledBrowsers ?? installedChromiumBrowsers;
			const installedBrowsers = await findInstalledBrowsers(this.probe.environment.locations).catch(() => []);
			const browserStop = this.probe.environment.stopBrowser ?? stopBrowser;
			const browserStart = this.probe.environment.startBrowser ?? startBrowser;
			const browserByDir = new Map(
				installedBrowsers.map(b => [platform === "win32" ? b.dir.toLowerCase() : b.dir, b]),
			);

			for (const { browser, dir } of chromiumUserDataDirs(this.probe.environment.locations)) {
				const localState = await readJsonSafe(path.join(dir, "Local State"));
				const profiles =
					isRecord(localState) && isRecord(localState.profile) ? localState.profile.info_cache : undefined;
				if (!isRecord(profiles)) continue;

				const matchingProfiles: string[] = [];
				for (const profileDir of Object.keys(profiles)) {
					const prefs = await readJsonSafe(path.join(dir, profileDir, "Preferences"));
					const secure = await readJsonSafe(path.join(dir, profileDir, "Secure Preferences"));
					const hasAny = [...candidateIds].some(id => {
						const secEntry =
							isRecord(secure) && isRecord(secure.extensions) && isRecord(secure.extensions.settings)
								? secure.extensions.settings[id]
								: undefined;
						const normEntry =
							isRecord(prefs) && isRecord(prefs.extensions) && isRecord(prefs.extensions.settings)
								? prefs.extensions.settings[id]
								: undefined;
						const chosen = isRecord(secEntry) ? secEntry : isRecord(normEntry) ? normEntry : undefined;
						return chosen !== undefined && chosen.location === UNPACKED_LOCATION;
					});
					if (hasAny) matchingProfiles.push(profileDir);
				}
				if (matchingProfiles.length === 0) continue;

				const browserInfo = browserByDir.get(platform === "win32" ? dir.toLowerCase() : dir);
				if (!browserInfo) {
					warnings.push(
						runtimeText(
							`无法定位 ${browser} 可执行文件，保留其 Profile 扩展记录。`,
							`Cannot locate ${browser}; its profile extension records were preserved.`,
						),
					);
					continue;
				}
				let wasRunning = false;
				try {
					wasRunning = await browserStop(browserInfo);
					for (const profileDir of matchingProfiles) {
						const removed = await unregisterUnpackedExtensions(
							browserInfo,
							path.join(dir, profileDir),
							candidateIds,
						);
						for (const id of removed) {
							removedProfileRegistrations.push({ browser, profileDir, extensionId: id });
						}
					}
				} catch (error) {
					warnings.push(
						runtimeText(
							`无法移除 ${browser} Profile 扩展注册：${String(error)}`,
							`Could not remove Chrome profile registration for ${browser}: ${String(error)}`,
						),
					);
				} finally {
					if (wasRunning && browserInfo) {
						await browserStart(browserInfo).catch(() => {});
					}
				}
			}
		}

		// Clear install registry entries (or delete installs.json).
		try {
			await fs.unlink(locations.registryFile);
		} catch (error) {
			if (!isEnoent(error)) {
				warnings.push(
					runtimeText(
						`无法移除安装记录 ${locations.registryFile}: ${String(error)}`,
						`Failed to remove install registry ${locations.registryFile}: ${String(error)}`,
					),
				);
			}
		}

		const removedExtensionDirs: string[] = [];
		if (options.removeExtensionFiles) {
			const bundle = await loadRelayExtension();
			for (const extDir of new Set([...registry.installs.map(row => row.dir), locations.defaultDir])) {
				const resolved = path.resolve(extDir);
				if (!(await installedRelayExtensionStamp(resolved))) continue;
				try {
					for (const name of Object.keys(bundle.files))
						await fs.unlink(path.join(resolved, name)).catch(error => {
							if (!isEnoent(error)) throw error;
						});
					await fs.rmdir(resolved).catch(error => {
						if (error.code !== "ENOTEMPTY") throw error;
					});
					removedExtensionDirs.push(resolved);
				} catch (error) {
					warnings.push(
						runtimeText(
							`无法移除扩展文件 ${resolved}: ${String(error)}`,
							`Could not remove extension files ${resolved}: ${String(error)}`,
						),
					);
				}
			}
		}

		const status = await this.probe.getStatus({ probeHealth: false });
		return {
			action: "uninstall",
			removedManifestPaths,
			...(removedLauncherPath ? { removedLauncherPath } : {}),
			removedRegistryKeys,
			removedProfileRegistrations,
			removedExtensionDirs,
			warnings,
			status,
		};
	}
}
