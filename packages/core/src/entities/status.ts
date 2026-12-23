/**
 * Deterministic status rules (REQ-026). A status is computed from observations and the clock,
 * never by a model, and nothing becomes active without a source observation inside the window.
 */

export const employmentStatuses = ["active", "unknown", "departed"] as const;
export type EmploymentStatus = (typeof employmentStatuses)[number];

/** Used when a tenant has not set its own window. */
export const DEFAULT_FRESHNESS_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What one source said about one role at one time:
 * - `listed`: the source shows the person in this role;
 * - `absent`: a newer snapshot of a source that once listed the role no longer does;
 * - `ended`: the source states that this role ended.
 * A source that names another employer says nothing here: it adds a role elsewhere.
 */
export const roleObservationKinds = ["listed", "absent", "ended"] as const;
export type RoleObservationKind = (typeof roleObservationKinds)[number];

export interface RoleObservation {
  kind: RoleObservationKind;
  /** The page or registry the observation came from. `absent` counts only for a source that listed the role before. */
  source: string;
  observedAt: Date;
}

export interface RoleState {
  status: EmploymentStatus;
  /** The latest time any source listed the role. */
  lastVerifiedAt: Date | null;
  /** When a source last showed the role was over, while it is departed. */
  endedAt: Date | null;
}

/** The start of the freshness window: a role listed at or after this time is still fresh. */
export function freshSince(now: Date, windowDays: number): Date {
  return new Date(now.getTime() - windowDays * DAY_MS);
}

export function roleState(observations: readonly RoleObservation[], now: Date, windowDays: number): RoleState {
  const seen = observations.filter((observation) => observation.observedAt.getTime() <= now.getTime());
  const listed = seen.filter((observation) => observation.kind === "listed");
  const over = seen.filter(
    (observation) =>
      observation.kind === "ended" ||
      (observation.kind === "absent" &&
        listed.some((earlier) => earlier.source === observation.source && earlier.observedAt < observation.observedAt)),
  );
  const latest = (list: RoleObservation[]) =>
    list.length ? new Date(Math.max(...list.map((observation) => observation.observedAt.getTime()))) : null;
  const lastVerifiedAt = latest(listed);
  const lastOver = latest(over);
  // A later listing by any source reopens the role; on a tie the ending wins.
  if (lastOver && (!lastVerifiedAt || lastOver >= lastVerifiedAt)) {
    return { status: "departed", lastVerifiedAt, endedAt: lastOver };
  }
  const active = lastVerifiedAt !== null && lastVerifiedAt >= freshSince(now, windowDays);
  return { status: active ? "active" : "unknown", lastVerifiedAt, endedAt: null };
}

// ---------------------------------------------------------------- contact points

export const deliverabilityStatuses = ["unverified", "valid", "risky", "invalid", "bounced"] as const;
export type DeliverabilityStatus = (typeof deliverabilityStatuses)[number];

export interface DeliverabilityState {
  status: DeliverabilityStatus;
  checkedAt: Date | null;
}

/**
 * The status after one more check or bounce. A bounce is what the mailbox itself answered, so no later
 * check outranks it. Otherwise the newest check wins, and a late-arriving older one changes nothing.
 */
export function nextDeliverability(current: DeliverabilityState, check: { status: DeliverabilityStatus; checkedAt: Date }): DeliverabilityState {
  if (current.status === "bounced") return current;
  if (check.status !== "bounced" && current.checkedAt && check.checkedAt < current.checkedAt) return current;
  return { status: check.status, checkedAt: check.checkedAt };
}

/** Whether a contact point still counts as a way to reach someone. Separate from consent: `canContact` decides that. */
export function isReachable(status: DeliverabilityStatus): boolean {
  return status !== "invalid" && status !== "bounced";
}

// ---------------------------------------------------------------- organizations

export const organizationStatuses = ["open", "closed", "unknown"] as const;
export type OrganizationStatus = (typeof organizationStatuses)[number];
