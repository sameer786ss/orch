import { ERROR_CODES } from "./constants.ts";

/** Structured domain/HTTP error shared across all Orch packages and hosts. */
export class OrchError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "OrchError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  /** Server faults worth alerting on. UNAVAILABLE is an expected, retryable state (draining on deploy). */
  get reportable(): boolean {
    return this.status >= 500 && this.code !== ERROR_CODES.UNAVAILABLE;
  }

  static badRequest(message: string, details?: unknown): OrchError {
    return new OrchError(400, ERROR_CODES.BAD_REQUEST, message, details);
  }

  static unauthenticated(message = "Authentication required"): OrchError {
    return new OrchError(401, ERROR_CODES.UNAUTHENTICATED, message);
  }

  static forbidden(message: string, code: string = ERROR_CODES.BAD_REQUEST): OrchError {
    return new OrchError(403, code, message);
  }

  static notFound(message: string): OrchError {
    return new OrchError(404, ERROR_CODES.NOT_FOUND, message);
  }

  static conflict(message: string, code: string = ERROR_CODES.CONFLICT): OrchError {
    return new OrchError(409, code, message);
  }

  static payloadTooLarge(message: string): OrchError {
    return new OrchError(413, ERROR_CODES.PAYLOAD_TOO_LARGE, message);
  }

  static rateLimited(message: string, code: string = ERROR_CODES.BUDGET_EXCEEDED): OrchError {
    return new OrchError(429, code, message);
  }

  static unavailable(message: string): OrchError {
    return new OrchError(503, ERROR_CODES.UNAVAILABLE, message);
  }

  static upstream(message: string, details?: unknown): OrchError {
    return new OrchError(502, ERROR_CODES.UPSTREAM_ERROR, message, details);
  }

  static internal(message: string, details?: unknown): OrchError {
    return new OrchError(500, ERROR_CODES.INTERNAL_ERROR, message, details);
  }
}
