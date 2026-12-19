import { Fragment, type ReactNode } from "react";
import { ExtensionAwareLink } from "../../conversation/ExtensionLinks";
import { renderMagicKeywordText } from "../../MagicKeywordText";
import { OmpResourceChip } from "../inline/OmpResourceChip";
import { isResourceUri, resourcePattern } from "../resourceRoutes";
import type { ContentPolicy } from "../types";

/** Enhance only normal HAST text nodes. Fences, links, raw HTML and atoms have separate handlers. */
export function inlineProse(text: string, magic: boolean, resources: ContentPolicy["resources"]): ReactNode {
  const plain = (value: string) => magic ? renderMagicKeywordText(value, true) : value;
  const prose = (value: string) => {
    if (resources === "none" || !/\[inference\]/i.test(value)) return plain(value);
    return value.split(/(\[inference\])(?![([])/i).map((part, i) => i % 2
      ? <span className="md-inference" key={i}>{part}</span>
      : <Fragment key={i}>{plain(part)}</Fragment>);
  };
  if (resources === "none" || !text.includes("://")) return prose(text);
  const result: ReactNode[] = [];
  let offset = 0;
  for (const match of text.matchAll(resourcePattern)) {
    const uri = match[0].replace(/[.,;:!?]+$/u, "");
    if (match.index > offset) result.push(<Fragment key={"t" + offset}>{prose(text.slice(offset, match.index))}</Fragment>);
    if (isResourceUri(uri)) {
      result.push(<OmpResourceChip key={match.index} uri={uri} readOnly={resources === "read"}>{uri}</OmpResourceChip>);
    } else if (resources === "open") {
      result.push(<ExtensionAwareLink key={match.index} href={uri} safe={false} plain>{uri}</ExtensionAwareLink>);
    } else result.push(uri);
    offset = match.index + uri.length;
  }
  if (!offset) return prose(text);
  return <>{result}{prose(text.slice(offset))}</>;
}
