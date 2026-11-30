import { useEffect, useRef, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";

export function CanvasDialog({
  title,
  icon,
  tone,
  close,
  children,
}: {
  title: string;
  icon?: IconName;
  tone?: "danger";
  close(): void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useI18n();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="cnv-dialog"
      data-tone={tone}
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onPointerDown={(event) => {
        // A press on the backdrop (the dialog element itself, outside its box) closes it.
        if (event.target === ref.current) {
          const box = ref.current.getBoundingClientRect();
          const inside =
            event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
          if (!inside) close();
        }
      }}
    >
      <header>
        {icon && (
          <span className="cnv-dialog-icon" aria-hidden="true">
            <Icon name={icon} />
          </span>
        )}
        <h2>{title}</h2>
        <button type="button" className="cnv-icon-btn" aria-label={t("canvas.close")} onClick={close}>
          <Icon name="x" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
