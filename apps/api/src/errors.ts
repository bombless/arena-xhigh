export class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export class NotFoundError extends ApiError {
  constructor(code: string, message: string) {
    super(404, code, message);
  }
}

export class ConflictError extends ApiError {
  constructor(code: string, message: string) {
    super(409, code, message);
  }
}

export class BadRequestError extends ApiError {
  constructor(code: string, message: string, details?: unknown) {
    super(400, code, message, details);
  }
}

export class ForbiddenError extends ApiError {
  constructor(code: string, message: string) {
    super(403, code, message);
  }
}

export class UnauthorizedError extends ApiError {
  constructor(code: string, message: string) {
    super(401, code, message);
  }
}

export class ServiceUnavailableError extends ApiError {
  readonly retryAfterSeconds: number;

  constructor(code: string, message: string, retryAfterSeconds = 15, details?: unknown) {
    super(503, code, message, details);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
