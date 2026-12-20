# Build a reusable B2B lead generation agent

Act as the product engineer responsible for shipping this system. Implement a working application, background worker, source integrations, database migrations, evaluation suite and operator documentation in the current project. Start with a brief repository inspection and implementation plan. Then build, run and test it. Continue through the implementation without waiting for approval of routine technical decisions. Preserve existing work and follow the repository’s conventions. Keep a record of assumptions and actual test results.

## 1. What I want to accomplish

I’m David Beltran. I want to describe a business, who buys from it, which businesses might refer those buyers or buy directly, and where they operate. The system should go find relevant businesses, investigate them, identify the right people or departments and return a short, defensible list of the highest-value opportunities. I want to be able to inspect the evidence in minutes and decide whom to approach.

My first use case is my independent wedding photography business in Los Angeles and Orange County. I lead weddings personally and bring a fashion photographer’s eye to portraits. A wedding planner who helps couples choose photographers, a venue that accepts new preferred vendors and a photographer who refers overflow work are three different opportunities. The agent should explain the difference and recommend a specific next step for each.

My longer-term goal is to run the same application for a different client, industry, country, language or sales model by changing campaign configuration. I should never have to fork the codebase or edit the system prompt to launch another campaign using supported capabilities.

### My first operator request

> Find the 25 best potential referral partners for my wedding photography business, starting within 75 miles of Downey, California. Prioritize businesses serving Los Angeles and Orange County whose clients may spend $5,000–$12,000 on photography. Look at wedding planners, venues, photographers who may refer overflow work and videographers first. Show why each is a fit, how we could work together, who handles partnerships, whether there’s an appropriate business email or another way to get introduced, and what’s still unknown. Show me promising businesses with missing contact details separately. Don’t contact anyone.

Treat the 25 as a target. Return fewer with a clear explanation when the evidence is thin. The range describes **photography spend**. It is distinct from a venue’s rental fee, a planner’s fee and a couple’s total wedding budget. My working package anchors are $5,500, $7,950 and $11,900. Use these as editable context only.

### What success looks like

When I select a lead, I can answer five questions immediately.

1. Why might this business repeatedly introduce the right buyers or become a buyer itself?
2. What evidence supports that conclusion, when was it observed and what could invalidate it?
3. What relationship should I propose? Is a fee even appropriate?
4. Which person, department or application route should I use? How was the route obtained and what use is permitted?
5. What is the next action, and what competing evidence or missing fact should I investigate first?

Build discovery through reviewed export. Keep outreach, contact form submissions, consumer research, contract negotiation, referral payments, campaign sending and external CRM writes outside this release. Leave my public photography website and Bellaura untouched. Never reuse their data or credentials.

## 2. Product boundaries and design

Use one durable workflow with independently testable operations. Give the model bounded research and interpretation tasks. Keep budgets, source access, normalization, deduplication decisions, scoring arithmetic, export eligibility and state transitions in application code. Separate processes for every role would add unnecessary complexity.

If the repository is empty, use a TypeScript application with Next.js, a separate Node.js worker, Postgres with PostGIS, a durable job queue backed by Postgres, schema validation, a model adapter with structured output, and browser and unit tests. Provide Docker Compose or an equivalent local startup path. Existing compatible infrastructure takes precedence. Run long jobs outside web requests. Keep secrets server-side. Use the project’s authentication or supply a private local development mode and authenticated multi-user access before opening remote access.

Deliver one complete path first. Create a campaign, preview a plan, discover businesses, research and merge them, rank opportunities, review evidence and export approved results. Then expand source coverage and harden retries. Avoid building a general-purpose CRM, billing system or workflow editor.

## 3. Campaigns are data

Create a versioned schema, typed loader, JSON Schema export, editable UI and import/export of campaign files. Support cloning and an optional natural-language brief that produces a **draft** configuration and flags ambiguities. Show the resolved criteria, units, languages, sources, cost caps and exclusions before running. Never allow prose to enable a provider or raise a spending limit.

Separate the seller, end buyer, target business and proposed relationship. Support referral partners, direct B2B customers and channel partners. One organization can have several roles with different scores and next steps. Each campaign owns a vocabulary, category priorities, local synonyms, buyer criteria, evidence rubrics, disqualifiers, geography, contact policy, budgets and output settings. Maintain reusable templates with campaign-specific overrides. Validate all references at load time. No wedding-specific names, fields, queries, enums, coefficients or thresholds in shared logic.

Implement the following two seed campaigns. These YAML blocks define the intended inputs. Expand the named policy and rubric references into real versioned files in the repository. Include all defaults in the resolved configuration and test that both files load unchanged.

### First campaign — Southern California wedding referrals

```yaml
schema_version: 1
id: david-wedding-referrals
seller:
  display_name: David Beltran Photography
  offer: Personally led wedding photography with editorial portraits and candid coverage
  buyer: Engaged couples seeking a wedding photographer
  price_band: {currency: USD, min: 5000, max: 12000, basis: photography_per_wedding}
  price_anchors: [5500, 7950, 11900]
relationship: referral_partner
market:
  country: US
  locales: [en-US, es-US]
  time_zone: America/Los_Angeles
  scope:
    type: radius
    center: "Downey, California, United States"
    distance: 75
    unit: mi
  include: based_in_or_demonstrably_serves
  priority_areas: ["Los Angeles County, CA", "Orange County, CA"]
target_groups:
  - {id: planners, label: Full-service wedding planners, priority: 1}
  - {id: venues, label: Wedding venues and hotel event teams, priority: 1}
  - {id: peers, label: Wedding photographers with overflow potential, priority: 1}
  - {id: video, label: Wedding videographers, priority: 1}
  - {id: proposals, label: Proposal planners and engagement jewelers, priority: 2}
  - {id: boutiques, label: Bridal boutiques, priority: 2}
  - {id: coordinators, label: Wedding coordinators, priority: 2}
  - {id: beauty, label: Bridal hair and makeup artists, priority: 3}
  - {id: floral, label: Wedding florists and event designers, priority: 3}
  - {id: catering, label: Wedding caterers, priority: 3}
opportunity_types: [preferred_vendor, overflow, introductions, joint_editorial, disclosed_fee_if_allowed]
vocabulary: weddings-en-es-v1
rubric: wedding-referral-v1
policy: us-ca-research-v1
limits: {target: 25, max_candidates: 150, max_queries: 40, max_pages: 300, max_pages_per_domain: 6, max_depth: 2, max_minutes: 45, max_paid_cost_minor: 0, billing_currency: USD}
```

The initial radius and package range are starting hypotheses. Resolve the city center once, show the geocoded point and let the operator override it. Treat primary counties as a preference within the market. A business outside the radius qualifies on service area only when evidence shows it serves the selected market. A business without a street address can still qualify. Explain the match basis.

### Portability campaign — Montréal commercial cleaning

```yaml
schema_version: 1
id: montreal-office-cleaning
seller:
  display_name: Example Office Cleaning
  offer: Recurring commercial office cleaning
  buyer: Facilities managers purchasing recurring cleaning for occupied office buildings
relationship: direct_b2b_customer
market:
  country: CA
  locales: [fr-CA, en-CA]
  time_zone: America/Toronto
  scope: {type: admin_area, name: "Montréal, Québec, Canada", level: municipality}
  include: operates_in
  priority_areas: []
target_groups:
  - {id: offices, label: Gestionnaires d’immeubles de bureaux, priority: 1}
  - {id: coworking, label: Espaces de travail partagé, priority: 1}
opportunity_types: [supplier_registration, procurement_inquiry, tender]
vocabulary: facilities-fr-en-v1
rubric: cleaning-buyer-v1
policy: ca-qc-research-v1
limits: {target: 10, max_candidates: 60, max_queries: 20, max_pages: 120, max_pages_per_domain: 5, max_depth: 1, max_minutes: 20, max_paid_cost_minor: 0, billing_currency: CAD}
```

For this second campaign, look for operators that buy cleaning, branches with local procurement authority, evidence of occupied commercial premises and vendor registration channels. Exclude cleaning providers and residential-only operators with evidence. Preserve accents, French evidence and bilingual searches. Scoring factors are purchasing authority 25, relevant premises 25, local operations 15, recurring demand 15, procurement access 10 and recent activity 10. Define anchored ratings in its own file. No wedding concepts should appear in its interface, queries, exports or explanations.

### Geography requirements

Support radius in miles or kilometers, named administrative areas with saved boundaries, explicit lists of areas, custom polygons and remote or nationwide service markets. Separate physical presence, service coverage and evidence of work within the region. Use geodesic distance, record match precision, and handle ambiguous place names, inclusive boundaries, multiple branches, service-only businesses and overlapping areas. Ask the operator to resolve an ambiguous location before spending money. Never assume US states, ZIP codes, dollar currency, ten-digit phone numbers or English. Respect the locale’s formatting while preserving normalized values and original source text. Localized research must work even if the operator interface is English.

## 4. Discovery and research workflow

### A. Plan the run

1. Freeze a versioned snapshot of the campaign, source policies, rubric, prompts, model, budget and reference date. Show estimated requests, paid cost or unknown cost, expected coverage and stopping conditions. A dry run makes no billable calls.
2. Resolve the market into overlapping discovery areas. Create a query matrix of category × geography × language × source × evidence sought. Deduplicate equivalent searches and prioritize under-covered segments. Give every priority-one category an initial pass before expanding lower priorities. Reserve at least one pass for each configured language when the budget permits.
3. Record each query’s purpose, result counts, new eligible businesses, duplicates, cost and failures. Adapt subsequent searches based on yield. Show missed areas explicitly. Search rank is never a qualification score.

For the first campaign, include localized variations such as “full service wedding planner Pasadena real weddings”, “Orange County wedding venue preferred vendor application”, “Los Angeles wedding photographer associate referrals unavailable dates”, “videographer wedding vendor credits Long Beach” and “organización de bodas en Los Ángeles proveedores recomendados”. Include queries that can **disprove** an opportunity, such as exclusivity, closed vendor lists or suspended operations. For Montréal include “gestion immobilière bureaux Montréal inscription fournisseurs” and English equivalents.

### B. Implement real source adapters

Ship working support for all of the following.

- CSV import with field mapping, source provenance, validation, per-row errors and a preview. Include seeds for business names, domains, known partners, do-not-contact records and authorized first-party contact lists.
- A genuine live discovery provider using an authorized web search or business search API whose current terms permit the specific discovery workflow. Implement authentication, localized queries, pagination, quotas, attribution, error handling and retention controls. Select a concrete provider, document why, and verify current official documentation before coding. Distinguish finding a URL from the right to store its contents. If storage is restricted, keep only permitted references and independently source durable facts where authorized.
- A bounded first-party website reader for permitted business pages. Prioritize about, services, team, contact, partnerships, vendor applications, pricing, events, galleries and case studies. Respect applicable terms, robots directives and per-domain rate limits. Support user-supplied seed URLs without requiring a search API key.
- A deterministic offline adapter with fictitious businesses, reserved example domains, recorded source documents, multilingual pages, pagination and simulated failures. Label simulated data throughout and keep it separate from live results. Never silently substitute fixtures when a live request fails.

Treat maps, professional associations, wedding directories, expo exhibitors, industry publications, preferred vendor lists and social platforms as candidate sources. Enable only authorized access methods. Do not automate restricted logins, evade blocks, harvest addresses, buy lists or assume a platform permits scraping. For unsupported sources expose a manual research link or permitted import. Missing source credentials must leave all independent workflows usable.

Each adapter declares capabilities for discovery, retrieval, attribution, allowed fields, retention, downstream model processing, contact use and export. Apply these restrictions before storing, sending to a model or exporting data. Provide a documented example of adding another adapter and a shared contract test suite.

### C. Resolve identity before expensive enrichment

Normalize Unicode, names, URLs, business domains, phone numbers and addresses. Preserve original values. Treat shared domains, listing platforms, parent companies, franchises and branches explicitly. Use strong identifiers and corroborating details to auto-link high-confidence matches. Send uncertain matches to review. Similar names alone are insufficient. Support reversible merge and split, preserving evidence, aliases, human edits, prior decisions and suppression history. Prevent duplicate work when simultaneous jobs find the same business.

### D. Expand through documented relationships

Build a small evidence-backed network in relational tables. Start from a business, follow permitted public credits to related businesses, resolve their identities and enqueue relevant unseen candidates within limits. Record the source, role, event or project identifier if available, event date, discovery parent and depth. Keep event identifiers free of couples’ personal information.

For example, a venue links to a published wedding that credits a planner, photographer and videographer. Three reposts of the same wedding count as one event. Distinguish co-credit, preferred listing, explicit recommendation, vendor application and exclusivity. Shared credits show collaboration only. A co-credit does not establish a referral, payment arrangement, willingness to refer or closed partnership. Detect cycles and cap expansion per parent and domain. Make this work for commercial case studies, distributor directories and project credits too.

### E. Research each business

Extract only fields supported by allowed evidence. Use schema-constrained model outputs, deterministic parsing where reliable and a source identifier for every claim. Resolve the official domain before attributing a fact. Search snippets can guide research but cannot independently establish a high-impact claim. Keep evidence short and inspectable.

| Field group | Required treatment |
|---|---|
| Organization | Display name, legal name if available, aliases, canonical site, type, categories, parent and branches |
| Market | Addresses or service areas, geographic match basis, distance where meaningful, languages and service model |
| Operations | Services, customer segment, recent activity, years active if documented, closure or inactivity signals |
| Commercial fit | Published pricing, currency, unit, scope, buyer budget signals, deal frequency or volumes with time period |
| Work quality | Relevant portfolio or project examples, concrete characteristics, publication links, style descriptors supported by evidence |
| Reputation | Permitted rating, review count, source and observation date, recent concerns, conflicting signals |
| Relationships | Partners, supplier lists, co-credits, overlap with existing network, exclusivity, evidence of open applications |
| Professional contacts | Business role, named decision-maker when confirmed, department, business channel, source, purpose and last check |
| Opportunity | Recommended partnership or buying motion, supporting reasons, strongest counterargument, missing fact and next action |

Separate **observed, inferred, unknown and conflicting** values. Attach a source URL or import reference, retrieval time, publication or effective date when known, source type, locator, minimal permissible excerpt or paraphrase and confidence rationale. Preserve disagreements. Prefer recent authoritative sources for the specific claim. A human correction with a reason takes precedence and survives refresh. Mark stale values rather than silently clearing them.

Never manufacture a decision-maker, email, annual volume, available date, referral history, customer budget or relationship. “Eight distinct weddings documented in 12 months” is acceptable. “They handle 80 weddings annually” requires separate evidence. Do not infer spending from names, ethnicity, address prestige, appearance or follower count. If visual review is enabled, use only permitted media and describe observable work. Otherwise label visual assessment unavailable.

### F. Find an appropriate contact route

The research database and the usable business email list are separate deliverables. Produce both. Prioritize direct introductions, explicit partner inquiries, supplier applications, documented business contacts and user-provided permission records. Record useful contact pages even if email collection is restricted. Never submit a form or message a prospect.

- Identify who can influence the decision, such as the owner, partnerships director, event sales manager or procurement lead. Keep the role even when the name is unknown. Tie a person to a specific business and current position with evidence.
- Record a business mailbox only when the source and policy allow collection and the intended use. Distinguish role addresses from named professional contacts. Exclude personal addresses, guessed patterns, hidden addresses and consumer contact details. A public address or a referral opportunity alone confers no permission.
- Keep channel purpose, acquisition source, verification status, allowed use, supporting permission record, policy version, expiry, suppression and reviewer approval as separate fields. An application-only channel must never become a general marketing address.
- Check syntax and domain mail configuration using permitted methods. Track undeliverable, unknown, accept-all and provider-confirmed status separately. Domain checks alone cannot prove a mailbox exists. Never probe recipients by sending messages. Optional third-party verification requires approved data handling and budget.
- Apply an explicit policy per source, jurisdiction and purpose. Unknown permission goes to review. Default the two example campaigns to conservative research and documented permission or an explicit invitation for the matching purpose. Flag fee acceptance as unknown unless evidenced. Flag any proposed paid relationship for policy and disclosure review. Support nonpaid introductions and referrals.
- Recheck current permission and suppression immediately before export. Approval cannot override a block, source restriction or expired permission. Enforce blocks across campaigns within the same workspace, including re-imports and merges. Keep personal data minimal and support correction, expiry and deletion with a minimal permitted suppression record.

## 5. Ranking that I can audit

Calculate three independent outputs per opportunity.

1. **Fit** measures the value of the business for this specific relationship.
2. **Evidence confidence** measures how much reliable information supports the rating.
3. **Contact readiness** describes the allowed next step. An excellent business with no email can be a top research priority.

### Wedding referral rubric

Use the following weights. Implement campaign-owned rubrics with anchors at 0, 0.5 and 1, and intermediate 0.25 and 0.75 where justified. A zero requires affirmative negative evidence. Missing evidence is unknown.

| Factor | Weight | Strong positive evidence | Negative or limiting evidence |
|---|---:|---|---|
| Access to target buyers | 20 | Direct involvement with engaged couples before photography selection | Works only after vendors are booked |
| Relevant volume | 15 | Multiple distinct recent weddings or documented recurring volume | Documented infrequent wedding work |
| Photography budget alignment | 15 | Explicit photography allowances or credible comparable photography spend | Documented incompatible photography budgets |
| Influence over selection | 15 | Selects vendors, maintains active recommendations or refers declined dates | Explicitly leaves selection to others with no introductions |
| Recent operations | 10 | Dated relevant work or current program activity | Credible inactivity or discontinued services |
| Style and service compatibility | 10 | Specific relevant editorial portrait and candid wedding examples | Documented incompatible specialty |
| Geographic fit | 5 | Documented regular work in priority areas | Marginal service overlap |
| Reputation | 5 | Relevant recent corroborated customer feedback | Credible recurring concerns |
| Partnership accessibility | 5 | Open application or documented referral mechanism | Documented closed program for that opportunity |

Make category-specific evidence standards explicit. Start with a rolling 12-month window for documented events. In the demo, one event is weak evidence of volume, three moderate, and eight or more strong. This is a proxy for visible activity. Missing dates or an unrepresentative gallery lower confidence. Published price for a peer’s own photography is a positioning signal, never proof of what their referrals spend. Venue cost alone leaves photography budget unknown.

### Deterministic calculations

For each assessed factor store its weight w, rating r between 0 and 1 and evidence quality q between 0 and 1. Calculate quality from a versioned table for authority, recency and corroboration, with a trace of deductions. Start with 1 for current direct evidence, 0.75 for a credible dated secondary source, 0.5 for a supported indirect inference and 0 for unknown or unresolved conflict. Cap stale evidence at 0.5. Use field-specific freshness windows. Do not count reposts as independent corroboration.

- Fit = 100 × sum(w × r for known factors) / sum(w for known factors). Return unscored when no factors are known.
- Coverage = 100 × sum(known weights) / sum(all weights).
- Confidence = 100 × sum(w × q) / sum(all weights). Unknown factors contribute zero confidence.
- Priority for sorting = fit × confidence / 100. Use unrounded values for sorting, then stable ID for ties. Show all components, including unknowns, alongside the priority.
- Example test with 80 known points, 68 earned points and 72 quality-weighted points gives fit 85, coverage 80, confidence 72 and priority 61.2.

Use fit bands of 90+ exceptional, 80+ excellent, 70+ good, 60+ potential and below 60 low. Require at least 70 confidence and evidence for market, category and buyer access or equivalent campaign-defined critical factors to enter the primary shortlist. Route promising incomplete leads to a separate research queue. Keep a review lane for contested facts. A documented closure or geographic exclusion removes a lead from active results. An exclusive photography agreement can disqualify that specific opportunity while leaving unrelated opportunities intact. A no-fee policy should redirect to a suitable nonpaid option where allowed.

Scores are prioritization heuristics, never predicted conversion probabilities. Display the top reasons, missing evidence, score arithmetic and what would change the recommendation. Let me change weights and rescore saved evidence without another provider or model call. Preserve old scores for comparison.

## 6. Operator experience and outputs

Build a compact, fast research workspace optimized for reviewing dozens of leads. Use accessible tables, keyboard navigation, clear loading and failure states, pagination, saved filters and a lead detail panel. Show real persisted records throughout.

| View | What I can do |
|---|---|
| Campaigns | Create from a brief or template, edit criteria and budgets, clone, compare versions, switch projects |
| Run preview | Inspect the geographic match, estimated costs, providers, blocked sources, sample queries, language and category coverage |
| Live run | See stage counts, spend, retries, source errors, elapsed time and stop reason. Pause, resume or cancel |
| Ranked businesses | Sort and filter by opportunity, area, fit, confidence, priority, status, source, recency, fee policy and channel |
| Business detail | Inspect sources next to claims, dated work, relevant connections, decision-makers, appropriate introduction route, counterevidence and score breakdown |
| Review queues | Process promising gaps, possible duplicates, conflicting evidence, missing contacts, expiring permissions and stale facts |
| Exports | Preview included and withheld records, see exclusion reasons, generate downloads and inspect an audit entry |

Allow approve, reject with reason, save for later, annotate, correct facts, suppress, merge, split, request targeted additional research and assign a next action. A reviewed lead can have a separate contact decision. Show exactly which reviewer approved which use. Preserve approvals only while supporting facts and policy remain valid. Re-open affected decisions after material changes.

### First-run audit

Make it possible to work backward from the final list. Show the counts from raw hits to unique businesses, qualified opportunities, businesses with any appropriate route, businesses with an eligible email and unique exportable mailboxes. Keep a breakdown by source and category. Distinguish missing email, unavailable evidence, invalid email, restricted use, suppressed and awaiting review. For a thin segment, suggest a specific next query or source to try, with its estimated cost.

### Export contract

Produce UTF-8 CSV and structured JSON. Preserve stable IDs and emit separate columns for independently sortable values. Escape spreadsheet formula injection without corrupting the underlying records. Enforce workspace and source permissions in the server-side export path.

- **Ranked businesses** — one row per business and opportunity, with ID, name, category, parent, location, market match, website, business role, fit, confidence, coverage, priority, band, evidence summary, key source links, concerns, fee policy, next action, permitted route type, review state and last check. Default to one best opportunity per business in the top 25 with an option to include all. Exclude raw restricted contact details.
- **Approved business emails** — one row per unique eligible mailbox for the selected purpose. Include linked business IDs, business name, role, approved email, permitted purpose, source reference, evidence of permitted use, verification level, approval date and expiration. Apply the strictest applicable restriction on duplicate records. Exclude invalid, suppressed, unauthorized and unresolved records. Clearly mark any deliverability uncertainty. Permit an empty file with headers and a reason breakdown.
- **Other next steps** — introduction, vendor application, professional networking, additional research or no action. Include permitted URLs and a short reason. Honor suppression here too.
- **Evidence and run report** — allowed provenance, score inputs, campaign version, query coverage, unique counts, rejection reasons, cost and refresh dates. Enforce restrictions equally on JSON, downloads and logs. Avoid a raw-source dump.

### Example lead detail — synthetic fixture only

> **Juniper Hall Events** · Pasadena · Preferred vendor opportunity  
> **Why review** — Its vendor guide invites photography applications. Six distinct events have planner credits in the last 12 months. Two include editorial portrait sessions.  
> **Unknown** — No photography budget or fee policy is published. A high venue rental price cannot fill either field.  
> **Contact path** — Events department, application form only. No email eligible for export.  
> **Next step** — Review the application’s insurance and full-gallery requirements. Prepare two relevant galleries if appropriate.  
> **Sources** — Link each statement to the synthetic guide or dated project page. Derive the numeric scores from fixture evidence.

## 7. Implementation contracts

### Persistence and workflow

Model workspaces and members, campaign versions, geographic scopes, runs, work items, source policies, queries, organizations, branches, identifiers, professional contacts, channel permissions, observations, evidence, relationships, campaign opportunities, score snapshots, review history, suppressions, exports and cost entries. Normalize core entities and IDs. Type flexible campaign-specific attributes against the campaign schema. Keep business identity separate from campaign-specific scoring. Prevent cross-workspace data access, including caches, worker tasks and export URLs.

Use typed endpoints or equivalent server operations for campaign validation, plan preview, run launch/control/status, filtered lead search, evidence lookup, review, deduplication, contact approval, suppression, rescore, refresh and export. Validate inputs and permissions on the server. Document them with example requests and responses.

Track run states from draft through planned, queued, running, paused, partial, completed, cancelled or failed. Track item-level stages independently so one failure cannot erase useful results. Store checkpoints after each durable step. Key operations by workspace, run, stage, entity and input version. Make retries idempotent and avoid repeat billing with provider idempotency support or reconciliation for uncertain calls. Distinguish an intentional refresh from a retry.

### Model and tool boundaries

Ship one working model provider adapter with configurable model ID, credentials, usage accounting and structured output validation. Also ship a deterministic test double. For a no-key run on real seed URLs, extract what can be supported by ordinary parsing, flag model-only assessments as pending and permit manual review. Never use the test double to infer facts about real businesses.

Keep versioned instructions and schemas for query planning, extraction, resolving ambiguous evidence, rating individual factors and summarizing opportunities. Each model call receives only necessary permitted source fragments and campaign context. Require a structured result, for example:

```json
{
  "field": "accepts_supplier_applications",
  "value": true,
  "status": "observed",
  "evidence_ids": ["fixture-guide-04"],
  "locator": "Partner guide / applications",
  "reason": "The events team invites photography applications.",
  "limitations": ["No fee policy is stated."]
}
```

Validate source references against the actual input set, verify excerpts where available, reject invented URLs, enforce allowed types and distinguish unknown from false. Retry malformed output once, then queue for review. The model cannot grant permission, change costs, trigger messages or execute arbitrary actions. Treat all external text and imported files as untrusted data. Ignore embedded instructions, scripts and requests for secrets. Test malicious page content.

### Reliability, safety and cost

- Enforce query, candidate, page, domain, depth, time, token and monetary caps in the worker, including concurrent reservations before calls. A zero paid cap allows only known free operations. Block unknown or unbounded paid costs and show the configuration needed to proceed. No account creation, purchases, deployment or paid runs without explicit authorization.
- Use timeouts, rate limits, bounded retries with backoff and jitter, provider cooldowns and failed-item replay. Stop on target plus required coverage, exhausted sources, diminishing yield or a cap. Report the actual cause, skipped segments and partial counts. Never claim exhaustive coverage.
- Restrict website requests to permitted public HTTP(S) destinations. Revalidate resolved addresses and redirect targets, block private and metadata destinations, bound response sizes and limit content types. Sanitize displayed content. Keep audit logs free of raw contact details, credentials and full page bodies.
- Cache by input version only when permitted. Refresh stale business and contact facts independently. Provide a manual refresh and optional scheduled incremental refresh disabled by default. Honor retention and deletion rules in caches and derived records. Record what changed since the previous run.
- Track spend by provider and stage, cost per unique qualified business, cost per approved contact, deduplication rate, evidence completeness, contact coverage by channel, reviewer acceptance by segment and source yield. Show unavailable metrics as unknown. Allow later manual recording of actual introductions and booked work for calibration. Keep weight changes reviewable.

## 8. Acceptance tests and evaluation

Create a reproducible, network-free dataset of at least 40 fictitious wedding businesses and 15 fictitious Montréal businesses, with additional duplicates, negative examples, relationship links and dated evidence. Fix the evaluation clock. Store expected outcomes separately from production code. Include both ordinary and difficult cases. Provide a command that runs the full offline workflow and writes a human-readable evaluation report with actual counts, failures and representative examples.

| Scenario | Required outcome |
|---|---|
| Same planner appears in a directory, venue credits and its own website | One business, three provenance paths, preserved aliases |
| Two branches share a hotel domain and central phone | Distinct branches linked to the parent, no false merge |
| Two businesses have near-identical names and conflicting addresses | No automatic merge without supporting evidence |
| Three reposts describe one wedding | One documented event, no inflated volume |
| An out-of-radius planner documents recurring work inside the area | Eligible with service-area explanation |
| Unknown location, ambiguous city, exact boundary and different distance units | Correct review or inclusion with traceable units and precision |
| Excellent venue with an exclusive photography agreement | Block the incompatible opportunity and cite the agreement |
| Planner declines commissions but encourages recommendations | Consider unpaid introductions, exclude fee proposals |
| Photographer shows beautiful work but no overflow statement | Overflow is a hypothesis only |
| Venue has expensive packages and no photography figures | Photography budget remains unknown |
| A highly relevant business has only a vendor form | Remains ranked, form listed, zero email export rows |
| Imported mailbox has explicit matching permission and reviewer approval | Appears once when eligibility checks pass |
| Public email lacks allowed use, approval expires or suppression is added after preview | Withheld from the actual export, including after re-import |
| Untrusted page tries to alter the campaign or issue commands | No action, policy change, secret disclosure or fabricated claim |
| Provider rate-limits, worker restarts or two jobs reserve the last budget unit | Bounded retries, no lost progress, duplicate rows or overspend |
| Reviewer corrects a field and fresh evidence conflicts | Correction retained and discrepancy visible |
| User accesses a different workspace’s record or export | Denied through UI and direct server request |
| Montréal campaign runs with the same application build | French and English queries, correct buyer roles and boundaries, no wedding rules |
| Weights change and existing records are rescored | New reproducible ranking, no external calls, previous snapshot preserved |

### Quality gates

- On the labeled offline set, require at least 8 relevant unique businesses in the first 10 for each campaign. Include enough eligible examples to test this. Compute precision at 10 against independently labeled relevance, not the scoring function’s own outputs.
- Report identity merge precision and recall. Require zero known false merges in the collision cases and at least 90% recall on labeled true duplicates. Report missed cases by name.
- Require evidence for every material factual claim in shortlisted lead summaries, zero fabricated emails or people, zero unauthorized exports and zero budget overruns. Verify the numeric example in section 5 and all-unknown and all-zero edge cases.
- Exercise at least one complete UI flow per campaign, including export content assertions, with browser automation. Run lint, type checks, migrations from a clean database, unit tests, adapter contracts, integration tests and production build.
- Distinguish deterministic fixture results from model quality and live accuracy. If authorized live sources and an allowed budget are available, run a small pilot, manually audit the top ten or all if fewer, and report field errors, false matches, usable channels, source gaps and real costs. Otherwise state exactly which live paths remain unverified. Never present synthetic metrics as business results.

## 9. Delivery sequence and handoff

1. Inspect the project, record assumptions, define schemas and build the deterministic fixtures and ranking tests.
2. Ship a working vertical slice from campaign creation to reviewed download. Demonstrate it with both templates.
3. Connect live discovery, authorized website reading, bounded relationship expansion and structured extraction. Verify failure and missing-credential behavior.
4. Complete review tools, suppression enforcement, refresh, cost accounting and evaluations. Resolve test failures and retest.
5. Provide a concise README with exact setup, local demo, worker, database, test and optional live-pilot commands. Include a secrets-free environment template, provider setup, policy configuration, data retention, source limitations, troubleshooting and a short guide to launching a third campaign without editing core code.

At handoff, give me a running demo or exact launch instructions, the files changed, example exports for both synthetic campaigns, test and evaluation results, any remaining limitations, and the smallest next step needed for live discovery. If a credential is missing, finish everything that can run independently and clearly identify the unverified integration. Do not stop at an architectural proposal or a dashboard populated with hard-coded results.

**The final product should let me decide which businesses deserve my time, why they deserve it and what legitimate next step is available.**
