/**
 * Public release asset names and release-job layout, per update platform.
 * Windows names are the historical ones, byte for byte; macOS adds its own
 * without touching them. Shared by build/verify-update-assets-v2, the update
 * history collector, the release gate and the publisher.
 */
import { join } from "node:path";

import { MAC_TARGET_PLATFORM, macDmgFileName, macUpdateZipFileName } from "./mac-bundle.mjs";
import { LINUX_TARGET_PLATFORM, linuxAppImageName, linuxDebName } from "./linux-bundle.mjs";
import { runtimeOsOf, RUNTIME_PLATFORMS, UPDATE_PLATFORMS } from "./target-platform.mjs";

export { MAC_TARGET_PLATFORM };

function archOf(platform) {
  return platform.slice(platform.indexOf("-") + 1);
}

/**
 * A release job builds macOS when it asks for it (OMP_TARGET_PLATFORM=darwin)
 * or runs on a Mac without saying otherwise; Windows otherwise, as before.
 */
export function releaseTargetsDarwin(env = process.env, hostPlatform = process.platform) {
  const requested = String(env.OMP_TARGET_PLATFORM ?? "").trim().toLowerCase();
  return requested === "darwin" || (requested === "" && hostPlatform === "darwin");
}

export function resolveReleasePlatform(env = process.env, host = { platform: process.platform, arch: process.arch }) {
  const platform = `${String(env.OMP_TARGET_PLATFORM ?? host.platform).trim().toLowerCase()}-${env.OMP_TARGET_ARCH ?? host.arch}`;
  if (!UPDATE_PLATFORMS.includes(platform)) throw new Error(`Unsupported desktop release platform: ${platform}`);
  return platform;
}

/** Public labels preserve the historical Windows and macOS names. */
export function assetPlatformLabel(platform) {
  const os = runtimeOsOf(platform);
  return `${os === "darwin" ? "macos" : os === "win32" ? "windows" : "linux"}-${archOf(platform)}`;
}

export function runtimeArchiveAssetName(runtimeVersion, platform) {
  return `OMP-Studio-Runtime-${runtimeVersion}-${assetPlatformLabel(platform)}.zip`;
}

export function remoteArchiveAssetName(appVersion, platform) {
  return `omp-studio-remote-${appVersion}-${platform}.${runtimeOsOf(platform) === "win32" ? "zip" : "tar.gz"}`;
}

/** The desktop artifact the update catalog points at: the NSIS Setup, or the macOS update zip. */
export function appUpdateAssetName(appVersion, platform) {
  if (!UPDATE_PLATFORMS.includes(platform)) throw new Error(`Unsupported desktop release platform: ${platform}`);
  if (platform === LINUX_TARGET_PLATFORM) return linuxAppImageName(appVersion);
  return runtimeOsOf(platform) === "darwin" ? macUpdateZipFileName(appVersion, archOf(platform)) : `OMP-Studio-Setup-${appVersion}-windows-${archOf(platform)}.exe`;
}

function installerDirectory(platform) {
  const os = runtimeOsOf(platform);
  return os === "darwin" ? "installer-mac" : os === "linux" ? "installer-linux" : "installer";
}

/** Where the native pack command leaves the artifact. */
export function packagedAppAssetPath(root, appVersion, platform) {
  return join(root, "outputs", installerDirectory(platform), appUpdateAssetName(appVersion, platform));
}

/**
 * A first-install download published beside the catalog but not updated
 * through it: the macOS dmg. On Windows the catalog's Setup serves both.
 */
export function firstInstallAssetName(appVersion, platform) {
  if (platform === LINUX_TARGET_PLATFORM) return linuxDebName(appVersion);
  return runtimeOsOf(platform) === "darwin" ? macDmgFileName(appVersion, archOf(platform)) : undefined;
}

export function packagedFirstInstallPath(root, appVersion, platform) {
  const name = firstInstallAssetName(appVersion, platform);
  return name === undefined ? undefined : join(root, "outputs", installerDirectory(platform), name);
}

/** The v1 migration feed only ever existed for Windows. */
export function legacyIndexName(platform) {
  if (platform === "win32-x64") return "update-index";
  if (platform === "win32-arm64") return "update-index-win32-arm64";
  return undefined;
}

/** outputs/release/<arch> for Windows (unchanged), outputs/release/darwin-arm64 for macOS. */
export function releaseOutputDirectory(root, platform) {
  return join(root, "outputs", "release", runtimeOsOf(platform) === "win32" ? archOf(platform) : platform);
}

/** The workflow artifact carrying one platform's candidate to the publish job. */
export function releaseCandidateName(platform) {
  return `release-candidate-${runtimeOsOf(platform) === "win32" ? archOf(platform) : platform}`;
}

/** Inverse of releaseCandidateName; undefined for anything else. */
export function platformOfReleaseCandidate(directoryName) {
  const match = /^release-candidate-(x64|arm64|darwin-arm64|darwin-x64|linux-x64)$/u.exec(directoryName);
  if (!match) return undefined;
  return match[1].includes("-") ? match[1] : `win32-${match[1]}`;
}

function* releaseNoteAssetNames(notes, repo, tag, downloadsOnly = false) {
  for (const match of notes.matchAll(/https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/releases\/download\/([^/\s]+)\/([^\s)<>]+)/gu)) {
    if (match[1] !== repo) continue;
    if (match[2] === tag) yield match[3];
    else if (downloadsOnly) throw new Error(`Release download points to ${match[2]}, expected ${tag}: ${match[3]}`);
  }
}

/** The download table is for this release. The changelog may also reference older releases. */
export function assertReleaseNotePlatforms(notes, repo, tag, appVersion, platforms, remotePlatforms = RUNTIME_PLATFORMS) {
  const section = notes.split(/^##[ \t]+/mu).slice(1).find(text => /^(?:下载|Downloads?\b)/iu.test(text)) ?? notes;
  const expected = new Set(remotePlatforms.map(platform => remoteArchiveAssetName(appVersion, platform)));
  for (const platform of platforms) {
    expected.add(appUpdateAssetName(appVersion, platform));
    const installer = firstInstallAssetName(appVersion, platform);
    if (installer) expected.add(installer);
  }
  const advertised = new Set(releaseNoteAssetNames(section, repo, tag, true));
  for (const name of advertised) {
    if (!expected.has(name)) throw new Error(`Unexpected release download: ${name}`);
  }
  const missing = [...expected].filter(name => !advertised.has(name));
  if (missing.length) throw new Error(`Missing release downloads for ${tag}: ${missing.join(", ")}`);
}

/** Curated download links may only advertise files present in this release. */
export function assertReleaseNoteAssets(notes, repo, tag, assets) {
  const names = new Set(assets);
  for (const name of releaseNoteAssetNames(notes, repo, tag)) {
    if (!names.has(name)) throw new Error(`Release notes advertise an unavailable asset: ${name}`);
  }
}
