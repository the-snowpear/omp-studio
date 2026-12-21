import type { ReactNode } from "react";
import { Icon } from "../../icons";
import { ExtensionAwareLink } from "../../conversation/ExtensionLinks";
import { FileLink } from "../../files/fileLinks";
import { isLikelyInlineFileReference } from "../../files/references";
import { OmpResourceChip } from "./OmpResourceChip";
import { isResourceUri } from "../resourceRoutes";
import type { ContentPolicy } from "../types";

// OMP recognizes mixed lowercase hex ids, leaving numbers and words such as deadbeef as code.
const COMMIT = /^(?=[\da-f]*\d)(?=[\da-f]*[a-f])[\da-f]{7,40}$/u;
const COLOR = /^#(?:[\da-f]{6}|(?=[\da-f]{0,2}[a-f])[\da-f]{3})$/iu;

export function InlineCodeView({ value, policy, linked }: { value: string; policy: ContentPolicy; linked: boolean }) {
  if (!linked && COMMIT.test(value)) return <code className="chip-code chip-commit"><Icon name="commit" extra="xs" />{value}</code>;
  if (COLOR.test(value)) return <code className="chip-code"><span className="chip-code-color" aria-hidden style={{ backgroundColor: value }} />{value}</code>;
  let content: ReactNode = value;
  if (!linked && policy.resources !== "none" && isResourceUri(value)) content = <OmpResourceChip uri={value} readOnly={policy.resources === "read"}>{value}</OmpResourceChip>;
  else if (!linked && policy.files && isLikelyInlineFileReference(value)) content = <FileLink href={value} inline>{value}</FileLink>;
  else if (!linked && policy.resources === "open" && /^[a-z][a-z0-9+.-]*:\/\/[^\s]+$/iu.test(value)) {
    content = <ExtensionAwareLink href={value} safe={false} plain>{value}</ExtensionAwareLink>;
  }
  return <code className="chip-code">{content}</code>;
}
