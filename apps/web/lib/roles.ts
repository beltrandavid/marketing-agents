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
