import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";
import { z } from "zod";
import type {
  DeliveryGroup,
  DocumentationCheckResult,
  FeaturesFile,
  GeneratedBreakdown,
  InitiativeModel,
  LoadedItem,
  MarkdownDocument,
  Tier,
  ValidationContext,
  WorkItemMetadata,
} from "./docs-contract.types";

const text = z.string().trim().min(1);
const requirementId = text.regex(/^REQ-\d+$/, "Expected REQ-001 style requirement ID");
const itemId = text.regex(/^WI-\d+$/, "Expected WI-01 style work-item ID");
const scenarioId = text.regex(/^WI-\d+-T\d+$/, "Expected WI-01-T01 style scenario ID");
const groupId = text.regex(/^PG-\d+$/, "Expected PG-01 style delivery-group ID");
const repositoryName = text.regex(/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9._-]+$/, "Expected an owner/name repository");
const unique = (values: string[]) => new Set(values).size === values.length;
const strings = z.array(text).refine(unique, "Entries must be unique");
const date = text.regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const timestamp = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}, "Expected a valid calendar date (YYYY-MM-DD)");

const statuses = ["planned", "in-progress", "blocked", "deferred", "done-awaiting-confirmation", "confirmed-done"] as const;
const unsupportedVersion = () => ({ message: "Unsupported contract_version: full initiatives use 1, 2 or 3; lightweight records use 1 or 3" });
const testSchema = z.object({
  id: scenarioId,
  requirements: z.array(requirementId).min(1).refine(unique, "Requirement IDs must be unique"),
  kind: z.enum(["unit", "integration", "e2e", "manual", "static"]),
  path: text.optional(),
}).strict();
const initiativeSchema = z.object({
  contract_version: z.literal(1, { errorMap: unsupportedVersion }),
  profile: z.enum(["full", "light"]),
  initiative: text.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  feature_refs: strings.refine((values) => values.length > 0, "At least one feature reference is required"),
  required_reading: strings,
});
const itemSchema = z.object({
  id: itemId,
  title: text,
  status: z.enum(statuses),
  owner: text,
  requirements: z.array(requirementId).min(1).refine(unique, "Requirement IDs must be unique"),
  depends_on: z.array(itemId).refine(unique, "Dependency IDs must be unique"),
  required_reading: strings,
  tests: z.array(testSchema),
  evidence: z.array(z.object({
    scenarios: z.array(scenarioId).min(1).refine(unique, "Scenario IDs must be unique"),
    revision: text,
    date,
    environment: text,
    result: z.enum(["pass", "fail", "skipped", "not-run"]),
    source: text,
    limitations: text,
  }).strict()),
  reason: text.optional(),
  confirmation: z.object({ date, source: text }).strict().optional(),
});
const lightSchema = initiativeSchema.merge(itemSchema).strict();
// Version 2 adds delivery groups (proposed pull requests) to full initiatives only.
const deliveryGroupSchema = z.object({
  id: groupId,
  title: text,
  repository: repositoryName,
  depends_on: z.array(groupId).refine(unique, "Delivery-group dependency IDs must be unique"),
  rationale: text,
}).strict();
const groupedInitiativeSchema = initiativeSchema.extend({
  contract_version: z.literal(2),
  profile: z.literal("full", { errorMap: () => ({ message: "Version 2 applies to the full profile; lightweight records stay on contract_version 1" }) }),
  delivery_groups: z.array(deliveryGroupSchema).min(1, "Declare at least one delivery group"),
}).strict();
// Optional in the schema: an item delivered or deferred before its initiative adopted groups has none.
const groupedItemSchema = itemSchema.extend({ delivery_group: groupId.optional() }).strict();
const needsGroup = new Set(["planned", "in-progress", "blocked"]);
// Version 3 adds a tier to full work items, and to every automated test the way a runner finds it.
const tiers = ["mvp", "fast-follow", "future"] as const;
const tierRank: Readonly<Record<Tier, number>> = { mvp: 0, "fast-follow": 1, future: 2 };
const automated = new Set(["unit", "integration", "e2e"]);
const versionedTestSchema = testSchema.extend({
  selector: z.object({
    runner: z.enum(["vitest", "playwright", "python-unittest"]),
    name: text,
    // Playwright only: the repository-relative config that lists the spec, and the project to run.
    config: text.optional(),
    project: text.optional(),
  }).strict().optional(),
  command: text.optional(),
}).strict();
const versionedInitiativeSchema = groupedInitiativeSchema.extend({ contract_version: z.literal(3), profile: z.literal("full") }).strict();
// Optional in the schema: an item confirmed done before its initiative adopted version 3 has none.
const versionedItemSchema = groupedItemSchema.extend({ tier: z.enum(tiers).optional(), tests: z.array(versionedTestSchema) }).strict();
const fullOnly = (field: string) => z.undefined({ errorMap: () => ({ message: `Not allowed in a lightweight record: ${field} applies to full initiatives` }) }).optional();
const versionedLightSchema = initiativeSchema.merge(itemSchema).extend({
  contract_version: z.literal(3),
  profile: z.literal("light"),
  tests: z.array(versionedTestSchema),
  tier: fullOnly("tier"),
  delivery_group: fullOnly("delivery_group"),
  delivery_groups: fullOnly("delivery_groups"),
}).strict();
// Template placeholders start with "replace-"; a submitted handoff must carry the observed values.
const observed = text.refine((value) => !/^replace-/i.test(value), "Replace the template placeholder with the observed value");
// "latest", a date, or a bare ref name does not identify what was inspected.
const commitIdentified = observed.refine((value) => /(?<![0-9a-z])[0-9a-f]{7,40}(?![0-9a-z])/i.test(value), "Include the commit identifier (7 to 40 hexadecimal characters)");
const handoffSchema = z.object({
  document_type: z.literal("context-handoff"),
  document_version: z.literal(1),
  mode: z.enum(["planning", "audit"]),
  date,
  branch: observed,
  revision: commitIdentified,
  base: commitIdentified,
  continuation: observed.refine((value) => !/^\[|\]\(/.test(value), "Write a plain relative path such as ../work-items/wi-01-example.md, not a Markdown link"),
  required_reading: strings.optional(),
}).strict();
const evidenceDocumentSchema = z.object({
  document_type: z.literal("validation-evidence"),
  document_version: z.literal(1),
  required_reading: strings.optional(),
}).strict();
const legacySchema = z.object({
  version: z.literal(1),
  initiatives: strings,
}).strict();

const entryHeadings = ["Goal", "Source authority", "Reading order", "Historical sources"];
const itemHeadings = ["Current state", "Who", "What", "When", "Where", "How", "Testing", "Delivery"];
const kickoffHeadings = ["Problem and baseline", "Users and roles", "Scope", "Requirements", "Constraints and risks", "Open decisions", "Changes to requirements"];
const designHeadings = ["Orientation", "Architecture and data flow", "Contracts and integration", "Failure and security", "Compatibility and rollout", "Decisions"];
const handoffHeadings = ["Context", "Sources and authority", "Requirements and work status", "Pending work and decisions", "Scenario coverage", "Validation log", "Continuation"];
const evidenceHeadings = ["Context", "Scenarios and results", "Artifacts", "Limitations"];
/**
 * The section lists the checker enforces. The contract and its templates repeat them for readers;
 * the regression tests compare all three so a change to one cannot leave the others behind.
 */
export const requiredSections: Readonly<Record<"entry" | "kickoff" | "design" | "item" | "light" | "handoff" | "evidence", readonly string[]>> = {
  entry: entryHeadings,
  kickoff: kickoffHeadings,
  design: designHeadings,
  item: itemHeadings,
  light: [...entryHeadings, "Requirements", ...itemHeadings],
  handoff: handoffHeadings,
  evidence: evidenceHeadings,
};
/** Header of the table every typed handoff keeps under "Scenario coverage". */
export const coverageColumns: readonly string[] = ["Scenario", "Definition", "Expected outcome", "Coverage", "Evidence", "Gaps"];
const legacyFile = "docs/engineering/documentation/legacy-initiatives.json";
// Pinned to the audited relocation baseline. Editing the inventory alone cannot exempt new work.
const auditedLegacyDigest = "f2242aec1ea9561ba7c247aa47dfd981ca78b8c2566c11bc1afbe7c02ee83bb5";

const slash = (value: string) => value.split(path.sep).join("/");
const relative = (context: ValidationContext, file: string) => slash(path.relative(context.root, file));
const error = (context: ValidationContext, file: string, message: string) => {
  context.errors.push(`${relative(context, file)}: ${message}`);
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const inside = (root: string, file: string) => {
  const rel = path.relative(root, file);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
const readablePath = (context: ValidationContext, file: string) => {
  if (!inside(context.root, file)) return false;
  // Check existing ancestors too: an absent planned path can still traverse a symlink.
  let ancestor = file;
  while (!existsSync(ancestor) && ancestor !== path.dirname(ancestor)) ancestor = path.dirname(ancestor);
  return inside(realpathSync(context.root), realpathSync(ancestor));
};

function loadDocument(context: ValidationContext, file: string): MarkdownDocument | undefined {
  const cached = context.documents.get(file);
  if (cached) return cached;
  if (!readablePath(context, file)) {
    error(context, file, "Document path escapes the repository (including through a symlink)");
    return undefined;
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    error(context, file, "Required document does not exist");
    return undefined;
  }
  const raw = readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  let metadata: Record<string, unknown> = {};
  let body = raw;
  if (/^---\r?\n/.test(raw)) {
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) {
      error(context, file, "Unclosed YAML frontmatter");
    } else {
      body = raw.slice(match[0].length);
      const parsed = parseDocument(match[1], { uniqueKeys: true });
      if (parsed.errors.length) {
        for (const problem of parsed.errors) error(context, file, `Invalid YAML: ${problem.message.split("\n")[0]}`);
      } else {
        try {
          const value: unknown = parsed.toJS({ maxAliasCount: 100 });
          if (!isRecord(value)) error(context, file, "YAML frontmatter must be an object");
          else metadata = value;
        } catch (problem) {
          error(context, file, `Invalid YAML: ${problem instanceof Error ? problem.message : String(problem)}`);
        }
      }
    }
  }
  const document = { path: file, body, metadata };
  context.documents.set(file, document);
  return document;
}

/**
 * Only prose contributes links/headings. Templates in fenced examples are not live documents.
 * `fenced` replaces each nonblank line inside a fenced block, for callers that need to know code was there.
 */
function prose(body: string, fenced = ""): string {
  let fence: { character: string; length: number } | undefined;
  return body.replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/).map((line) => {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {
      // The delimiters themselves say nothing: an empty fenced block is not content.
      if (!fence) { fence = { character: marker[1][0], length: marker[1].length }; return ""; }
      if (marker[1][0] === fence.character && marker[1].length >= fence.length && /^\s*$/.test(line.slice(marker[0].length))) { fence = undefined; return ""; }
    }
    return fence ? (line.trim() ? fenced : "") : line;
  }).join("\n");
}

function headings(document: MarkdownDocument): string[] {
  return [...prose(document.body).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)].map((match) => match[1]);
}

function anchors(document: MarkdownDocument): Set<string> {
  const body = prose(document.body);
  const titles = headings(document);
  for (const match of body.matchAll(/^([^\n]+)\n {0,3}(?:=+|-+)\s*$/gm)) titles.push(match[1]);
  const result = new Set<string>();
  for (const title of titles) {
    const slug = title.toLowerCase().replace(/<[^>]*>/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s/g, "-");
    let anchor = slug;
    let suffix = 0;
    while (result.has(anchor)) anchor = `${slug}-${++suffix}`;
    result.add(anchor);
  }
  for (const match of body.matchAll(/<(?:a|[a-z][\w-]*)\b[^>]*\b(?:id|name)=["']([^"']+)["'][^>]*>/gi)) result.add(match[1]);
  return result;
}

function requireHeadings(context: ValidationContext, document: MarkdownDocument, required: string[]) {
  const found = new Set(headings(document));
  for (const heading of required) if (!found.has(heading)) error(context, document.path, `Missing section: ## ${heading}`);
}

/**
 * Second-level sections in order, with the content that belongs to each. A fenced block counts as
 * content (a validation log may be mostly commands) but never as a heading or a table row.
 */
function secondLevelSections(document: MarkdownDocument): { title: string; content: string }[] {
  const sections: { title: string; content: string }[] = [];
  for (const line of prose(document.body, "(fenced)").split("\n")) {
    const match = line.match(/^ {0,3}##(?!#)\s+(.+?)\s*#*\s*$/);
    if (match) sections.push({ title: match[1], content: "" });
    else if (sections.length) sections[sections.length - 1].content += `${line}\n`;
  }
  return sections;
}

function parseMetadata<T>(context: ValidationContext, document: MarkdownDocument, schema: z.ZodType<T>): T | undefined {
  const parsed = schema.safeParse(document.metadata);
  if (parsed.success) return parsed.data;
  for (const issue of parsed.error.issues) error(context, document.path, `Metadata ${issue.path.join(".") || "frontmatter"}: ${issue.message}`);
  return undefined;
}

function resolveLink(context: ValidationContext, from: string, href: string, options: { document?: boolean; local?: boolean } = {}): string | undefined {
  if (/^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("//")) {
    if (options.document || options.local || /^file:/i.test(href)) error(context, from, `Expected a repository-relative document link: ${href}`);
    return undefined;
  }
  let decoded: string;
  try { decoded = decodeURIComponent(href.replace(/\\([\\()[\] ])/g, "$1")); }
  catch { error(context, from, `Invalid URL encoding in link: ${href}`); return undefined; }
  if (decoded.startsWith("/") || decoded.includes("\\")) {
    error(context, from, `Use a document-relative link within the repository: ${href}`);
    return undefined;
  }
  const hash = decoded.indexOf("#");
  const anchor = hash === -1 ? "" : decoded.slice(hash + 1);
  const pathname = (hash === -1 ? decoded : decoded.slice(0, hash)).split("?")[0];
  const target = pathname ? path.resolve(path.dirname(from), pathname) : from;
  if (!readablePath(context, target)) {
    error(context, from, `Link escapes the repository: ${href}`);
    return undefined;
  }
  if (context.generatedPaths.has(target) && !options.local) {
    // A file about to be generated may be linked before it exists, but required reading still names Markdown only.
    if (options.document && !/\.md$/i.test(target)) {
      error(context, from, `Expected a Markdown document: ${href}`);
      return undefined;
    }
    return target;
  }
  if (!existsSync(target)) {
    error(context, from, `Broken local link: ${href}`);
    return undefined;
  }
  if (options.document && (!statSync(target).isFile() || !/\.md$/i.test(target))) {
    error(context, from, `Expected a Markdown document: ${href}`);
    return undefined;
  }
  if (anchor && /\.md$/i.test(target)) {
    const destination = loadDocument(context, target);
    if (destination && !anchors(destination).has(anchor)) error(context, from, `Missing anchor in local link: ${href}`);
  }
  return target;
}

function linkDestination(raw: string): string | undefined {
  const value = raw.trim();
  if (value.startsWith("<")) return value.match(/^<([^>]+)>/)?.[1];
  return value.match(/^(?:\\.|[^\s])+/)?.[0];
}

/** Supports inline links (including balanced parentheses), reference links, and images. */
function markdownLinks(context: ValidationContext, document: MarkdownDocument): string[] {
  const body = prose(document.body).replace(/(`+)[\s\S]*?\1/g, "");
  const definitions = new Map<string, string>();
  const normalize = (label: string) => label.trim().replace(/\s+/g, " ").toLowerCase();
  const links: string[] = [];
  const content = body.replace(/^ {0,3}\[([^\]]+)\]:\s*(.+)$/gm, (_line, label: string, destination: string) => {
    const href = linkDestination(destination);
    if (href) { definitions.set(normalize(label), href); links.push(href); }
    return "";
  });
  const opener = /\[([^\]\n]*)\]/g;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(content))) {
    if (content[match.index - 1] === "\\") continue;
    const after = opener.lastIndex;
    if (content[after] === "(") {
      let depth = 1;
      let cursor = after + 1;
      let angle = false;
      for (; cursor < content.length && depth; cursor++) {
        const character = content[cursor];
        if (character === "\\") { cursor++; continue; }
        if (character === "<") angle = true;
        else if (character === ">") angle = false;
        else if (!angle && character === "(") depth++;
        else if (!angle && character === ")") depth--;
      }
      if (!depth) {
        const href = linkDestination(content.slice(after + 1, cursor - 1));
        if (href) links.push(href);
        opener.lastIndex = cursor;
      }
    } else if (content[after] === "[") {
      const label = content.slice(after).match(/^\[([^\]]*)\]/);
      if (label) {
        const reference = label[1] || match[1];
        const href = definitions.get(normalize(reference));
        if (href) links.push(href);
        else error(context, document.path, `Undefined Markdown link reference: [${reference}]`);
        opener.lastIndex = after + label[0].length;
      }
    } else {
      const href = definitions.get(normalize(match[1]));
      if (href) links.push(href);
    }
  }
  return links;
}

function checkDocumentLinks(context: ValidationContext, document: MarkdownDocument) {
  if (context.checkedLinks.has(document.path)) return;
  context.checkedLinks.add(document.path);
  for (const href of markdownLinks(context, document)) resolveLink(context, document.path, href);
}

function addReadingRoute(context: ValidationContext, document: MarkdownDocument) {
  if (context.readingGraph.has(document.path)) return;
  checkDocumentLinks(context, document);
  const raw = document.metadata.required_reading;
  const parsed = strings.safeParse(raw ?? []);
  context.readingGraph.set(document.path, []);
  if (!parsed.success) {
    error(context, document.path, "required_reading must be an ordered list of unique document-relative links");
    return;
  }
  for (const href of parsed.data) {
    const target = resolveLink(context, document.path, href, { document: true });
    // Same-file section links orient the reader; they do not recurse into the entry.
    if (!target || (target === document.path && href.includes("#")) || context.generatedPaths.has(target)) continue;
    context.readingGraph.get(document.path)?.push(target);
    const child = loadDocument(context, target);
    if (child) addReadingRoute(context, child);
  }
}

function detectCycles(context: ValidationContext, graph: Map<string, string[]>, label: string, source: string, format: (id: string) => string = (id) => id) {
  const complete = new Set<string>();
  const active: string[] = [];
  const visit = (id: string) => {
    const start = active.indexOf(id);
    if (start !== -1) {
      error(context, source, `${label} cycle: ${[...active.slice(start), id].map(format).join(" → ")}`);
      return;
    }
    if (complete.has(id)) return;
    active.push(id);
    for (const child of graph.get(id) ?? []) visit(child);
    active.pop();
    complete.add(id);
  };
  for (const id of graph.keys()) visit(id);
}

function declaredIds(context: ValidationContext, document: MarkdownDocument, pattern: RegExp, label: string): string[] {
  const ids = headings(document).flatMap((heading) => heading.match(pattern)?.[1] ?? []);
  if (!unique(ids)) error(context, document.path, `Duplicate ${label} heading ID`);
  return ids;
}

function validateItem(context: ValidationContext, item: LoadedItem, requirements: Set<string>, allScenarios: Set<string>) {
  const { document, metadata } = item;
  requireHeadings(context, document, itemHeadings);
  addReadingRoute(context, document);
  const deferred = metadata.status === "deferred";
  const completed = metadata.status === "done-awaiting-confirmation" || metadata.status === "confirmed-done";
  if ((deferred || metadata.status === "blocked") && !metadata.reason) error(context, document.path, `${metadata.status} requires a nonempty reason`);
  if (metadata.status === "confirmed-done" && !metadata.confirmation) error(context, document.path, "confirmed-done requires confirmation.date and confirmation.source");
  for (const id of metadata.requirements) if (!requirements.has(id)) error(context, document.path, `Unknown requirement: ${id}`);
  const headings = declaredIds(context, document, /^(WI-\d+-T\d+):\s+\S/, "scenario");
  const scenarios = new Set<string>();
  for (const scenario of metadata.tests) {
    if (allScenarios.has(scenario.id)) error(context, document.path, `Duplicate scenario ID: ${scenario.id}`);
    allScenarios.add(scenario.id);
    scenarios.add(scenario.id);
    if (!scenario.id.startsWith(`${metadata.id}-T`)) error(context, document.path, `${scenario.id} must use its work item prefix ${metadata.id}-T`);
    if (!headings.includes(scenario.id)) error(context, document.path, `Missing scenario section: ### ${scenario.id}: <title>`);
    for (const id of scenario.requirements) if (!metadata.requirements.includes(id)) error(context, document.path, `${scenario.id} references requirement not owned by this item: ${id}`);
    if (completed && ["unit", "integration", "e2e"].includes(scenario.kind) && !scenario.path) error(context, document.path, `${scenario.id} requires an existing test path before completion`);
    if (scenario.path) {
      const target = resolveLink(context, document.path, scenario.path, { local: true });
      if (target && !statSync(target).isFile()) error(context, document.path, `${scenario.id} test path must be a file`);
    }
  }
  for (const id of headings) if (!scenarios.has(id)) error(context, document.path, `Scenario heading ${id} is missing from tests metadata`);
  for (const id of metadata.requirements) {
    if (!deferred && !metadata.tests.some((scenario) => scenario.requirements.includes(id))) error(context, document.path, `Requirement ${id} has no test scenario in this item`);
  }
  const evidenceDates = new Map<string, string>();
  for (const evidence of metadata.evidence) for (const id of evidence.scenarios) {
    if (!scenarios.has(id)) error(context, document.path, `Evidence references unknown scenario: ${id}`);
    const previous = evidenceDates.get(id);
    if (previous && evidence.date < previous) error(context, document.path, `Evidence for ${id} must be appended in chronological order (${evidence.date} precedes ${previous})`);
    evidenceDates.set(id, evidence.date);
  }
  if (completed) {
    for (const scenario of metadata.tests) {
      // Evidence order is chronological, so old passing runs cannot conceal a later failure.
      const latest = metadata.evidence.filter((entry) => entry.scenarios.includes(scenario.id)).at(-1);
      const manualPending = metadata.status === "done-awaiting-confirmation" && scenario.kind === "manual" && latest && ["skipped", "not-run"].includes(latest.result);
      if (!latest || (latest.result !== "pass" && !manualPending)) error(context, document.path, `${scenario.id} requires passing latest evidence before ${metadata.status}${scenario.kind === "manual" ? " (explicit pending manual evidence is allowed while awaiting confirmation)" : ""}`);
    }
  }
}

/** A link target as the link check reads it: unescaped, decoded, without query or fragment, from the repository root. */
function repositoryPath(root: string, from: string, href: string): string {
  let decoded = href;
  try { decoded = decodeURIComponent(href.replace(/\\([\\()[\] ])/g, "$1")); } catch { /* the link check reports invalid encoding */ }
  const file = decoded.split("#")[0].split("?")[0];
  return slash(path.relative(root, file ? path.resolve(path.dirname(from), file) : from));
}

/** A minimal glob for runner configuration: `**` spans directories, `*` stays within one. */
function globPattern(glob: string): RegExp {
  const source = glob.replace(/^\.\//, "").split(/(\*\*\/|\/\*\*$|\*\*|\*)/).map((part) => {
    if (part === "**/") return "(?:.*/)?";
    if (part === "/**") return "(?:/.*)?";
    if (part === "**") return ".*";
    if (part === "*") return "[^/]*";
    return part.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }).join("");
  return new RegExp(`^${source}$`);
}

/**
 * Which runner lists a repository path, read from the runner configuration as text (never imported):
 * Vitest's default include outside vitest.config.ts's excludes, a Playwright spec under a root config's
 * testDir, or a unittest file in scripts/pr/tests.
 */
function listingRunner(root: string, file: string): { runner: "vitest" | "playwright" | "python-unittest"; config?: string } | undefined {
  const read = (name: string) => { try { return readFileSync(path.join(root, name), "utf8"); } catch { return undefined; } };
  const strings = (source: string) => [...source.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]);
  if (/^scripts\/pr\/tests\/(?:[^/]+\/)*test[^/]*\.py$/.test(file)) return { runner: "python-unittest" };
  if (/\.(?:spec|test)\.[cm]?[jt]sx?$/.test(file)) {
    const configs = readdirSync(root).filter((name) => /^playwright(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/.test(name)).sort();
    for (const config of configs) {
      const testDir = read(config)?.match(/\btestDir:\s*["'`]([^"'`]+)["'`]/)?.[1];
      if (testDir && inside(path.join(root, testDir), path.join(root, file))) return { runner: "playwright", config };
    }
    const vitest = read("vitest.config.ts") ?? read("vitest.config.mts");
    const excludes = vitest ? strings(vitest.match(/\bexclude:\s*\[([\s\S]*?)\]/)?.[1] ?? "") : ["**/node_modules/**"];
    if (!excludes.some((glob) => globPattern(glob).test(file))) return { runner: "vitest" };
  }
  return undefined;
}

/** The testDir of a Playwright config, repository-relative, when the config states one. */
function playwrightTestDir(root: string, config: string): string | undefined {
  try {
    const testDir = readFileSync(path.join(root, config), "utf8").match(/\btestDir:\s*["'`]([^"'`]+)["'`]/)?.[1];
    return testDir ? slash(path.relative(root, path.join(root, testDir))) : undefined;
  } catch { return undefined; }
}

const fullCommit = /^[0-9a-f]{40}$/;
/** Version 2's line: work that is delivered or awaiting confirmation keeps its record as written. */
const deliveredStatuses = new Set(["done-awaiting-confirmation", "confirmed-done"]);

/**
 * Version 3 rules for one item. Delivered work (done-awaiting-confirmation or confirmed-done) keeps its record
 * as written, so it needs neither a tier nor selectors. A lightweight record takes only the test rules.
 */
function validateVersion3Item(context: ValidationContext, { document, metadata }: LoadedItem, full: boolean) {
  const delivered = deliveredStatuses.has(metadata.status);
  if (full && !metadata.tier && !delivered) error(context, document.path, `Metadata tier: Required unless the item is delivered, meaning done-awaiting-confirmation or confirmed-done (${tiers.join(", ")})`);
  if (full && metadata.tier === "future") {
    if (metadata.status !== "deferred") error(context, document.path, "A future-tier item must have status: deferred");
    if (metadata.delivery_group) error(context, document.path, "A future-tier item takes no delivery_group: it is not proposed for a pull request");
  }
  if (delivered) return;
  for (const scenario of metadata.tests) {
    const named = [scenario.selector && "selector", scenario.command && "command"].filter(Boolean);
    if (!automated.has(scenario.kind)) {
      if (named.length) error(context, document.path, `${scenario.id} is a ${scenario.kind} test and takes no selector or command`);
      continue;
    }
    if (!named.length) error(context, document.path, `${scenario.id} requires a selector or a command: an automated test in contract_version 3 names how a runner finds it`);
    else if (named.length > 1) error(context, document.path, `${scenario.id} declares both a selector and a command; keep exactly one`);
    const file = scenario.path ? repositoryPath(context.root, document.path, scenario.path) : undefined;
    const { selector, command } = scenario;
    if (selector && selector.runner !== "playwright") {
      for (const field of ["config", "project"] as const) {
        if (selector[field] !== undefined) error(context, document.path, `${scenario.id} selector.${field} applies only to the playwright runner`);
      }
    } else if (selector) {
      if (selector.config !== undefined) {
        const config = path.resolve(context.root, selector.config);
        if (!readablePath(context, config) || !existsSync(config) || !statSync(config).isFile()) error(context, document.path, `${scenario.id} selector.config names no file in the repository: ${selector.config}`);
      } else if (file) {
        // A spec the default config does not list has to say which config does.
        const testDir = playwrightTestDir(context.root, "playwright.config.ts");
        if (testDir && !inside(path.join(context.root, testDir), path.join(context.root, file))) {
          error(context, document.path, `${scenario.id} names ${file}, outside playwright.config.ts's testDir (${testDir}); name its config in selector.config`);
        }
      }
    }
    if (command && file) {
      // A command is for tests no supported runner can list, and it must run the scenario's own file.
      const listed = listingRunner(context.root, file);
      if (listed) error(context, document.path, `${scenario.id} uses a command for ${file}, which ${listed.runner} lists; use selector: {runner: ${listed.runner}, name: <test name>}${listed.runner === "playwright" && listed.config !== "playwright.config.ts" ? ` with config: ${listed.config}` : ""}`);
      if (!command.includes(file)) error(context, document.path, `${scenario.id} command does not contain the scenario's path (${file})`);
    }
    // History may be prose; the result that decides a scenario names the exact commit it ran at.
    const latest = metadata.evidence.filter((entry) => entry.scenarios.includes(scenario.id)).at(-1);
    if (latest && !fullCommit.test(latest.revision)) {
      error(context, document.path, `${scenario.id} latest evidence revision must be a full 40-character commit; put any other context in limitations`);
    }
  }
}

/** Tiers of a group's members, earliest first. Version 3 allows exactly one. */
function memberTiers(group: string, items: LoadedItem[]): Tier[] {
  const found = new Set(items.flatMap((item) => item.metadata.delivery_group === group && item.metadata.tier ? [item.metadata.tier] : []));
  return [...found].sort((a, b) => tierRank[a] - tierRank[b]);
}

const tableCells = (line: string) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/).map((value) => value.trim());

/**
 * A handoff or evidence record that declares its type is held to that type's fixed sections.
 * Records without a type are historical and keep whatever structure they were written with.
 */
function validateTypedDocument(context: ValidationContext, document: MarkdownDocument) {
  if (context.checkedTypes.has(document.path)) return;
  context.checkedTypes.add(document.path);
  const type = document.metadata.document_type;
  if (type !== "context-handoff" && type !== "validation-evidence") {
    error(context, document.path, `Unknown document_type: ${String(type)} (expected context-handoff or validation-evidence)`);
    return;
  }
  const handoff = type === "context-handoff" ? parseMetadata(context, document, handoffSchema) : undefined;
  if (type === "validation-evidence") parseMetadata(context, document, evidenceDocumentSchema);
  const required = type === "context-handoff" ? handoffHeadings : evidenceHeadings;
  // The section parser below sees a heading only when it is written with # marks at the start of a line.
  // Four other syntaxes render as a heading, so each could add a section the parser cannot see or stand in
  // for a required section's content. A typed record may use none of them.
  const lines = prose(document.body, "(fenced)").split("\n");
  let sectionsBegan = false;
  let titled = false;
  lines.forEach((line, index) => {
    const above = index ? lines[index - 1] : "";
    // A run of = or - directly under text makes that text a heading. Whether a renderer reads a given pair
    // as a heading or as a rule turns on details of the line above (emphasis, a lone pipe, a marker with no
    // space), so the pair is refused whatever that line is. A rule needs a blank line before it.
    if (/^ {0,3}(?:=+|-+)[ \t]*$/.test(line) && above.trim()) {
      error(context, document.path, `Underlined heading "${above.trim()}": write headings with # marks in a ${type} record, and leave a blank line before a horizontal rule`);
    }
    if (/<h[1-6](?:\s[^>]*)?>/i.test(line.replace(/(`+).*?\1/g, ""))) {
      error(context, document.path, `HTML heading tag: write headings with # marks in a ${type} record`);
    }
    if (/^\s*(?:>[ \t]*|(?:[-*+]|\d{1,9}[.)])[ \t]+)+#{1,6}(?:[ \t]|$)/.test(line)) {
      error(context, document.path, `Heading inside a quote or list item: start every heading at the beginning of its line in a ${type} record`);
    }
    if (/^ {0,3}##(?!#)\s/.test(line)) sectionsBegan = true;
    else if (/^ {0,3}#(?!#)(?:[ \t]|$)/.test(line)) {
      if (sectionsBegan) error(context, document.path, `First-level heading after the sections began: a ${type} record has one title above its fixed second-level sections`);
      else if (titled) error(context, document.path, `Second first-level heading: a ${type} record has one title above its fixed second-level sections`);
      titled = true;
    }
  });
  const sections = secondLevelSections(document);
  const titles = sections.map((section) => section.title);
  for (const heading of required) if (!titles.includes(heading)) error(context, document.path, `Missing section: ## ${heading}`);
  for (const title of new Set(titles)) {
    if (!required.includes(title)) error(context, document.path, `Unexpected section: ## ${title} (${type} version 1 has fixed sections; add ### subsections inside them)`);
    else if (titles.indexOf(title) !== titles.lastIndexOf(title)) error(context, document.path, `Duplicate section: ## ${title}`);
  }
  const present = [...new Set(titles.filter((title) => required.includes(title)))];
  if (present.join("\n") !== required.filter((heading) => present.includes(heading)).join("\n")) {
    error(context, document.path, `Sections out of order; expected: ${required.join("; ")}`);
  }
  for (const section of sections) {
    if (!required.includes(section.title)) continue;
    // A section holding only subheadings (a bare ### included) or scaffold comments says nothing.
    if (!section.content.split("\n").some((line) => line.trim() && !/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line))) error(context, document.path, `Empty section: ## ${section.title}`);
  }
  if (type !== "context-handoff") return;
  if (handoff) {
    const reported = context.errors.length;
    resolveLink(context, document.path, handoff.continuation, { document: true });
    if (context.errors.length > reported) error(context, document.path, "Metadata continuation must be a relative path to an existing Markdown work item or record");
  }
  const coverage = sections.find((section) => section.title === "Scenario coverage");
  if (!coverage) return;
  const coverageLines = coverage.content.split("\n");
  // Four or more leading spaces make an indented code block, which GitHub does not render as a table.
  const tableRow = (line: string) => /^ {0,3}\|/.test(line);
  const start = coverageLines.findIndex(tableRow);
  const rows: string[][] = [];
  let end = start;
  for (; end !== -1 && end < coverageLines.length && tableRow(coverageLines[end]); end++) rows.push(tableCells(coverageLines[end]));
  // GitHub renders a table only when the delimiter row has as many cells as the header.
  if (rows.length < 2 || rows[0].join("|") !== coverageColumns.join("|") || rows[1].length !== coverageColumns.length || !rows[1].every((value) => /^:?-{3,}:?$/.test(value))) {
    error(context, document.path, `Scenario coverage requires a table with exactly these columns: ${coverageColumns.join(" | ")}`);
    return;
  }
  if (coverageLines.slice(end).some(tableRow)) error(context, document.path, "Scenario coverage holds one table; move the rows of any further table into it");
  const scenarios = rows.slice(2);
  if (!scenarios.length) error(context, document.path, "Scenario coverage table needs at least one row; record an absent scenario definition as a row with its gap");
  scenarios.forEach((row, index) => {
    if (row.length !== coverageColumns.length) error(context, document.path, `Scenario coverage row ${index + 1} must have ${coverageColumns.length} cells`);
    else if (row.some((value) => !value)) error(context, document.path, `Scenario coverage row ${index + 1} has an empty cell; write "none" with the reason instead`);
  });
}

/**
 * Delivery groups are proposed pull requests. Every item belongs to exactly one, and the group
 * order must be able to honor every work-item dependency that crosses a group boundary.
 */
function validateDeliveryGroups(context: ValidationContext, entry: MarkdownDocument, groups: DeliveryGroup[], items: LoadedItem[], tiered: boolean) {
  const graph = new Map<string, string[]>();
  for (const group of groups) {
    if (graph.has(group.id)) error(context, entry.path, `Duplicate delivery group: ${group.id}`);
    else graph.set(group.id, group.depends_on);
  }
  for (const group of groups) for (const id of group.depends_on) if (!graph.has(id)) error(context, entry.path, `Unknown delivery-group dependency: ${group.id} depends on ${id}`);
  detectCycles(context, graph, "Delivery-group dependency", entry.path);
  const groupOf = new Map<string, string>();
  for (const { document, metadata } of items) {
    if (!metadata.delivery_group) {
      // Work that is still to be delivered must say which pull request delivers it.
      if (needsGroup.has(metadata.status)) error(context, document.path, "Metadata delivery_group: Required for a planned, in-progress, or blocked work item");
      continue;
    }
    if (!graph.has(metadata.delivery_group)) error(context, document.path, `Unknown delivery group: ${metadata.delivery_group}`);
    else groupOf.set(metadata.id, metadata.delivery_group);
  }
  const used = new Set(groupOf.values());
  for (const id of graph.keys()) if (!used.has(id)) error(context, entry.path, `Delivery group ${id} has no work items`);
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (seen.has(from)) return false;
    seen.add(from);
    return (graph.get(from) ?? []).some((next) => next === to || reaches(next, to, seen));
  };
  for (const { document, metadata } of items) {
    const own = groupOf.get(metadata.id);
    if (!own) continue;
    for (const dependency of metadata.depends_on) {
      const other = groupOf.get(dependency);
      if (other && other !== own && !reaches(own, other)) {
        error(context, document.path, `${metadata.id} (${own}) depends on ${dependency} (${other}), but ${own} does not depend on ${other} directly or through other groups`);
      }
    }
  }
  if (!tiered) return;
  // Ungrouped deferred work is absent from the group graph, but can still block a tiered item.
  const itemById = new Map(items.map((item) => [item.metadata.id, item]));
  for (const item of items) {
    const own = item.metadata.tier;
    if (!own) continue;
    const seen = new Set<string>();
    const visit = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const dependency = itemById.get(id)?.metadata;
      if (!dependency) return; // Unknown dependencies are reported by the shared item validation.
      if (dependency.tier && tierRank[dependency.tier] > tierRank[own]) {
        error(context, item.document.path, `Work item ${item.metadata.id} (${own}) depends on ${id} (${dependency.tier}), a later tier; earlier work cannot wait for later work`);
      }
      for (const next of dependency.depends_on) visit(next);
    };
    for (const id of item.metadata.depends_on) visit(id);
  }
  // Version 3: a group is one tier, and the minimum product never waits for later work.
  const tierOf = new Map<string, Tier>();
  for (const id of graph.keys()) {
    const found = memberTiers(id, items);
    if (found.length > 1) error(context, entry.path, `Delivery group ${id} has members of several tiers (${found.join(", ")}); a group's members share one tier`);
    else if (found.length) tierOf.set(id, found[0]);
  }
  for (const group of groups) {
    const own = tierOf.get(group.id);
    if (!own) continue;
    // A group with no tier (only untiered, confirmed-done members) passes the order through, so look beyond it.
    const seen = new Set<string>();
    const visit = (id: string, through: string[]) => {
      if (seen.has(id)) return;
      seen.add(id);
      const other = tierOf.get(id);
      if (!other) {
        for (const next of graph.get(id) ?? []) visit(next, [...through, id]);
      } else if (tierRank[other] > tierRank[own]) {
        const via = through.length ? ` through ${through.join(", ")}` : "";
        error(context, entry.path, `Delivery group ${group.id} (${own}) depends on ${id} (${other})${via}, a later tier; a group depends only on groups of the same or an earlier tier`);
      }
    };
    for (const id of group.depends_on) visit(id, []);
  }
}

/** Merge step of each group: one more than the latest step among the groups it depends on. */
function groupSteps(groups: DeliveryGroup[]): Map<string, number> {
  const declared = new Map(groups.map((group) => [group.id, group]));
  const steps = new Map<string, number>();
  const visit = (id: string, active: Set<string>): number => {
    const known = steps.get(id);
    const group = declared.get(id);
    if (known) return known;
    // Invalid input (unknown or cyclic dependencies) is reported elsewhere; rendering must still end.
    if (!group || active.has(id)) return 0;
    active.add(id);
    const step = 1 + Math.max(0, ...group.depends_on.map((dependency) => visit(dependency, active)));
    active.delete(id);
    steps.set(id, step);
    return step;
  };
  for (const group of groups) visit(group.id, new Set());
  return steps;
}

const inline = (value: string) => value.replace(/[\r\n]+/g, " ").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cell = (value: string) => inline(value.replace(/\|/g, "\\|"));
const byId = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
// Distinct IDs such as WI-1 and WI-01 need a total order in version 3 outputs.
const byStableId = (a: string, b: string) => byId(a, b) || a.localeCompare(b, "en");
// Version 3 orders work by tier, then by what needs attention first.
const statusRank: Readonly<Record<WorkItemMetadata["status"], number>> = {
  "in-progress": 0, blocked: 1, planned: 2, "done-awaiting-confirmation": 3, "confirmed-done": 4, deferred: 5,
};
const tierSections: readonly (readonly [Tier | undefined, string])[] = [
  ["mvp", "MVP"], ["fast-follow", "Fast-follow"], ["future", "Future"], [undefined, "No tier (delivered)"],
];
const sharedTier = (group: string, items: LoadedItem[]) => {
  const found = memberTiers(group, items);
  return found.length === 1 ? found[0] : undefined;
};
const byStep = (groups: DeliveryGroup[], steps: Map<string, number>, compare = byId) =>
  [...groups].sort((a, b) => (steps.get(a.id) ?? 0) - (steps.get(b.id) ?? 0) || compare(a.id, b.id));
function renderBreakdown(initiative: string, items: LoadedItem[], directory: string, groups?: DeliveryGroup[], tiered = false): string {
  const compare = tiered ? byStableId : byId;
  const sorted = [...items].sort((a, b) => compare(a.metadata.id, b.metadata.id));
  const link = ({ document, metadata }: LoadedItem) => {
    const href = slash(path.relative(directory, document.path)).split("/").map(encodeURIComponent).join("/");
    return `[${metadata.id}](${href})`;
  };
  const heading = `# Work Breakdown: ${initiative}\n\n<!-- Generated by npm run docs:generate -- docs/work/${initiative}. Edit work-item metadata, then regenerate. -->\n\n[Initiative Entry](README.md) · [Feature Kickoff](kickoff.md) · [Feature Design and Contracts](design.md)\n\nThis complete inventory reflects work-item metadata. Completion, verification, and deployment remain distinct; read each item's Delivery and evidence.\n\n`;
  if (!groups) {
    // Version 1 output is unchanged so existing breakdowns stay current without regeneration.
    const rows = sorted.map((item) => `| ${link(item)} | ${cell(item.metadata.title)} | ${item.metadata.requirements.join(", ")} | ${item.metadata.depends_on.join(", ") || "—"} | ${cell(item.metadata.owner)} | ${item.metadata.status} |`);
    return `${heading}| Work item | Outcome | Requirements | Dependencies | Owner | Status |\n| --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`;
  }
  const steps = groupSteps(groups);
  const ordered = byStep(groups, steps, compare);
  const groupRows = ordered.map((group) => {
    const members = sorted.filter((item) => item.metadata.delivery_group === group.id);
    const counts = statuses.map((status) => [status, members.filter((item) => item.metadata.status === status).length] as const).filter(([, count]) => count);
    const cells = [
      String(steps.get(group.id) ?? "—"), `${group.id}: ${cell(group.title)}`, cell(group.repository), members.map(link).join(", ") || "—",
      [...group.depends_on].sort(compare).join(", ") || "—", counts.map(([status, count]) => `${count} ${status}`).join(", ") || "—",
    ];
    if (tiered) cells.splice(1, 0, sharedTier(group.id, items) ?? "—");
    return `| ${cells.join(" | ")} |`;
  });
  const columns = ["Step", ...(tiered ? ["Tier"] : []), "Delivery group", "Repository", "Work items", "Depends on", "Item statuses"];
  const rationale = ordered.map((group) => `- **${group.id}:** ${inline(group.rationale)}`);
  const delivery = `${heading}## Delivery groups\n\nEach delivery group is the work proposed for one pull request in the named repository. Group IDs are planning identifiers, not GitHub pull request numbers. Steps give the merge order: a group merges after every group it depends on, and groups that share a step do not depend on each other, so they can be reviewed and merged in either order. Work items own status; a group has none of its own.\n\n| ${columns.join(" | ")} |\n| ${columns.map(() => "---").join(" | ")} |\n${groupRows.join("\n")}\n\nWhy each group has this shape:\n\n${rationale.join("\n")}\n\n`;
  if (!tiered) {
    // Version 2 output is unchanged so existing breakdowns stay current without regeneration.
    const rows = sorted.map((item) => `| ${link(item)} | ${cell(item.metadata.title)} | ${item.metadata.delivery_group ?? "—"} | ${item.metadata.requirements.join(", ")} | ${item.metadata.depends_on.join(", ") || "—"} | ${cell(item.metadata.owner)} | ${item.metadata.status} |`);
    return `${delivery}## Work items\n\n| Work item | Outcome | Delivery group | Requirements | Dependencies | Owner | Status |\n| --- | --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`;
  }
  const stepOf = ({ metadata }: LoadedItem) => (metadata.delivery_group ? steps.get(metadata.delivery_group) : undefined);
  const sections = tierSections.flatMap(([tier, title]) => {
    // Ungrouped items come last within a status; Infinity - Infinity is NaN, which falls through to the ID.
    const members = items.filter((item) => item.metadata.tier === tier).sort((a, b) =>
      statusRank[a.metadata.status] - statusRank[b.metadata.status] || (stepOf(a) ?? Infinity) - (stepOf(b) ?? Infinity) || byStableId(a.metadata.id, b.metadata.id));
    if (!members.length) return [];
    const rows = members.map((item) => `| ${link(item)} | ${cell(item.metadata.title)} | ${item.metadata.status} | ${item.metadata.delivery_group ?? "—"} | ${stepOf(item) ?? "—"} | ${item.metadata.requirements.join(", ")} | ${item.metadata.depends_on.join(", ") || "—"} | ${cell(item.metadata.owner)} |`);
    return [`## ${title}\n\n| Work item | Outcome | Status | Delivery group | Step | Requirements | Dependencies | Owner |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n`];
  });
  return `${delivery}${sections.join("\n")}`;
}

/**
 * The delivering pull request: a prose line in `## Delivery` labelled `Pull request:` and followed by a full
 * pull request URL. Every other URL in Delivery is a mention.
 */
const pullRequestLine = /^ {0,3}(?:[-*+] )?\*{0,2}Pull request:\*{0,2} (https:\/\/github\.com\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/\d+)[\t ]*$/m;
function deliveringPullRequest(document: MarkdownDocument): string | undefined {
  return secondLevelSections(document).find((section) => section.title === "Delivery")?.content.match(pullRequestLine)?.[1];
}
function sharedPullRequest(members: LoadedItem[]): string | null {
  const urls = new Set(members.map((item) => deliveringPullRequest(item.document)));
  const [url] = urls;
  return urls.size === 1 && url ? url : null;
}

/** Whether the completion rule would accept done-awaiting-confirmation, as validateItem applies it. */
function completionAccepts(metadata: WorkItemMetadata): boolean {
  const covered = metadata.requirements.every((id) => metadata.tests.some((scenario) => scenario.requirements.includes(id)));
  return metadata.tier !== "future" && covered && metadata.tests.every((scenario) => {
    // validateItem already verifies every supplied path exists and names a file before rendering.
    if (automated.has(scenario.kind) && !scenario.path) return false;
    const latest = metadata.evidence.filter((entry) => entry.scenarios.includes(scenario.id)).at(-1);
    return latest !== undefined && (latest.result === "pass" || (scenario.kind === "manual" && ["skipped", "not-run"].includes(latest.result)));
  });
}

/**
 * features.json for a version 3 full initiative: the same facts as the breakdown, for programs. Keys are built
 * in their documented order, and items and scenarios are in ID order, so a status change never reorders the file.
 */
function renderFeatures(root: string, initiative: string, items: LoadedItem[], groups: DeliveryGroup[]): string {
  const steps = groupSteps(groups);
  const fromRoot = ({ document }: LoadedItem, href: string) => repositoryPath(root, document.path, href);
  const features: FeaturesFile = {
    schemaVersion: 1,
    initiative,
    contractVersion: 3,
    groups: byStep(groups, steps, byStableId).map((group) => ({
      id: group.id,
      title: group.title,
      repository: group.repository,
      step: steps.get(group.id) ?? 0,
      tier: sharedTier(group.id, items) ?? null,
      depends_on: [...group.depends_on].sort(byStableId),
      members: items.filter((item) => item.metadata.delivery_group === group.id).map((item) => item.metadata.id).sort(byStableId),
      pullRequest: sharedPullRequest(items.filter((item) => item.metadata.delivery_group === group.id)),
    })),
    items: [...items].sort((a, b) => byStableId(a.metadata.id, b.metadata.id)).map((item) => {
      const { metadata } = item;
      const scenarios = [...metadata.tests].sort((a, b) => byStableId(a.id, b.id)).map((test) => {
        // The last entry naming a scenario is its latest result, as the completion rules read it.
        const latest = metadata.evidence.filter((entry) => entry.scenarios.includes(test.id)).at(-1);
        return {
          id: test.id,
          kind: test.kind,
          requirements: test.requirements,
          path: test.path ? fromRoot(item, test.path) : null,
          selector: test.selector ? { ...test.selector } : null,
          command: test.command ?? null,
          latestEvidence: latest ? { result: latest.result, revision: latest.revision, date: latest.date } : null,
        };
      });
      // An item with nothing automated has nothing a verifier can prove, so it never passes on its own.
      const checked = scenarios.filter((scenario) => automated.has(scenario.kind));
      return {
        id: metadata.id,
        title: metadata.title,
        file: slash(path.relative(root, item.document.path)),
        tier: metadata.tier ?? null,
        status: metadata.status,
        delivery_group: metadata.delivery_group ?? null,
        depends_on: metadata.depends_on,
        requirements: metadata.requirements,
        scenarios,
        passes: checked.length > 0 && checked.every((scenario) => scenario.latestEvidence?.result === "pass"),
        complete: completionAccepts(metadata),
      };
    }),
  };
  return `${JSON.stringify(features, null, 2)}\n`;
}

function collectMarkdown(context: ValidationContext, directory: string, indexesOnly = false): MarkdownDocument[] {
  const documents: MarkdownDocument[] = [];
  if (!readablePath(context, directory)) { error(context, directory, "Directory escapes the repository"); return documents; }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) { error(context, file, "Contract documents must not be symlinks"); continue; }
    if (entry.isDirectory()) documents.push(...collectMarkdown(context, file, indexesOnly));
    else if (entry.name.endsWith(".md") && !context.generatedPaths.has(file) && (!indexesOnly || ["README.md", "INDEX.md", "index.md"].includes(entry.name))) {
      const document = loadDocument(context, file);
      if (document) documents.push(document);
    }
  }
  return documents;
}

function validateInitiative(context: ValidationContext, directory: string, mode: "check" | "generate"): { model: InitiativeModel; outputs: GeneratedBreakdown[] } | undefined {
  const entry = loadDocument(context, path.join(directory, "README.md"));
  if (!entry) return undefined;
  const version = entry.metadata.contract_version;
  const light = entry.metadata.profile === "light";
  const versioned = version === 3;
  const metadata = versioned
    ? (light ? parseMetadata(context, entry, versionedLightSchema) : parseMetadata(context, entry, versionedInitiativeSchema))
    : version === 2
      ? parseMetadata(context, entry, groupedInitiativeSchema)
      : parseMetadata(context, entry, light ? lightSchema : initiativeSchema.strict());
  if (!metadata) return undefined;
  const groups = "delivery_groups" in metadata ? metadata.delivery_groups : undefined;
  if (metadata.initiative !== path.basename(directory)) error(context, entry.path, "initiative must equal its docs/work directory name");
  // Earlier versions stay valid where they are; an initiative started since the comparison base uses the current one.
  if (metadata.profile === "full" && !versioned && context.introduced.has(entry.path)) {
    error(context, entry.path, "New full initiatives declare contract_version 3: this entry did not exist at the comparison base");
  }
  const features = path.join(directory, "features.json");
  // Only a version 3 full initiative generates features.json, so only there may a link to it precede the file.
  if (mode === "generate" && versioned && metadata.profile === "full") context.generatedPaths.add(features);
  requireHeadings(context, entry, entryHeadings);
  addReadingRoute(context, entry);
  for (const href of metadata.feature_refs) {
    const target = resolveLink(context, entry.path, href, { document: true });
    if (!target || (target === entry.path && href.includes("#"))) continue;
    context.readingGraph.get(entry.path)?.push(target);
    const feature = loadDocument(context, target);
    if (feature) addReadingRoute(context, feature);
  }
  const items: LoadedItem[] = [];
  let requirementDocument = entry;
  if (metadata.profile === "light") {
    requireHeadings(context, entry, ["Requirements"]);
    const item = versioned ? parseMetadata(context, entry, versionedLightSchema) : parseMetadata(context, entry, lightSchema);
    if (item) items.push({ document: entry, metadata: item });
    if (mode === "generate") error(context, entry.path, "Lightweight records have no generated breakdown; keep the status in README.md");
  } else {
    const kickoff = loadDocument(context, path.join(directory, "kickoff.md"));
    const design = loadDocument(context, path.join(directory, "design.md"));
    if (kickoff) { requireHeadings(context, kickoff, kickoffHeadings); requirementDocument = kickoff; }
    if (design) requireHeadings(context, design, designHeadings);
    const itemDirectory = path.join(directory, "work-items");
    if (!existsSync(itemDirectory) || !statSync(itemDirectory).isDirectory() || !readablePath(context, itemDirectory)) {
      error(context, itemDirectory, "Full initiatives require work-items/*.md");
    } else {
      for (const filename of readdirSync(itemDirectory).filter((name) => name.endsWith(".md")).sort()) {
        const document = loadDocument(context, path.join(itemDirectory, filename));
        if (!document) continue;
        const item = versioned ? parseMetadata(context, document, versionedItemSchema)
          : parseMetadata(context, document, groups ? groupedItemSchema : itemSchema.strict());
        if (item) items.push({ document, metadata: item });
      }
    }
    if (!items.length) error(context, entry.path, "Full initiatives require at least one work item");
  }
  const requirements = new Set(declaredIds(context, requirementDocument, /^(REQ-\d+):\s+\S/, "requirement"));
  if (!requirements.size) error(context, requirementDocument.path, "Declare requirements as ### REQ-001: <title>");
  const dependencies = new Map<string, string[]>();
  const scenarios = new Set<string>();
  for (const item of items) {
    if (dependencies.has(item.metadata.id)) error(context, item.document.path, `Duplicate work-item ID: ${item.metadata.id}`);
    dependencies.set(item.metadata.id, item.metadata.depends_on);
    validateItem(context, item, requirements, scenarios);
    if (versioned) validateVersion3Item(context, item, metadata.profile === "full");
  }
  for (const item of items) for (const id of item.metadata.depends_on) if (!dependencies.has(id)) error(context, item.document.path, `Unknown dependency: ${id}`);
  detectCycles(context, dependencies, "Dependency", entry.path);
  if (groups) validateDeliveryGroups(context, entry, groups, items, versioned);
  for (const id of requirements) if (!items.some((item) => item.metadata.requirements.includes(id))) error(context, requirementDocument.path, `Orphan requirement ${id}: assign it to a work item (including explicitly deferred work)`);
  const owned = [entry, requirementDocument, ...items.map((item) => item.document)];
  for (const name of ["design.md", "work-breakdown.md"]) {
    const file = path.join(directory, name);
    if (existsSync(file) && !context.generatedPaths.has(file)) {
      const document = loadDocument(context, file);
      if (document) owned.push(document);
    }
  }
  const evidenceDirectory = path.join(directory, "evidence");
  if (existsSync(evidenceDirectory) && statSync(evidenceDirectory).isDirectory()) {
    for (const document of collectMarkdown(context, evidenceDirectory)) {
      owned.push(document);
      if (document.metadata.document_type !== undefined) validateTypedDocument(context, document);
      // Records that predate an initiative's move to version 2 stay as written; new ones are typed.
      else if (groups && context.added.has(document.path)) error(context, document.path, `Evidence added to a version ${metadata.contract_version} initiative must declare document_type: context-handoff or validation-evidence`);
    }
  }
  for (const document of owned) {
    checkDocumentLinks(context, document);
    addReadingRoute(context, document);
  }
  const model: InitiativeModel = { directory, entry, metadata, items, groups };
  const regenerate = `Run npm run docs:generate -- docs/work/${metadata.initiative}`;
  const featured = versioned && metadata.profile === "full" && groups;
  if (!featured) {
    try {
      lstatSync(features);
      error(context, features, "features.json is generated only for contract_version 3 full initiatives; delete it, or adopt version 3 and regenerate");
    } catch (problem) {
      if (!isRecord(problem) || problem.code !== "ENOENT") throw problem;
    }
  }
  if (metadata.profile === "light") return { model, outputs: [] };
  const outputs = [{ path: path.join(directory, "work-breakdown.md"), content: renderBreakdown(metadata.initiative, items, directory, groups, versioned) }];
  if (featured) outputs.push({ path: features, content: renderFeatures(context.root, metadata.initiative, items, groups) });
  if (mode === "check") for (const output of outputs) {
    if (output.path === features && existsSync(output.path) && (lstatSync(output.path).isSymbolicLink() || !statSync(output.path).isFile() || !readablePath(context, output.path))) {
      error(context, output.path, "Generated features file must be a regular file inside the repository, not a symlink");
      continue;
    }
    if (existsSync(output.path) && readFileSync(output.path, "utf8") === output.content) continue;
    const name = output.path === features ? "features file" : "breakdown";
    error(context, output.path, `Missing or stale generated ${name}. ${regenerate}`);
  }
  return { model, outputs };
}

function contextFor(root: string): ValidationContext {
  return { root: path.resolve(root), errors: [], documents: new Map(), readingGraph: new Map(), checkedLinks: new Set(), checkedTypes: new Set(), added: new Set(), introduced: new Set(), generatedPaths: new Set() };
}

function checkNavigation(context: ValidationContext) {
  const entries = [
    "AGENTS.md", "CLAUDE.md", "docs/README.md", "docs/features/README.md", "docs/work/README.md",
    "docs/engineering/documentation/README.md", "docs/engineering/documentation/feature-contract.md",
    "docs/engineering/documentation/templates/README.md", ".agents/skills/migrate-feature-docs/SKILL.md",
    ".agents/skills/context-handoff/SKILL.md", ".cursor/skills/context-handoff/SKILL.md",
  ];
  for (const entry of entries) {
    const file = path.join(context.root, entry);
    if (!existsSync(file)) continue;
    const document = loadDocument(context, file);
    if (document) { checkDocumentLinks(context, document); addReadingRoute(context, document); }
  }
  const features = path.join(context.root, "docs/features");
  if (existsSync(features)) for (const document of collectMarkdown(context, features, true)) addReadingRoute(context, document);
  const registry = context.documents.get(path.join(features, "README.md"));
  if (!registry) return;
  const section = prose(registry.body).match(/^## Feature registry\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m)?.[1];
  if (!section) return;
  const names = new Map<string, string>();
  for (const line of section.split("\n")) {
    const columns = line.match(/^\|\s*`([^`]+)`\s*\|\s*([^|]+)\|/);
    if (!columns) continue;
    for (const name of [columns[1], ...columns[2].split(",")].map((value) => value.trim().toLowerCase())) {
      const previous = names.get(name);
      if (previous) error(context, registry.path, `Duplicate feature ID or alias '${name}' (${previous}, ${columns[1]})`);
      names.set(name, columns[1]);
    }
  }
}

/** Read-only validation. Legacy directories are exempt until their entry opts into the contract. */
/**
 * `introducedMarkdown` is what the change itself adds, for the new-initiative rule; it defaults to
 * `addedMarkdown`, which keeps feeding the typed-evidence rule.
 */
export function checkDocumentation(root: string, changedMarkdown: readonly string[] = [], addedMarkdown: readonly string[] = [], introducedMarkdown: readonly string[] = addedMarkdown): DocumentationCheckResult {
  const context = contextFor(root);
  for (const file of addedMarkdown) context.added.add(path.resolve(context.root, file));
  for (const file of introducedMarkdown) context.introduced.add(path.resolve(context.root, file));
  const baseline = path.join(context.root, legacyFile);
  let legacy = new Set<string>();
  if (!existsSync(baseline)) {
    error(context, baseline, "Missing audited legacy initiative inventory");
  } else {
    try {
      const parsed = legacySchema.safeParse(JSON.parse(readFileSync(baseline, "utf8")));
      if (!parsed.success) error(context, baseline, `Invalid legacy inventory: ${parsed.error.message}`);
      else {
        const digest = createHash("sha256").update([...parsed.data.initiatives].sort().join("\n")).digest("hex");
        if (digest !== auditedLegacyDigest) error(context, baseline, "Audited legacy inventory changed; new initiatives cannot be exempted from the documentation contract");
        else legacy = new Set(parsed.data.initiatives);
      }
    } catch (problem) { error(context, baseline, `Invalid legacy inventory: ${problem instanceof Error ? problem.message : String(problem)}`); }
  }
  const work = path.join(context.root, "docs/work");
  checkNavigation(context);
  for (const file of changedMarkdown) {
    if (!file.endsWith(".md")) continue;
    // Copyable template files contain deliberately unresolved destination placeholders.
    if (file.startsWith("docs/engineering/documentation/templates/") && file !== "docs/engineering/documentation/templates/README.md") continue;
    const absolute = path.resolve(context.root, file);
    if (!inside(context.root, absolute)) { error(context, absolute, "Changed Markdown path escapes the repository"); continue; }
    if (!existsSync(absolute)) continue;
    const document = loadDocument(context, absolute);
    if (!document) continue;
    checkDocumentLinks(context, document);
    addReadingRoute(context, document);
    // A submitted record that declares a type is checked wherever it lives, including legacy initiatives.
    if (document.metadata.document_type !== undefined) validateTypedDocument(context, document);
  }
  let initiatives = 0;
  if (!existsSync(work)) error(context, work, "Missing work navigation directory");
  else for (const directory of readdirSync(work, { withFileTypes: true })) {
    if (directory.name === "tracking" || !directory.isDirectory()) continue;
    const absolute = path.join(work, directory.name);
    const readme = path.join(absolute, "README.md");
    if (legacy.has(directory.name)) {
      // Historical frontmatter is outside the contract; only an explicit version adopts it.
      const raw = existsSync(readme) ? readFileSync(readme, "utf8") : "";
      const frontmatter = raw.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
        ?? raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
      if (!frontmatter || !/^contract_version\s*:/m.test(frontmatter)) continue;
    }
    initiatives++;
    validateInitiative(context, absolute, "check");
  }
  detectCycles(context, context.readingGraph, "Required-reading", work, (file) => relative(context, file));
  return { errors: [...new Set(context.errors)], initiatives, documents: context.checkedLinks.size };
}

/**
 * The current tip of the pull request's base branch: `origin/$GITHUB_BASE_REF` when that is set and resolves,
 * else `origin/main` when it resolves. CI's DOCS_CONTRACT_BASE_REF is the base commit GitHub recorded, which
 * does not move with the branch, so a pull request behind its base would be blamed for what the base added.
 */
export function baseBranchTip(root: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const branch = env.GITHUB_BASE_REF?.trim();
  for (const ref of [branch ? `origin/${branch}` : undefined, "origin/main"]) {
    if (!ref) continue;
    try {
      execFileSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdio: "pipe" });
      return ref;
    } catch { /* try the next candidate */ }
  }
  return undefined;
}

/** Markdown changed since the comparison base, and the subset that did not exist at that base. */
export function changedMarkdownFromGit(root: string, base = process.env.DOCS_CONTRACT_BASE_REF?.trim() || "origin/main"): { changed: string[]; added: string[] } {
  const git = (args: string[], env: NodeJS.ProcessEnv = process.env) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8", env });
  // -z keeps path names verbatim; without it Git quotes and escapes a name such as "résumé.md".
  const paths = (args: string[], env?: NodeJS.ProcessEnv) => git(args, env).split("\0").filter(Boolean);
  const since = (filter: string) => [
    ...paths(["diff", "--name-only", "-z", `--diff-filter=${filter}`, "-M", `${base}...HEAD`, "--", "*.md"]),
    ...paths(["diff", "--name-only", "-z", `--diff-filter=${filter}`, "-M", "HEAD", "--", "*.md"]),
  ];
  const untracked = paths(["ls-files", "-z", "--others", "--exclude-standard", "--", "*.md"]);
  // Added is one comparison of the merge base with the working tree. Compared in two steps, a record the
  // branch committed and an uncommitted rename then moved would be "added" under its old name only.
  const mergeBase = git(["merge-base", base, "HEAD"]).trim();
  const addedSince = ["--name-only", "-z", "--diff-filter=A", "-M", mergeBase, "--", "*.md"];
  let added: string[];
  if (!untracked.length) added = paths(["diff", ...addedSince]);
  else {
    // An untracked file may be an earlier record moved without staging. Stage the Markdown in a scratch copy
    // of the index, so Git can pair the move, and leave the real index alone.
    const scratch = mkdtempSync(path.join(tmpdir(), "docs-contract-index-"));
    try {
      const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, "index") };
      const index = path.resolve(root, git(["rev-parse", "--git-path", "index"]).trim());
      if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
      else git(["read-tree", "HEAD"], env);
      git(["add", "--all", "--", "*.md"], env);
      added = paths(["diff", "--cached", ...addedSince], env);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  return { changed: [...new Set([...since("AMR"), ...untracked])], added: [...new Set(added)] };
}

/** The checked model of one initiative, with every error found in it, generated files included. */
export function loadInitiative(root: string, initiativeRelativePath: string): { model?: InitiativeModel; errors: string[] } {
  const context = contextFor(root);
  const directory = path.resolve(context.root, initiativeRelativePath);
  if (path.dirname(directory) !== path.join(context.root, "docs/work") || !readablePath(context, directory)) {
    throw new Error("Expected a direct initiative directory: docs/work/<initiative>");
  }
  const result = validateInitiative(context, directory, "check");
  detectCycles(context, context.readingGraph, "Required-reading", directory, (file) => relative(context, file));
  return { model: result?.model, errors: [...new Set(context.errors)] };
}

/**
 * Validate input first, then replace only the deterministic, generated files: the breakdown and, for a
 * version 3 full initiative, features.json. Returns the files written.
 */
export function generateBreakdown(root: string, initiativeRelativePath: string): GeneratedBreakdown[] {
  const context = contextFor(root);
  const directory = path.resolve(context.root, initiativeRelativePath);
  const work = path.join(context.root, "docs/work");
  if (path.dirname(directory) !== work || path.basename(directory) === "tracking" || !readablePath(context, directory)) {
    throw new Error("Expected a direct initiative directory: docs/work/<initiative>");
  }
  // The breakdown is always generated. features.json is registered once the initiative is known to be version 3.
  context.generatedPaths.add(path.join(directory, "work-breakdown.md"));
  for (const [name, label] of [["work-breakdown.md", "breakdown"], ["features.json", "features file"]]) {
    const target = path.join(directory, name);
    // lstat also sees dangling links; writeFileSync would follow them and overwrite an input.
    try {
      const output = lstatSync(target);
      if (output.isSymbolicLink()) throw new Error(`Generated ${label} must not be a symlink`);
      if (!output.isFile()) throw new Error(`Generated ${label} must be a regular file`);
    } catch (problem) {
      if (!isRecord(problem) || problem.code !== "ENOENT") throw problem;
    }
    if (existsSync(target) && !readablePath(context, target)) throw new Error(`Generated ${label} path escapes the repository`);
  }
  const result = validateInitiative(context, directory, "generate");
  detectCycles(context, context.readingGraph, "Required-reading", directory, (file) => relative(context, file));
  if (context.errors.length || !result?.outputs.length) throw new Error([...new Set(context.errors)].join("\n") || "Unable to generate breakdown");
  for (const output of result.outputs) writeFileSync(output.path, output.content, "utf8");
  return result.outputs;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [command, initiative, ...extra] = process.argv.slice(2);
    if (command === "check" && !initiative) {
      const root = process.cwd();
      const { changed, added } = changedMarkdownFromGit(root);
      // The new-initiative rule counts only what this change adds, measured from the base branch's current tip.
      const tip = baseBranchTip(root);
      const result = checkDocumentation(root, changed, added, tip ? changedMarkdownFromGit(root, tip).added : added);
      if (result.errors.length) {
        console.error(result.errors.join("\n"));
        process.exitCode = 1;
      } else console.log(`Documentation contract passed (${result.initiatives} adopted/new initiatives, ${result.documents} documents).`);
    } else if (command === "generate" && initiative && !extra.length) {
      for (const generated of generateBreakdown(process.cwd(), initiative)) console.log(`Generated ${slash(path.relative(process.cwd(), generated.path))}`);
    } else throw new Error("Usage: npm run docs:check | npm run docs:generate -- docs/work/<initiative>");
  } catch (problem) {
    console.error(problem instanceof Error ? problem.message : String(problem));
    process.exitCode = 1;
  }
}
