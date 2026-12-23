import { ValidationError } from "./errors";

/** Clock difference allowed between a writer and this server before a time in the future is refused. */
export const CLOCK_SKEW_MS = 5 * 60 * 1000;

/** Refuse a time after `now`: a record states what already happened, so a future time is a clock or time zone slip. */
export function refuseFutureTime(at: Date, path: string, now = new Date()): void {
  if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) {
    throw new ValidationError([{ path, message: "The time cannot be in the future" }]);
  }
}
