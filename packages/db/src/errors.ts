import type { FieldError } from "@marketing-agents/core";

/** The caller did not say which tenant it acts for. Nothing is read or written. */
export class TenantRequiredError extends Error {
  constructor() {
    super("A tenant context is required");
    this.name = "TenantRequiredError";
  }
}

/** The record does not exist in the caller's tenant. Never says whether it exists elsewhere. */
export class AccessRefusedError extends Error {
  constructor(
    readonly subjectType: string,
    readonly subjectId: string,
  ) {
    super(`${subjectType} ${subjectId} is not available in this tenant`);
    this.name = "AccessRefusedError";
  }
}

/** Input failed validation; `fieldErrors` address the offending fields. */
export class ValidationError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super(`Invalid input: ${fieldErrors.map((error) => `${error.path || "(root)"}: ${error.message}`).join("; ")}`);
    this.name = "ValidationError";
  }
}

/** A write was based on a version that is no longer current. */
export class VersionConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionConflictError";
  }
}

/** The action is a person's decision, so an agent, service, or the system may not take it. */
export class OperatorRequiredError extends Error {
  constructor(action: string) {
    super(`Only an operator can ${action}`);
    this.name = "OperatorRequiredError";
  }
}
