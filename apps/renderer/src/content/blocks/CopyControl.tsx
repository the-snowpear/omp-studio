import { useEffect, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";

export function CopyControl({ value, label, disabled = false, children }: {
  value: string | (() => string); label: string; disabled?: boolean; children?: string;
}) {
  const { t } = useI18n();
  const [state, setState] = useState<"copied" | "copyFailed">();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { setState(undefined); return () => clearTimeout(timer.current); }, [value]);
  const tip = state ? t("content." + state) : label;
  return <button type="button" className="md-code-copy icon-btn" aria-label={tip} data-tip={tip} disabled={disabled}
    onClick={async event => {
      const clipboard = event.currentTarget.ownerDocument.defaultView?.navigator.clipboard;
      try {
        if (clipboard) await clipboard.writeText(typeof value === "string" ? value : value());
        setState(clipboard ? "copied" : "copyFailed");
      } catch { setState("copyFailed"); }
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState(undefined), 1500);
    }}>
    {state || !children ? <Icon name={state === "copied" ? "check" : state === "copyFailed" ? "alert" : "copy"} extra="sm" /> : children}
  </button>;
}
