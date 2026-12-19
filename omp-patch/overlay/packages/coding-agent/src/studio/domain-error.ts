import type { StudioProtocolError } from "./bridge-protocol";

/** Domain services retain their own error codes while defining the public Bridge receipt once. */
export class StudioDomainError extends Error {
	readonly #protocolCode: StudioProtocolError["code"];
	readonly retryable: boolean;
	readonly details: Record<string, unknown> | undefined;

	constructor(
		protocolCode: StudioProtocolError["code"],
		message: string,
		retryable = false,
		details?: Record<string, unknown>,
	) {
		super(message);
		this.#protocolCode = protocolCode;
		this.retryable = retryable;
		this.details = details;
	}

	toProtocolError(): StudioProtocolError {
		return {
			code: this.#protocolCode,
			message: this.message,
			retryable: this.retryable,
			...(this.details === undefined ? {} : { details: this.details }),
		};
	}
}
