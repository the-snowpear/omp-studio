import { randomUUID } from "node:crypto";
import type {
	DesktopDragResult,
	DesktopFocusReturn,
	DesktopObservation,
	DesktopTypeResult,
} from "@oh-my-pi/pi-natives";
import type { ComputerSessionSnapshot } from "../tools/computer/protocol";
import type { NativeDesktopSession } from "../tools/computer/worker";
import type { ComputerScreenshot } from "../tools/computer/protocol";
import type { ComputerFocusReturn } from "./computer-workspace-protocol";

/** Host-owned policy and telemetry. Absent outside Studio; never parses tool source or input. */
export interface ComputerRunIdentity {
	runId: string;
	sessionId: string;
	toolCallId?: string;
	invocationId?: string;
}
export type ComputerLifecycleEvent =
	| { kind: "run"; identity: ComputerRunIdentity; phase: "running" | "completed" | "failed" | "cancelled"; at: number }
	| {
			kind: "action";
			identity: ComputerRunIdentity;
			actionId: string;
			method: string;
			target?: string;
			mode: "read" | "background" | "takeover" | "unknown";
			phase: "running" | "completed" | "failed" | "cancelled";
			unconfirmed?: string;
			focusReturn?: ComputerFocusReturn;
			at: number;
	  }
	| { kind: "frame"; identity: ComputerRunIdentity; screenshot: ComputerScreenshot; actionId?: string; at: number }
	| {
			kind: "control";
			identity: ComputerRunIdentity;
			foreground: "none" | "requested" | "held" | "unknown";
			at: number;
	  };
export interface ComputerRunPermit {
	signal: AbortSignal;
	revision: number;
}
export interface ComputerScopeHook {
	owns(sessionId: string, ownerId?: string): boolean;
	authorize(sessionId: string, ownerId?: string): ComputerRunPermit | Promise<ComputerRunPermit>;
	event(event: ComputerLifecycleEvent): void;
	consumeIntent?(sessionId: string, message: unknown): void;
	deliver?(sessionId: string, toolCallId: string, result: unknown): void;
}
const scopes = new Set<ComputerScopeHook>();

export interface ComputerScopeBridge {
	has(sessionId: string, ownerId?: string): boolean;
	permits(sessionId: string, ownerId?: string): Promise<ComputerRunPermit[]>;
	event(event: ComputerLifecycleEvent): void;
	consumeIntent(sessionId: string, message: unknown): void;
	deliver(sessionId: string, toolCallId: string, result: unknown): void;
}
let bridge: ComputerScopeBridge | undefined;
export function installComputerScopeBridge(value: ComputerScopeBridge): void {
	bridge = value;
}
export function registerComputerScope(hook: ComputerScopeHook): () => void {
	scopes.add(hook);
	return () => scopes.delete(hook);
}
export async function computerRunPermits(sessionId: string, ownerId?: string): Promise<ComputerRunPermit[]> {
	if (bridge) return bridge.permits(sessionId, ownerId);
	return Promise.all(
		[...scopes].filter(scope => scope.owns(sessionId, ownerId)).map(scope => scope.authorize(sessionId, ownerId)),
	);
}
export function hasComputerScope(sessionId: string, ownerId?: string): boolean {
	if (bridge) return bridge.has(sessionId, ownerId);
	return [...scopes].some(scope => scope.owns(sessionId, ownerId));
}
export function emitComputerLifecycle(event: ComputerLifecycleEvent): void {
	if (bridge) {
		bridge.event(event);
		return;
	}
	for (const scope of scopes) {
		if (!scope.owns(event.identity.sessionId)) continue;
		try {
			scope.event(event);
		} catch {
			/* Observation must never rerun or fail a native action. */
		}
	}
}
/** Called only at the actual AgentSession message/result boundary, not on enqueue. */
export function computerUserMessageStarted(sessionId: string, message: unknown): void {
	if (bridge) {
		bridge.consumeIntent(sessionId, message);
		return;
	}
	for (const scope of scopes) if (scope.owns(sessionId)) scope.consumeIntent?.(sessionId, message);
}
export function computerToolResultDelivered(sessionId: string, toolCallId: string, result: unknown): void {
	if (bridge) {
		bridge.deliver(sessionId, toolCallId, result);
		return;
	}
	for (const scope of scopes) if (scope.owns(sessionId)) scope.deliver?.(sessionId, toolCallId, result);
}

const LIFECYCLE_METHODS = new Set([
	"cancel",
	"retire",
	"holdDisplayUntilReleased",
	"releaseDisplayAwake",
	"setRunDeadline",
	"controlState",
	"close",
	"settle",
]);
const READ_METHODS = new Set([
	"listDisplays",
	"listWindows",
	"listApplications",
	"capture",
	"captureRegion",
	"observe",
	"axSnapshot",
	"axQuery",
	"axElementAt",
	"axFocused",
	"axNode",
	"axAttributes",
	"axChildren",
	"axParent",
]);
const TARGET_METHODS = new Set([
	"capture",
	"captureRegion",
	"observe",
	"click",
	"moveMouse",
	"drag",
	"scroll",
	"typeText",
	"keyChord",
	"holdKeys",
	"holdMouse",
	"raiseWindow",
	"axSnapshot",
	"axQuery",
]);
const FOCUS_METHODS = new Set([
	"click",
	"moveMouse",
	"scroll",
	"keyChord",
	"holdKeys",
	"holdMouse",
	"axClick",
	"axKeyChord",
]);

type ActionPhase = Extract<ComputerLifecycleEvent, { kind: "action" }>["phase"];
interface ComputerActionContext {
	snapshot: ComputerSessionSnapshot;
	frameActions: WeakMap<object, string>;
	emit(event: ComputerLifecycleEvent): void;
}

/** Track native operations using known argument and result fields; source, input and screen text stay private. */
export function startComputerAction(
	session: Pick<NativeDesktopSession, "controlState">,
	context: ComputerActionContext | undefined,
	method: string,
	args: readonly unknown[],
) {
	const identity = context?.snapshot.activity;
	if (!context || !identity || LIFECYCLE_METHODS.has(method)) return;
	const actionId = randomUUID();
	const target = TARGET_METHODS.has(method) && typeof args[0] === "string" ? args[0] : undefined;
	const report = (phase: ActionPhase, settled?: unknown) => {
		const typing =
			method === "typeText" || method === "axType" ? (settled as DesktopTypeResult | undefined) : undefined;
		const focusReturn =
			typing?.focusReturn ??
			(method === "drag"
				? (settled as DesktopDragResult | undefined)?.focusReturn
				: FOCUS_METHODS.has(method)
					? (settled as DesktopFocusReturn | undefined)
					: undefined);
		context.emit({
			kind: "action",
			identity,
			actionId,
			method,
			target,
			phase,
			at: Date.now(),
			mode: READ_METHODS.has(method) ? "read" : focusReturn ? "takeover" : "unknown",
			...(typing?.unconfirmed && { unconfirmed: typing.unconfirmed }),
			...(focusReturn && { focusReturn }),
		});
	};
	report("running");
	return {
		settle(phase: Exclude<ActionPhase, "running">, value?: unknown) {
			if (value && typeof value === "object") {
				const frame = method === "observe" ? (value as DesktopObservation).capture : value;
				context.frameActions.set(frame, actionId);
			}
			report(phase, value);
			if (phase === "completed" && (method === "acquireControl" || method === "releaseControl")) {
				context.emit({
					kind: "control",
					identity,
					foreground: session.controlState().active ? "held" : "none",
					at: Date.now(),
				});
			}
		},
	};
}
