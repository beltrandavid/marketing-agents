import type { Operator } from "./session";

export class AdminRequiredError extends Error {
  constructor(action: string) {
    super(`Only an admin can ${action}`);
    this.name = "AdminRequiredError";
  }
}

/** The kill switch stops every billable call for a tenant, so only admins may flip it. */
export function assertCanChangeKillSwitch(operator: Pick<Operator, "role">): void {
  if (operator.role !== "admin") throw new AdminRequiredError("change the kill switch");
}

/** Raising a spending cap, or widening how long a role counts as current, changes what agents may do. */
export function assertCanChangeLimits(operator: Pick<Operator, "role">): void {
  if (operator.role !== "admin") throw new AdminRequiredError("change a tenant's limits");
}

/** A stopped tool overran its stated maximum cost; an admin confirms the maximum is fixed before it runs again. */
export function assertCanClearToolStop(operator: Pick<Operator, "role">): void {
  if (operator.role !== "admin") throw new AdminRequiredError("let a stopped tool run again");
}

/** Erasing a person cannot be undone. */
export function assertCanErasePerson(operator: Pick<Operator, "role">): void {
  if (operator.role !== "admin") throw new AdminRequiredError("erase a person");
}
