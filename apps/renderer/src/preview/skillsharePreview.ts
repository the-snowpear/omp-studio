import type { SkillshareHit, SkillshareResultMap } from "@omp-studio/studio-protocol";
import { isZh } from "../i18n";

function buildHit(zh: boolean): SkillshareHit {
  return {
    package: "@studio/service-review",
    description: zh
      ? "检查服务配置与运行日志，保存配置后由使用者明确启动。"
      : "Inspect service config and runtime logs; start services explicitly after saving config.",
    version: "1.2.0",
    downloads: 184,
    updatedAt: 1789948800000,
  };
}

export function getPreviewSkillshareStatus(): SkillshareResultMap["skillshare.status"] {
  return { registry: "https://skills.omp.sh", accountAuthenticated: true, publishAuthenticated: true, privateTokenChannel: true, actions: [] };
}

/** More registry packages so the Discover grid reads like a real storefront. */
function moreHits(zh: boolean): SkillshareResultMap["skillshare.search"]["hits"] {
  const day = 86400000, at = buildHit(zh).updatedAt;
  return [
    { package: "@omp/pr-review", version: "2.4.1", downloads: 12840, updatedAt: at - 2 * day,
      description: zh ? "按仓库约定审查 PR：读取 diff、跑测试并给出分级意见。" : "Reviews pull requests against repo conventions: reads the diff, runs tests, grades findings." },
    { package: "@omp/release-notes", version: "1.8.0", downloads: 6420, updatedAt: at - 5 * day,
      description: zh ? "从提交与合并请求生成双语发布说明草稿。" : "Drafts bilingual release notes from commits and merged pull requests." },
    { package: "@lab/flaky-hunter", version: "0.9.3", downloads: 2310, updatedAt: at - 9 * day,
      description: zh ? "重复运行可疑测试，定位不稳定用例并附上复现步骤。" : "Re-runs suspicious tests, isolates flaky cases and attaches reproduction steps." },
    { package: "@studio/ui-snapshot", version: "1.0.2", downloads: 980, updatedAt: at - 14 * day,
      description: zh ? "为改动过的页面截图并与基线比对，输出差异摘要。" : "Screenshots changed pages, compares them with the baseline and summarises the diff." },
    { package: "@legacy/lint-fixer", version: "0.4.0", downloads: 145, updatedAt: at - 120 * day, deprecated: zh ? "已由 @omp/pr-review 取代" : "Superseded by @omp/pr-review",
      description: zh ? "旧版自动修复 lint 问题的技能。" : "Older skill that auto-fixes lint findings." },
  ];
}

export function getPreviewSkillshareSearch(zh = isZh()): SkillshareResultMap["skillshare.search"] {
  const hits = [buildHit(zh), ...moreHits(zh)];
  return { hits, total: hits.length, page: 0, perPage: 20 };
}

export function getPreviewSkillsharePackage(
  zh = isZh(),
  name?: string,
  requestedVersion?: string,
  marks = true,
): SkillshareResultMap["skillshare.package"] {
  const all = [buildHit(zh), ...moreHits(zh)];
  const hit = (name ? all.find((item) => item.package === name) : undefined) ?? all[0]!;
  const owner = hit.package.startsWith("@") && hit.package.includes("/")
    ? hit.package.slice(1, hit.package.indexOf("/"))
    : "studio";
  const parts = hit.version.split(".").map(Number);
  const prevVersion =
    parts.length === 3 && parts.every(Number.isFinite)
      ? parts[1]! > 0
        ? `${parts[0]}.${parts[1]! - 1}.0`
        : parts[2]! > 0
          ? `${parts[0]}.${parts[1]}.${parts[2]! - 1}`
          : `${Math.max(0, parts[0]! - 1)}.9.0`
      : "1.0.0";
  const hasScripts = hit.package === "@studio/service-review" || hit.package === "@lab/flaky-hunter";
  const versions = [
    {
      version: hit.version,
      integrity: "sha512-3f9c2a17",
      bytes: 4120,
      fileCount: hasScripts ? 2 : 1,
      hasScripts,
      yanked: false,
      ...(hit.deprecated ? { deprecated: hit.deprecated } : {}),
      publishedAt: hit.updatedAt,
    },
    ...(prevVersion !== hit.version
      ? [
          {
            version: prevVersion,
            integrity: "sha512-9b71ce42",
            bytes: 3000,
            fileCount: 1,
            hasScripts: false,
            yanked: false,
            publishedAt: hit.updatedAt - 86400000,
          },
        ]
      : []),
  ];
  const chosen =
    (requestedVersion ? versions.find((row) => row.version === requestedVersion) : undefined) ??
    versions[0]!;
  const keywords = hit.package
    .replace(/^@/, "")
    .split(/[/-]+/u)
    .filter(Boolean);
  return {
    package: hit.package,
    description: hit.description,
    keywords,
    owners: [owner],
    tags: { latest: hit.version, ...(versions[1] ? { stable: versions[1].version } : {}) },
    totalVersions: versions.length,
    versions,
    selected: {
      version: chosen,
      files: chosen.hasScripts
        ? [
            { path: "SKILL.md", size: 3800, executable: false },
            { path: "scripts/check.sh", size: 320, executable: true },
          ]
        : [{ path: "SKILL.md", size: 3000, executable: false }],
      publisher: owner,
      provenance: marks
        ? (zh ? "演示：来自已验证的发布工作流" : "Demo: from verified release workflow")
        : (zh ? "来自已验证的发布工作流" : "From verified release workflow"),
    },
  };
}

export function getPreviewSkillshareInstalled(): SkillshareResultMap["skillshare.installed"] {
  const hit = buildHit(true);
  return { total: 3, skills: [
    { package: hit.package, scope: "project", range: "^1.0.0", version: "1.1.0", stored: true },
    { package: "@omp/pr-review", scope: "user", range: "^2.0.0", version: "2.4.1", stored: true },
    { package: "@omp/release-notes", scope: "project", range: "~1.8.0", version: "1.8.0", stored: false },
  ] };
}

export function getPreviewSkillshareTokens(): SkillshareResultMap["skillshare.tokens"] {
  const hit = buildHit(true);
  const day = 86400000;
  const now = Date.now();
  return {
    tokens: [
      {
        id: "demo-ci",
        name: "Release CI",
        packages: [hit.package],
        createdAt: now - 3 * day,
        expiresAt: now + 90 * day,
      },
    ],
  };
}

export const PREVIEW_SKILLSHARE_STATUS = getPreviewSkillshareStatus();
export const PREVIEW_SKILLSHARE_SEARCH = getPreviewSkillshareSearch();
export const PREVIEW_SKILLSHARE_PACKAGE = getPreviewSkillsharePackage();
export const PREVIEW_SKILLSHARE_INSTALLED = getPreviewSkillshareInstalled();
export const PREVIEW_SKILLSHARE_TOKENS = getPreviewSkillshareTokens();
