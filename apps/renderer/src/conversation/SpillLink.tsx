import { Children, createContext, useContext, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { parseMergeRequestLink } from "../git/mrLink";
import "./spillLink.css";

export const SpillViewer = createContext<((uri: string) => void) | undefined>(undefined);
const spillPattern = /^(?:local:\/\/\d+\.log|artifact:\/\/\d+)$/i;
const internalSchemePattern = /^(?:git|proc|session|mr):\/\//iu;
const internalResourcePattern = /^(?:git|proc|session):\/\/.+$/iu;
const illegalUriCharacterPattern = /[\u0000-\u0020\\<>"']/u;
export const isSpillUri = (uri: string) => spillPattern.test(uri);
export const isMergeRequestUri = (uri: string) => parseMergeRequestLink(uri) !== undefined;
export const hasStudioInternalScheme = (uri: string) => internalSchemePattern.test(uri);
export function isStudioInternalUri(uri: string): boolean {
  if (illegalUriCharacterPattern.test(uri)) return false;
  return internalResourcePattern.test(uri) || isMergeRequestUri(uri);
}

export function SpillLink({ uri, children }: { uri: string; children: ReactNode }) {
  const open = useContext(SpillViewer);
  const zh = useI18n().resolvedLanguage === "zh";
  const mr = isMergeRequestUri(uri);
  const internal = mr || (internalResourcePattern.test(uri) && !illegalUriCharacterPattern.test(uri));
  const session = /^session:\/\//iu.test(uri), git = /^git:\/\//iu.test(uri);
  const tip = mr ? (zh ? "查看 GitLab 合并请求" : "View GitLab merge request")
    : session ? (zh ? "在资源视图中查看会话" : "View session in Resources")
      : git ? (zh ? "在资源视图中查看 Git 信息" : "View Git details in Resources")
        : (zh ? "查看完整输出" : "View full output");
  return open && (internal || isSpillUri(uri)) ? <button type="button" className={`md-spill-link${internal ? " is-internal-resource" : ""}`} data-tip={tip} onClick={() => open(uri)}>
    <Icon name={mr || git ? "branch" : session ? "message" : "file-code"} extra="xs" /><span>{children}</span>
  </button> : <>{children}</>;
}

export function linkSpillText(children: ReactNode): ReactNode {
  return Children.map(children, child => typeof child !== "string" || !/(?:local|artifact|git|proc|session|mr):\/\//i.test(child) ? child
    : child.split(/(local:\/\/\d+\.log\b|artifact:\/\/\d+\b|(?:git|proc|session|mr):\/\/[^<>\s\])"'\\]+)/gi).map((part, index) => isSpillUri(part) || isStudioInternalUri(part)
      ? <SpillLink uri={part} key={index}>{part}</SpillLink> : part));
}
