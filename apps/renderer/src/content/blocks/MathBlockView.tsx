import { memo, useEffect, useRef, useState } from "react";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";

export const MathBlockView = memo(function MathBlockView({ tex, display, interactive }: {
  tex: string; display: boolean; interactive: boolean;
}) {
  const host = useRef<HTMLSpanElement>(null);
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    const element = host.current!;
    let active = true;
    element.textContent = tex;
    void import("./mathEngine").then(({ typeset }) => {
      if (active) typeset(element, tex, display);
    }).catch(() => { if (active) element.textContent = tex; });
    return () => { active = false; clearTimeout(timer.current); };
  }, [tex, display]);
  const copy = () => {
    void host.current?.ownerDocument.defaultView?.navigator.clipboard?.writeText(tex).then(() => {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1500);
    }).catch(() => {});
  };
  const label = t(copied ? "content.copied" : "content.copyTex");
  return <span className={display ? "md-formula is-display" : "md-formula"} data-tex={tex} data-display={display}>
    <span ref={host} className="md-formula-body" />
    {display && interactive && <button type="button" className="md-code-copy" data-tip={label} aria-label={label} onClick={copy}>
      <Icon name={copied ? "check" : "copy"} extra="sm" />
    </button>}
  </span>;
});
