import { Fragment, type ReactNode } from "react";
import { renderMagicKeywordText } from "../../MagicKeywordText";
import { OmpResourceChip, resourcePattern } from "../inline/OmpResourceChip";

/** Enhance only normal HAST text nodes. Fences, links, raw HTML and atoms have separate handlers. */
export function inlineProse(text: string, magic: boolean, resources: boolean): ReactNode {
  const prose = (value: string) => magic ? renderMagicKeywordText(value, true) : value;
  if (!resources || !text.includes("://")) return prose(text);
  const result: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(resourcePattern)) {
    const uri = match[0].replace(/[.,;:!?]+$/u, "");
    if (match.index > offset) result.push(<Fragment key={"t" + offset}>{prose(text.slice(offset, match.index))}</Fragment>);
    result.push(<OmpResourceChip key={match.index} uri={uri}>{uri}</OmpResourceChip>);
    offset = match.index + uri.length;
  }
  if (!offset) return prose(text);
  return <>{result}{prose(text.slice(offset))}</>;
}
