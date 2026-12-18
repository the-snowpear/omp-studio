import type { UserMessageSubmission } from "@oh-my-pi/pi-ai";
import { randomUUID } from "node:crypto";
import { flattenRichText, type RichTextPart } from "@oh-my-pi/pi-wire";
import { detectPastedSecrets, isUnsafeSecretName } from "../../secrets/detect";
import { normalizeSecretId } from "../../secrets/id";
import { cfgSecretsEnabled, isSecretsPasteEnabled } from "../../secrets/settings";
import type { UserSecretStore } from "../../secrets/store";
import type { AgentSession } from "../../session/agent-session";
import { takeSensitiveInput, type SecretAtom, type SecretsOperation } from "../secrets-protocol";
import { runtimeText } from "../locale";
import { captureStudioSessionInput, SessionControlError, type SessionControlService } from "./session-control-service";

/** Value-bearing operations live only here and in the native session registry.
 * Vault metadata is opt-in per session; no automatic vault enumeration/import. */
export class StudioSecretsService {
	#vaultSession: string | undefined;
	constructor(
		readonly session: AgentSession,
		private sessionControl?: SessionControlService,
	) {}

	bindControl(sessionControl: SessionControlService): void {
		this.sessionControl = sessionControl;
	}

	async #vault(): Promise<UserSecretStore | undefined> {
		if (this.#vaultSession !== this.session.sessionId) return undefined;
		try {
			const store = await this.session.userSecretStore;
			// Upstream permits owner-only plaintext DB storage without a keychain.
			// Studio deliberately does not: named writes require AES-256-GCM.
			return store.encrypted ? store : undefined;
		} catch (error) {
			if (error instanceof SessionControlError) throw error;
			return undefined;
		}
	}

	#atom(id: string): SecretAtom | undefined {
		const info = this.session.obfuscator?.describeNamedSecret(id);
		return info
			? { kind: "secret", id, ...(info.n === undefined ? {} : { n: info.n }), ephemeral: info.ephemeral }
			: undefined;
	}

	async #ephemeral(value: string): Promise<SecretAtom> {
		const id = `e-${randomUUID()}`;
		await this.session.registerNamedSecret(id, value, { ephemeral: true });
		return this.#atom(id)!;
	}

	async authorizePrompt(richText: readonly RichTextPart[]): Promise<void> {
		const checkOwner = captureStudioSessionInput(this.session);
		try {
			// Explicit atoms are the grant; raw $$SECn$$ strings are never resolved.
			const parts = [...flattenRichText(richText)];
			for (const part of parts) {
				if (typeof part !== "string" && part.type === "paste") parts.push(...flattenRichText(part.content));
				if (typeof part === "string" || part.type !== "secret") continue;
				if (part.ephemeral) {
					if (!this.#atom(part.id)?.ephemeral)
						throw new SessionControlError(
							"COMMAND_BLOCKED",
							runtimeText("会话临时秘密不可用。", "Session-only secret unavailable"),
						);
				} else if (!this.#atom(part.id)) {
					// An already registered value is explicit session authorization, including
					// private fork imports. Only new vault reads require session opt-in.
					if (!(await this.#vault()))
						throw new SessionControlError(
							"COMMAND_BLOCKED",
							runtimeText("请先允许此会话使用秘密库。", "Vault opt-in required"),
						);
					checkOwner();
					await this.session.activateNamedSecret(part.id);
				}
			}
			checkOwner();
		} catch (error) {
			if (error instanceof SessionControlError) throw error;
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("无法授权会话秘密。", "Could not authorize session secrets."),
			);
		}
	}

	async execute(operation: SecretsOperation, submission?: UserMessageSubmission): Promise<unknown> {
		const sensitive = takeSensitiveInput(operation);
		const checkOwner = captureStudioSessionInput(this.session);
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("秘密属于另一会话。", "The secret belongs to another session"),
			);
		try {
			switch (operation.kind) {
				case "secrets.detectPaste": {
					const text = sensitive.text ?? "";
					if (!isSecretsPasteEnabled(cfgSecretsEnabled.get(this.session.settings))) {
						return { detected: false, richText: [text], atoms: [] };
					}
					const spans = detectPastedSecrets(text);
					const richText: RichTextPart[] = [];
					const atoms: SecretAtom[] = [];
					let at = 0;
					for (const span of spans) {
						if (span.start > at) richText.push(text.slice(at, span.start));
						checkOwner();
						const atom = await this.#ephemeral(span.value);
						checkOwner();
						atoms.push(atom);
						const { kind: _, ...reference } = atom;
						richText.push({ type: "secret", ...reference });
						at = span.end;
					}
					if (at < text.length) richText.push(text.slice(at));
					return { detected: spans.length > 0, richText, atoms };
				}
				case "secrets.session.list": {
					const items = (this.session.obfuscator?.getNamedSecrets() ?? []).flatMap(({ ephemeral, n }) =>
						ephemeral && n !== undefined ? [{ ref: "#" + n, n }] : [],
					);
					return { items };
				}
				case "secrets.session.remove": {
					const number = typeof operation.ref === "number" ? operation.ref : Number(operation.ref.slice(1));
					if (!(await this.session.removeEphemeralSecret(number, checkOwner))) {
						throw new SessionControlError(
							"INVALID_ARGUMENT",
							runtimeText("未找到该会话秘密。", "Session secret not found."),
						);
					}
					return { removed: true, ref: "#" + number };
				}
				case "secrets.listMeta": {
					if (operation.optIn === true) this.#vaultSession = operation.sessionId;
					if (operation.optIn === false) this.#vaultSession = undefined;
					const store = await this.#vault();
					checkOwner();
					return {
						optedIn: this.#vaultSession === operation.sessionId,
						vaultAvailable: !!store,
						entries: store?.listMeta() ?? [],
					};
				}
				case "secrets.register": {
					const entry =
						operation.atom &&
						this.session.obfuscator
							?.getNamedSecrets()
							.find(entry => entry.id === operation.atom!.id && entry.ephemeral);
					// Never accept a foreign/unregistered ephemeral atom as a named grant.
					const value = sensitive.value ?? entry?.value;
					if (!value)
						throw new SessionControlError(
							"INVALID_ARGUMENT",
							runtimeText("秘密输入不可用。", "Secret input unavailable"),
						);
					const name = sensitive.name?.trim();
					const id = name && !isUnsafeSecretName(name, value) ? normalizeSecretId(name) : undefined;
					const store = id ? await this.#vault() : undefined;
					checkOwner();
					if (store && id) {
						if (store.has(id))
							throw new SessionControlError(
								"INVALID_ARGUMENT",
								runtimeText("秘密名称已存在。", "Secret name already exists"),
							);
						store.set(id, value);
						await this.session.registerNamedSecret(id, value);
						checkOwner();
						return { atom: this.#atom(id), saved: true };
					}
					return { atom: entry ? this.#atom(entry.id) : await this.#ephemeral(value), saved: false };
				}
				case "secrets.activate": {
					if (!(await this.#vault())) return {};
					checkOwner();
					await this.session.activateNamedSecret(operation.id);
					checkOwner();
					return { atom: this.#atom(operation.id) };
				}
				case "secrets.remove": {
					const store = await this.#vault();
					checkOwner();
					return { removed: store?.delete(operation.id) ?? false };
				}
				case "richText.submit": {
					await this.authorizePrompt(operation.richText);
					checkOwner();
					const control = this.sessionControl;
					if (!control)
						throw new SessionControlError(
							"CAPABILITY_UNAVAILABLE",
							runtimeText("会话输入控制不可用。", "Session input control is unavailable"),
						);
					if (operation.mode === "prompt")
						return await control.prompt(
							operation.text,
							operation.images,
							undefined,
							operation.richText,
							operation.literal,
							submission,
						);
					if (operation.mode === "steer")
						await control.steer(operation.text, operation.images, undefined, operation.richText, submission);
					else await control.followUp(operation.text, operation.images, undefined, operation.richText);
					return { started: false };
				}
			}
		} catch (error) {
			if (error instanceof SessionControlError) throw error;
			// Storage/native errors may include their inputs. Nothing from that
			// error is serialized to the Bridge, generic logs, or diagnostics.
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"秘密操作不可用；输入未作为明文插入。",
					"Secret operation unavailable; input was not inserted as plaintext",
				),
			);
		}
	}
}
