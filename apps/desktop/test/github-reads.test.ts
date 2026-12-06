import assert from "node:assert/strict";
import { test } from "node:test";
import type { WorkspaceId } from "@omp-studio/client-contract";
import { GithubReads } from "../src/github-reads.js";
import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";

const repository = {
  remote: "origin", host: "github.com", ownerRepo: "acme/project", url: "https://github.com/acme/project", cwd: "workspace",
};

test("diff reads stop at the page limit without claiming the requested patch was unavailable upstream", async context => {
  const previousLocale = getDesktopLanguage();
  context.after(() => setDesktopLanguage(previousLocale));
  const pages: number[] = [];
  const reads = new GithubReads(async () => repository, async <T>(_repo: unknown, args: readonly string[]): Promise<T> => {
    const endpoint = args[0] ?? "";
    if (!endpoint.includes("/files?")) return { head: { sha: "expected-head" } } as T;
    const page = Number(new URL(`https://example.test/${endpoint}`).searchParams.get("page"));
    pages.push(page);
    const rows = Array.from({ length: 100 }, (_, index) => ({
      filename: page === 20 && index === 99 ? "last-page.txt" : `other-${page}-${index}.txt`,
      status: "modified", additions: 1, deletions: 0, patch: "+new",
    }));
    return rows as T;
  }, async () => []);
  const input = { workspaceId: "workspace" as WorkspaceId, number: 7, path: "not-found.txt", headOid: "expected-head" };
  for (const locale of ["zh", "en", "zh"] as const) {
    setDesktopLanguage(locale);
    pages.length = 0;
    const result = await reads.fileDiff(input);
    assert.deepEqual(pages, Array.from({ length: 20 }, (_, index) => index + 1));
    assert.equal(result.patch, "");
    assert.match(result.unavailableReason ?? "", locale === "zh" ? /分页上限/ : /page limit/);
  }
  pages.length = 0;
  const found = await reads.fileDiff({ ...input, path: "last-page.txt" });
  assert.equal(found.patch, "+new");
  assert.equal(found.unavailableReason, undefined);
  assert.equal(pages.length, 20);
});
