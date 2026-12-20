// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse, stringify } from "yaml";
import { baseBranchTip, changedMarkdownFromGit, checkDocumentation, coverageColumns, generateBreakdown, loadInitiative, requiredSections } from "./docs-contract";
import type { ContextHandoffMetadata, DeliveryGroup, FeaturesFile, InitiativeMetadata, Tier, ValidationEvidence, WorkItemMetadata } from "./docs-contract.types";

const initiative = "docs/work/example";
const itemPath = `${initiative}/work-items/wi-01-example.md`;
const entrySections = ["Goal", "Source authority", "Reading order", "Historical sources"];
const itemSections = ["Current state", "Who", "What", "When", "Where", "How", "Testing", "Delivery"];
const kickoffSections = ["Problem and baseline", "Users and roles", "Scope", "Requirements", "Constraints and risks", "Open decisions", "Changes to requirements"];
const designSections = ["Orientation", "Architecture and data flow", "Contracts and integration", "Failure and security", "Compatibility and rollout", "Decisions"];
const sections = (names: string[]) => names.map((name) => `## ${name}\n\nDocumented behavior.\n`).join("\n");
const frontmatter = (metadata: unknown, body: string) => `---\n${stringify(metadata)}---\n${body}`;
const auditedLegacyInventory = readFileSync(new URL("../docs/engineering/documentation/legacy-initiatives.json", import.meta.url), "utf8");
let root: string;

function put(file: string, content: string) {
  const absolute = path.join(root, file);
  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
}
function read(file: string) { return readFileSync(path.join(root, file), "utf8"); }
function append(file: string, content: string) { put(file, read(file) + content); }
function errors() { return checkDocumentation(root).errors.join("\n"); }
function entryMetadata(): InitiativeMetadata {
  return {
    contract_version: 1,
    profile: "full",
    initiative: "example",
    feature_refs: ["../../features/example/README.md"],
    required_reading: ["kickoff.md#requirements", "design.md#orientation", "work-breakdown.md"],
  };
}
function itemMetadata(patch: Partial<WorkItemMetadata> = {}): WorkItemMetadata {
  return {
    id: "WI-01", title: "Deliver the documented outcome", status: "planned", owner: "agent",
    requirements: ["REQ-001"], depends_on: [], required_reading: ["../kickoff.md#requirements"],
    tests: [{ id: "WI-01-T01", requirements: ["REQ-001"], kind: "unit", path: "../../../../src/feature.test.ts" }],
    evidence: [], ...patch,
  };
}
function itemBody(metadata: WorkItemMetadata) {
  return `# ${metadata.id}: ${metadata.title}\n\n${sections(itemSections)}\n${metadata.tests.map((test) => `### ${test.id}: Exercise the requirement\n\nInput → action → expected outcome.\n`).join("\n")}`;
}
function writeItem(patch: Partial<WorkItemMetadata> = {}, filename = itemPath) {
  const metadata = itemMetadata(patch);
  put(filename, frontmatter(metadata, itemBody(metadata)));
}
function writeEntry(patch: Partial<InitiativeMetadata> = {}, extra = "") {
  put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...patch }, `# Initiative Entry\n\n${sections(entrySections)}\n[Breakdown](work-breakdown.md)\n${extra}`));
}
function writeFull() {
  writeEntry();
  put(`${initiative}/kickoff.md`, `# Feature Kickoff\n\n${sections(kickoffSections)}\n### REQ-001: Deliver an outcome\n\nMeasurable acceptance.\n`);
  put(`${initiative}/design.md`, `# Feature Design and Contracts\n\n${sections(designSections)}`);
  put("src/feature.test.ts", "// Existing test file in the fixture.\n");
  writeItem();
  generateBreakdown(root, initiative);
}
function evidence(patch: Partial<ValidationEvidence> = {}): ValidationEvidence {
  return {
    scenarios: ["WI-01-T01"], revision: "0123456789abcdef0123456789abcdef01234567", date: "2026-09-28", environment: "temporary fixture",
    result: "pass", source: "npm run test -- src/feature.test.ts", limitations: "No deployed environment tested.", ...patch,
  };
}

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "docs-contract-"));
  put("docs/engineering/documentation/legacy-initiatives.json", auditedLegacyInventory);
  put("docs/features/example/README.md", "# Example feature\n\n## Behavior\n\nCurrent behavior is verified by linked evidence.\n");
  mkdirSync(path.join(root, "docs/work"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("initiative profiles and deterministic generation", () => {
  it("generates a complete stable breakdown without changing source documents", () => {
    writeFull();
    const before = [read(`${initiative}/README.md`), read(itemPath), read(`${initiative}/work-breakdown.md`)];
    expect(checkDocumentation(root).errors).toEqual([]);
    generateBreakdown(root, initiative);
    expect([read(`${initiative}/README.md`), read(itemPath), read(`${initiative}/work-breakdown.md`)]).toEqual(before);
    expect(read(`${initiative}/work-breakdown.md`)).toContain("[WI-01](work-items/wi-01-example.md)");
    expect(checkDocumentation(root).initiatives).toBe(1);
  });

  it("detects stale generated output and checking never rewrites it", () => {
    writeFull();
    writeItem({ status: "in-progress" });
    const before = read(`${initiative}/work-breakdown.md`);
    expect(errors()).toContain("stale generated breakdown");
    expect(read(`${initiative}/work-breakdown.md`)).toBe(before);
    generateBreakdown(root, initiative);
    expect(errors()).toBe("");
  });

  it("does not overwrite the breakdown if inputs are invalid", () => {
    writeFull();
    const before = read(`${initiative}/work-breakdown.md`);
    writeItem({ requirements: ["REQ-099"] });
    expect(() => generateBreakdown(root, initiative)).toThrow("Unknown requirement");
    expect(read(`${initiative}/work-breakdown.md`)).toBe(before);
  });

  it.each(["kickoff.md", "never-created.md"])("refuses generated output symlinks to %s without changing inputs", (target) => {
    writeFull();
    const kickoff = read(`${initiative}/kickoff.md`);
    const output = path.join(root, initiative, "work-breakdown.md");
    rmSync(output);
    symlinkSync(target, output);
    expect(() => generateBreakdown(root, initiative)).toThrow("must not be a symlink");
    expect(read(`${initiative}/kickoff.md`)).toBe(kickoff);
    expect(existsSync(path.join(root, initiative, "never-created.md"))).toBe(false);
  });

  it("sorts numerically by stable item ID and escapes table cells", () => {
    writeFull();
    for (const id of ["WI-10", "WI-02"]) writeItem({ id, title: "Outcome | <observable>", tests: [{ id: `${id}-T01`, kind: "manual", requirements: ["REQ-001"] }] }, `${initiative}/work-items/${id.toLowerCase()}.md`);
    generateBreakdown(root, initiative);
    const output = read(`${initiative}/work-breakdown.md`);
    expect(output.indexOf("[WI-02]")).toBeLessThan(output.indexOf("[WI-10]"));
    expect(output).toContain("Outcome \\| &lt;observable&gt;");
    expect(errors()).toBe("");
  });

  it("validates a lightweight record without requiring a breakdown", () => {
    put("src/feature.test.ts", "// Existing test file in the fixture.\n");
    const item = itemMetadata({ required_reading: ["#requirements"], tests: [{ id: "WI-01-T01", kind: "unit", requirements: ["REQ-001"], path: "../../../src/feature.test.ts" }] });
    put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...item, profile: "light" }, `# Small Fix\n\n${sections(entrySections)}\n## Requirements\n\n### REQ-001: Small scoped outcome\n\n${itemBody(item)}`));
    expect(errors()).toBe("");
    expect(() => generateBreakdown(root, initiative)).toThrow("Lightweight records have no generated breakdown");
    expect(existsSync(path.join(root, initiative, "work-breakdown.md"))).toBe(false);
    const missingItem = { ...item, tests: [{ ...item.tests[0], path: "../../../src/future.test.ts" }] };
    put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...missingItem, profile: "light" }, `# Small Fix\n\n${sections(entrySections)}\n## Requirements\n\n### REQ-001: Small scoped outcome\n\n${itemBody(missingItem)}`));
    expect(errors()).toContain("Broken local link: ../../../src/future.test.ts");
  });

  it("exempts legacy records while rejecting unversioned new directories", () => {
    put("docs/work/auth/history.md", "# Old\n[Preserved old pointer](missing.md)");
    put("docs/work/tracking/history.md", "# Cross-feature legacy tracking");
    expect(errors()).toBe("");
    put(`${initiative}/notes.md`, "# Undeclared new initiative");
    expect(errors()).toContain("example/README.md: Required document does not exist");
  });

  it("validates a legacy initiative once it opts into any contract version", () => {
    put("docs/work/auth/README.md", frontmatter({ ...entryMetadata(), contract_version: 4, initiative: "auth" }, `# Initiative Entry\n\n${sections(entrySections)}`));
    expect(errors()).toContain("Unsupported contract_version");
    put("docs/work/auth/README.md", frontmatter({ ...entryMetadata(), contract_version: 2, initiative: "auth" }, `# Initiative Entry\n\n${sections(entrySections)}`));
    expect(errors()).toContain("auth/README.md: Metadata delivery_groups: Required");
  });

  it("rejects additions to the audited legacy inventory", () => {
    const inventory = JSON.parse(auditedLegacyInventory);
    inventory.initiatives.push("example");
    put("docs/engineering/documentation/legacy-initiatives.json", JSON.stringify(inventory));
    put(`${initiative}/notes.md`, "# Undeclared new initiative");
    expect(errors()).toContain("Audited legacy inventory changed");
    expect(errors()).toContain("example/README.md: Required document does not exist");
  });

  it.each([
    "docs/engineering/new-guide.md",
    "docs/work/tracking/new-report.md",
    "docs/work/auth/historical-note.md",
  ])("validates submitted Markdown outside adopted initiatives: %s", (file) => {
    put(file, "# Submitted document\n\n[Missing target](missing.md)\n");
    expect(errors()).toBe("");
    expect(checkDocumentation(root, [file]).errors.join("\n")).toContain("Broken local link: missing.md");
  });

  it("preserves unrelated historical sources inside an adopted initiative", () => {
    writeFull();
    put(`${initiative}/historical-plan.md`, "# Historical claim\nDone on an older revision. [Obsolete pointer](missing-2019.md)");
    append(`${initiative}/README.md`, "\n[Historical source](historical-plan.md)\n");
    expect(errors()).toBe("");
  });

  it("rejects malformed inventories and non-initiative generation targets", () => {
    put("docs/engineering/documentation/legacy-initiatives.json", "not JSON");
    expect(errors()).toContain("Invalid legacy inventory");
    expect(() => generateBreakdown(root, "docs/features/example")).toThrow("direct initiative directory");
  });
});

describe("metadata and traceability", () => {
  beforeEach(writeFull);

  it.each([
    ["duplicate YAML keys", "---\nid: WI-01\nid: WI-02\n---\n", "Invalid YAML"],
    ["malformed YAML", "---\nid: [WI-01\n---\n", "Invalid YAML"],
    ["unclosed frontmatter", "---\nid: WI-01\n", "Unclosed YAML"],
  ])("rejects %s", (_name, body, expected) => {
    put(itemPath, body);
    expect(errors()).toContain(expected);
  });

  it("rejects missing sections and mismatched initiative identities", () => {
    writeEntry({ initiative: "different" });
    put(`${initiative}/design.md`, "# Design\n");
    expect(errors()).toContain("initiative must equal");
    expect(errors()).toContain("Missing section: ## Contracts and integration");
  });

  it("rejects orphan and duplicate requirements", () => {
    append(`${initiative}/kickoff.md`, "\n### REQ-002: Unassigned\n\n### REQ-001: Duplicate\n");
    expect(errors()).toContain("Orphan requirement REQ-002");
    expect(errors()).toContain("Duplicate requirement heading ID");
  });

  it("rejects unknown requirement and dependency IDs", () => {
    writeItem({ requirements: ["REQ-999"], depends_on: ["WI-99"] });
    expect(errors()).toContain("Unknown requirement: REQ-999");
    expect(errors()).toContain("Unknown dependency: WI-99");
  });

  it("rejects duplicate work items and scenario IDs", () => {
    writeItem({}, `${initiative}/work-items/wi-duplicate.md`);
    expect(errors()).toContain("Duplicate work-item ID: WI-01");
    expect(errors()).toContain("Duplicate scenario ID: WI-01-T01");
  });

  it("requires each nondeferred item requirement to have a scenario", () => {
    writeItem({ tests: [] });
    expect(errors()).toContain("REQ-001 has no test scenario");
    writeItem({ status: "deferred", tests: [], reason: "Scope moved to a later delivery." });
    generateBreakdown(root, initiative);
    expect(errors()).toBe("");
  });

  it.each(["blocked", "deferred"] as const)("requires an explanation for %s status", (status) => {
    writeItem({ status });
    expect(errors()).toContain(`${status} requires a nonempty reason`);
  });

  it("rejects mismatched scenario headings, prefixes, and item requirement references", () => {
    writeItem({ tests: [{ id: "WI-02-T01", kind: "manual", requirements: ["REQ-999"] }] });
    append(itemPath, "\n### WI-01-T99: Unregistered scenario\n");
    expect(errors()).toContain("must use its work item prefix");
    expect(errors()).toContain("requirement not owned by this item");
    expect(errors()).toContain("missing from tests metadata");
  });

  it("rejects dependencies that cycle", () => {
    writeItem({ depends_on: ["WI-02"] });
    writeItem({ id: "WI-02", depends_on: ["WI-01"], tests: [{ id: "WI-02-T01", kind: "manual", requirements: ["REQ-001"] }] }, `${initiative}/work-items/wi-02.md`);
    expect(errors()).toContain("Dependency cycle: WI-01 → WI-02 → WI-01");
  });
});

describe("bounded reading routes and local links", () => {
  beforeEach(writeFull);

  it("rejects broken inline destinations and anchors", () => {
    append(itemPath, "\n[Missing document](missing.md)\n[Missing section](../kickoff.md#nonexistent)\n");
    expect(errors()).toContain("Broken local link: missing.md");
    expect(errors()).toContain("Missing anchor in local link: ../kickoff.md#nonexistent");
  });

  it("validates code-formatted and empty inline link labels", () => {
    append(itemPath, "\n[`schema.md`](missing-schema.md)\n[](missing-empty-label.md)\n");
    expect(errors()).toContain("Broken local link: missing-schema.md");
    expect(errors()).toContain("Broken local link: missing-empty-label.md");
  });

  it("checks reference links, image links, and undefined references", () => {
    append(itemPath, "\n[Requirements][req]\n![Evidence](missing.png)\n[Unknown][undefined]\n\n[req]: ../kickoff.md#absent \"Title\"\n");
    expect(errors()).toContain("Missing anchor in local link: ../kickoff.md#absent");
    expect(errors()).toContain("Broken local link: missing.png");
    expect(errors()).toContain("Undefined Markdown link reference: [undefined]");
  });

  it("ignores fenced examples, inline code, escaped links, and external URLs", () => {
    append(itemPath, "\n```md\n[example](missing.md)\n```\n~~~md\n[other](also-missing.md)\n~~~\n`[code](missing.md)`\n\\[escaped](missing.md)\n[External](https://example.invalid/unavailable)\n[Mail](mailto:owner@example.invalid)\n");
    expect(errors()).toBe("");
  });

  it("supports encoded spaces, balanced parentheses, angle destinations, and duplicate heading anchors", () => {
    put(`${initiative}/detail (draft).md`, "# Detail\n\n## Repeated\n\n## Repeated\n\n<a id=\"explicit\"></a>\n");
    append(itemPath, "\n[Encoded](../detail%20(draft).md#repeated-1)\n[Angle](<../detail (draft).md#explicit>)\n");
    expect(errors()).toBe("");
  });

  it("rejects links escaping the repository including symlinks", () => {
    append(itemPath, "\n[Outside](../../../../../outside.md)\n");
    expect(errors()).toContain("Link escapes the repository");
    symlinkSync(tmpdir(), path.join(root, "outside-link"));
    append(itemPath, "\n[Symlink](../../../../outside-link/future.md)\n");
    expect(errors()).toContain("Link escapes the repository: ../../../../outside-link/future.md");
  });

  it("permits same-document section orientation and normal navigation backlinks", () => {
    writeItem({ required_reading: ["#what", "../kickoff.md#requirements"] });
    append(itemPath, "\n[Initiative navigation](../README.md)\n");
    expect(errors()).toBe("");
  });

  it("rejects required-reading cycles while ignoring ordinary navigation edges", () => {
    writeEntry({ required_reading: ["work-items/wi-01-example.md#what"] });
    writeItem({ required_reading: ["../README.md"] });
    expect(errors()).toContain("Required-reading cycle");
    writeItem({ required_reading: ["wi-01-example.md"] });
    expect(errors()).toContain("Required-reading cycle");
  });

  it("checks links and declared dependencies in a reading target, without recursively following ordinary links", () => {
    put("docs/engineering/shared.md", frontmatter({ required_reading: ["other.md#missing"] }, "# Shared\n[Ordinary pointer](historical.md)\n"));
    put("docs/engineering/other.md", "# Other\n");
    put("docs/engineering/historical.md", "# History\n[Preserved bad link](missing.md)\n");
    writeItem({ required_reading: ["../../../engineering/shared.md"] });
    expect(errors()).toContain("Missing anchor in local link: other.md#missing");
    expect(errors()).not.toContain("Broken local link: missing.md");
  });

  it("validates the declared reading closure of feature references and feature indexes", () => {
    put("docs/features/example/README.md", frontmatter({ required_reading: ["../../engineering/shared.md"] }, "# Feature\n"));
    put("docs/engineering/shared.md", frontmatter({ required_reading: ["../features/example/README.md"] }, "# Shared\n"));
    expect(errors()).toContain("Required-reading cycle");
    put("docs/engineering/shared.md", frontmatter({ required_reading: ["missing.md"] }, "# Shared\n"));
    expect(errors()).toContain("Broken local link: missing.md");
    put("docs/features/example/README.md", frontmatter({ required_reading: ["../../work/example/README.md"] }, "# Feature\n"));
    expect(errors()).toContain("Required-reading cycle");
  });

  it("validates fixed entry documents and feature indexes, including registry aliases", () => {
    put("AGENTS.md", "# Entry\n[Documentation Guide](docs/README.md#task-router)\n");
    put("docs/README.md", "# Guide\n");
    put("docs/features/README.md", "# Features\n\n## Feature registry\n\n| Feature ID | Aliases | Named entry and current location | Scope |\n| --- | --- | --- | --- |\n| `one` | Example | [One](example/README.md) | First |\n| `two` | example | [Two](example/README.md) | Second |\n");
    put("docs/features/example/INDEX.md", "# Nested entry\n[Bad route](missing.md)\n");
    expect(errors()).toContain("Missing anchor in local link: docs/README.md#task-router");
    expect(errors()).toContain("Duplicate feature ID or alias 'example'");
    expect(errors()).toContain("Broken local link: missing.md");
  });
});

describe("completion evidence", () => {
  beforeEach(writeFull);

  it.each(["planned", "in-progress", "done-awaiting-confirmation"] as const)("requires a declared test path to exist when %s", (status) => {
    writeItem({ status, tests: [{ id: "WI-01-T01", kind: "unit", requirements: ["REQ-001"], path: "../../../../src/future.test.ts" }], evidence: status === "done-awaiting-confirmation" ? [evidence()] : [] });
    expect(errors()).toContain("Broken local link: ../../../../src/future.test.ts");
    put("src/future.test.ts", "// Existing test file in the fixture.\n");
    generateBreakdown(root, initiative);
    expect(errors()).toBe("");
  });

  it("requires a declared automated test path even with passing evidence", () => {
    writeItem({ status: "done-awaiting-confirmation", tests: [{ id: "WI-01-T01", kind: "unit", requirements: ["REQ-001"] }], evidence: [evidence()] });
    expect(errors()).toContain("requires an existing test path before completion");
  });

  it.each(["https://example.invalid/test.ts", "../../../../src"])("requires a local test file instead of %s", (testPath) => {
    mkdirSync(path.join(root, "src"), { recursive: true });
    writeItem({ status: "done-awaiting-confirmation", tests: [{ id: "WI-01-T01", kind: "unit", requirements: ["REQ-001"], path: testPath }], evidence: [evidence()] });
    expect(errors()).toMatch(/repository-relative document link|test path must be a file/);
  });

  it("requires current passing evidence and cannot hide a failure behind an old pass", () => {
    put("src/feature.test.ts", "// fixture only\n");
    writeItem({ status: "done-awaiting-confirmation" });
    expect(errors()).toContain("requires passing latest evidence");
    writeItem({ status: "done-awaiting-confirmation", evidence: [evidence(), evidence({ result: "fail" })] });
    expect(errors()).toContain("requires passing latest evidence");
  });

  it("rejects an older passing result appended after a newer failing result", () => {
    put("src/feature.test.ts", "// fixture only\n");
    writeItem({ status: "done-awaiting-confirmation", evidence: [evidence({ date: "2026-09-28", result: "fail" }), evidence({ date: "2026-09-27", result: "pass" })] });
    expect(errors()).toContain("must be appended in chronological order");
  });

  it("allows explicit pending manual verification only while awaiting confirmation", () => {
    const tests = [{ id: "WI-01-T01", kind: "manual" as const, requirements: ["REQ-001"] }];
    writeItem({ status: "done-awaiting-confirmation", tests, evidence: [evidence({ result: "not-run", limitations: "Physical device unavailable." })] });
    generateBreakdown(root, initiative);
    expect(errors()).toBe("");
    writeItem({ status: "confirmed-done", tests, evidence: [evidence({ result: "not-run" })], confirmation: { date: "2026-09-28", source: "User accepted result." } });
    expect(errors()).toContain("requires passing latest evidence");
  });

  it("requires dated confirmation in addition to passing scenarios", () => {
    put("src/feature.test.ts", "// fixture only\n");
    writeItem({ status: "confirmed-done", evidence: [evidence()] });
    expect(errors()).toContain("requires confirmation.date and confirmation.source");
    writeItem({ status: "confirmed-done", evidence: [evidence()], confirmation: { date: "2026-09-28", source: "Acceptance recorded in review abc1234." } });
    generateBreakdown(root, initiative);
    expect(errors()).toBe("");
  });

  it("rejects incomplete, invalid, or unknown-scenario evidence", () => {
    writeItem({ evidence: [evidence({ date: "2026-02-30", revision: "", limitations: "" })] });
    expect(errors()).toContain("Expected a valid calendar date");
    expect(errors()).toContain("evidence.0.revision");
    expect(errors()).toContain("evidence.0.limitations");
    writeItem({ evidence: [evidence({ scenarios: ["WI-01-T99"] })] });
    expect(errors()).toContain("Evidence references unknown scenario");
  });
});

const breakdownPath = `${initiative}/work-breakdown.md`;
function group(patch: Partial<DeliveryGroup> = {}): DeliveryGroup {
  return { id: "PG-01", title: "Deliver the documented outcome", repository: "example/app", depends_on: [], rationale: "One small change reviewed in one sitting.", ...patch };
}
function groupedItem(id: string, deliveryGroup: string | undefined, dependsOn: string[] = []) {
  const patch: Partial<WorkItemMetadata> = { id, depends_on: dependsOn, tests: [{ id: `${id}-T01`, kind: "manual", requirements: ["REQ-001"] }] };
  if (deliveryGroup) patch.delivery_group = deliveryGroup;
  writeItem(patch, `${initiative}/work-items/${id.toLowerCase()}-example.md`);
}
/** A version 2 initiative: WI-01 in PG-01, then any further groups and items the test adds. */
function writeGrouped(groups: DeliveryGroup[] = [group()]) {
  rmSync(path.join(root, initiative), { recursive: true, force: true });
  writeFull();
  writeEntry({ contract_version: 2, delivery_groups: groups });
  groupedItem("WI-01", "PG-01");
}
function regenerate() { generateBreakdown(root, initiative); }

describe("delivery groups in contract version 2", () => {
  it("generates group membership, merge steps, and rationale deterministically", () => {
    writeGrouped([
      group({ id: "PG-03", title: "Integrate | <both>", depends_on: ["PG-02", "PG-01"], rationale: "Needs both\nearlier changes." }),
      group({ id: "PG-02", title: "Second change", repository: "example/tools", depends_on: ["PG-01"] }),
      group({ id: "PG-10", title: "Independent change", depends_on: ["PG-01"] }),
      group(),
    ]);
    groupedItem("WI-02", "PG-02", ["WI-01"]);
    groupedItem("WI-03", "PG-10", ["WI-01"]);
    groupedItem("WI-04", "PG-03", ["WI-02", "WI-01"]);
    groupedItem("WI-05", "PG-03", ["WI-04"]);
    regenerate();
    const output = read(breakdownPath);
    expect(errors()).toBe("");
    expect(output).toContain("## Delivery groups");
    expect(output).toContain("| 1 | PG-01: Deliver the documented outcome | example/app | [WI-01](work-items/wi-01-example.md) | — | 1 planned |");
    expect(output).toContain("| 2 | PG-02: Second change | example/tools | [WI-02](work-items/wi-02-example.md) | PG-01 | 1 planned |");
    expect(output).toContain("| 2 | PG-10: Independent change |");
    expect(output).toContain("| 3 | PG-03: Integrate \\| &lt;both&gt; | example/app | [WI-04](work-items/wi-04-example.md), [WI-05](work-items/wi-05-example.md) | PG-01, PG-02 | 2 planned |");
    expect(output).toContain("- **PG-03:** Needs both earlier changes.");
    expect(output).toContain("| [WI-04](work-items/wi-04-example.md) | Deliver the documented outcome | PG-03 | REQ-001 | WI-02, WI-01 | agent | planned |");
    // Merge order, not declaration order: both step-2 groups precede the group that needs them.
    expect(output.indexOf("| 2 | PG-10")).toBeLessThan(output.indexOf("| 3 | PG-03"));
    expect(output.indexOf("| 2 | PG-02")).toBeLessThan(output.indexOf("| 2 | PG-10"));
    regenerate();
    expect(read(breakdownPath)).toBe(output);
  });

  it("detects a breakdown made stale by a group or assignment change", () => {
    writeGrouped([group(), group({ id: "PG-02", depends_on: ["PG-01"] })]);
    groupedItem("WI-02", "PG-02", ["WI-01"]);
    regenerate();
    expect(errors()).toBe("");
    writeEntry({ contract_version: 2, delivery_groups: [group({ rationale: "Regrouped after review." }), group({ id: "PG-02", depends_on: ["PG-01"] })] });
    expect(errors()).toContain("stale generated breakdown");
    regenerate();
    groupedItem("WI-02", "PG-01", ["WI-01"]);
    expect(errors()).toContain("stale generated breakdown");
  });

  it("rejects missing and unknown group assignments", () => {
    writeGrouped();
    groupedItem("WI-02", undefined);
    expect(errors()).toContain("wi-02-example.md: Metadata delivery_group: Required for a planned, in-progress, or blocked work item");
    groupedItem("WI-02", "PG-09");
    expect(errors()).toContain("wi-02-example.md: Unknown delivery group: PG-09");
  });

  it("lets an existing initiative adopt groups without assigning delivered or deferred work", () => {
    writeFull();
    put("src/feature.test.ts", "// fixture only\n");
    // WI-01 was confirmed before adoption, WI-02 was deferred; only the remaining work is grouped.
    writeItem({ status: "confirmed-done", evidence: [evidence()], confirmation: { date: "2026-09-28", source: "Accepted in review abc1234." } });
    writeItem({ id: "WI-02", status: "deferred", reason: "Not part of the current delivery.", tests: [] }, `${initiative}/work-items/wi-02-example.md`);
    groupedItem("WI-03", "PG-01", ["WI-01"]);
    writeEntry({ contract_version: 2, delivery_groups: [group({ rationale: "The remaining routine work." })] });
    regenerate();
    expect(errors()).toBe("");
    const output = read(breakdownPath);
    expect(output).toContain("| 1 | PG-01: Deliver the documented outcome | example/app | [WI-03](work-items/wi-03-example.md) | — | 1 planned |");
    expect(output).toContain("| [WI-01](work-items/wi-01-example.md) | Deliver the documented outcome | — | REQ-001 | — | agent | confirmed-done |");
    for (const status of ["in-progress", "blocked"] as const) {
      writeItem({ id: "WI-02", status, reason: "Waiting on a decision.", tests: [{ id: "WI-02-T01", kind: "manual", requirements: ["REQ-001"] }] }, `${initiative}/work-items/wi-02-example.md`);
      expect(errors()).toContain("wi-02-example.md: Metadata delivery_group: Required for a planned, in-progress, or blocked work item");
    }
  });

  it("rejects empty and duplicate groups", () => {
    writeGrouped([group(), group({ id: "PG-02" })]);
    expect(errors()).toContain("Delivery group PG-02 has no work items");
    writeGrouped([group(), group({ title: "Same ID again" })]);
    expect(errors()).toContain("Duplicate delivery group: PG-01");
    writeEntry({ contract_version: 2, delivery_groups: [] });
    expect(errors()).toContain("Declare at least one delivery group");
  });

  it("rejects group dependency cycles and unknown group dependencies", () => {
    writeGrouped([group({ depends_on: ["PG-02"] }), group({ id: "PG-02", depends_on: ["PG-01"] })]);
    groupedItem("WI-02", "PG-02");
    expect(errors()).toContain("Delivery-group dependency cycle: PG-01 → PG-02 → PG-01");
    expect(() => regenerate()).toThrow("Delivery-group dependency cycle");
    writeGrouped([group({ depends_on: ["PG-01"] })]);
    expect(errors()).toContain("Delivery-group dependency cycle: PG-01 → PG-01");
    writeGrouped([group({ depends_on: ["PG-07"] })]);
    expect(errors()).toContain("Unknown delivery-group dependency: PG-01 depends on PG-07");
  });

  it("requires group order to honor work-item dependencies across groups", () => {
    const groups = [group(), group({ id: "PG-02" }), group({ id: "PG-03", depends_on: ["PG-02"] })];
    writeGrouped(groups);
    groupedItem("WI-02", "PG-02", ["WI-01"]);
    groupedItem("WI-03", "PG-03", ["WI-01"]);
    expect(errors()).toContain("WI-02 (PG-02) depends on WI-01 (PG-01), but PG-02 does not depend on PG-01 directly or through other groups");
    expect(errors()).toContain("WI-03 (PG-03) depends on WI-01 (PG-01)");
    // One declared edge fixes both: PG-03 reaches PG-01 through PG-02.
    groups[1] = group({ id: "PG-02", depends_on: ["PG-01"] });
    writeEntry({ contract_version: 2, delivery_groups: groups });
    regenerate();
    expect(errors()).toBe("");
  });

  it("reports a grouping that no merge order can satisfy", () => {
    writeGrouped([group(), group({ id: "PG-02", depends_on: ["PG-01"] })]);
    groupedItem("WI-02", "PG-02", ["WI-01"]);
    groupedItem("WI-03", "PG-01", ["WI-02"]);
    expect(errors()).toContain("WI-03 (PG-01) depends on WI-02 (PG-02), but PG-01 does not depend on PG-02");
  });

  it("allows dependencies inside one group and group order beyond item dependencies", () => {
    writeGrouped([group(), group({ id: "PG-02", depends_on: ["PG-01"] })]);
    groupedItem("WI-02", "PG-01", ["WI-01"]);
    groupedItem("WI-03", "PG-02");
    regenerate();
    expect(errors()).toBe("");
  });

  it.each([
    ["a pull request number as the ID", { id: "PR-12" }, "delivery_groups.0.id: Expected PG-01 style"],
    ["a repository without an owner", { repository: "portfolio-paths" }, "delivery_groups.0.repository: Expected an owner/name repository"],
    ["an empty rationale", { rationale: " " }, "delivery_groups.0.rationale"],
    ["an empty title", { title: "" }, "delivery_groups.0.title"],
    ["a repeated dependency", { depends_on: ["PG-02", "PG-02"] }, "Delivery-group dependency IDs must be unique"],
  ])("rejects a group with %s", (_name, patch, expected) => {
    writeGrouped([group(patch as Partial<DeliveryGroup>)]);
    expect(errors()).toContain(expected);
  });

  it("rejects unknown group fields such as a second status", () => {
    writeGrouped([{ ...group(), status: "planned" } as DeliveryGroup]);
    expect(errors()).toContain("delivery_groups.0: Unrecognized key(s) in object: 'status'");
  });

  it("keeps version 1 records valid and ungrouped without migration", () => {
    writeFull();
    expect(errors()).toBe("");
    expect(read(breakdownPath)).not.toContain("Delivery group");
    expect(read(breakdownPath)).toContain("| Work item | Outcome | Requirements | Dependencies | Owner | Status |");
    writeItem({ delivery_group: "PG-01" });
    expect(errors()).toContain("Unrecognized key(s) in object: 'delivery_group'");
    writeItem();
    writeEntry({ delivery_groups: [group()] });
    expect(errors()).toContain("Unrecognized key(s) in object: 'delivery_groups'");
  });

  it("keeps lightweight records on version 1", () => {
    const item = itemMetadata({ required_reading: ["#requirements"], tests: [{ id: "WI-01-T01", kind: "manual", requirements: ["REQ-001"] }] });
    const body = `# Small Fix\n\n${sections(entrySections)}\n## Requirements\n\n### REQ-001: Small scoped outcome\n\n${itemBody(item)}`;
    put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...item, profile: "light" }, body));
    expect(errors()).toBe("");
    put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...item, profile: "light", contract_version: 2 }, body));
    expect(errors()).toContain("lightweight records stay on contract_version 1");
  });
});

const featuresPath = `${initiative}/features.json`;
const confirmed = { date: "2026-09-28", source: "Accepted in review abc1234." };
type Scenario = WorkItemMetadata["tests"][number];
/** An automated version 3 test that names its Vitest selector. */
function automatedTest(id: string, patch: Partial<Scenario> = {}): Scenario {
  return { id, requirements: ["REQ-001"], kind: "unit", path: "../../../../src/feature.test.ts", selector: { runner: "vitest", name: id }, ...patch };
}
function tieredItem(id: string, patch: Partial<WorkItemMetadata> = {}) {
  writeItem({ id, tier: "mvp", delivery_group: "PG-01", tests: [automatedTest(`${id}-T01`)], ...patch }, `${initiative}/work-items/${id.toLowerCase()}-example.md`);
}
/** A version 3 initiative: WI-01 (mvp) in PG-01, then any further groups and items the test adds. */
function writeTiered(groups: DeliveryGroup[] = [group()]) {
  rmSync(path.join(root, initiative), { recursive: true, force: true });
  writeFull();
  writeEntry({ contract_version: 3, delivery_groups: groups });
  tieredItem("WI-01");
}
function lightRecord(patch: Record<string, unknown> = {}, tests: Scenario[] = [automatedTest("WI-01-T01", { path: "../../../src/feature.test.ts" })]) {
  put("src/feature.test.ts", "// Existing test file in the fixture.\n");
  const item = itemMetadata({ required_reading: ["#requirements"], tests });
  put(`${initiative}/README.md`, frontmatter({ ...entryMetadata(), ...item, profile: "light", contract_version: 3, ...patch }, `# Small Fix\n\n${sections(entrySections)}\n## Requirements\n\n### REQ-001: Small scoped outcome\n\n${itemBody(item)}`));
}
const featuresFile = () => JSON.parse(read(featuresPath)) as FeaturesFile;

describe("contract version 3: tiers and test selectors", () => {
  it("WI-01-T01: tier is required until an item is confirmed done", () => {
    writeTiered();
    tieredItem("WI-02", { tier: undefined });
    tieredItem("WI-03", { tier: "urgent" as Tier });
    tieredItem("WI-04", { tier: undefined, status: "confirmed-done", evidence: [evidence({ scenarios: ["WI-04-T01"] })], confirmation: confirmed });
    const reported = errors();
    expect(reported).toContain("wi-02-example.md: Metadata tier: Required unless the item is delivered, meaning done-awaiting-confirmation or confirmed-done (mvp, fast-follow, future)");
    expect(reported).toContain("wi-03-example.md: Metadata tier: Invalid enum value. Expected 'mvp' | 'fast-follow' | 'future', received 'urgent'");
    expect(reported).not.toContain("wi-04-example.md");
    // The same records on version 2, without tiers or selectors, pass.
    writeEntry({ contract_version: 2, delivery_groups: [group()] });
    for (const id of ["WI-01", "WI-02", "WI-03"]) tieredItem(id, { tier: undefined, tests: [automatedTest(`${id}-T01`, { selector: undefined })] });
    tieredItem("WI-04", { tier: undefined, status: "confirmed-done", tests: [automatedTest("WI-04-T01", { selector: undefined })], evidence: [evidence({ scenarios: ["WI-04-T01"] })], confirmation: confirmed });
    regenerate();
    expect(errors()).toBe("");
  });

  it("WI-01-T02: group tiers are consistent and follow tier order", () => {
    writeTiered([
      group(), group({ id: "PG-02", depends_on: ["PG-03"] }), group({ id: "PG-03" }),
      group({ id: "PG-04", depends_on: ["PG-05"] }), group({ id: "PG-05" }),
    ]);
    tieredItem("WI-02", { tier: "fast-follow" });
    tieredItem("WI-03", { delivery_group: "PG-02" });
    tieredItem("WI-04", { delivery_group: "PG-03", tier: "fast-follow" });
    tieredItem("WI-05", { delivery_group: "PG-04", tier: "fast-follow" });
    tieredItem("WI-06", { delivery_group: "PG-05" });
    const reported = errors();
    expect(reported).toContain("example/README.md: Delivery group PG-01 has members of several tiers (mvp, fast-follow); a group's members share one tier");
    expect(reported).toContain("example/README.md: Delivery group PG-02 (mvp) depends on PG-03 (fast-follow), a later tier; a group depends only on groups of the same or an earlier tier");
    expect(reported).not.toContain("Delivery group PG-04");
  });

  it("WI-01-T02: a group without a tier does not hide a later-tier dependency", () => {
    writeTiered([group({ depends_on: ["PG-02"] }), group({ id: "PG-02", depends_on: ["PG-03"] }), group({ id: "PG-03" })]);
    tieredItem("WI-02", { tier: undefined, status: "confirmed-done", delivery_group: "PG-02", evidence: [evidence({ scenarios: ["WI-02-T01"] })], confirmation: confirmed });
    tieredItem("WI-03", { tier: "fast-follow", delivery_group: "PG-03" });
    expect(errors()).toContain("example/README.md: Delivery group PG-01 (mvp) depends on PG-03 (fast-follow) through PG-02, a later tier; a group depends only on groups of the same or an earlier tier");
    tieredItem("WI-03", { delivery_group: "PG-03" });
    regenerate();
    expect(errors()).toBe("");
  });

  it("WI-01-T02: an ungrouped dependency cannot make MVP wait for future work", () => {
    writeTiered();
    tieredItem("WI-01", { depends_on: ["WI-02"] });
    tieredItem("WI-02", { tier: "future", status: "deferred", reason: "Later work.", delivery_group: undefined });
    expect(errors()).toContain("WI-01 (mvp) depends on WI-02 (future)");
    tieredItem("WI-02", { tier: undefined, status: "confirmed-done", delivery_group: undefined, depends_on: ["WI-03"], evidence: [evidence({ scenarios: ["WI-02-T01"] })], confirmation: confirmed });
    tieredItem("WI-03", { tier: "future", status: "deferred", reason: "Later work.", delivery_group: undefined });
    expect(errors()).toContain("WI-01 (mvp) depends on WI-03 (future)");
    tieredItem("WI-03", { tier: "mvp", status: "deferred", reason: "Later work.", delivery_group: undefined });
    regenerate();
    expect(errors()).toBe("");
  });

  it("WI-01-T03: a future item is deferred and ungrouped", () => {
    writeTiered();
    tieredItem("WI-02", { tier: "future", delivery_group: undefined });
    tieredItem("WI-03", { tier: "future", status: "deferred", reason: "After the first release.", tests: [] });
    tieredItem("WI-04", { tier: "future", status: "deferred", reason: "After the first release.", delivery_group: undefined, tests: [] });
    const reported = errors();
    expect(reported).toContain("wi-02-example.md: A future-tier item must have status: deferred");
    expect(reported).toContain("wi-03-example.md: A future-tier item takes no delivery_group: it is not proposed for a pull request");
    expect(reported).not.toContain("wi-04-example.md");
  });

  it("WI-01-T04: automated tests declare exactly one selector or command", () => {
    writeTiered();
    put("supabase/tests/test_example.sql", "-- SQL harness fixture\n");
    tieredItem("WI-02", { tests: [
      automatedTest("WI-02-T01", { selector: undefined }),
      automatedTest("WI-02-T02", { kind: "e2e", command: "npx playwright test e2e/tests/example.spec.ts" }),
      { id: "WI-02-T03", requirements: ["REQ-001"], kind: "manual", selector: { runner: "vitest", name: "WI-02-T03" } },
      automatedTest("WI-02-T04", { kind: "integration", path: "../../../../supabase/tests/test_example.sql", selector: undefined, command: "node scripts/psql-with-db-url.mjs -v ON_ERROR_STOP=1 -f supabase/tests/test_example.sql" }),
      automatedTest("WI-02-T05"),
    ] });
    tieredItem("WI-03", { status: "confirmed-done", tests: [automatedTest("WI-03-T01", { selector: undefined })], evidence: [evidence({ scenarios: ["WI-03-T01"] })], confirmation: confirmed });
    const reported = errors();
    expect(reported).toContain("wi-02-example.md: WI-02-T01 requires a selector or a command: an automated test in contract_version 3 names how a runner finds it");
    expect(reported).toContain("wi-02-example.md: WI-02-T02 declares both a selector and a command; keep exactly one");
    expect(reported).toContain("wi-02-example.md: WI-02-T03 is a manual test and takes no selector or command");
    for (const id of ["WI-02-T04", "WI-02-T05", "WI-03-T01"]) expect(reported).not.toContain(id);
  });

  it.each([
    ["an unknown runner", { selector: { runner: "jest", name: "x" } }, "tests.0.selector.runner: Invalid enum value. Expected 'vitest' | 'playwright' | 'python-unittest', received 'jest'"],
    ["an empty selector name", { selector: { runner: "vitest", name: "" } }, "tests.0.selector.name: String must contain at least 1 character(s)"],
    ["a selector without a name", { selector: { runner: "vitest" } }, "tests.0.selector.name: Required"],
    ["an empty command", { selector: undefined, command: "" }, "tests.0.command: String must contain at least 1 character(s)"],
  ])("WI-01-T05: rejects a test with %s", (_name, patch, expected) => {
    writeTiered();
    tieredItem("WI-01", { tests: [automatedTest("WI-01-T01", patch as Partial<Scenario>)] });
    expect(errors()).toContain(`wi-01-example.md: Metadata ${expected}`);
  });

  it("WI-01-T05: accepts Playwright and Python unittest selectors", () => {
    writeTiered();
    tieredItem("WI-01", { tests: [
      automatedTest("WI-01-T01", { kind: "e2e", selector: { runner: "playwright", name: "E2E-05" } }),
      automatedTest("WI-01-T02", { selector: { runner: "python-unittest", name: "test_x" } }),
    ] });
    regenerate();
    expect(errors()).toBe("");
  });

  it("WI-01-T06: versions 1 and 2 stay valid, and new full initiatives declare version 3", () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Docs Contract Test", "-c", "user.email=docs-contract@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    const copyAs = (name: string) => {
      const target = `docs/work/${name}`;
      cpSync(path.join(root, initiative), path.join(root, target), { recursive: true });
      put(`${target}/README.md`, read(`${target}/README.md`).replace("initiative: example", `initiative: ${name}`));
      generateBreakdown(root, target);
    };
    writeFull();
    copyAs("version-one");
    writeGrouped();
    copyAs("version-two");
    rmSync(path.join(root, initiative), { recursive: true, force: true });
    git("init", "--quiet", "--initial-branch=main");
    git("add", "--all");
    git("commit", "--quiet", "--message", "base");
    git("checkout", "--quiet", "-b", "change");
    writeGrouped();
    copyAs("new-two");
    writeTiered();
    copyAs("new-three");
    rmSync(path.join(root, initiative), { recursive: true, force: true });
    git("add", "--all");
    git("commit", "--quiet", "--message", "add two initiatives");
    const { changed, added } = changedMarkdownFromGit(root, "main");
    expect(added).toEqual(expect.arrayContaining(["docs/work/new-two/README.md", "docs/work/new-three/README.md"]));
    expect(added.filter((file) => file.startsWith("docs/work/version-"))).toEqual([]);
    expect(checkDocumentation(root, changed, added).errors).toEqual([
      "docs/work/new-two/README.md: New full initiatives declare contract_version 3: this entry did not exist at the comparison base",
    ]);
  });

  it("WI-01-T07: a version 3 full initiative keeps delivery groups", () => {
    writeTiered();
    writeEntry({ contract_version: 3 });
    expect(errors()).toContain("example/README.md: Metadata delivery_groups: Required");
    // A version 1 initiative adopts delivery groups first: its planned items need a group.
    rmSync(path.join(root, initiative), { recursive: true, force: true });
    writeFull();
    writeEntry({ contract_version: 3, delivery_groups: [group()] });
    expect(errors()).toContain("wi-01-example.md: Metadata delivery_group: Required for a planned, in-progress, or blocked work item");
  });

  it("WI-01-T08: version 3 lightweight records take only the test rules", () => {
    lightRecord();
    expect(errors()).toBe("");
    lightRecord({ tier: "mvp" });
    expect(errors()).toContain("example/README.md: Metadata tier: Not allowed in a lightweight record: tier applies to full initiatives");
    lightRecord({ delivery_groups: [group()] });
    expect(errors()).toContain("example/README.md: Metadata delivery_groups: Not allowed in a lightweight record: delivery_groups applies to full initiatives");
    lightRecord({}, [automatedTest("WI-01-T01", { path: "../../../src/feature.test.ts", selector: undefined })]);
    expect(errors()).toContain("example/README.md: WI-01-T01 requires a selector or a command");
    lightRecord({ contract_version: 1 }, [automatedTest("WI-01-T01", { path: "../../../src/feature.test.ts", selector: undefined })]);
    expect(errors()).toBe("");
  });

  it("WI-01-T09: version 3 does not add the feature field", () => {
    writeTiered();
    tieredItem("WI-01", { feature: "onboarding" } as Partial<WorkItemMetadata>);
    expect(errors()).toContain("wi-01-example.md: Metadata frontmatter: Unrecognized key(s) in object: 'feature'");
  });

  it("loads the checked model of one initiative with its errors", () => {
    writeTiered();
    regenerate();
    const loaded = loadInitiative(root, initiative);
    expect(loaded.errors).toEqual([]);
    expect(loaded.model?.metadata.contract_version).toBe(3);
    expect(loaded.model?.items.map((item) => item.metadata.tier)).toEqual(["mvp"]);
    expect(loaded.model?.groups?.map((entry) => entry.id)).toEqual(["PG-01"]);
    tieredItem("WI-01", { status: "in-progress" });
    expect(loadInitiative(root, initiative).errors.join("\n")).toContain("Missing or stale generated breakdown");
    expect(() => loadInitiative(root, "docs/features/example")).toThrow("direct initiative directory");
  });
});

describe("contract version 3: the tier-ordered breakdown", () => {
  it("WI-02-T01: sections and rows follow tier, status, step and ID", () => {
    writeTiered([group(), group({ id: "PG-02", title: "Second change", depends_on: ["PG-01"] }), group({ id: "PG-03", title: "Later change", depends_on: ["PG-02"] })]);
    rmSync(path.join(root, itemPath));
    tieredItem("WI-3", { delivery_group: "PG-02" });
    tieredItem("WI-1");
    tieredItem("WI-10", { status: "in-progress", delivery_group: "PG-02" });
    tieredItem("WI-2", { status: "deferred", reason: "Not needed for the first release.", delivery_group: undefined, tests: [] });
    tieredItem("WI-4", { tier: "fast-follow", delivery_group: "PG-03" });
    tieredItem("WI-5", { tier: "future", status: "deferred", reason: "After the first release.", delivery_group: undefined, tests: [] });
    regenerate();
    expect(errors()).toBe("");
    const output = read(breakdownPath);
    expect(output).toContain("| Step | Tier | Delivery group | Repository | Work items | Depends on | Item statuses |\n| --- | --- | --- | --- | --- | --- | --- |\n");
    expect(output).toContain("| 1 | mvp | PG-01: Deliver the documented outcome | example/app | [WI-1](work-items/wi-1-example.md) | — | 1 planned |");
    expect(output).toContain("| 2 | mvp | PG-02: Second change | example/app | [WI-3](work-items/wi-3-example.md), [WI-10](work-items/wi-10-example.md) | PG-01 | 1 planned, 1 in-progress |");
    expect(output).toContain("| 3 | fast-follow | PG-03: Later change | example/app | [WI-4](work-items/wi-4-example.md) | PG-02 | 1 planned |");
    expect(output).not.toContain("## Work items");
    const order = ["## MVP", "## Fast-follow", "## Future"].map((title) => output.indexOf(`${title}\n`));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(output).not.toContain("## No tier");
    const mvp = output.slice(order[0], order[1]);
    expect(mvp).toContain("| Work item | Outcome | Status | Delivery group | Step | Requirements | Dependencies | Owner |");
    const rows = ["[WI-10]", "[WI-1]", "[WI-3]", "[WI-2]"].map((id) => mvp.indexOf(id));
    expect(rows.every((index) => index > 0)).toBe(true);
    expect([...rows].sort((a, b) => a - b)).toEqual(rows);
    expect(mvp).toContain("| [WI-10](work-items/wi-10-example.md) | Deliver the documented outcome | in-progress | PG-02 | 2 | REQ-001 | — | agent |");
    expect(mvp).toContain("| [WI-2](work-items/wi-2-example.md) | Deliver the documented outcome | deferred | — | — | REQ-001 | — | agent |");
    expect(output.slice(order[2])).toContain("| [WI-5](work-items/wi-5-example.md) | Deliver the documented outcome | deferred | — | — | REQ-001 | — | agent |");
    const features = read(featuresPath);
    regenerate();
    expect(read(breakdownPath)).toBe(output);
    expect(read(featuresPath)).toBe(features);
  });

  it("WI-02-T02: untiered delivered items come last, and earlier versions render as before", () => {
    writeTiered();
    tieredItem("WI-02", { tier: undefined, status: "confirmed-done", delivery_group: undefined, evidence: [evidence({ scenarios: ["WI-02-T01"] })], confirmation: confirmed });
    regenerate();
    expect(errors()).toBe("");
    const output = read(breakdownPath);
    expect(output).toContain("## MVP\n");
    expect(output).not.toContain("## Fast-follow");
    expect(output).not.toContain("## Future");
    expect(output.endsWith("## No tier (delivered)\n\n| Work item | Outcome | Status | Delivery group | Step | Requirements | Dependencies | Owner |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n| [WI-02](work-items/wi-02-example.md) | Deliver the documented outcome | confirmed-done | — | — | REQ-001 | — | agent |\n")).toBe(true);
    rmSync(path.join(root, initiative), { recursive: true, force: true });
    writeFull();
    expect(read(breakdownPath)).toBe("# Work Breakdown: example\n\n<!-- Generated by npm run docs:generate -- docs/work/example. Edit work-item metadata, then regenerate. -->\n\n[Initiative Entry](README.md) · [Feature Kickoff](kickoff.md) · [Feature Design and Contracts](design.md)\n\nThis complete inventory reflects work-item metadata. Completion, verification, and deployment remain distinct; read each item's Delivery and evidence.\n\n| Work item | Outcome | Requirements | Dependencies | Owner | Status |\n| --- | --- | --- | --- | --- | --- |\n| [WI-01](work-items/wi-01-example.md) | Deliver the documented outcome | REQ-001 | — | agent | planned |\n");
    writeGrouped();
    regenerate();
    const grouped = read(breakdownPath);
    expect(grouped).toContain("\n| Step | Delivery group | Repository | Work items | Depends on | Item statuses |\n| --- | --- | --- | --- | --- | --- |\n| 1 | PG-01: Deliver the documented outcome | example/app | [WI-01](work-items/wi-01-example.md) | — | 1 planned |\n");
    expect(grouped.endsWith("## Work items\n\n| Work item | Outcome | Delivery group | Requirements | Dependencies | Owner | Status |\n| --- | --- | --- | --- | --- | --- | --- |\n| [WI-01](work-items/wi-01-example.md) | Deliver the documented outcome | PG-01 | REQ-001 | — | agent | planned |\n")).toBe(true);
    expect(grouped).not.toContain("Tier");
  });

  it("WI-02-T03: a tier or status change makes the breakdown stale", () => {
    writeTiered([group(), group({ id: "PG-02", depends_on: ["PG-01"] })]);
    tieredItem("WI-02", { delivery_group: "PG-02" });
    regenerate();
    expect(errors()).toBe("");
    tieredItem("WI-02", { delivery_group: "PG-02", tier: "fast-follow" });
    expect(errors()).toContain("work-breakdown.md: Missing or stale generated breakdown. Run npm run docs:generate -- docs/work/example");
    regenerate();
    expect(errors()).toBe("");
    tieredItem("WI-01", { status: "in-progress" });
    expect(errors()).toContain("work-breakdown.md: Missing or stale generated breakdown");
    regenerate();
    expect(errors()).toBe("");
  });
});

describe("contract version 3: the generated features file", () => {
  /** Two groups (step 1 mvp, step 2 fast-follow) and three items with scenarios of every kind. */
  function writeFeatured() {
    writeTiered([group(), group({ id: "PG-02", title: "Second change", depends_on: ["PG-01"] })]);
    tieredItem("WI-01", {
      tests: [automatedTest("WI-01-T01"), { id: "WI-01-T02", requirements: ["REQ-001"], kind: "manual" }, { id: "WI-01-T03", requirements: ["REQ-001"], kind: "static" }],
      evidence: [
        evidence({ scenarios: ["WI-01-T01"], result: "fail", revision: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", date: "2026-12-01" }),
        evidence({ scenarios: ["WI-01-T01", "WI-01-T02"], revision: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", date: "2026-12-02" }),
      ],
    });
    tieredItem("WI-02", { tier: "fast-follow", delivery_group: "PG-02", depends_on: ["WI-01"], tests: [automatedTest("WI-02-T01", { kind: "integration", path: undefined, selector: undefined, command: "node scripts/psql-with-db-url.mjs -f supabase/tests/test_example.sql" })] });
    tieredItem("WI-03", { tests: [automatedTest("WI-03-T02", { kind: "e2e", selector: { runner: "playwright", name: "WI-03-T02" } }), automatedTest("WI-03-T01")] });
    regenerate();
  }

  it("WI-03-T01: the file holds every documented field in order", () => {
    writeFeatured();
    expect(errors()).toBe("");
    const file = featuresFile();
    expect(Object.keys(file)).toEqual(["schemaVersion", "initiative", "contractVersion", "groups", "items"]);
    expect(file.groups).toEqual([
      { id: "PG-01", title: "Deliver the documented outcome", repository: "example/app", step: 1, tier: "mvp", depends_on: [], members: ["WI-01", "WI-03"], pullRequest: null },
      { id: "PG-02", title: "Second change", repository: "example/app", step: 2, tier: "fast-follow", depends_on: ["PG-01"], members: ["WI-02"], pullRequest: null },
    ]);
    expect(Object.keys(file.groups[0])).toEqual(["id", "title", "repository", "step", "tier", "depends_on", "members", "pullRequest"]);
    expect(file.items.map((item) => item.id)).toEqual(["WI-01", "WI-02", "WI-03"]);
    expect(Object.keys(file.items[0])).toEqual(["id", "title", "file", "tier", "status", "delivery_group", "depends_on", "requirements", "scenarios", "passes", "complete"]);
    expect(file.items[0].scenarios).toEqual([
      { id: "WI-01-T01", kind: "unit", requirements: ["REQ-001"], path: "src/feature.test.ts", selector: { runner: "vitest", name: "WI-01-T01" }, command: null, latestEvidence: { result: "pass", revision: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", date: "2026-12-02" } },
      { id: "WI-01-T02", kind: "manual", requirements: ["REQ-001"], path: null, selector: null, command: null, latestEvidence: { result: "pass", revision: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", date: "2026-12-02" } },
      { id: "WI-01-T03", kind: "static", requirements: ["REQ-001"], path: null, selector: null, command: null, latestEvidence: null },
    ]);
    expect(Object.keys(file.items[0].scenarios[0])).toEqual(["id", "kind", "requirements", "path", "selector", "command", "latestEvidence"]);
    expect(file.items[1]).toEqual({
      id: "WI-02", title: "Deliver the documented outcome", file: "docs/work/example/work-items/wi-02-example.md", tier: "fast-follow", status: "planned", delivery_group: "PG-02", depends_on: ["WI-01"], requirements: ["REQ-001"],
      scenarios: [{ id: "WI-02-T01", kind: "integration", requirements: ["REQ-001"], path: null, selector: null, command: "node scripts/psql-with-db-url.mjs -f supabase/tests/test_example.sql", latestEvidence: null }],
      passes: false,
      complete: false,
    });
    expect(file.items[2].scenarios.map((scenario) => scenario.id)).toEqual(["WI-03-T01", "WI-03-T02"]);
  });

  it("WI-03-T02: output is byte-stable whatever order the item files are read in", () => {
    writeFeatured();
    const before = read(featuresPath);
    expect(before.startsWith('{\n  "schemaVersion": 1,\n  "initiative": "example",\n  "contractVersion": 3,\n  "groups": [\n    {\n      "id": "PG-01",')).toBe(true);
    expect(before.endsWith("}\n")).toBe(true);
    expect(before.endsWith("\n\n")).toBe(false);
    // Renamed so the first item is read last.
    const items = path.join(root, initiative, "work-items");
    cpSync(path.join(items, "wi-01-example.md"), path.join(items, "zz-wi-01.md"));
    rmSync(path.join(items, "wi-01-example.md"));
    // Only the moved item's own file path changes.
    const moved = before.replaceAll("work-items/wi-01-example.md", "work-items/zz-wi-01.md");
    regenerate();
    expect(read(featuresPath)).toBe(moved);
    regenerate();
    expect(read(featuresPath)).toBe(moved);
  });

  it("WI-03-T02: numerically equivalent IDs keep lexical order after file renames", () => {
    writeTiered([group(), group({ id: "PG-1" })]);
    tieredItem("WI-1", { delivery_group: "PG-1" });
    tieredItem("WI-01", { tests: [automatedTest("WI-01-T1"), automatedTest("WI-01-T01")] });
    regenerate();
    const before = read(featuresPath);
    expect(featuresFile().items.map((item) => item.id)).toEqual(["WI-01", "WI-1"]);
    expect(featuresFile().items[0].scenarios.map((scenario) => scenario.id)).toEqual(["WI-01-T01", "WI-01-T1"]);
    const items = path.join(root, initiative, "work-items");
    cpSync(path.join(items, "wi-01-example.md"), path.join(items, "zz-wi-01.md"));
    rmSync(path.join(items, "wi-01-example.md"));
    writeEntry({ contract_version: 3, delivery_groups: [group({ id: "PG-1" }), group()] });
    regenerate();
    expect(read(featuresPath)).toBe(before.replaceAll("work-items/wi-01-example.md", "work-items/zz-wi-01.md"));
    // Members of one group must be independent of file enumeration too.
    writeEntry({ contract_version: 3, delivery_groups: [group()] });
    tieredItem("WI-1");
    regenerate();
    expect(featuresFile().groups[0].members).toEqual(["WI-01", "WI-1"]);
  });

  it("WI-03-T03: passes is derived from automated evidence only", () => {
    writeTiered();
    const manual = (id: string): Scenario => ({ id, requirements: ["REQ-001"], kind: "manual" });
    tieredItem("WI-01", { evidence: [evidence()] });
    tieredItem("WI-02", { evidence: [evidence({ scenarios: ["WI-02-T01"] }), evidence({ scenarios: ["WI-02-T01"], result: "fail", date: "2026-09-29" })] });
    tieredItem("WI-03", { tests: [manual("WI-03-T01"), automatedTest("WI-03-T02")], evidence: [evidence({ scenarios: ["WI-03-T01"], result: "not-run" }), evidence({ scenarios: ["WI-03-T02"] })] });
    tieredItem("WI-04", { tests: [manual("WI-04-T01"), { id: "WI-04-T02", requirements: ["REQ-001"], kind: "static" }], evidence: [evidence({ scenarios: ["WI-04-T01", "WI-04-T02"] })] });
    tieredItem("WI-05");
    regenerate();
    expect(featuresFile().items.map((item) => [item.id, item.passes])).toEqual([["WI-01", true], ["WI-02", false], ["WI-03", true], ["WI-04", false], ["WI-05", false]]);
  });

  it("WI-03-T04: missing, stale and hand-edited files fail the check", () => {
    writeFeatured();
    const stale = "features.json: Missing or stale generated features file. Run npm run docs:generate -- docs/work/example";
    rmSync(path.join(root, featuresPath));
    expect(errors()).toContain(stale);
    regenerate();
    expect(errors()).toBe("");
    tieredItem("WI-03", { status: "in-progress", tests: [automatedTest("WI-03-T01"), automatedTest("WI-03-T02", { kind: "e2e", selector: { runner: "playwright", name: "WI-03-T02" } })] });
    expect(errors()).toContain(stale);
    regenerate();
    expect(errors()).toBe("");
    put(featuresPath, read(featuresPath).replace("{", "{ "));
    expect(errors()).toContain(stale);
    regenerate();
    expect(errors()).toBe("");
  });

  it("WI-03-T05: only version 3 full initiatives get the file", () => {
    writeGrouped();
    regenerate();
    expect(existsSync(path.join(root, featuresPath))).toBe(false);
    expect(errors()).toBe("");
    put(featuresPath, "{}\n");
    expect(errors()).toContain("example/features.json: features.json is generated only for contract_version 3 full initiatives; delete it, or adopt version 3 and regenerate");
    expect(() => regenerate()).toThrow("features.json is generated only for contract_version 3 full initiatives");
    rmSync(path.join(root, initiative), { recursive: true, force: true });
    lightRecord();
    expect(errors()).toBe("");
    expect(existsSync(path.join(root, featuresPath))).toBe(false);
  });

  it("WI-03-T05: generation accepts a link to a not-yet-written features.json only in version 3", () => {
    writeGrouped();
    writeEntry({ contract_version: 2, delivery_groups: [group()] }, "[Features](features.json)\n");
    expect(() => regenerate()).toThrow("example/README.md: Broken local link: features.json");
    expect(existsSync(path.join(root, featuresPath))).toBe(false);
    expect(errors()).toContain("example/README.md: Broken local link: features.json");
    writeTiered();
    writeEntry({ contract_version: 3, delivery_groups: [group()] }, "[Features](features.json)\n");
    expect(existsSync(path.join(root, featuresPath))).toBe(false);
    regenerate();
    expect(existsSync(path.join(root, featuresPath))).toBe(true);
    expect(errors()).toBe("");
  });

  it("WI-03-T05: required reading never names features.json, even before it is written", () => {
    writeTiered();
    writeEntry({ contract_version: 3, delivery_groups: [group()], required_reading: [...entryMetadata().required_reading, "features.json"] });
    expect(() => regenerate()).toThrow("example/README.md: Expected a Markdown document: features.json");
    expect(existsSync(path.join(root, featuresPath))).toBe(false);
    writeEntry({ contract_version: 3, delivery_groups: [group()] });
    regenerate();
    writeEntry({ contract_version: 3, delivery_groups: [group()], required_reading: [...entryMetadata().required_reading, "features.json"] });
    expect(errors()).toContain("example/README.md: Expected a Markdown document: features.json");
  });

  it("WI-03-T01: scenario paths are normalized the way the link check reads them", () => {
    writeTiered();
    put("src/feature one.test.ts", "// Existing test file with a space in its name.\n");
    tieredItem("WI-01", { tests: [
      automatedTest("WI-01-T01", { path: "../../../../src/feature.test.ts?view=1#L3" }),
      automatedTest("WI-01-T02", { path: "../../../../src/feature%20one.test.ts" }),
    ] });
    regenerate();
    expect(errors()).toBe("");
    expect(featuresFile().items[0].scenarios.map((scenario) => scenario.path)).toEqual(["src/feature.test.ts", "src/feature one.test.ts"]);
  });

  it("WI-03-T04: the check refuses a features.json that is a symlink, even to identical bytes", () => {
    writeFeatured();
    const copy = path.join(root, initiative, "features-copy.json");
    cpSync(path.join(root, featuresPath), copy);
    rmSync(path.join(root, featuresPath));
    symlinkSync("features-copy.json", path.join(root, featuresPath));
    expect(errors()).toContain("example/features.json: Generated features file must be a regular file inside the repository, not a symlink");
  });

  it("refuses a features file that is a symlink", () => {
    writeFeatured();
    rmSync(path.join(root, featuresPath));
    symlinkSync("kickoff.md", path.join(root, featuresPath));
    expect(() => regenerate()).toThrow("Generated features file must not be a symlink");
  });
});

const testGit = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Docs Contract Test", "-c", "user.email=docs-contract@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
/** A version 3 item whose Delivery names its pull request on the labelled line, plus any further Delivery text. */
function deliveredBy(id: string, url: string | undefined, patch: Partial<WorkItemMetadata> = {}, extra = "") {
  const metadata = itemMetadata({ id, tier: "mvp", delivery_group: "PG-01", tests: [automatedTest(`${id}-T01`)], ...patch });
  put(`${initiative}/work-items/${id.toLowerCase()}-example.md`, frontmatter(metadata, `${itemBody(metadata)}\n${url ? `- **Pull request:** ${url}\n` : ""}${extra}`));
}

describe("contract version 3: plan-review corrections (WI-11)", () => {
  it("WI-11-T01: a branch behind main is not blamed for initiatives main added", () => {
    testGit("init", "--quiet", "--initial-branch=main");
    testGit("add", "--all");
    testGit("commit", "--quiet", "--message", "B0");
    testGit("tag", "B0");
    writeFull();
    testGit("add", "--all");
    testGit("commit", "--quiet", "--message", "B1: main adds a version 1 initiative");
    testGit("tag", "B1");
    // A branch from B0 that adds nothing, then merges main.
    testGit("checkout", "--quiet", "-b", "behind", "B0");
    put("notes.txt", "Branch work.\n");
    testGit("add", "--all");
    testGit("commit", "--quiet", "--message", "branch work");
    testGit("merge", "--quiet", "--no-edit", "B1");
    const sinceBase = changedMarkdownFromGit(root, "B0");
    expect(sinceBase.added).toContain(`${initiative}/README.md`);
    const introduced = changedMarkdownFromGit(root, "B1").added;
    expect(introduced).toEqual([]);
    expect(checkDocumentation(root, sinceBase.changed, sinceBase.added, introduced).errors.join("\n")).not.toContain("New full initiatives");
    // Measured from the old base alone, the merge would have been blamed.
    expect(checkDocumentation(root, sinceBase.changed, sinceBase.added).errors.join("\n")).toContain("example/README.md: New full initiatives declare contract_version 3");
    // A branch that itself adds a version 2 initiative is still told.
    testGit("checkout", "--quiet", "-b", "adds", "B1");
    writeGrouped();
    cpSync(path.join(root, initiative), path.join(root, "docs/work/second"), { recursive: true });
    put("docs/work/second/README.md", read("docs/work/second/README.md").replace("initiative: example", "initiative: second"));
    generateBreakdown(root, "docs/work/second");
    testGit("checkout", "--quiet", "--", initiative);
    testGit("clean", "--quiet", "-fd", "--", initiative);
    testGit("add", "--all");
    testGit("commit", "--quiet", "--message", "add a version 2 initiative");
    const own = changedMarkdownFromGit(root, "B1");
    expect(checkDocumentation(root, own.changed, own.added, own.added).errors).toEqual([
      "docs/work/second/README.md: New full initiatives declare contract_version 3: this entry did not exist at the comparison base",
    ]);
    // The tip is origin/$GITHUB_BASE_REF when it resolves, else origin/main.
    expect(baseBranchTip(root, {})).toBeUndefined();
    testGit("update-ref", "refs/remotes/origin/main", "B1");
    expect(baseBranchTip(root, {})).toBe("origin/main");
    expect(baseBranchTip(root, { GITHUB_BASE_REF: "release" })).toBe("origin/main");
    testGit("update-ref", "refs/remotes/origin/release", "B0");
    expect(baseBranchTip(root, { GITHUB_BASE_REF: "release" })).toBe("origin/release");
  });

  it("WI-11-T02: delivered items need no tier or selector", () => {
    writeTiered();
    const untested = (id: string) => [automatedTest(`${id}-T01`, { selector: undefined })];
    tieredItem("WI-02", { tier: undefined, status: "done-awaiting-confirmation", delivery_group: undefined, tests: untested("WI-02"), evidence: [evidence({ scenarios: ["WI-02-T01"] })] });
    tieredItem("WI-03", { tier: undefined, status: "confirmed-done", delivery_group: undefined, tests: untested("WI-03"), evidence: [evidence({ scenarios: ["WI-03-T01"] })], confirmation: confirmed });
    tieredItem("WI-04", { tier: undefined, tests: untested("WI-04") });
    const reported = errors();
    expect(reported).toContain("wi-04-example.md: Metadata tier: Required unless the item is delivered");
    expect(reported).toContain("wi-04-example.md: WI-04-T01 requires a selector or a command");
    expect(reported).not.toContain("wi-02-example.md");
    expect(reported).not.toContain("wi-03-example.md");
    rmSync(path.join(root, initiative, "work-items/wi-04-example.md"));
    regenerate();
    expect(errors()).toBe("");
    const delivered = read(breakdownPath).split("## No tier (delivered)\n")[1] ?? "";
    expect(delivered).toContain("| [WI-02](work-items/wi-02-example.md) | Deliver the documented outcome | done-awaiting-confirmation |");
    expect(delivered).toContain("| [WI-03](work-items/wi-03-example.md) | Deliver the documented outcome | confirmed-done |");
  });

  it("WI-11-T03: the features file carries file, requirements, complete and pullRequest", () => {
    writeTiered([group(), group({ id: "PG-02" })]);
    const shared = "https://github.com/example/app/pull/12";
    const scenario = (id: string, kind: Scenario["kind"]): Scenario => ({ id, requirements: ["REQ-001"], kind });
    deliveredBy("WI-01", shared, {
      tests: [automatedTest("WI-01-T01"), scenario("WI-01-T02", "static"), scenario("WI-01-T03", "manual")],
      evidence: [evidence({ scenarios: ["WI-01-T01", "WI-01-T02"] }), evidence({ scenarios: ["WI-01-T03"], result: "not-run" })],
    });
    deliveredBy("WI-02", shared, {
      tests: [automatedTest("WI-02-T01"), scenario("WI-02-T02", "static")],
      evidence: [evidence({ scenarios: ["WI-02-T01"] }), evidence({ scenarios: ["WI-02-T02"], result: "fail" })],
    });
    deliveredBy("WI-03", "https://github.com/example/app/pull/13", { delivery_group: "PG-02" });
    deliveredBy("WI-04", undefined, { delivery_group: "PG-02" }, "- **Implementation:** See https://github.com/example/app/pull/13 for the review thread.\n");
    regenerate();
    expect(errors()).toBe("");
    const file = featuresFile();
    expect(file.groups.map((entry) => [entry.id, entry.pullRequest])).toEqual([["PG-01", shared], ["PG-02", null]]);
    expect(file.items.map((item) => item.file)).toEqual(["WI-01", "WI-02", "WI-03", "WI-04"].map((id) => `${initiative}/work-items/${id.toLowerCase()}-example.md`));
    expect(file.items[0].scenarios.map((entry) => entry.requirements)).toEqual([["REQ-001"], ["REQ-001"], ["REQ-001"]]);
    expect(file.items.map((item) => [item.id, item.passes, item.complete])).toEqual([["WI-01", true, true], ["WI-02", true, false], ["WI-03", false, false], ["WI-04", false, false]]);
  });

  it("WI-11-T03: completion requires an automated path even with passing evidence", () => {
    writeTiered();
    const patch = { tests: [automatedTest("WI-01-T01", { path: undefined })], evidence: [evidence()] };
    tieredItem("WI-01", patch);
    regenerate();
    expect(errors()).toBe("");
    expect(featuresFile().items[0].complete).toBe(false);
    tieredItem("WI-01", { ...patch, status: "done-awaiting-confirmation" });
    expect(errors()).toContain("requires an existing test path before completion");
  });

  it("WI-11-T03: future items cannot complete until they leave the future tier", () => {
    writeTiered();
    tieredItem("WI-01", { evidence: [evidence()] });
    tieredItem("WI-02", { tier: "future", status: "deferred", reason: "Later work.", delivery_group: undefined, evidence: [evidence({ scenarios: ["WI-02-T01"] })] });
    regenerate();
    expect(errors()).toBe("");
    expect(featuresFile().items.map((item) => [item.id, item.complete])).toEqual([["WI-01", true], ["WI-02", false]]);
  });

  it("WI-11-T05: a Playwright config must resolve inside the repository", () => {
    writeTiered();
    const outside = mkdtempSync(path.join(tmpdir(), "docs-config-outside-"));
    try {
      const config = path.join(outside, "playwright.config.ts");
      writeFileSync(config, "export default {};\n");
      symlinkSync(config, path.join(root, "external.config.ts"));
      tieredItem("WI-01", { tests: [automatedTest("WI-01-T01", { selector: { runner: "playwright", name: "scenario", config: "external.config.ts" } })] });
      expect(errors()).toContain("selector.config names no file in the repository: external.config.ts");
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("WI-03-T05: non-v3 initiatives reject dangling features entries", () => {
    writeFull();
    symlinkSync("missing-features.json", path.join(root, featuresPath));
    expect(errors()).toContain("features.json is generated only for contract_version 3 full initiatives");
    rmSync(path.join(root, featuresPath));
    regenerate();
    expect(errors()).toBe("");
  });

  it.each(["#discussion_r123", "?view=1", "/files", "-example", "abc"])("WI-11-T03: delivery URL suffix %s is only a mention", (suffix) => {
    writeTiered();
    deliveredBy("WI-01", `https://github.com/example/app/pull/12${suffix}`);
    regenerate();
    expect(featuresFile().groups[0].pullRequest).toBeNull();
    deliveredBy("WI-01", "https://github.com/example/app/pull/12  ");
    regenerate();
    expect(featuresFile().groups[0].pullRequest).toBe("https://github.com/example/app/pull/12");
  });

  it("WI-03-T04: a non-file output target leaves both outputs untouched", () => {
    writeTiered();
    regenerate();
    const before = read(breakdownPath);
    rmSync(path.join(root, featuresPath));
    mkdirSync(path.join(root, featuresPath));
    tieredItem("WI-01", { title: "Changed title" });
    expect(() => regenerate()).toThrow("Generated features file must be a regular file");
    expect(read(breakdownPath)).toBe(before);
  });

  it("WI-11-T04: a command cannot stand in for a listable test", () => {
    writeTiered();
    put("vitest.config.ts", 'export default { test: { exclude: ["**/node_modules/**", "e2e/**"] } };\n');
    put("playwright.config.ts", 'export default { testDir: "./e2e/tests" };\n');
    for (const file of ["scripts/x.test.ts", "e2e/tests/a.spec.ts", "scripts/pr/tests/test_a.py", "supabase/tests/test_a.sql"]) put(file, "// fixture\n");
    const command = (id: string, file: string, run = `run ${file}`) => automatedTest(id, { kind: "integration", path: `../../../../${file}`, selector: undefined, command: run });
    tieredItem("WI-01", { tests: [
      command("WI-01-T01", "scripts/x.test.ts"),
      command("WI-01-T02", "e2e/tests/a.spec.ts"),
      command("WI-01-T03", "scripts/pr/tests/test_a.py"),
      command("WI-01-T04", "supabase/tests/test_a.sql", "node scripts/psql-with-db-url.mjs -v ON_ERROR_STOP=1 -f supabase/tests/test_a.sql"),
      command("WI-01-T05", "supabase/tests/test_a.sql", "true"),
    ] });
    const reported = errors();
    expect(reported).toContain("WI-01-T01 uses a command for scripts/x.test.ts, which vitest lists; use selector: {runner: vitest, name: <test name>}");
    expect(reported).toContain("WI-01-T02 uses a command for e2e/tests/a.spec.ts, which playwright lists; use selector: {runner: playwright, name: <test name>}");
    expect(reported).toContain("WI-01-T03 uses a command for scripts/pr/tests/test_a.py, which python-unittest lists");
    expect(reported).toContain("WI-01-T05 command does not contain the scenario's path (supabase/tests/test_a.sql)");
    expect(reported).not.toContain("WI-01-T04");
  });

  it("WI-11-T05: a Playwright selector may name its config and project", () => {
    writeTiered();
    put("playwright.config.ts", 'export default { testDir: "./e2e/tests" };\n');
    put("playwright.pwa.config.ts", 'export default { testDir: "./e2e/pwa" };\n');
    put("e2e/pwa/a.spec.ts", "// fixture\n");
    const pwa = (id: string, selector: Scenario["selector"]) => automatedTest(id, { kind: "e2e", path: "../../../../e2e/pwa/a.spec.ts", selector });
    tieredItem("WI-01", { tests: [pwa("WI-01-T01", { runner: "playwright", name: "X", config: "playwright.pwa.config.ts", project: "chromium-production-pwa" })] });
    regenerate();
    expect(errors()).toBe("");
    expect(featuresFile().items[0].scenarios[0].selector).toEqual({
      runner: "playwright", name: "X", config: "playwright.pwa.config.ts", project: "chromium-production-pwa",
    });
    tieredItem("WI-01", { tests: [
      pwa("WI-01-T01", { runner: "playwright", name: "X", config: "playwright.missing.config.ts" }),
      automatedTest("WI-01-T02", { selector: { runner: "vitest", name: "X", project: "y" } }),
      pwa("WI-01-T03", { runner: "playwright", name: "X" }),
    ] });
    const reported = errors();
    expect(reported).toContain("WI-01-T01 selector.config names no file in the repository: playwright.missing.config.ts");
    expect(reported).toContain("WI-01-T02 selector.project applies only to the playwright runner");
    expect(reported).toContain("WI-01-T03 names e2e/pwa/a.spec.ts, outside playwright.config.ts's testDir (e2e/tests); name its config in selector.config");
  });

  it("WI-11-T06: the latest evidence names a commit", () => {
    writeTiered();
    tieredItem("WI-01", { evidence: [evidence({ revision: "abc1234 plus uncommitted docs" })] });
    tieredItem("WI-02", { evidence: [evidence({ scenarios: ["WI-02-T01"] })] });
    tieredItem("WI-03", { evidence: [evidence({ scenarios: ["WI-03-T01"], revision: "abc1234 plus uncommitted docs" }), evidence({ scenarios: ["WI-03-T01"], date: "2026-09-29" })] });
    const reported = errors();
    expect(reported).toContain("wi-01-example.md: WI-01-T01 latest evidence revision must be a full 40-character commit; put any other context in limitations");
    expect(reported).not.toContain("WI-02-T01");
    expect(reported).not.toContain("WI-03-T01");
  });

  it("WI-11-T07: adopting version 3 leaves finished work as written", () => {
    writeGrouped();
    writeItem({ id: "WI-01", delivery_group: "PG-01", status: "confirmed-done", evidence: [evidence()], confirmation: confirmed });
    groupedItem("WI-02", "PG-01");
    regenerate();
    expect(errors()).toBe("");
    testGit("init", "--quiet", "--initial-branch=main");
    testGit("add", "--all");
    testGit("commit", "--quiet", "--message", "base: a version 2 initiative");
    testGit("tag", "base");
    const finished = read(itemPath);
    writeEntry({ contract_version: 3, delivery_groups: [group()] });
    tieredItem("WI-02");
    regenerate();
    const { changed, added } = changedMarkdownFromGit(root, "base");
    expect(checkDocumentation(root, changed, added).errors).toEqual([]);
    expect(read(itemPath)).toBe(finished);
    expect(changed).not.toContain(itemPath);
  });
});

const handoffPath = `${initiative}/evidence/example-handoff-2026-11-18.md`;
const coverageHeader = `| ${coverageColumns.join(" | ")} |\n| ${coverageColumns.map(() => "---").join(" | ")} |`;
const coverageRow = "| WI-01-T01 | [Scenario](../work-items/wi-01-example.md#testing) | Outcome is observable | unit, implemented | Not run in this session | none: covered |";
function handoffMetadata(patch: Partial<ContextHandoffMetadata> = {}): ContextHandoffMetadata {
  return {
    document_type: "context-handoff", document_version: 1, mode: "audit", date: "2026-11-18", branch: "feature/example",
    revision: "abc1234 plus uncommitted evidence", base: "origin/main at def5678", continuation: "../work-items/wi-01-example.md", ...patch,
  };
}
function handoffBody(replace: Record<string, string | undefined> = {}, order: readonly string[] = requiredSections.handoff) {
  const defaults: Record<string, string> = Object.fromEntries(requiredSections.handoff.map((name) => [name, "Observed at the recorded revision."]));
  defaults["Scenario coverage"] = `${coverageHeader}\n${coverageRow}`;
  return `# Context Handoff: Example\n\n${order.map((name) => name in replace ? replace[name] ?? "" : `## ${name}\n\n${defaults[name] ?? "Extra."}\n`).join("\n")}`;
}
function writeHandoff(patch: Partial<ContextHandoffMetadata> = {}, body = handoffBody(), file = handoffPath) {
  put(file, frontmatter(handoffMetadata(patch), body));
}
const evidenceMetadata = { document_type: "validation-evidence", document_version: 1 };

describe("typed handoffs and validation evidence", () => {
  beforeEach(writeFull);

  it("accepts a complete handoff and a complete validation record", () => {
    writeHandoff();
    put(`${initiative}/evidence/run.md`, frontmatter(evidenceMetadata, `# Validation Evidence: Run\n\n${sections([...requiredSections.evidence])}`));
    expect(errors()).toBe("");
  });

  it.each(requiredSections.handoff)("rejects a handoff without its %s section", (name) => {
    writeHandoff({}, handoffBody({ [name]: undefined }));
    expect(errors()).toContain(`Missing section: ## ${name}`);
  });

  it("rejects extra, repeated, reordered, and empty handoff sections", () => {
    writeHandoff({}, handoffBody({}, [...requiredSections.handoff, "Artifacts"]));
    expect(errors()).toContain("Unexpected section: ## Artifacts");
    writeHandoff({}, handoffBody({}, [...requiredSections.handoff, "Context"]));
    expect(errors()).toContain("Duplicate section: ## Context");
    writeHandoff({}, handoffBody({}, [...requiredSections.handoff].reverse()));
    expect(errors()).toContain("Sections out of order; expected: Context; Sources and authority");
    writeHandoff({}, handoffBody({ "Validation log": "## Validation log\n\n<!-- Record the commands that ran. -->\n\n### Commands\n" }));
    expect(errors()).toContain("Empty section: ## Validation log");
  });

  // Each of these renders as a heading on GitHub without being a "#" heading at the start of a line.
  const disguisedHeadings: [string, string, string][] = [
    ["plain text over hyphens", "An eighth section\n---", 'Underlined heading "An eighth section"'],
    ["plain text over equals signs", "A second title\n===", 'Underlined heading "A second title"'],
    ["the last line of a paragraph over hyphens", "First line\nsecond line\n---", 'Underlined heading "second line"'],
    ["a bold line over hyphens", "**An eighth section**\n---", 'Underlined heading "**An eighth section**"'],
    ["an emphasized line over hyphens", "*An eighth section*\n-----", 'Underlined heading "*An eighth section*"'],
    ["a line starting with # and no space over hyphens", "#eighth section\n---", 'Underlined heading "#eighth section"'],
    ["a lone pipe-led line over hyphens", "| eighth section\n---", 'Underlined heading "| eighth section"'],
    ["an indented underline", "An eighth section\n   ---   ", 'Underlined heading "An eighth section"'],
    ["an HTML heading tag", "<h2>An eighth section</h2>", "HTML heading tag"],
    ["an HTML heading tag with attributes", '<H3 id="extra">An eighth section</H3>', "HTML heading tag"],
    ["a heading inside a quote", "> ## An eighth section", "Heading inside a quote or list item"],
    ["a heading inside a list item", "- ## An eighth section", "Heading inside a quote or list item"],
    ["a heading inside a nested numbered item", "  1. # An eighth section", "Heading inside a quote or list item"],
    ["a second first-level heading", "# An eighth section", "First-level heading after the sections began"],
  ];

  it.each(disguisedHeadings)("rejects a handoff that hides a section as %s", (_name, markup, expected) => {
    writeHandoff({}, handoffBody({ Continuation: `## Continuation\n\nContinue with WI-01.\n\n${markup}\n\nExtra.\n` }));
    expect(errors()).toContain(expected);
    expect(errors()).toContain("context-handoff record");
  });

  it.each(disguisedHeadings)("rejects a validation record that hides a section as %s", (_name, markup, expected) => {
    put(`${initiative}/evidence/run.md`, frontmatter(evidenceMetadata, `# Run\n\n${sections(["Context", "Scenarios and results", "Artifacts"])}\n## Limitations\n\nNone identified.\n\n${markup}\n\nExtra.\n`));
    expect(errors()).toContain(expected);
    expect(errors()).toContain("validation-evidence record");
  });

  it("does not let a disguised heading stand in for a required section's content", () => {
    writeHandoff({}, handoffBody({ "Validation log": "## Validation log\n\n**Looks like content**\n---\n" }));
    expect(errors()).toContain('Underlined heading "**Looks like content**"');
  });

  it("accepts rules, tables, code, and inline mentions that are not headings", () => {
    const allowed = [
      "A rule after a blank line:\n\n---\n\nMore.",
      "- one\n- two\n\n---",
      "```md\nTitle\n---\n<h2>Example</h2>\n> ## Quoted\n# Top\n```",
      "Inline code such as `<h2>` and `# Title` is prose.",
      "| Name | Value |\n| --- | --- |\n| a | b |",
      "- #123 is an issue reference\n- item ## with marks inside",
      "Three or more asterisks or underscores never underline a heading.\n***\nText\n___",
    ];
    writeHandoff({}, handoffBody({ Continuation: `## Continuation\n\nContinue with WI-01.\n\n${allowed.join("\n\n")}\n` }));
    expect(errors()).toBe("");
    // A rule directly under any text is refused, so the author separates it with a blank line.
    writeHandoff({}, handoffBody({ Continuation: "## Continuation\n\nContinue with WI-01.\n\n- one\n---\n" }));
    expect(errors()).toContain("leave a blank line before a horizontal rule");
  });

  it("accepts subsections inside the fixed sections", () => {
    writeHandoff({}, handoffBody({ Continuation: "## Continuation\n\n### Next item\n\nContinue with WI-01.\n" }));
    expect(errors()).toBe("");
  });

  it("counts a fenced block as content and never as a section or table", () => {
    writeHandoff({}, handoffBody({ "Validation log": "## Validation log\n\n```sh\nnpm run docs:check\n## Not a section\n| Scenario |\n```\n" }));
    expect(errors()).toBe("");
    writeHandoff({}, handoffBody({ "Scenario coverage": `## Scenario coverage\n\n\`\`\`md\n${coverageHeader}\n${coverageRow}\n\`\`\`\n` }));
    expect(errors()).toContain("Scenario coverage requires a table with exactly these columns");
    writeHandoff({}, handoffBody({ "Validation log": "## Validation log\n\n```sh\n\n```\n" }));
    expect(errors()).toContain("Empty section: ## Validation log");
  });

  it.each([
    ["no table", "Coverage is described in prose only.", "Scenario coverage requires a table with exactly these columns"],
    ["renamed columns", `${coverageHeader.replace("Gaps", "Notes")}\n${coverageRow}`, "Scenario coverage requires a table with exactly these columns"],
    ["a missing column", "| Scenario | Coverage |\n| --- | --- |\n| WI-01-T01 | unit |", "Scenario coverage requires a table with exactly these columns"],
    ["no separator row", `| ${coverageColumns.join(" | ")} |\n${coverageRow}`, "Scenario coverage requires a table with exactly these columns"],
    ["a separator row shorter than the header", `| ${coverageColumns.join(" | ")} |\n| --- |\n${coverageRow}`, "Scenario coverage requires a table with exactly these columns"],
    ["a separator row longer than the header", `| ${coverageColumns.join(" | ")} |\n| ${[...coverageColumns, "extra"].map(() => "---").join(" | ")} |\n${coverageRow}`, "Scenario coverage requires a table with exactly these columns"],
    ["a table indented as a code block", `${coverageHeader}\n${coverageRow}`.replace(/^/gm, "    "), "Scenario coverage requires a table with exactly these columns"],
    ["a second table", `${coverageHeader}\n${coverageRow}\n\nMore rows:\n\n${coverageHeader}\n${coverageRow.replace("WI-01-T01", "WI-01-T02")}`, "Scenario coverage holds one table"],
    ["no scenario rows", coverageHeader, "Scenario coverage table needs at least one row"],
    ["a short row", `${coverageHeader}\n| WI-01-T01 | missing cells |`, "Scenario coverage row 1 must have 6 cells"],
    ["an empty cell", `${coverageHeader}\n${coverageRow}\n| WI-01-T02 | defined | outcome | missing |  | not implemented |`, "Scenario coverage row 2 has an empty cell"],
  ])("rejects scenario coverage with %s", (_name, content, expected) => {
    writeHandoff({}, handoffBody({ "Scenario coverage": `## Scenario coverage\n\n${content}\n` }));
    expect(errors()).toContain(expected);
  });

  it("accepts a detached branch, a full commit identifier, and a continuation anchor", () => {
    writeHandoff({ branch: "detached", revision: "f5e8c391229195c5ef5fb322efd55c19d6fbd4ff", base: "origin/main at f5e8c39, not fetched in this session", continuation: "../work-items/wi-01-example.md#testing" });
    expect(errors()).toBe("");
  });

  it("accepts escaped pipes inside coverage cells", () => {
    writeHandoff({}, handoffBody({ "Scenario coverage": `## Scenario coverage\n\n${coverageHeader}\n${coverageRow.replace("unit, implemented", "unit \\| e2e")}\n` }));
    expect(errors()).toBe("");
  });

  it.each([
    ["an impossible date", { date: "2026-02-30" }, "Metadata date: Expected a valid calendar date"],
    ["an unknown mode", { mode: "summary" }, "Metadata mode"],
    ["an unfilled branch", { branch: "replace-with-branch-or-detached-head" }, "Metadata branch: Replace the template placeholder"],
    ["an empty revision", { revision: "" }, "Metadata revision"],
    ["a revision that names no commit", { revision: "latest" }, "Metadata revision: Include the commit identifier"],
    ["a date in place of a revision", { revision: "2026-11-18" }, "Metadata revision: Include the commit identifier"],
    ["an empty comparison base", { base: " " }, "Metadata base"],
    ["a comparison base that names no commit", { base: "main" }, "Metadata base: Include the commit identifier"],
    ["a missing continuation target", { continuation: "../work-items/wi-99-missing.md" }, "Metadata continuation must be a relative path to an existing Markdown work item or record"],
    ["a Markdown link as the continuation", { continuation: "[WI-01](../work-items/wi-01-example.md)" }, "Metadata continuation: Write a plain relative path"],
    ["an external continuation target", { continuation: "https://example.invalid/item" }, "Expected a repository-relative document link"],
    ["an unsupported version", { document_version: 2 }, "Metadata document_version"],
  ])("rejects a handoff with %s", (_name, patch, expected) => {
    writeHandoff(patch as Partial<ContextHandoffMetadata>);
    expect(errors()).toContain(expected);
  });

  it("rejects unknown document types and unrecorded metadata fields", () => {
    put(handoffPath, frontmatter({ ...handoffMetadata(), document_type: "status-report" }, handoffBody()));
    expect(errors()).toContain("Unknown document_type: status-report");
    put(handoffPath, frontmatter({ ...handoffMetadata(), status: "done" }, handoffBody()));
    expect(errors()).toContain("Unrecognized key(s) in object: 'status'");
  });

  it("holds typed validation evidence to its four sections", () => {
    const file = `${initiative}/evidence/run.md`;
    put(file, frontmatter(evidenceMetadata, `# Run\n\n${sections(["Context", "Scenarios and results", "Limitations"])}`));
    expect(errors()).toContain("Missing section: ## Artifacts");
    put(file, frontmatter(evidenceMetadata, `# Run\n\n${sections([...requiredSections.evidence, "Continuation"])}`));
    expect(errors()).toContain("Unexpected section: ## Continuation");
    put(file, frontmatter(evidenceMetadata, `# Run\n\n${sections(["Context", "Scenarios and results", "Artifacts"])}\n## Limitations\n`));
    expect(errors()).toContain("Empty section: ## Limitations");
    // A heading with no text is still a heading, not content.
    put(file, frontmatter(evidenceMetadata, `# Run\n\n${sections(["Context", "Scenarios and results", "Artifacts"])}\n## Limitations\n\n###\n\n#### \n`));
    expect(errors()).toContain("Empty section: ## Limitations");
    put(file, frontmatter(evidenceMetadata, `# Run\n\n# A second title\n\n${sections([...requiredSections.evidence])}`));
    expect(errors()).toContain("Second first-level heading: a validation-evidence record has one title");
    writeHandoff({}, handoffBody().replace("# Context Handoff: Example\n", "# Context Handoff: Example\n\n#\n"));
    expect(errors()).toContain("Second first-level heading: a context-handoff record has one title");
  });

  it("leaves untyped historical evidence in a version 1 initiative as written", () => {
    put(`${initiative}/evidence/handoff-2026-10-01.md`, "# Handoff\n\n## 1. Scope\n\nOlder structure.\n\n## 7. Continuation\n");
    expect(errors()).toBe("");
  });

  it("requires evidence added to a version 2 initiative to declare its type and leaves earlier records alone", () => {
    writeGrouped();
    regenerate();
    const notes = `${initiative}/evidence/notes.md`;
    put(`${initiative}/evidence/handoff-2026-10-01.md`, "# Handoff\n\n## 1. Scope\n\nWritten before this initiative adopted version 2.\n");
    put(notes, "# Notes\n\n## Context\n\nUntyped.\n");
    // Changed is not added: an older record touched for a link fix is still history.
    expect(checkDocumentation(root, [notes, `${initiative}/evidence/handoff-2026-10-01.md`]).errors).toEqual([]);
    const reported = checkDocumentation(root, [notes], [notes]).errors.join("\n");
    expect(reported).toContain("evidence/notes.md: Evidence added to a version 2 initiative must declare document_type");
    expect(reported).not.toContain("handoff-2026-10-01.md");
    writeHandoff({}, handoffBody(), notes);
    expect(checkDocumentation(root, [notes], [notes]).errors).toEqual([]);
  });

  it("derives added records from Git through staged and unstaged renames and keeps renamed history exempt", () => {
    const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=Docs Contract Test", "-c", "user.email=docs-contract@example.invalid", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" });
    const previous = process.env.DOCS_CONTRACT_BASE_REF;
    try {
      git("init", "--quiet", "--initial-branch=main");
      put(`${initiative}/evidence/history.md`, "# History\n\n## 1. Scope\n\nWritten before the comparison base and long enough for Git to follow a rename.\n");
      git("add", "--all");
      git("commit", "--quiet", "--message", "base");
      git("branch", "comparison-base");
      process.env.DOCS_CONTRACT_BASE_REF = "comparison-base";
      put(`${initiative}/evidence/a.md`, "# Notes\n\n## Context\n\nNew in this branch, untyped, and long enough for Git to follow a rename.\n");
      git("add", "--all");
      git("commit", "--quiet", "--message", "add a record");
      git("mv", `${initiative}/evidence/a.md`, `${initiative}/evidence/b.md`);
      git("mv", `${initiative}/evidence/history.md`, `${initiative}/evidence/history-moved.md`);
      put(`${initiative}/evidence/résumé.md`, "# Untracked, with a name Git would quote\n");
      const staged = changedMarkdownFromGit(root);
      expect([...staged.added].sort()).toEqual([`${initiative}/evidence/b.md`, `${initiative}/evidence/résumé.md`]);
      expect(staged.changed).toEqual(expect.arrayContaining([`${initiative}/evidence/b.md`, `${initiative}/evidence/history-moved.md`, `${initiative}/evidence/résumé.md`]));
      // The same moves made without staging: the destinations are untracked, and the real index is left alone.
      git("reset", "--quiet");
      const index = git("ls-files", "--stage");
      const unstaged = changedMarkdownFromGit(root);
      expect([...unstaged.added].sort()).toEqual([`${initiative}/evidence/b.md`, `${initiative}/evidence/résumé.md`]);
      expect(unstaged.changed).toEqual(expect.arrayContaining([`${initiative}/evidence/b.md`, `${initiative}/evidence/history-moved.md`]));
      expect(git("ls-files", "--stage")).toBe(index);
    } finally {
      if (previous === undefined) delete process.env.DOCS_CONTRACT_BASE_REF;
      else process.env.DOCS_CONTRACT_BASE_REF = previous;
    }
  });

  it("checks a typed handoff submitted outside an adopted initiative", () => {
    const file = "docs/work/auth/evidence/auth-handoff-2026-11-18.md";
    put("docs/work/auth/README.md", "# Legacy auth records\n");
    writeHandoff({ continuation: "../README.md" }, handoffBody({ Continuation: undefined }), file);
    expect(errors()).toBe("");
    expect(checkDocumentation(root, [file]).errors.join("\n")).toContain("Missing section: ## Continuation");
  });
});

const repository = fileURLToPath(new URL("..", import.meta.url));
const documentation = "docs/engineering/documentation";
const repositoryFile = (file: string) => readFileSync(path.join(repository, file), "utf8");
const body = (source: string) => source.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/<!--[\s\S]*?-->/g, "");
const secondLevel = (source: string) => [...body(source).matchAll(/^## (.+)$/gm)].map((match) => match[1]);
const metadataOf = (source: string): Record<string, unknown> => parse(source.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "{}");

describe("specification, templates, skill, and checker stay aligned", () => {
  it.each([
    ["full/README.md", "entry"], ["full/kickoff.md", "kickoff"], ["full/design.md", "design"], ["full/work-items/wi-01-example.md", "item"],
    ["light/README.md", "light"], ["handoff.md", "handoff"], ["evidence.md", "evidence"],
  ] as const)("template %s has exactly the sections the checker requires", (template, kind) => {
    expect(secondLevel(repositoryFile(`${documentation}/templates/${template}`))).toEqual([...requiredSections[kind]]);
  });

  it("the contract lists the same required sections for every named document", () => {
    const contract = repositoryFile(`${documentation}/feature-contract.md`);
    const listed = (name: string) => {
      const row = contract.split("\n").find((line) => line.startsWith(`| **${name}**`));
      return row?.split("|").at(-2)?.split(";").map((value) => value.trim()) ?? [];
    };
    expect(listed("Initiative Entry")).toEqual([...requiredSections.entry]);
    expect(listed("Feature Kickoff")).toEqual([...requiredSections.kickoff]);
    expect(listed("Feature Design and Contracts")).toEqual([...requiredSections.design]);
    expect(listed("Work Item")).toEqual([...requiredSections.item]);
    expect(listed("Context Handoff")).toEqual([...requiredSections.handoff]);
    expect(listed("Validation Evidence")).toEqual([...requiredSections.evidence]);
    expect(contract).toContain(`Required sections are ${requiredSections.light.join("; ")}.`);
    expect(contract).toContain(`\`| ${coverageColumns.join(" | ")} |\``);
  });

  it("the handoff skill and template name the checked sections, columns, and metadata", () => {
    const skill = repositoryFile(".agents/skills/context-handoff/SKILL.md");
    const template = repositoryFile(`${documentation}/templates/handoff.md`);
    expect([...skill.matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map((match) => match[1])).toEqual([...requiredSections.handoff]);
    expect(template).toContain(coverageHeader);
    expect(Object.keys(metadataOf(template))).toEqual(Object.keys(handoffMetadata()));
    expect(metadataOf(template)).toMatchObject({ document_type: "context-handoff", document_version: 1 });
    expect(metadataOf(repositoryFile(`${documentation}/templates/evidence.md`))).toEqual(evidenceMetadata);
    expect(repositoryFile(".cursor/skills/context-handoff/SKILL.md")).toContain("../../../.agents/skills/context-handoff/SKILL.md");
  });

  it("the handoff skill carries the contract's grouping steps, group fields, and generated order", () => {
    const contract = repositoryFile(`${documentation}/feature-contract.md`);
    const skill = repositoryFile(".agents/skills/context-handoff/SKILL.md");
    const section = contract.slice(contract.indexOf("### How to decide the groups"), contract.indexOf("### Metadata"));
    const steps = [...section.matchAll(/^\d+\. \*\*(.+?)\*\*/gm)].map((match) => match[1]);
    expect(steps).toHaveLength(7);
    const carried = [...skill.matchAll(/^- \*\*(.+?)\*\*/gm)].map((match) => match[1]).filter((lead) => steps.includes(lead));
    expect(carried).toEqual(steps);
    for (const field of ["contract_version: 3", "delivery_groups:", "id: PG-01", "title:", "repository:", "depends_on:", "rationale:", "delivery_group: PG-01", "tier: mvp", "selector:"]) expect(skill).toContain(field);
    expect(skill).toContain("npm run docs:generate");
    expect(skill).toContain("feature-contract.md#adopting-delivery-groups-in-an-existing-initiative");
    expect(contract).toContain("### Adopting delivery groups in an existing initiative");
  });

  it("WI-04-T01: the full templates, copied unchanged, form a structurally valid version 3 initiative", () => {
    const target = "docs/work/replace-initiative-slug";
    cpSync(path.join(repository, documentation, "templates/full"), path.join(root, target), { recursive: true });
    put("docs/features/replace-feature/README.md", "# Feature Entry: Replace feature name\n");
    generateBreakdown(root, target);
    expect(errors()).toBe("");
    expect(metadataOf(read(`${target}/README.md`)).contract_version).toBe(3);
    const item = metadataOf(read(`${target}/work-items/wi-01-example.md`)) as unknown as WorkItemMetadata;
    expect(item.tier).toBe("mvp");
    expect(item.tests.map((test) => test.selector ?? test.command)).toEqual([{ runner: "vitest", name: "WI-01-T01" }]);
    expect(read(`${target}/work-breakdown.md`)).toContain("| 1 | mvp | PG-01: ");
    expect(read(`${target}/work-breakdown.md`)).toContain("## MVP\n");
    expect(JSON.parse(read(`${target}/features.json`)).contractVersion).toBe(3);
  });

  it("WI-04-T01: the contract and both skills describe the version 3 rules the checker enforces", () => {
    const contract = repositoryFile(`${documentation}/feature-contract.md`);
    for (const value of ["`mvp`", "`fast-follow`", "`future`", "`vitest`", "`playwright`", "`python-unittest`", "`features.json`"]) expect(contract).toContain(value);
    for (const heading of ["## Version 3: tiers and test selectors", "### Tiers", "### Finding each automated test", "### The tier-ordered breakdown", "### The generated features file", "### Adopting version 3"]) {
      expect(contract).toContain(`\n${heading}\n`);
    }
    expect(repositoryFile(".agents/skills/migrate-feature-docs/SKILL.md")).toContain("feature-contract.md#adopting-version-3");
    expect(repositoryFile(".agents/skills/context-handoff/SKILL.md")).toContain("feature-contract.md#adopting-version-3");
    expect(repositoryFile(`${documentation}/templates/README.md`)).toContain("The full templates declare `contract_version: 3`.");
  });

  it("the lightweight template, copied unchanged, stays a valid version 1 record", () => {
    put("docs/work/replace-initiative-slug/README.md", repositoryFile(`${documentation}/templates/light/README.md`));
    put("docs/features/replace-feature/README.md", "# Feature Entry: Replace feature name\n");
    expect(errors()).toBe("");
  });

  it("an unfilled handoff or evidence template cannot be submitted as a record", () => {
    writeFull();
    put(handoffPath, repositoryFile(`${documentation}/templates/handoff.md`));
    put(`${initiative}/evidence/run.md`, repositoryFile(`${documentation}/templates/evidence.md`));
    const reported = errors();
    for (const name of requiredSections.handoff.filter((name) => name !== "Scenario coverage")) expect(reported).toContain(`example-handoff-2026-11-18.md: Empty section: ## ${name}`);
    expect(reported).toContain("Scenario coverage table needs at least one row");
    for (const field of ["mode", "date", "branch", "revision", "base", "continuation"]) expect(reported).toContain(`example-handoff-2026-11-18.md: Metadata ${field}`);
    for (const name of requiredSections.evidence) expect(reported).toContain(`run.md: Empty section: ## ${name}`);
  });
});
