import { parseDiff, type DiffLine } from "./parseDiff";

export type DiffChangeKind = "changed" | "deleted" | "inserted";

/**
 * 一处差异：连在一起的几行删除、几行新增。「下一个差异」走的就是这个粒度（和 IDEA 一样），
 * 中间隔了没改动的行就是另一处。
 */
export interface DiffChange {
  readonly index: number;
  /** 两边都有行是改了几行；只有一边有行是纯删除、纯新增。 */
  readonly kind: DiffChangeKind;
  /** 旧文件里删掉了几行、新文件里加了几行。 */
  readonly removed: number;
  readonly added: number;
  /** 统一视图里的第几行到第几行（不含）。 */
  readonly start: number;
  readonly end: number;
  /** 并排视图里的第几行到第几行（不含）。 */
  readonly rowStart: number;
  readonly rowEnd: number;
}

/** 并排视图里的一行：左边一行、右边一行；纯删除、纯新增的那一边空着。 */
export interface SideRow {
  readonly left: DiffLine | undefined;
  readonly right: DiffLine | undefined;
  /** 属于第几处差异；没改动的行和两段之间的分隔行是 undefined。 */
  readonly change: number | undefined;
  /** 两段 hunk 之间的分隔行：这里省略了没改动的行。 */
  readonly gap: boolean;
}

export interface DiffModel {
  /** 统一视图的行，就是 `parseDiff` 的结果。 */
  readonly lines: readonly DiffLine[];
  readonly changes: readonly DiffChange[];
  readonly rows: readonly SideRow[];
  /** 统一视图里每一行属于第几处差异；没改动的行是 undefined。 */
  readonly owner: readonly (number | undefined)[];
  /** 改掉的行在另一边对应的那一行（按词高亮用）；两边行数不一样时多出来的那几行没有对应。 */
  readonly counterpart: ReadonlyMap<DiffLine, DiffLine>;
}

/** 正在收的一处差异：统一视图里从 `start` 起，并排视图里从 `rowStart` 起。 */
interface Block {
  readonly start: number;
  readonly rowStart: number;
  end: number;
  readonly removes: DiffLine[];
  readonly adds: DiffLine[];
}

/** 把统一差异整理成两种视图共用的样子：行、差异、并排的行。纯函数。 */
export function buildDiffModel(text: string): DiffModel {
  const lines = parseDiff(text);
  const changes: DiffChange[] = [];
  const rows: SideRow[] = [];
  const owner: (number | undefined)[] = Array.from({ length: lines.length });
  const counterpart = new Map<DiffLine, DiffLine>();
  let block: Block | undefined;
  // 收完的一处差异：两边按位置配成并排的行，多出来的那一边空着。
  const collect = () => {
    if (block === undefined) return;
    for (let i = 0; i < Math.max(block.removes.length, block.adds.length); i += 1) {
      const left = block.removes[i];
      const right = block.adds[i];
      rows.push({ left, right, change: changes.length, gap: false });
      if (left !== undefined && right !== undefined) {
        counterpart.set(left, right);
        counterpart.set(right, left);
      }
    }
    owner.fill(changes.length, block.start, block.end);
    changes.push({
      index: changes.length,
      kind: block.removes.length === 0 ? "inserted" : block.adds.length === 0 ? "deleted" : "changed",
      removed: block.removes.length,
      added: block.adds.length,
      start: block.start,
      end: block.end,
      rowStart: block.rowStart,
      rowEnd: rows.length,
    });
    block = undefined;
  };

  for (const [index, line] of lines.entries()) {
    if (line.kind === "add" || line.kind === "delete") {
      // git 把一处差异排成先删后增：增完又删，中间没有没改动的行，也是另一处。
      if (block === undefined || (line.kind === "delete" && block.adds.length > 0)) {
        collect();
        block = { start: index, end: index + 1, rowStart: rows.length, removes: [], adds: [] };
      } else block.end = index + 1;
      (line.kind === "delete" ? block.removes : block.adds).push(line);
      continue;
    }
    // 「文件末尾没有换行」的附注跟着它前面的行走，不把一处差异断成两处。
    if (line.kind === "note" && block !== undefined) {
      block.end = index + 1;
      continue;
    }
    collect();
    if (line.kind === "context") rows.push({ left: line, right: line, change: undefined, gap: false });
    // 画过内容之后又来一个 hunk：中间省略了没改动的行，隔一道线。
    else if (line.kind === "hunk" && rows.length > 0) rows.push({ left: undefined, right: undefined, change: undefined, gap: true });
  }
  collect();
  return { lines, changes, rows, owner, counterpart };
}
