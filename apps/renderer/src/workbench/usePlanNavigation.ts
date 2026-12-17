import { useCallback, useLayoutEffect, useMemo } from "react";
import type { PlanState } from "@omp-studio/studio-protocol";
import { matchesPlanReview, type PlanDocument } from "../conversation/planExtraction";
import { useOwnerRef, useOwnerState } from "../conversationWorkspace/SessionSurface";
import type { PlanCardRequest } from "../deck/PlanCreatedCard";

type PlanDialog =
  | { kind: "review"; expanded: boolean; body?: string | undefined; reviewId?: string | undefined }
  | { kind: "history"; document: PlanDocument };

type Selection = { cancel: () => void; reopening?: HTMLElement; afterReopen?: () => void };

type PlanAccess = {
  plan?: PlanState | undefined;
  previewReview?: boolean;
  reopen?: (() => Promise<boolean>) | undefined;
  openFile: (path: string, unavailable: () => void) => boolean;
};

/** The current approval belongs to the latest matching submission only.
 * Historical navigation can open a file or its transcript, never an approval. */
export function usePlanNavigation(owner: object, sessionKey: string, generation: number, access: PlanAccess) {
  const scope = useMemo(() => ({}), [owner, sessionKey, generation]);
  const latest = useOwnerRef(scope, access);
  latest.current = access;
  const originRef = useOwnerRef<HTMLElement | null>(scope, null);
  const active = useOwnerRef<Selection | undefined>(scope, undefined);
  const [dialog, setDialog] = useOwnerState<PlanDialog>(scope);
  const cancel = useCallback(() => {
    active.current?.cancel();
    active.current = undefined;
  }, [active]);
  useLayoutEffect(() => cancel, [cancel]);

  const setExpanded = useCallback((expanded: boolean) => {
    cancel();
    setDialog(previous => {
      if (previous?.kind === "review" && previous.body && latest.current.plan?.status === "review") {
        return { ...previous, expanded };
      }
      return expanded ? { kind: "review", expanded } : undefined;
    });
  }, [cancel, latest, setDialog]);
  // A saved edit can change only the tail beyond the operator's bounded preview.
  const saved = useCallback((body: string) => {
    const reviewId = latest.current.plan?.bodyRef?.reviewId;
    if (reviewId) setDialog(previous => previous?.kind === "review" ? { ...previous, body, reviewId } : previous);
  }, [latest, setDialog]);
  const openHistory = useCallback((origin: HTMLElement | null, doc?: PlanDocument) => {
    originRef.current = origin;
    if (doc) setDialog({ kind: "history", document: doc });
  }, [originRef, setDialog]);

  // The receipt and the new operator snapshot can arrive in either order.
  // Resume only the click that requested this review, once both have arrived.
  const resume = useCallback(() => {
    const selection = active.current;
    if (!selection?.afterReopen || latest.current.plan?.status !== "review") return;
    const ready = selection.afterReopen;
    delete selection.afterReopen;
    delete selection.reopening;
    ready();
  }, [active, latest]);
  useLayoutEffect(resume, [access.plan?.status, resume]);

  const liveRef = access.plan?.bodyRef;
  const restored = liveRef && dialog?.kind === "review" && dialog.reviewId === liveRef.reviewId ? dialog.body : undefined;
  const select = useCallback((request: PlanCardRequest) => {
    if (active.current?.reopening === request.origin) return;
    cancel();
    const selection: Selection = { cancel: request.cancel };
    active.current = selection;
    const { origin, title, planFilePath, read } = request;
    const current = () => active.current === selection && origin.isConnected;
    const { plan, previewReview, reopen, openFile } = latest.current;
    const history = () => {
      if (!current()) return;
      read(doc => {
        if (current()) openHistory(origin, doc ?? { title, body: "" });
      });
    };
    const matches = () => {
      const current = latest.current.plan;
      return matchesPlanReview(request.latest, planFilePath, title, current?.planReference, current?.title);
    };
    const review = () => {
      if (!current()) return;
      if (!matches()) { history(); return; }
      const ref = latest.current.plan?.bodyRef;
      const show = (document?: PlanDocument) => {
        const now = latest.current.plan;
        if (!current() || !matches() || (!latest.current.previewReview && now?.status !== "review")) return;
        if (ref?.ref !== now?.bodyRef?.ref) return;
        originRef.current = origin;
        setDialog({ kind: "review", expanded: true, body: document?.body ?? restored, reviewId: ref?.reviewId });
      };
      if (ref && restored === undefined) read(show, ref);
      else show();
    };
    if (matches() && (previewReview || plan?.status === "review")) {
      review();
    } else if (matches() && plan?.status === "active" && plan.reviewHidden && reopen) {
      selection.reopening = origin;
      void reopen().then(opened => {
        if (!current()) return;
        if (!opened) { delete selection.reopening; history(); return; }
        selection.afterReopen = review;
        resume();
      });
    } else if (!planFilePath || !openFile(planFilePath, history)) {
      history();
    }
  }, [active, cancel, latest, openHistory, originRef, restored, resume, setDialog]);

  const history = dialog?.kind === "history" ? dialog.document : undefined;
  return {
    originRef, select, openHistory, setExpanded, saved, history, expanded: dialog?.kind === "review" && dialog.expanded,
    reviewBody: restored ?? access.plan?.body ?? "", complete: !access.plan?.bodyTruncated || restored !== undefined,
  };
}
