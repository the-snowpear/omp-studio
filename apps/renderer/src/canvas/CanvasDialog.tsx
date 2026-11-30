import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";

export function CanvasDialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog className="cv-dialog" ref={ref} aria-label={title} onCancel={close}>
    <header><h2>{title}</h2><button className="icon-btn" aria-label={t("canvas.close")} onClick={close}><Icon name="x" /></button></header>{children}
  </dialog>;
}
