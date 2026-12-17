import type { Root } from "hast";
import type { Definition, FootnoteDefinition } from "mdast";

export interface ContentPolicy {
  readonly files: boolean;
  readonly terminal: boolean;
  readonly automaticImages?: boolean;
  readonly omitImages?: true;
  readonly flattenHeadings?: "h4";
  readonly mergeRequestLinks?: true;
  readonly resources: "open" | "read" | "none";
  readonly repairOrphanFences: boolean;
  readonly magic: boolean;
  readonly sourceOffsets: boolean;
  readonly interactive: boolean;
}

export interface CodeFenceMeta { language: string; filename?: string }
export interface ScannedBlock {
  readonly key: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
  readonly source: string;
  readonly kind: string;
  readonly links: readonly Definition[];
  readonly notes: readonly FootnoteDefinition[];
  /** Only unindented, top-level open fences can append verbatim. */
  readonly fence?: { readonly language: string; readonly meta: string; readonly bodyAt: number };
  readonly labels: readonly string[];
}

export interface Footnote {
  readonly id: string;
  readonly ordinal: number;
  readonly references: readonly string[];
  readonly tree: Root;
}
export interface DocumentDefinitions {
  readonly links: ReadonlyMap<string, Definition>;
  readonly notes: ReadonlyMap<string, ScannedBlock>;
}

export interface BlockScanState {
  readonly source: string;
  readonly blocks: readonly ScannedBlock[];
  readonly definitions: DocumentDefinitions;
}
