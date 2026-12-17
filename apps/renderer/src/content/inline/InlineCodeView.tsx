import type { ReactNode } from "react";
import { ExtensionAwareLink } from "../../conversation/ExtensionLinks";
import { FileLink } from "../../files/fileLinks";
import { isLikelyInlineFileReference } from "../../files/fileTypes";
import { OmpResourceChip } from "./OmpResourceChip";
import { isResourceUri } from "../resourceRoutes";
import type { ContentPolicy } from "../types";

export function InlineCodeView({ value, policy, linked }: { value: string; policy: ContentPolicy; linked: boolean }) {
  let content: ReactNode = value;
  if (!linked && policy.resources !== "none" && isResourceUri(value)) content = <OmpResourceChip uri={value} readOnly={policy.resources === "read"}>{value}</OmpResourceChip>;
  else if (!linked && policy.files && isLikelyInlineFileReference(value)) content = <FileLink href={value} inline>{value}</FileLink>;
  else if (!linked && policy.resources === "open" && /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/iu.test(value)) {
    content = <ExtensionAwareLink href={value} safe={false} plain>{value}</ExtensionAwareLink>;
  }
  return <code className="chip-code">{content}</code>;
}
