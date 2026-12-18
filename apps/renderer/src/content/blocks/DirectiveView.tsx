import type { Element, ElementContent } from "hast";
import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { CalloutBlockView } from "./CalloutBlockView";
import "./directives.css";

type Render = (child: ElementContent, index: number) => ReactNode;
type Panel = { title: string; children: ElementContent[] };

function Tabs({ panels, title, render }: { panels: Panel[]; title: string; render: Render }) {
  const id = useId();
  const [selected, setSelected] = useState(0);
  const zh = useI18n().resolvedLanguage === "zh";
  const active = Math.min(selected, panels.length - 1);
  function navigate(event: KeyboardEvent<HTMLButtonElement>, i: number) {
    const at = event.key === "Home" ? 0 : event.key === "End" ? panels.length - 1
      : event.key === "ArrowLeft" ? (i + panels.length - 1) % panels.length
      : event.key === "ArrowRight" ? (i + 1) % panels.length : undefined;
    if (at === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    setSelected(at);
    event.currentTarget.ownerDocument.getElementById(`${id}-tab-${at}`)?.focus();
  }
  return <section className="md-tabs">
    {title && <strong>{title}</strong>}
    <div role="tablist" aria-label={title || (zh ? "内容选项卡" : "Content tabs")}>
      {panels.map((panel, i) => <button key={i} id={`${id}-tab-${i}`} type="button" role="tab"
        tabIndex={active === i ? 0 : -1} aria-controls={`${id}-panel-${i}`} aria-selected={active === i}
        onKeyDown={event => navigate(event, i)} onClick={() => setSelected(i)}>
        {panel.title || `${zh ? "选项" : "Option"} ${i+1}`}
      </button>)}
    </div>
    {panels.map((panel, i) => <div key={i} role="tabpanel" id={`${id}-panel-${i}`} tabIndex={0}
      aria-labelledby={`${id}-tab-${i}`} hidden={active !== i}>{panel.children.map(render)}</div>)}
  </section>;
}

export function DirectiveView({ node, interactive, render }: { node: Element; interactive: boolean; render: Render }) {
  const { resolvedLanguage } = useI18n();
  const { kind, name } = node.properties;
  const title = String(node.properties.title ?? "");
  const children = () => node.children.map(render);
  if (kind === "callout") return <CalloutBlockView kind={String(name)} label={title}>{children()}</CalloutBlockView>;
  if (kind === "fold" && interactive) return <details>
    <summary>{title || (resolvedLanguage === "zh" ? "详情" : "Details")}</summary>
    {children()}
  </details>;
  if (kind === "tabs" && interactive) {
    const members = node.children.filter(child => child.type !== "text" || child.value.trim());
    if (members.length && members.every(child => child.type === "element" && child.properties.kind === "tab")) {
      const panels = (members as Element[]).map(({ properties, children }) => ({ title: String(properties.title ?? ""), children }));
      return <Tabs title={title} panels={panels} render={render} />;
    }
  }
  return <section className={`md-directive md-${kind}`}>
    {title && <strong className="md-directive-title">{title}</strong>}
    {children()}
  </section>;
}
