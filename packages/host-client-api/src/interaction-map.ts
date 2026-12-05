/**
 * Explicit RemoteInteractionRequest → ClientInteraction mapping.
 *
 * Title, sessionId and leaseGeneration are preserved; promptStyle is
 * dropped. `requestId` is optional: command-correlated interactions carry
 * it, Ask / tool-approval interactions do not. Approval details are reduced
 * to a bounded scalar record and redacted. Unknown kinds fail closed.
 */

import type {
  ClientInteraction,
  CommandRequestId,
  InteractionId,
  SessionId,
} from "@omp-studio/client-contract";
import type { RemoteInteractionRequest } from "@omp-studio/studio-protocol";

import { redactDetail } from "./read-models.js";

const APPROVAL_DETAIL_MAX_KEYS = 16;
const APPROVAL_DETAIL_MAX_CHARS = 4000;
const APPROVAL_KEY = /^[A-Za-z][A-Za-z0-9_]{0,31}$/u;
const APPROVAL_SENSITIVE = /token|secret|password|pid|process|endpoint|pipe|auth|bearer|credential/iu;

export function mapRemoteInteractionToClient(
  request: RemoteInteractionRequest,
  sessionId: SessionId,
  leaseGeneration: number,
  requestId?: CommandRequestId,
): ClientInteraction | undefined {
  const base = {
    interactionId: request.interactionId as InteractionId,
    sessionId,
    leaseGeneration,
    title: request.title,
    ...(requestId === undefined ? {} : { requestId }),
  };
  switch (request.kind) {
    case "confirm":
      return {
        ...base,
        kind: "confirm",
        message: request.message,
        destructive: request.destructive ?? false,
      };
    case "select":
      return {
        ...base,
        kind: "select",
        options: request.options.map((option) => ({
          id: option.id,
          label: option.label,
          ...(option.description === undefined ? {} : { description: option.description }),
        })),
        multiple: request.multiple ?? false,
        ...(request.initialIndex === undefined ? {} : { initialIndex: request.initialIndex }),
        ...(request.selectionMarker === undefined ? {} : { selectionMarker: request.selectionMarker }),
        ...(request.checkedIndices === undefined ? {} : { checkedIndices: request.checkedIndices }),
        ...(request.markableCount === undefined ? {} : { markableCount: request.markableCount }),
      };
    case "input":
      return {
        ...base,
        kind: "input",
        ...(request.placeholder === undefined ? {} : { placeholder: request.placeholder }),
        secret: request.secret ?? false,
        ...(request.riskAcknowledgement === undefined ? {} : { riskAcknowledgement: request.riskAcknowledgement }),
      };
    case "editor":
      return {
        ...base,
        kind: "editor",
        ...(request.content === undefined ? {} : { content: request.content }),
        ...(request.language === undefined ? {} : { language: request.language }),
      };
    case "approval":
      return {
        ...base,
        kind: "approval",
        approvalType: request.approvalType,
        detail: sanitizeApprovalDetail(request.details),
        ...(request.session === undefined ? {} : { session: request.session }),
        ...(request.grants === undefined
          ? {}
          : { grants: request.grants.map(({ scope, label, alwaysLabel }) => ({ scope, label, alwaysLabel })) }),
      };
    case "form":
      return {
        ...base,
        kind: "form",
        ...(request.declinable === undefined ? {} : { declinable: request.declinable }),
        summary: request.summary,
        fieldCount: request.fieldCount,
        sectionCount: request.sectionCount,
        ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
      };
    case "ask":
      return {
        ...base,
        kind: "ask",
        ...(request.acceptImages===undefined?{}:{acceptImages:request.acceptImages}),
        questions: request.questions.map((question) => ({
          id: question.id,
          question: question.question,
          ...(question.header === undefined ? {} : { header: question.header }),
          options: question.options.map((option) => ({
            id: option.id,
            label: option.label,
            ...(option.description === undefined ? {} : { description: option.description }),
            ...(option.preview === undefined ? {} : { preview: option.preview }),
          })),
          multiple: question.multiple ?? false,
          ...(question.recommended === undefined ? {} : { recommended: question.recommended }),
        })),
      };
    default:
      return undefined;
  }
}

export function sanitizeApprovalDetail(details: unknown): Record<string, unknown> {
  if (details === null || typeof details !== "object" || Array.isArray(details)) {
    return {};
  }
  const record = details as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (Object.keys(out).length >= APPROVAL_DETAIL_MAX_KEYS) break;
    if (!APPROVAL_KEY.test(key) || APPROVAL_SENSITIVE.test(key)) continue;
    const value = record[key];
    if (typeof value === "string") {
      out[key] = value.slice(0, APPROVAL_DETAIL_MAX_CHARS);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === "boolean") {
      out[key] = value;
    }
  }
  return redactDetail(out);
}
