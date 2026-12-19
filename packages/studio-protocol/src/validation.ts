
import { ContractValidationError } from "./contract-error.js";
import type { AgentTranscriptPage } from "./contracts/agents-jobs.js";
import { STUDIO_PROTOCOL_NAME, STUDIO_PROTOCOL_VERSION, type FrameHeader, type StudioEventEnvelope, type StudioHelloRequest, type StudioHelloResponse, type StudioReceipt, type StudioSnapshotResponse } from "./contracts/protocol.js";
import type { OperatorStateSnapshot } from "./contracts/state.js";
import type { OperatorCommandManifest } from "./contracts/manifests.js";
import { utf8ByteLength } from "./conversation-text.js";

export { ContractValidationError } from "./contract-error.js";
export { isBtwErrorCode, isBtwStatus } from "./btw-validation.js";
export {
  parseConversationTranscriptPage,
  parseOpaqueConversationCursor,
  parseSessionTranscriptReadLimit,
} from "./conversation-validation.js";
export {
  isSessionTelemetryEventKind,
  parseSessionTelemetrySnapshot,
} from "./telemetry-validation.js";

function record(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ContractValidationError("expected an object", path);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  const unknown = Object.keys(value).find((key) => !allowedSet.has(key));
  if (unknown !== undefined) {
    throw new ContractValidationError(`unknown field ${JSON.stringify(unknown)}`, path);
  }
}

function nonEmptyString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new ContractValidationError("expected a non-empty string", path);
  }
  return value;
}

const INTERACTION_LIMITS = {
  ID_MAX_CHARS: 256,
  TITLE_MAX_CHARS: 4_096,
  MESSAGE_MAX_CHARS: 16 * 1024,
  OPTION_COUNT_MAX: 256,
  QUESTION_COUNT_MAX: 32,
  OPTION_TEXT_MAX_CHARS: 4_096,
  EDITOR_CONTENT_MAX_CHARS: 128 * 1024,
  DETAILS_MAX_BYTES: 64 * 1024,
} as const;

function boundedInteractionString(value: unknown, path: string, maxChars: number): string {
  const text = nonEmptyString(value, path);
  if (text.length > maxChars) {
    throw new ContractValidationError(`string exceeds ${maxChars} characters`, path);
  }
  return text;
}

function boundedOptionalInteractionString(value: unknown, path: string, maxChars: number): string {
  if (typeof value !== "string") {
    throw new ContractValidationError("expected a string", path);
  }
  if (value.length > maxChars) {
    throw new ContractValidationError(`string exceeds ${maxChars} characters`, path);
  }
  return value;
}

function boundedInteractionJson(value: unknown, path: string, maxBytes: number): void {
  jsonValue(value, path);
  const encoded = JSON.stringify(value);
  if (encoded === undefined || utf8ByteLength(encoded) > maxBytes) {
    throw new ContractValidationError(`JSON value exceeds ${maxBytes} bytes`, path);
  }
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new ContractValidationError("expected a non-negative safe integer", path);
  }
  return value as number;
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new ContractValidationError("expected a positive safe integer", path);
  }
  return value as number;
}

export function parseFrameHeader(value: unknown): FrameHeader {
  const input = record(value, "$header");
  exactKeys(input, ["protocol", "version", "frameId", "runtimeEpoch", "bodyLength"], "$header");
  if (input.protocol !== STUDIO_PROTOCOL_NAME) {
    throw new ContractValidationError("unsupported protocol", "$header.protocol");
  }
  if (input.version !== STUDIO_PROTOCOL_VERSION) {
    throw new ContractValidationError("unsupported protocol version", "$header.version");
  }
  nonEmptyString(input.frameId, "$header.frameId");
  nonNegativeInteger(input.runtimeEpoch, "$header.runtimeEpoch");
  nonNegativeInteger(input.bodyLength, "$header.bodyLength");
  return input as unknown as FrameHeader;
}

export function parseStudioHelloRequest(value: unknown): StudioHelloRequest {
  const input = record(value, "$hello");
  exactKeys(
    input,
    ["type", "requestId", "supportedProtocolVersions", "requiredProfile", "challenge"],
    "$hello",
  );
  if (input.type !== "studio.hello") {
    throw new ContractValidationError("expected studio.hello", "$hello.type");
  }
  nonEmptyString(input.requestId, "$hello.requestId");
  nonEmptyString(input.challenge, "$hello.challenge");
  if (input.requiredProfile !== "full-parity-v1") {
    throw new ContractValidationError("unsupported profile", "$hello.requiredProfile");
  }
  if (
    !Array.isArray(input.supportedProtocolVersions) ||
    input.supportedProtocolVersions.length === 0 ||
    input.supportedProtocolVersions.some((item) => !Number.isSafeInteger(item) || item <= 0) ||
    new Set(input.supportedProtocolVersions).size !== input.supportedProtocolVersions.length
  ) {
    throw new ContractValidationError(
      "expected a non-empty array of unique positive integers",
      "$hello.supportedProtocolVersions",
    );
  }
  return input as unknown as StudioHelloRequest;
}

function parseCapabilityManifest(value: unknown): void {
  const manifest = record(value, "$hello.capabilityManifest");
  exactKeys(manifest, ["profile", "generatedAt", "hash", "capabilities"], "$hello.capabilityManifest");
  if (manifest.profile !== "full-parity-v1" && manifest.profile !== "limited") {
    throw new ContractValidationError("unsupported profile", "$hello.capabilityManifest.profile");
  }
  nonEmptyString(manifest.generatedAt, "$hello.capabilityManifest.generatedAt");
  nonEmptyString(manifest.hash, "$hello.capabilityManifest.hash");
  if (!Array.isArray(manifest.capabilities)) {
    throw new ContractValidationError("expected an array", "$hello.capabilityManifest.capabilities");
  }
  const grades = new Set(["stable", "experimental", "limited", "unavailable"]);
  for (const [index, rawEntry] of manifest.capabilities.entries()) {
    const path = `$hello.capabilityManifest.capabilities[${index}]`;
    const entry = record(rawEntry, path);
    exactKeys(entry, ["id", "grade", "version", "evidence", "limitations"], path);
    nonEmptyString(entry.id, `${path}.id`);
    if (!grades.has(entry.grade as string)) {
      throw new ContractValidationError("unsupported capability grade", `${path}.grade`);
    }
    positiveInteger(entry.version, `${path}.version`);
    nonEmptyString(entry.evidence, `${path}.evidence`);
    if (
      entry.limitations !== undefined &&
      (!Array.isArray(entry.limitations) || entry.limitations.some((item) => typeof item !== "string"))
    ) {
      throw new ContractValidationError("expected a string array", `${path}.limitations`);
    }
  }
}

export function parseStudioHelloResponse(value: unknown): StudioHelloResponse {
  const input = record(value, "$hello");
  exactKeys(
    input,
    [
      "type",
      "requestId",
      "selectedProtocolVersion",
      "runtimeVersion",
      "upstreamVersion",
      "upstreamCommit",
      "runtimeInstanceId",
      "runtimeEpoch",
      "capabilityManifest",
      "commandManifestHash",
      "stateVersion",
      "challengeProof",
    ],
    "$hello",
  );
  if (input.type !== "studio.hello.result") {
    throw new ContractValidationError("expected studio.hello.result", "$hello.type");
  }
  nonEmptyString(input.requestId, "$hello.requestId");
  positiveInteger(input.selectedProtocolVersion, "$hello.selectedProtocolVersion");
  nonEmptyString(input.runtimeVersion, "$hello.runtimeVersion");
  nonEmptyString(input.upstreamVersion, "$hello.upstreamVersion");
  nonEmptyString(input.upstreamCommit, "$hello.upstreamCommit");
  nonEmptyString(input.runtimeInstanceId, "$hello.runtimeInstanceId");
  positiveInteger(input.runtimeEpoch, "$hello.runtimeEpoch");
  parseCapabilityManifest(input.capabilityManifest);
  nonEmptyString(input.commandManifestHash, "$hello.commandManifestHash");
  nonNegativeInteger(input.stateVersion, "$hello.stateVersion");
  nonEmptyString(input.challengeProof, "$hello.challengeProof");
  return input as unknown as StudioHelloResponse;
}

function optionalString(value: unknown, path: string): void {
  if (value !== undefined) nonEmptyString(value, path);
}

const COMMAND_SOURCES = new Set(["builtin", "extension", "skill", "prompt-template", "file-command"]);
const COMMAND_IMPLEMENTATIONS = new Set([
  "shared-service",
  "headless-handle",
  "extension-command",
  "tui-compatibility",
]);
const COMMAND_PRESENTATIONS = new Set(["native", "generic-form", "terminal"]);
const COMMAND_AVAILABILITY = new Set(["available", "disabled", "blocked"]);
const COMMAND_RISKS = new Set(["normal", "sensitive", "destructive"]);
const COMMAND_EFFECTS = new Set(["read", "session", "workspace", "process", "external"]);
const INTERACTION_KINDS = new Set(["confirm", "select", "input", "editor", "approval", "ask"]);

export function parseOperatorCommandManifest(value: unknown): OperatorCommandManifest {
  const manifest = record(value, "$commandManifest");
  exactKeys(manifest, ["generatedAt", "upstreamCommit", "hash", "commands", "unclassifiedBuiltins"], "$commandManifest");
  nonEmptyString(manifest.generatedAt, "$commandManifest.generatedAt");
  nonEmptyString(manifest.upstreamCommit, "$commandManifest.upstreamCommit");
  nonEmptyString(manifest.hash, "$commandManifest.hash");
  if (!Array.isArray(manifest.commands)) {
    throw new ContractValidationError("expected an array", "$commandManifest.commands");
  }
  const seenIds = new Set<string>();
  for (const [index, rawCommand] of manifest.commands.entries()) {
    const path = `$commandManifest.commands[${index}]`;
    const command = record(rawCommand, path);
    exactKeys(command, ["id", "name", "aliases", "description", "source", "implementation", "argumentSchema", "interactionKinds", "presentation", "availability", "risk", "effect", "contractTestId", "side"], path);
    const id = nonEmptyString(command.id, `${path}.id`);
    if (seenIds.has(id)) throw new ContractValidationError("duplicate command id", `${path}.id`);
    seenIds.add(id);
    nonEmptyString(command.name, `${path}.name`);
    nonEmptyString(command.description, `${path}.description`);
    if (!Array.isArray(command.aliases) || command.aliases.some((alias) => typeof alias !== "string")) {
      throw new ContractValidationError("expected a string array", `${path}.aliases`);
    }
    if (!COMMAND_SOURCES.has(command.source as string)) throw new ContractValidationError("unsupported command source", `${path}.source`);
    if (!COMMAND_IMPLEMENTATIONS.has(command.implementation as string)) throw new ContractValidationError("unsupported command implementation", `${path}.implementation`);
    if (command.argumentSchema !== undefined) record(command.argumentSchema, `${path}.argumentSchema`);
    if (!Array.isArray(command.interactionKinds) || command.interactionKinds.some((kind) => !INTERACTION_KINDS.has(kind as string))) {
      throw new ContractValidationError("unsupported interaction kind", `${path}.interactionKinds`);
    }
    if (!COMMAND_PRESENTATIONS.has(command.presentation as string)) throw new ContractValidationError("unsupported command presentation", `${path}.presentation`);
    if (!COMMAND_AVAILABILITY.has(command.availability as string)) throw new ContractValidationError("unsupported command availability", `${path}.availability`);
    if (!COMMAND_RISKS.has(command.risk as string)) throw new ContractValidationError("unsupported command risk", `${path}.risk`);
    if (!COMMAND_EFFECTS.has(command.effect as string)) throw new ContractValidationError("unsupported command effect", `${path}.effect`);
    nonEmptyString(command.contractTestId, `${path}.contractTestId`);
  }
  if (!Array.isArray(manifest.unclassifiedBuiltins) || manifest.unclassifiedBuiltins.some((item) => typeof item !== "string" || item.length === 0)) {
    throw new ContractValidationError("expected a non-empty string array", "$commandManifest.unclassifiedBuiltins");
  }
  return manifest as unknown as OperatorCommandManifest;
}

/** Runtime owns snapshot fields; the transport checks its envelope and projection identity only. */
export function parseOperatorStateSnapshot(value: unknown): OperatorStateSnapshot {
  return record(value, "$snapshot.snapshot") as unknown as OperatorStateSnapshot;
}

export function parseStudioSnapshotResponse(value: unknown): StudioSnapshotResponse {
  const input = record(value, "$snapshot");
  exactKeys(
    input,
    [
      "type",
      "requestId",
      "snapshot",
      "commandManifestHash",
      "capabilityHash",
      "lastEventSeq",
      "messagesCursor",
      "terminalReceipts",
    ],
    "$snapshot",
  );
  if (input.type !== "studio.snapshot") {
    throw new ContractValidationError("expected studio.snapshot", "$snapshot.type");
  }
  nonEmptyString(input.requestId, "$snapshot.requestId");
  const snapshot = parseOperatorStateSnapshot(input.snapshot);
  nonEmptyString(input.commandManifestHash, "$snapshot.commandManifestHash");
  nonEmptyString(input.capabilityHash, "$snapshot.capabilityHash");
  nonNegativeInteger(input.lastEventSeq, "$snapshot.lastEventSeq");
  optionalString(input.messagesCursor, "$snapshot.messagesCursor");
  if (!Array.isArray(input.terminalReceipts)) {
    throw new ContractValidationError("expected an array", "$snapshot.terminalReceipts");
  }
  for (const receipt of input.terminalReceipts) parseStudioReceipt(receipt);
  if ((input.terminalReceipts as StudioReceipt[]).some((receipt) => receipt.runtimeEpoch !== snapshot.runtimeEpoch)) {
    throw new ContractValidationError("receipt epoch mismatch", "$snapshot.terminalReceipts");
  }
  return input as unknown as StudioSnapshotResponse;
}

/** Runtime owns business payloads; retain envelope identity, correlation, leases and interaction budgets. */
export function parseStudioEventEnvelope(value: unknown): StudioEventEnvelope {
  const input = record(value, "$event");
  exactKeys(input, ["type", "runtimeEpoch", "eventSeq", "stateVersion", "occurredAt", "event"], "$event");
  if (input.type !== "studio.event") throw new ContractValidationError("expected studio.event", "$event.type");
  positiveInteger(input.runtimeEpoch, "$event.runtimeEpoch");
  positiveInteger(input.eventSeq, "$event.eventSeq");
  nonNegativeInteger(input.stateVersion, "$event.stateVersion");
  nonEmptyString(input.occurredAt, "$event.occurredAt");
  const event = record(input.event, "$event.event");
  nonEmptyString(event.kind, "$event.event.kind");
  if (event.kind === "state.changed") {
    const snapshot = parseOperatorStateSnapshot(event.snapshot);
    if (snapshot.runtimeEpoch !== input.runtimeEpoch || snapshot.stateVersion !== input.stateVersion) {
      throw new ContractValidationError("state event identity mismatch", "$event.event.snapshot");
    }
  } else if (event.kind === "interaction.required") {
    if (event.owner !== "gui" && event.owner !== "tui") {
      throw new ContractValidationError("unsupported interaction owner", "$event.event.owner");
    }
    positiveInteger(event.leaseGeneration, "$event.event.leaseGeneration");
    checkInteractionRoutingAndBudget(record(event.request, "$event.event.request"), "$event.event.request");
  } else if (event.kind === "interaction.resolved") {
    nonEmptyString(event.interactionId, "$event.event.interactionId");
    nonEmptyString(event.commandId, "$event.event.commandId");
    positiveInteger(event.leaseGeneration, "$event.event.leaseGeneration");
  } else if (
    event.kind === "progress" ||
    event.kind === "command.started" ||
    event.kind === "command.interactionRequired" ||
    event.kind === "command.completed" ||
    event.kind === "command.failed"
  ) {
    nonEmptyString(event.commandId, "$event.event.commandId");
  }
  return input as unknown as StudioEventEnvelope;
}

function checkAskOptionBudget(value: unknown, path: string): void {
  const option = record(value, path);
  boundedInteractionString(option.id, `${path}.id`, INTERACTION_LIMITS.ID_MAX_CHARS);
  boundedInteractionString(option.label, `${path}.label`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
  if (option.description !== undefined) {
    boundedOptionalInteractionString(option.description, `${path}.description`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
  }
  if (option.preview !== undefined) {
    boundedOptionalInteractionString(option.preview, `${path}.preview`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
  }
}

function checkAskQuestionsBudget(value: unknown, path: string): void {
  if (!Array.isArray(value) || value.length === 0 || value.length > INTERACTION_LIMITS.QUESTION_COUNT_MAX) {
    throw new ContractValidationError("expected a non-empty question list", path);
  }
  for (const [index, entry] of value.entries()) {
    const question = record(entry, `${path}[${index}]`);
    boundedInteractionString(question.id, `${path}[${index}].id`, INTERACTION_LIMITS.ID_MAX_CHARS);
    boundedInteractionString(question.question, `${path}[${index}].question`, INTERACTION_LIMITS.TITLE_MAX_CHARS);
    if (question.header !== undefined) {
      boundedOptionalInteractionString(question.header, `${path}[${index}].header`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
    }
    if (!Array.isArray(question.options) || question.options.length > INTERACTION_LIMITS.OPTION_COUNT_MAX) {
      throw new ContractValidationError("expected options", `${path}[${index}].options`);
    }
    for (const [optionIndex, option] of question.options.entries()) {
      checkAskOptionBudget(option, `${path}[${index}].options[${optionIndex}]`);
    }
  }
}

function checkInteractionRoutingAndBudget(request: Record<string, unknown>, path: string): void {
  const kind = nonEmptyString(request.kind, `${path}.kind`);
  boundedInteractionString(request.interactionId, `${path}.interactionId`, INTERACTION_LIMITS.ID_MAX_CHARS);
  boundedInteractionString(request.commandId, `${path}.commandId`, INTERACTION_LIMITS.ID_MAX_CHARS);
  boundedInteractionString(request.title, `${path}.title`, INTERACTION_LIMITS.TITLE_MAX_CHARS);
  switch (kind) {
    case "confirm":
      boundedInteractionString(request.message, `${path}.message`, INTERACTION_LIMITS.MESSAGE_MAX_CHARS);
      return;
    case "select": {
      // Search pickers open before their first page. Only the inline options count toward this frame's budget.
      if (!Array.isArray(request.options) || request.options.length > INTERACTION_LIMITS.OPTION_COUNT_MAX) {
        throw new ContractValidationError("expected a bounded list of options", `${path}.options`);
      }
      if (request.options.length === 0 && request.search === undefined) {
        throw new ContractValidationError("expected a non-empty list of options", `${path}.options`);
      }
      if (request.search !== undefined) {
        const search = record(request.search, `${path}.search`);
        if (search.placeholder !== undefined) {
          boundedOptionalInteractionString(search.placeholder, `${path}.search.placeholder`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
        }
        const debounceMs = nonNegativeInteger(search.debounceMs, `${path}.search.debounceMs`);
        if (debounceMs > 60_000) {
          throw new ContractValidationError("debounceMs exceeds 60000", `${path}.search.debounceMs`);
        }
      }
      for (const [index, value] of request.options.entries()) {
        const option = record(value, `${path}.options[${index}]`);
        boundedInteractionString(option.id, `${path}.options[${index}].id`, INTERACTION_LIMITS.ID_MAX_CHARS);
        boundedInteractionString(option.label, `${path}.options[${index}].label`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
        if (option.description !== undefined) {
          boundedOptionalInteractionString(option.description, `${path}.options[${index}].description`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
        }
        if (option.icon !== undefined) {
          boundedOptionalInteractionString(option.icon, `${path}.options[${index}].icon`, 64);
        }
      }
      return;
    }
    case "input":
      if (request.placeholder !== undefined) boundedOptionalInteractionString(request.placeholder, `${path}.placeholder`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
      return;
    case "editor":
      if (request.content !== undefined) boundedOptionalInteractionString(request.content, `${path}.content`, INTERACTION_LIMITS.EDITOR_CONTENT_MAX_CHARS);
      if (request.language !== undefined) boundedOptionalInteractionString(request.language, `${path}.language`, 128);
      return;
    case "approval":
      boundedInteractionString(request.approvalType, `${path}.approvalType`, INTERACTION_LIMITS.ID_MAX_CHARS);
      boundedInteractionJson(request.details, `${path}.details`, INTERACTION_LIMITS.DETAILS_MAX_BYTES);
      if (request.session !== undefined) boundedInteractionString(request.session, `${path}.session`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
      if (request.grants !== undefined) {
        if (!Array.isArray(request.grants) || request.grants.length > 4) {
          throw new ContractValidationError("expected at most 4 grants", `${path}.grants`);
        }
        for (const [index, value] of request.grants.entries()) {
          const grant = record(value, `${path}.grants[${index}]`);
          if (grant.scope !== "folder" && grant.scope !== "target") {
            throw new ContractValidationError("unsupported grant scope", `${path}.grants[${index}].scope`);
          }
          boundedInteractionString(grant.label, `${path}.grants[${index}].label`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
          boundedInteractionString(grant.alwaysLabel, `${path}.grants[${index}].alwaysLabel`, INTERACTION_LIMITS.OPTION_TEXT_MAX_CHARS);
        }
      }
      return;
    case "form":
      boundedInteractionString(request.summary, `${path}.summary`, INTERACTION_LIMITS.TITLE_MAX_CHARS);
      return;
    case "ask": {
      checkAskQuestionsBudget(request.questions, `${path}.questions`);
      return;
    }
  }
}

function jsonValue(value: unknown, path: string, seen: Set<object> = new Set()): void {
  if (value === null) return;
  switch (typeof value) {
    case "boolean":
    case "string":
      return;
    case "number":
      if (Number.isFinite(value)) return;
      throw new ContractValidationError("expected a finite JSON number", path);
    case "object": {
      if (seen.has(value)) {
        throw new ContractValidationError("cyclic value is not JSON-safe", path);
      }
      seen.add(value);
      if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) {
          jsonValue(item, `${path}[${index}]`, seen);
        }
        seen.delete(value);
        return;
      }
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) {
        seen.delete(value);
        throw new ContractValidationError("expected a plain object", path);
      }
      for (const [key, item] of Object.entries(value)) {
        jsonValue(item, `${path}.${key}`, seen);
      }
      seen.delete(value);
      return;
    }
    default:
      throw new ContractValidationError("expected a JSON-safe value", path);
  }
}

const RECEIPT_STATUSES = new Set(["accepted", "completed", "rejected", "failed", "outcome_unknown"]);
const ERROR_CODES = new Set([
  "UNAUTHENTICATED",
  "PROTOCOL_UNSUPPORTED",
  "RUNTIME_EPOCH_STALE",
  "STATE_VERSION_CONFLICT",
  "CURSOR_STALE",
  "CAPABILITY_UNAVAILABLE",
  "COMMAND_UNKNOWN",
  "COMMAND_BLOCKED",
  "INVALID_ARGUMENT",
  "INTERACTION_REQUIRED",
  "INTERACTION_STALE",
  "AGENT_GENERATION_CONFLICT",
  "JOB_GENERATION_CONFLICT",
  "NOT_OWNER",
  "BUSY_STREAMING",
  "BUSY_COMPACTING",
  "REWIND_CONFLICT",
  "MODE_CONFLICT",
  "TERMINAL_REQUIRED",
  "OUTCOME_UNKNOWN",
  "INTERNAL_ERROR",
]);

export function parseStudioReceipt(value: unknown): StudioReceipt {
  const input = record(value, "$receipt");
  exactKeys(
    input,
    ["type", "requestId", "commandId", "runtimeEpoch", "stateVersion", "status", "result", "error"],
    "$receipt",
  );
  if (input.type !== "studio.receipt") {
    throw new ContractValidationError("expected studio.receipt", "$receipt.type");
  }
  nonEmptyString(input.requestId, "$receipt.requestId");
  if (input.commandId !== undefined) nonEmptyString(input.commandId, "$receipt.commandId");
  positiveInteger(input.runtimeEpoch, "$receipt.runtimeEpoch");
  nonNegativeInteger(input.stateVersion, "$receipt.stateVersion");
  if (!RECEIPT_STATUSES.has(input.status as string)) {
    throw new ContractValidationError("unsupported receipt status", "$receipt.status");
  }
  if (input.error !== undefined) {
    const error = record(input.error, "$receipt.error");
    exactKeys(error, ["code", "message", "retryable", "details"], "$receipt.error");
    if (!ERROR_CODES.has(error.code as string)) {
      throw new ContractValidationError("unsupported error code", "$receipt.error.code");
    }
    if (typeof error.message !== "string") {
      throw new ContractValidationError("expected a string", "$receipt.error.message");
    }
    if (typeof error.retryable !== "boolean") {
      throw new ContractValidationError("expected a boolean", "$receipt.error.retryable");
    }
    if (error.details !== undefined) record(error.details, "$receipt.error.details");
  }
  return input as unknown as StudioReceipt;
}

/** Minimal identity and paging shape check for the Runtime Agent Hub transcript page. */
export function parseAgentTranscriptPage(value: unknown): AgentTranscriptPage {
  const input = record(value, "$agentPage");
  nonEmptyString(input.agentId, "$agentPage.agentId");
  positiveInteger(input.generation, "$agentPage.generation");
  nonEmptyString(input.cursor, "$agentPage.cursor");
  if (input.nextCursor !== undefined) nonEmptyString(input.nextCursor, "$agentPage.nextCursor");
  if (typeof input.eof !== "boolean") {
    throw new ContractValidationError("expected a boolean", "$agentPage.eof");
  }
  if (!Array.isArray(input.messages)) {
    throw new ContractValidationError("expected an array", "$agentPage.messages");
  }
  return input as unknown as AgentTranscriptPage;
}
