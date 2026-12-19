import { useContext } from "react";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { richTextToPlainCopy } from "../../composer/richTextAdapter";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { AtomContext } from "../ContentContext";
import { capsuleIndex } from "../sourceMap";
import { MediaCapsule } from "../../media/AttachmentPlayer";
import { ImageView } from "./ImageView";
import "../../composer/secrets.css";

export function AtomChipView({ token }: { token: string }) {
  const { map, capsule, references, sessionId } = useContext(AtomContext);
  if (map && capsule) {
    const index = capsuleIndex(token, map);
    const node = index === undefined ? undefined : map.doc.nodes[index];
    if (node?.type === "chip") return <span className="md-capsule" data-composer-node={index}>{capsule(node.chip)}</span>;
  }
  if (token.startsWith("$$SEC")) return <>{token}</>;
  const match = references?.[token];
  if (!match || !sessionId || match.sessionId !== sessionId) return <>{token}</>;
  return <RichTextAtomChip atom={match.atom} />;
}

export function RichTextAtomChip({ atom }: { atom: RichTextAtom }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (atom.type === "audio" || atom.type === "video") return <MediaCapsule atom={atom} />;
  const label = atom.type === "secret" ? (atom.ephemeral || !atom.id ? (zh ? "临时秘密" : "Session secret") : `@s:${atom.id}`)
    : atom.type === "image" ? `${zh ? "图" : "Img"}${atom.n}`
      : atom.type === "paste" ? `${zh ? "粘贴" : "Paste"}${atom.n}` : atom.type === "model" ? atom.name : atom.type === "skill" ? atom.name : atom.label;
  const preview = atom.type === "paste" ? <span className="atom-paste-text">{richTextToPlainCopy(atom.content)}</span>
    : atom.type === "model" ? <><strong>{atom.name}</strong><br /><code>{atom.selector}</code></>
      : atom.type === "image" && atom.link ? <><ImageView src={atom.link} alt={label} /><small>{atom.dims ? `${atom.dims.w} × ${atom.dims.h}` : label}</small></> : null;
  return <span className="atom-hover"><span className={`cm-chip cm-chip-${atom.type} is-static`} tabIndex={preview ? 0 : undefined}
    aria-label={label}>
    <Icon name={atom.type === "secret" ? "lock" : atom.type === "image" ? "image" : atom.type === "model" ? "bot" : "file"} extra="sm" />
    <span>{label}</span></span>{preview ? <span className="atom-hover-card" role="note">{preview}</span> : null}</span>;
}
