import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  CHROME_APP_UPDATE_CHANNELS,
  RETIRED_APP_UPDATE_CHANNELS,
  type AppUpdateInfo,
} from "../src/chrome-app-update-shared.js";
import {
  checkGitHubReleaseUpdate,
  compareSemver,
  findInstallerAsset,
  findWindowsInstallerAsset,
  parseSemver,
  registerChromeAppUpdateIpc,
  type GitHubReleaseResponse,
} from "../src/chrome-app-update.js";

class FakeIpcMain {
  readonly handlers = new Map<string, (event: any, payload?: any) => Promise<any>>();

  handle(channel: string, listener: (event: any, payload?: any) => Promise<any>): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  async invoke(channel: string, sender: any, payload?: any): Promise<any> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for ${channel}`);
    return handler({ sender }, payload);
  }
}

describe("chrome-app-update", () => {
  describe("semver parsing and comparison", () => {
    test("parseSemver parses standard and pre-release versions", () => {
      assert.deepEqual(parseSemver("1.2.3"), { major: 1, minor: 2, patch: 3 });
      assert.deepEqual(parseSemver("v0.1.4-beta.1"), { major: 0, minor: 1, patch: 4, prerelease: "beta.1" });
      assert.equal(parseSemver("invalid"), undefined);
      assert.equal(parseSemver("1.2"), undefined);
    });

    test("compareSemver orders versions correctly", () => {
      assert.ok(compareSemver("0.1.4", "0.1.3") > 0);
      assert.ok(compareSemver("0.1.3", "0.1.4") < 0);
      assert.equal(compareSemver("0.1.4", "0.1.4"), 0);
      assert.ok(compareSemver("1.0.0", "0.9.9") > 0);
      assert.ok(compareSemver("0.1.4", "0.1.4-beta.1") > 0);
      assert.ok(compareSemver("0.1.4-beta.1", "0.1.4") < 0);
    });
  });

  describe("findWindowsInstallerAsset", () => {
    test("selects setup exe and extracts metadata", () => {
      const assets = [
        { name: "source.zip", browser_download_url: "https://example.com/source.zip", size: 100 },
        { name: "OMP-Studio-Setup-0.1.4.exe", browser_download_url: "https://example.com/setup.exe", size: 50000000 },
        { name: "other.exe", browser_download_url: "https://example.com/other.exe", size: 200 },
      ];
      const match = findWindowsInstallerAsset(assets);
      assert.ok(match !== undefined);
      assert.equal(match.name, "OMP-Studio-Setup-0.1.4.exe");
      assert.equal(match.downloadUrl, "https://example.com/setup.exe");
      assert.equal(match.size, 50000000);
    });

    test("returns undefined if no exe is found", () => {
      assert.equal(findWindowsInstallerAsset([]), undefined);
      assert.equal(findWindowsInstallerAsset([{ name: "foo.zip", browser_download_url: "url" }]), undefined);
    });

    test("macOS gets the matching DMG, never an update ZIP or the Windows Setup", () => {
      const assets = [
        { name: "OMP-Studio-Setup-0.2.0-windows-x64.exe", browser_download_url: "https://example.com/setup.exe", size: 1 },
        { name: "OMP-Studio-0.2.0-macos-arm64.zip", browser_download_url: "https://example.com/mac.zip", size: 2 },
        { name: "OMP-Studio-0.2.0-macos-arm64.dmg", browser_download_url: "https://example.com/mac.dmg", size: 3 },
      ];
      assert.deepEqual(findInstallerAsset(assets, "darwin", "arm64"), { name: "OMP-Studio-0.2.0-macos-arm64.dmg", downloadUrl: "https://example.com/mac.dmg", size: 3 });
      assert.equal(findInstallerAsset(assets, "win32")?.name, "OMP-Studio-Setup-0.2.0-windows-x64.exe");
      assert.equal(findInstallerAsset(assets.slice(0, 2), "darwin", "arm64"), undefined);
      const intel = { name: "OMP-Studio-0.2.0-macos-x64.dmg", browser_download_url: "https://example.com/intel.dmg" };
      assert.equal(findInstallerAsset([...assets, intel], "darwin", "x64")?.downloadUrl, intel.browser_download_url);
      const linux = [
        ...assets,
        { name: "OMP-Studio-0.2.2-linux-arm64.AppImage", browser_download_url: "https://example.com/linux-arm64.AppImage" },
        { name: "OMP-Studio-0.2.2-linux-x64.AppImage", browser_download_url: "https://example.com/linux-x64.AppImage" },
      ];
      assert.equal(findInstallerAsset(linux, "linux", "x64")?.downloadUrl, "https://example.com/linux-x64.AppImage");
    });
  });

  describe("checkGitHubReleaseUpdate", () => {
    test("an Intel Mac gets release notes but no download when only the ARM64 DMG is published", async () => {
      const result = await checkGitHubReleaseUpdate({
        currentVersion: "0.1.3", platform: "darwin", arch: "x64",
        fetcher: async () => Response.json({
          tag_name: "v0.2.0", body: "Bug fixes",
          assets: [{ name: "OMP-Studio-0.2.0-macos-arm64.dmg", browser_download_url: "https://example.com/mac.dmg" }],
        }),
      });
      assert.equal(result.available, true);
      assert.equal(result.releaseNotes, "Bug fixes");
      assert.equal(result.downloadUrl, undefined);
      assert.equal(result.assetName, undefined);
    });

    test("Linux exposes release notes without offering a Windows desktop installer", async () => {
      const result = await checkGitHubReleaseUpdate({
        currentVersion: "0.1.3", platform: "linux",
        fetcher: async () => new Response(JSON.stringify({
          tag_name: "v0.2.0", html_url: "https://github.com/the-snowpear/omp-studio/releases/tag/v0.2.0",
          assets: [
            { name: "OMP-Studio-Setup-0.2.0-windows-x64.exe", browser_download_url: "https://example.com/setup.exe" },
            { name: "omp-studio-remote-0.2.0-linux-x64.tar.gz", browser_download_url: "https://example.com/remote.tar.gz" },
          ],
        })),
      });
      assert.equal(result.version, "0.2.0");
      assert.ok(result.htmlUrl);
      assert.equal(result.downloadUrl, undefined);
      assert.equal(result.assetName, undefined);
    });

    test("returns update info when newer release is found", async () => {
      const release: GitHubReleaseResponse = {
        tag_name: "v0.1.4",
        name: "OMP Studio 0.1.4",
        body: "Bug fixes and improvements",
        html_url: "https://github.com/release/v0.1.4",
        published_at: "2026-09-04T12:00:00Z",
        assets: [
          { name: "OMP-Studio-Setup-0.1.4.exe", browser_download_url: "https://github.com/setup.exe", size: 45000000 },
        ],
      };

      const mockFetcher = async () =>
        ({
          ok: true,
          status: 200,
          json: async () => release,
        }) as Response;

      const result = await checkGitHubReleaseUpdate({
        currentVersion: "0.1.3",
        fetcher: mockFetcher as any,
        platform: "win32",
      });

      assert.ok(result !== null);
      assert.equal(result.available, true);
      assert.equal(result.version, "0.1.4");
      assert.equal(result.assetName, "OMP-Studio-Setup-0.1.4.exe");
      assert.equal(result.downloadUrl, "https://github.com/setup.exe");
      assert.equal(result.releaseNotes, "Bug fixes and improvements");
    });

    test("returns available false when current version is >= latest release", async () => {
      const release: GitHubReleaseResponse = {
        tag_name: "v0.1.3",
        assets: [
          { name: "Setup.exe", browser_download_url: "https://example.com/Setup.exe" },
        ],
      };

      const mockFetcher = async () =>
        ({
          ok: true,
          status: 200,
          json: async () => release,
        }) as Response;

      const result = await checkGitHubReleaseUpdate({
        currentVersion: "0.1.3",
        fetcher: mockFetcher as any,
      });

      assert.ok(result !== null);
      assert.equal(result.available, false);
      assert.equal(result.version, "0.1.3");
    });

    test("throws on network error", async () => {
      const mockFetcher = async () => {
        throw new Error("Network error");
      };

      await assert.rejects(
        () => checkGitHubReleaseUpdate({ currentVersion: "0.1.3", fetcher: mockFetcher as any }),
        /Network error/,
      );
    });
  });

  test("legacy registration exposes only read-only check and retires executable channels", async () => {
    const ipc = new FakeIpcMain();
    for (const channel of RETIRED_APP_UPDATE_CHANNELS) ipc.handle(channel, async () => { throw new Error("retired handler called"); });
    const handle = registerChromeAppUpdateIpc({ ipcMain: ipc, isTrustedSender: () => true, currentVersion: "0.1.3" });
    assert.deepEqual([...ipc.handlers.keys()], [CHROME_APP_UPDATE_CHANNELS.check]);
    for (const channel of RETIRED_APP_UPDATE_CHANNELS) await assert.rejects(ipc.invoke(channel, {}, { filePath: "C:/unsafe.exe", url: "https://example.com/unsafe.exe" }), /No handler registered/);
    handle.dispose();
    assert.equal(ipc.handlers.size, 0);
  });
  test("read-only check rejects untrusted sender", async () => {
    const ipc = new FakeIpcMain();
    const handle = registerChromeAppUpdateIpc({ ipcMain: ipc, isTrustedSender: () => false, currentVersion: "0.1.3" });
    assert.equal(await ipc.invoke(CHROME_APP_UPDATE_CHANNELS.check, { isDestroyed: () => false }), null);
    handle.dispose();
  });
});
