export type WorkItemStatus =
  | "planned"
  | "in-progress"
  | "blocked"
  | "deferred"
  | "done-awaiting-confirmation"
  | "confirmed-done";

/** Version 3: how far an item is from the minimum shippable product. */
export type Tier = "mvp" | "fast-follow" | "future";

/** Version 3: the runner that lists an automated test, and the name filter it is given. */
export type TestSelector = {
  runner: "vitest" | "playwright" | "python-unittest";
  /** A literal test name: tools escape it and match it with a boundary after it. */
  name: string;
  /** Playwright only: the repository-relative config that lists the spec, and the project to run. */
  config?: string;
  project?: string;
};

export type TestScenario = {
  id: string;
  requirements: string[];
  kind: "unit" | "integration" | "e2e" | "manual" | "static";
  path?: string;
  /** Version 3, automated tests: exactly one of selector and command. */
  selector?: TestSelector;
  command?: string;
};

export type ValidationEvidence = {
  scenarios: string[];
  revision: string;
  date: string;
  environment: string;
  result: "pass" | "fail" | "skipped" | "not-run";
  source: string;
  limitations: string;
};

/** One proposed pull request: the work items that are reviewed and merged together. */
export type DeliveryGroup = {
  id: string;
  title: string;
  repository: string;
  depends_on: string[];
  rationale: string;
};

export type InitiativeMetadata = {
  /**
   * Version 2 adds delivery groups to full initiatives. Version 3 adds tiers and test selectors to full
   * initiatives, and only the test rules to lightweight records, which otherwise stay on version 1.
   */
  contract_version: 1 | 2 | 3;
  profile: "full" | "light";
  initiative: string;
  feature_refs: string[];
  required_reading: string[];
  delivery_groups?: DeliveryGroup[];
};

export type WorkItemMetadata = {
  id: string;
  title: string;
  status: WorkItemStatus;
  owner: string;
  requirements: string[];
  depends_on: string[];
  required_reading: string[];
  tests: TestScenario[];
  evidence: ValidationEvidence[];
  /** Version 2 full initiatives: required while planned, in-progress, or blocked. Absent in version 1 and lightweight records. */
  delivery_group?: string;
  /** Version 3 full initiatives: required unless done-awaiting-confirmation or confirmed-done. Absent in lightweight records. */
  tier?: Tier;
  reason?: string;
  confirmation?: { date: string; source: string };
};

export type ContextHandoffMetadata = {
  document_type: "context-handoff";
  document_version: 1;
  mode: "planning" | "audit";
  date: string;
  branch: string;
  revision: string;
  base: string;
  continuation: string;
  required_reading?: string[];
};

export type ValidationEvidenceMetadata = {
  document_type: "validation-evidence";
  document_version: 1;
  required_reading?: string[];
};

export type DocumentationCheckResult = {
  errors: string[];
  initiatives: number;
  documents: number;
};

/** One generated file: the work breakdown, or a version 3 initiative's features.json. */
export type GeneratedBreakdown = { path: string; content: string };

/** A validated initiative, as the checker loaded it. */
export type InitiativeModel = {
  directory: string;
  entry: MarkdownDocument;
  metadata: InitiativeMetadata;
  items: LoadedItem[];
  /** Full initiatives on version 2 or 3. */
  groups?: DeliveryGroup[];
};

/** Shape of features.json, schemaVersion 1. Key order is part of the format. */
export type FeaturesFile = {
  schemaVersion: 1;
  initiative: string;
  contractVersion: 3;
  groups: {
    id: string;
    title: string;
    repository: string;
    step: number;
    tier: Tier | null;
    depends_on: string[];
    members: string[];
    /** The URL every member names on its labelled Delivery line, or null when they do not all agree. */
    pullRequest: string | null;
  }[];
  items: {
    id: string;
    title: string;
    /** Repository-relative path of the work item. */
    file: string;
    tier: Tier | null;
    status: WorkItemStatus;
    delivery_group: string | null;
    depends_on: string[];
    requirements: string[];
    scenarios: {
      id: string;
      kind: TestScenario["kind"];
      requirements: string[];
      path: string | null;
      selector: TestSelector | null;
      command: string | null;
      latestEvidence: { result: ValidationEvidence["result"]; revision: string; date: string } | null;
    }[];
    passes: boolean;
    /** True exactly when the completion rule would accept done-awaiting-confirmation. */
    complete: boolean;
  }[];
};

export type MarkdownDocument = {
  path: string;
  body: string;
  metadata: Record<string, unknown>;
};

export type LoadedItem = { document: MarkdownDocument; metadata: WorkItemMetadata };

export type ValidationContext = {
  root: string;
  errors: string[];
  documents: Map<string, MarkdownDocument>;
  readingGraph: Map<string, string[]>;
  checkedLinks: Set<string>;
  checkedTypes: Set<string>;
  /** Absolute paths of Markdown that did not exist at the comparison base. */
  added: Set<string>;
  /** Absolute paths of Markdown the change itself adds, measured from the merge-base with the base branch's tip. */
  introduced: Set<string>;
  /** Files being generated in this run: links to them resolve even before they exist. */
  generatedPaths: Set<string>;
};
