/**
 * Expected failures cross the Server Action boundary as values, never as throws
 * (a thrown error in production loses its message). Bugs still throw.
 */
export type ErrorCode =
  | "validation"
  | "not_found"
  | "forbidden"
  | "conflict"
  | "unauthenticated"
  | "internal";

export interface ActionError {
  code: ErrorCode;
  message: string;
  /** Field name -> message, for form validation errors. */
  fields?: Record<string, string>;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: ActionError };

/** Thrown by services for expected failures; the action wrapper turns it into a Result. */
export class ServiceError extends Error {
  constructor(
    public readonly code: Exclude<ErrorCode, "internal" | "unauthenticated">,
    message: string,
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export const notFound = (what: string) => new ServiceError("not_found", `${what} was not found.`);
export const invalid = (message: string, fields?: Record<string, string>) =>
  new ServiceError("validation", message, fields);
export const conflict = (message: string) => new ServiceError("conflict", message);
