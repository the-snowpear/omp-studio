import {
  BTW_ERROR_CODES,
  BTW_STATUSES,
  type BtwErrorCode,
  type BtwStatus,
} from "./contracts/btw.js";

export function isBtwStatus(value: unknown): value is BtwStatus {
  return typeof value === "string" && (BTW_STATUSES as readonly string[]).includes(value);
}

export function isBtwErrorCode(value: unknown): value is BtwErrorCode {
  return typeof value === "string" && (BTW_ERROR_CODES as readonly string[]).includes(value);
}
