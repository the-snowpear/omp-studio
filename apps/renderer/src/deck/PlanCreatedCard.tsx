import { useRef, useState, type RefObject } from "react";
import type { PlanState } from "@omp-studio/studio-protocol";
import { parseBlockField } from "../content/blockReader";
import { useBlockHydrationController } from "../content/blocks/blockHydrationController";
import { planBodyFromField, type DeferredPlanBody, type PlanDocument } from "../conversation/planExtraction";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";

export type PlanCardRequest = {
  origin: HTMLElement;
  title: string;
  planFilePath: string | undefined;
  latest: boolean;
  read: (show: (doc?: PlanDocument) => void, review?: PlanState["bodyRef"]) => void;
  cancel: () => void;
};

export type PlanCreatedLink = {
  readonly title?: string;
  readonly body?: string;
  readonly latest?: boolean;
  readonly liveBody?: PlanState["bodyRef"];
  readonly planFilePath?: string | undefined;
  readonly onSelect?: ((request: PlanCardRequest) => void) | undefined;
  readonly deferred?: DeferredPlanBody;
  readonly demo?: boolean;
  /** Review / preview gallery: pin the card on the last assistant row even without `xd://propose`. */
  readonly attachEvenWithoutPropose?: boolean;
  readonly onOpen: (origin: HTMLElement, doc?: PlanDocument) => void;
};

export function PlanCreatedCard({
  title,
  body,
  latest = true,
  liveBody,
  planFilePath,
  onSelect,
  demo,
  toolCallId,
  itemId,
  deferred,
  cardRef,
  onOpen,
}: PlanCreatedLink & {
  title: string;
  toolCallId?: string;
  itemId?: string | undefined;
  cardRef?: RefObject<HTMLButtonElement | null>;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const localRef = useRef<HTMLButtonElement>(null);
  const { marks } = usePreviewMode();
  const originRef = cardRef ?? localRef;
  const [unavailable, setUnavailable] = useState(false);
  const deliver = useRef<((doc?: PlanDocument) => void) | undefined>(undefined);
  const target = liveBody ? {
    location: { itemId: liveBody.reviewId, blockIndex: 0, part: "text" as const },
    omission: { state: "deferred" as const, ref: liveBody },
  } : deferred?.target;
  const read = useBlockHydrationController(target, text => {
    if (!originRef.current) return;
    const markdown = liveBody ? text : deferred && planBodyFromField(deferred, parseBlockField(text));
    const show = deliver.current;
    deliver.current = undefined;
    if (markdown) show?.({ title, body: markdown });
    else setUnavailable(true);
  });
  // Reopening a dismissed review replaces the transcript handle before its click resumes.
  const reader = useRef(read);
  reader.current = read;
  const hint = read.pending ? t("content.cancel") : read.error || unavailable ? t("content.retry") : undefined;
  const select = () => {
    const origin = originRef.current;
    if (!origin) return;
    const cancel = () => { deliver.current = undefined; reader.current.cancel(); };
    if (read.pending) { cancel(); return; }
    setUnavailable(false);
    const load: PlanCardRequest["read"] = (show, review) => {
      if (originRef.current !== origin) return;
      const current = reader.current;
      if (!review && !deferred) { show(body === undefined ? undefined : { title, body }); return; }
      const expected = review ?? deferred?.target.omission?.ref;
      if (!current.readable || !expected || current.target?.omission?.ref?.ref !== expected.ref) {
        setUnavailable(true);
        return;
      }
      deliver.current = show;
      current.toggle();
    };
    if (onSelect) onSelect({ origin, title, planFilePath, latest, read: load, cancel });
    else load(doc => onOpen(origin, doc));
  };
  return (
    <button
      ref={originRef}
      type="button"
      className="plan-created"
      {...(toolCallId === undefined ? {} : { "data-tool-call-id": toolCallId })}
      data-tool-item-id={itemId}
      aria-busy={read.pending || undefined}
      title={hint}
      aria-label={hint ? `${hint} · ${title}` : zh ? `打开计划：${title}` : `Open plan: ${title}`}
      onClick={select}
    >
      <span className="plan-created-copy">
        <span className="plan-created-label">{read.pending ? t("content.loading")
          : read.error || unavailable ? t("content.failed") : zh ? "已创建计划" : "Plan created"}</span>
        <span className="plan-created-title">{title}</span>
      </span>
      {demo === true && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
      <Icon name="chevron-r" extra="sm plan-created-chev" />
    </button>
  );
}
