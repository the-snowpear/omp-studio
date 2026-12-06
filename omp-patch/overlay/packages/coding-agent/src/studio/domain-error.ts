import type { StudioProtocolError } from "./bridge-protocol";

/** Domain services retain their own error codes while defining the public Bridge receipt once. */
export class StudioDomainError extends Error {
	readonly #protocolCode: StudioProtocolError["code"];

	constructor(
		protocolCode: StudioProtocolError["code"],
		message: string,
		readonly retryable = false,
		readonly details?: Record<string, unknown>,
	) {
		super(message);
		this.#protocolCode = protocolCode;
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
