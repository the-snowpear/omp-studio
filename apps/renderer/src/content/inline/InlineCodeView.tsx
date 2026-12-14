import type { ReactNode } from "react";
import { FileLink } from "../../files/fileLinks";
import { isLikelyInlineFileReference } from "../../files/fileTypes";
import { isResourceUri, OmpResourceChip } from "./OmpResourceChip";
import type { ContentPolicy } from "../types";

export function InlineCodeView({ value, policy, linked }: { value: string; policy: ContentPolicy; linked: boolean }) {
  let content: ReactNode = value;
  if (!linked && policy.resources !== "none" && isResourceUri(value)) content = <OmpResourceChip uri={value}>{value}</OmpResourceChip>;
  else if (!linked && policy.files && isLikelyInlineFileReference(value)) content = <FileLink href={value} inline>{value}</FileLink>;
  return <code className="chip-code">{content}</code>;
}
