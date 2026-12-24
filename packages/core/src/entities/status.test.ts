import { describe, expect, it } from "vitest";
import { isNameVariant, isSharedMailbox, normalizePersonName, personGeneration, personMatchKey, personNameForms } from "./people";
import { isReachable, nextDeliverability, roleState, type RoleObservation } from "./status";

const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 24 * 60 * 60 * 1000);
const staffPage = "https://alpha.example/staff";
const registry = "https://registry.example/licensees/42";
const listed = (n: number, source = staffPage): RoleObservation => ({ kind: "listed", source, observedAt: day(n) });

describe("msf WI-21-T03: status rules mark active, unknown, and departed", () => {
  it("is active only while a source listed the role inside the window", () => {
    expect(roleState([listed(0)], day(90), 90)).toEqual({ status: "active", lastVerifiedAt: day(0), endedAt: null });
    expect(roleState([listed(0)], day(91), 90)).toEqual({ status: "unknown", lastVerifiedAt: day(0), endedAt: null });
    expect(roleState([listed(0), listed(60, registry)], day(120), 90).status).toBe("active");
    // A tenant's own window decides.
    expect(roleState([listed(0)], day(31), 30).status).toBe("unknown");
  });

  it("never becomes active without an observation inside the window", () => {
    expect(roleState([], day(0), 90)).toEqual({ status: "unknown", lastVerifiedAt: null, endedAt: null });
    expect(roleState([{ kind: "absent", source: staffPage, observedAt: day(1) }], day(2), 90).status).toBe("unknown");
    // An observation dated after "now" has not happened yet.
    expect(roleState([listed(0), listed(200)], day(100), 90).status).toBe("unknown");
  });

  it("marks a role departed when a newer snapshot of the page that listed it no longer does", () => {
    const gone: RoleObservation = { kind: "absent", source: staffPage, observedAt: day(30) };
    expect(roleState([listed(0), gone], day(31), 90)).toEqual({ status: "departed", lastVerifiedAt: day(0), endedAt: day(30) });
    // A page that never listed the role cannot show that it ended.
    expect(roleState([listed(0), { ...gone, source: registry }], day(31), 90).status).toBe("active");
    // Another source still listing the role afterwards keeps it open; an earlier listing does not.
    expect(roleState([listed(0), gone, listed(40, registry)], day(41), 90).status).toBe("active");
    expect(roleState([listed(0), listed(20, registry), gone], day(31), 90).status).toBe("departed");
  });

  it("marks a role departed when a source states it ended, and lets the ending win a tie", () => {
    const ended: RoleObservation = { kind: "ended", source: registry, observedAt: day(10) };
    expect(roleState([listed(0), ended], day(11), 90).status).toBe("departed");
    expect(roleState([listed(10), ended], day(11), 90).status).toBe("departed");
    expect(roleState([ended, listed(11)], day(12), 90)).toEqual({ status: "active", lastVerifiedAt: day(11), endedAt: null });
  });

  it("treats a listing at a second organization as a separate role that ends nothing", () => {
    // Each role has its own observations, so the second organization's listing is not among the first's.
    const first = [listed(0, "https://alpha.example/staff")];
    const second = [listed(20, "https://beta.example/team")];
    expect(roleState(first, day(30), 90).status).toBe("active");
    expect(roleState(second, day(30), 90).status).toBe("active");
  });

  it("makes a bounced address unreachable for good, and lets the newest check win otherwise", () => {
    const unverified = { status: "unverified" as const, checkedAt: null };
    const valid = nextDeliverability(unverified, { status: "valid", checkedAt: day(5) });
    expect(valid).toEqual({ status: "valid", checkedAt: day(5) });
    expect(isReachable(valid.status)).toBe(true);
    expect(nextDeliverability(valid, { status: "invalid", checkedAt: day(1) })).toBe(valid);
    expect(isReachable(nextDeliverability(valid, { status: "invalid", checkedAt: day(6) }).status)).toBe(false);
    const bounced = nextDeliverability(valid, { status: "bounced", checkedAt: day(3) });
    expect(bounced.status).toBe("bounced");
    expect(isReachable(bounced.status)).toBe(false);
    expect(nextDeliverability(bounced, { status: "valid", checkedAt: day(9) })).toBe(bounced);
    expect(isReachable("risky")).toBe(true);
  });
});

describe("msf WI-21-T04: names are compared for identity without guessing", () => {
  it("normalizes case, accents and punctuation", () => {
    expect(normalizePersonName("  José  O’Neil-Ortiz ")).toBe("jose oneil ortiz");
    expect(normalizePersonName("...")).toBe("");
  });

  it("recognises a shortened first name with the same last name as a possible variant, not a match", () => {
    expect(isNameVariant("Jon Ortiz", "Jonathan Ortiz")).toBe(true);
    expect(isNameVariant("J. Ortiz", "Jonathan Ortiz")).toBe(true);
    expect(isNameVariant("Bob Ortiz", "Robert Ortiz")).toBe(false);
    expect(isNameVariant("Jon Ortiz", "Jon Ortega")).toBe(false);
    expect(isNameVariant("Cher", "Cher")).toBe(false);
    expect(personMatchKey("Jonathan Ortiz")).toBe(personMatchKey("J. Ortiz"));
    expect(personMatchKey("Cher")).toBe("cher");
  });

  it("ignores honorifics and suffixes, and reads a name written last name first", () => {
    expect(normalizePersonName("Dr. Ana Ruiz")).toBe("ana ruiz");
    expect(normalizePersonName("Mr. John Smith Jr.")).toBe("john smith");
    expect(normalizePersonName("John Smith, Jr.")).toBe("john smith");
    expect(normalizePersonName("Ruiz, Ana")).toBe("ana ruiz");
    expect(normalizePersonName("O’Brien, Seán")).toBe("sean obrien");
    expect(normalizePersonName("Smith, John, PhD")).toBe("smith john");
    expect(normalizePersonName("Straße Müller Jr.")).toBe("straße muller");
    // A word is always kept, and a surname that only looks like a title or suffix is not dropped from the front.
    expect(normalizePersonName("Dr.")).toBe("dr");
    expect(normalizePersonName("Jr")).toBe("jr");
    expect(normalizePersonName("Miss Li")).toBe("li");
    expect(personMatchKey("Dr. Ana Ruiz")).toBe("a ruiz");
    expect(personMatchKey("Dr. Alan Ruiz")).toBe("a ruiz");
    // Two different first names are not variants of each other because both carry a title.
    expect(isNameVariant("Dr. Ana Ruiz", "Dr. Alan Ruiz")).toBe(false);
    expect(isNameVariant("Dr. Ana Ruiz", "A. Ruiz")).toBe(true);
    // A generational suffix is not part of the name, but it is kept apart to tell a parent from a child.
    expect(personGeneration("Jim Koons")).toBe("");
    expect(personGeneration("Jim Koons Jr.")).toBe("jr");
    expect(personGeneration("Koons, Jim, Sr.")).toBe("sr");
    expect(personGeneration("Dr. Jim Koons III, MD")).toBe("iii");
    expect(personGeneration("Jim Koons, PhD")).toBe("");
    expect(personGeneration("Jr")).toBe("");
    expect(isNameVariant("Jim Koons", "Jim Koons Jr.")).toBe(true);
    // The hashed forms agree with isNameVariant: one name's form is the other's name or one of its shortenings.
    const variantByForms = (a: string, b: string) => {
      const [left, right] = [personNameForms(a), personNameForms(b)];
      return left.name === right.name || left.shortened.includes(right.name) || right.shortened.includes(left.name);
    };
    expect(personNameForms("Dr. Jonathan Q. Ortiz Jr.")).toEqual({
      name: "jonathan ortiz",
      shortened: ["j ortiz", "jo ortiz", "jon ortiz", "jona ortiz", "jonat ortiz", "jonath ortiz", "jonatha ortiz"],
    });
    expect(personNameForms("Cher")).toEqual({ name: "cher", shortened: [] });
    for (const [a, b] of [
      ["Jon Ortiz", "Jonathan Ortiz"],
      ["J. Ortiz", "Jonathan Ortiz"],
      ["Jonathan Q. Ortiz", "Jonathan Ortiz"],
      ["Bob Ortiz", "Robert Ortiz"],
      ["Jon Ortiz", "Jon Ortega"],
      ["Jane Ortiz", "John Ortiz"],
    ] as const) {
      expect(variantByForms(a, b), `${a} / ${b}`).toBe(isNameVariant(a, b));
      expect(variantByForms(b, a), `${b} / ${a}`).toBe(isNameVariant(a, b));
    }
  });

  it("tells a mailbox a team shares from one person's address", () => {
    for (const shared of ["office@harborvenue.example", "info@x.example", "Sales@x.example", "internet-sales@dealer.example", "customer.service@x.example"]) {
      expect(isSharedMailbox(shared)).toBe(true);
    }
    for (const personal of ["ana.ruiz@x.example", "sales.manager.jo@x.example", "j@x.example"]) expect(isSharedMailbox(personal)).toBe(false);
  });
});
