import { ERROR_CODES } from "@orch/protocol";

export class OrchError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "OrchError";
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(message: string, code: string = ERROR_CODES.BAD_REQUEST) {
    return new OrchError(400, code, message);
  }

  static unauthenticated(message = "Authentication required", code: string = ERROR_CODES.UNAUTHENTICATED) {
    return new OrchError(401, code, message);
  }

  static forbidden(message: string, code: string = ERROR_CODES.GOOGLE_ACCOUNT_REQUIRED) {
    return new OrchError(403, code, message);
  }

  static notFound(message: string, code: string = ERROR_CODES.NOT_FOUND) {
    return new OrchError(404, code, message);
  }

  static conflict(message: string, code: string = ERROR_CODES.CONFLICT) {
    return new OrchError(409, code, message);
  }

  static payloadTooLarge(message: string, code: string = ERROR_CODES.PAYLOAD_TOO_LARGE) {
    return new OrchError(413, code, message);
  }

  static rateLimited(message: string, code: string = ERROR_CODES.BUDGET_EXCEEDED) {
    return new OrchError(429, code, message);
  }

  static unavailable(message: string, code: string = ERROR_CODES.UNAVAILABLE) {
    return new OrchError(503, code, message);
  }

  static upstream(status: number, message: string) {
    return new OrchError(status >= 400 ? status : 502, ERROR_CODES.UPSTREAM_ERROR, message);
  }

  static internal(message: string, code: string = ERROR_CODES.INTERNAL_ERROR) {
    return new OrchError(500, code, message);
  }
}
