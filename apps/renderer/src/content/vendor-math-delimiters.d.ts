export interface MathSpan {
  opener: "$" | "$$" | "\\(" | "\\[";
  display: boolean;
  end: number;
  body: string;
}
export function mathSpanAt(source: string, at: number, from?: number): MathSpan | undefined;
export function mathBlockAt(source: string): { raw: string; body: string } | undefined;
