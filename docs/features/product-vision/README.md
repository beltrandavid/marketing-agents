# Product Vision

Start through the **Documentation Guide** (currently found at [docs/README.md](../../README.md#task-router)). Back to **Features Documentation Index** (currently found at [docs/features/README.md](../README.md)).

This is the intended design of the whole system as agreed on 2026-12-20. It is a direction, not a description of implemented behavior. The **Marketing System Foundation** initiative (currently found at [docs/work/marketing-system-foundation/README.md](../../work/marketing-system-foundation/README.md)) owns what is being built now.

## Goal

An agency runs this system to market client businesses end to end: understand the business, find and win customers and referral partners, convert and retain them, and learn from measured results. The first tenant is the owner's wedding photography business. Target clients after that are service businesses and tech startups.

## Design principle

Split the system by capability, not by channel or funnel stage. Channels (email, ads, social, listings) are adapters. The CRM, consent, events, and spend are deterministic services.

- **One writer per shared object.** Only Discovery creates prospects, only Lifecycle moves a customer's lifecycle stage, only Strategy writes the plan. Others propose changes through events.
- **One owner per kind of external action.** Each gateway action type has exactly one agent allowed to request it, and the Action Gateway executes it after checking consent, budget, policy, and approval:
    - Each contact has exactly one sending owner at a time, stored on the contact. By default it follows the contact's recorded state, as below. An operator can set it explicitly; that override wins over the state rule, is recorded as an event, and leaves conversion and opt-in history unchanged.
    - `send.prospect` (one-to-one messages, including replies to inquiries, to a contact with no recorded conversion and no nurture opt-in): Conversation.
    - `send.customer` (messages to a contact with a recorded conversion or a nurture opt-in): Lifecycle. A contact moves from Conversation to Lifecycle when the first conversion or opt-in is recorded, and moves back only by an operator action. Lifecycle hands a subscriber's sales reply to the operator, not to Conversation. Until the Lifecycle agent ships, `send.customer` has no agent owner: those contacts get no automated sends, and their messages and replies go to the operator.
    - `spend.ads` (creating, raising, or reallocating ad budgets): Paid Media.
    - `publish.content` (new posts and new pages): Organic Search and Content. `publish.reply` (public replies and listing edits): Presence. `site.change` (edits and experiments on pages that already exist): Funnel and Experimentation.
    - Data-vendor credits and model tokens are internal costs, not gateway actions: the cost meter caps them per tenant, agent, and run.
- **Agents talk through the store and events**, such as `prospect.qualified` and `touch.replied`, not by chatting with each other. The orchestrator is a durable workflow engine, not a manager model.
- **When to make something an agent:** no judgment means code; judgment without its own permissions, data, or evaluation means a mode of another agent; its own contract, evaluation, and permission profile means an agent.

## Platform services (code, not agents)

| Service | Responsibility |
| --- | --- |
| Entity store and identity resolution | Organizations, people, contact points, leads, customers, orders. Rule-based merge plus a review queue. Field-level provenance. |
| Consent and suppression ledger | Per contact point and purpose: consent basis, source, jurisdiction, opt-outs, bounces, complaints. Every send checks it. |
| Event and touchpoint log | Append-only record of every touch, web event, conversion, and spend, tagged with campaign and experiment. |
| Action Gateway | The only path to external effects. Enforces consent, budget, rate limits, send windows, approval, idempotency. Dry-run and kill switch. |
| Measurement and attribution | Tracking plumbing, UTM generation, conversion definitions, offline conversion upload, attribution math. |
| Policy and budget engine | Caps per tenant, channel, and campaign; sending ramps; jurisdiction rules; banned claims; autonomy levels. |
| Approval inbox | Human review with diffs, batch approve, approve-with-edit, escalation. |
| Web fetch and crawler | Robots-aware, rate-limited, cached fetcher with a per-source terms registry and snapshot hashes. |
| Knowledge and asset store | Brand kit, approved claims, testimonials with permissions, past campaigns, learnings. |
| Cost meter and evaluation harness | Model, data-vendor, and ad cost per agent and tenant; golden sets and regression gates. |

## Agent roster

| # | Agent | Layer | Responsibility | External actions |
| --- | --- | --- | --- | --- |
| 1 | Onboarding and Business Understanding | Strategy | Interview, site crawl, and history ingestion into the Business Profile, Brand Voice, offers, and conversion definitions. | None |
| 2 | Research (market, competitor, voice of customer) | Strategy | Cited findings on objections, customer language, competitor offers and ads. | None |
| 3 | Strategy and Planning | Strategy | Positioning, audience specs, offers, channel mix, budget split, KPIs. | None; plans and budgets need approval |
| 4 | Prospect Discovery | Acquisition | Find, enrich, score, and evidence organizations and people matching an audience spec, including referral partners. | None; data-vendor credits are capped by the cost meter |
| 5 | Paid Media | Acquisition | Campaign structure, audiences, budgets, creative rotation, pacing. Bidding left to platforms. | Spends; launches and increases need approval |
| 6 | Organic Search and Content | Acquisition | Keyword strategy, briefs, audits, content calendar, publishing. | Publishes, with approval |
| 7 | Presence, Listings and Reputation | Acquisition | Maps and directory listings, review requests and replies, social mentions. | Public replies; negative-review replies always approved |
| 8 | Partnerships, Affiliates and PR | Acquisition | Referral partners, affiliates, influencers, press, events. | Outreach through Conversation |
| 9 | Conversation | Conversion | Single owner of one-to-one messaging to contacts with no conversion and no nurture opt-in: outreach, inbound replies, qualification, booking, handoff. | Sends through the gateway |
| 10 | Funnel and Experimentation | Conversion | Landing pages, forms, lead magnets, experiment design and decisions. | Live site changes, with approval |
| 11 | Creative Studio | Conversion | Copy, images, scripts, ad variants grounded in Brand Voice, findings, and approved claims. | None |
| 12 | Lifecycle and Retention | Retention | Onboarding, post-purchase, win-back, upsell, referral and review asks, nurture, list hygiene. | Sends through the gateway |
| 13 | Analyst and Reporter | Measurement | Performance explanation, anomalies, reallocation proposals, client report. Numbers come from queries. | None |
| 14 | Compliance and Brand-Safety Reviewer | Governance | Checks every outbound asset for unsupported claims, regulated terms, jurisdiction and platform rules, PII, tone, invented facts. | None |

## Shared contracts

Every record carries `tenant_id`, its creator (agent and version, or a person), timestamps, and a version. Model-derived fields carry sources, confidence, and extractor. External facts carry a source URL and snapshot hash.

| Object | Purpose | Owner |
| --- | --- | --- |
| BusinessProfile | Business model, locations and service areas, jurisdictions, regulated flags, offerings, sales motion, order value, capacity, seasonality, conversion definitions, autonomy preferences. | Onboarding |
| BrandVoice | Voice traits, rated examples, approved and banned claims, testimonials with permission scope. | Onboarding |
| AudienceSpec | Kind (organization, person, household, partner), firmographics, roles, consumer attributes, geography, signals, exclusions, allowed channels, fit rubric, required evidence, volume. | Strategy (operator in the first release) |
| Offer | Value proposition, audiences, terms, call to action, lead magnet, landing page, claims used. | Strategy |
| Campaign | Objective, audiences, offer, channels, assets, budget, experiments, UTM scheme, status. Every touch and spend references one. | Strategy |
| Organization, Person, ContactPoint, Lead | Entities with provenance. A ContactPoint records how it was obtained, what use it permits, and whether it still works. A Lead carries stage, score with scorer version and evidence, and next action. | Discovery; Lead stage by Conversation |
| Employment, OrganizationRelationship | Who holds which role where, with function, seniority, decision role, and active status; typed links such as parent company and franchise. Together they form a tenant's account maps. | Discovery |
| EntityType layers | Field sets, role taxonomies, and fit defaults per industry, inherited by industry and adjusted per tenant. Industry layers are reviewed data files, not code; tenant layers are versioned contracts. | Admins (industry); operators (tenant) |
| Score, OutcomeSignal | Versioned scores per entity (fit, propensity) with confidence and breakdown; append-only outcomes imported from a tenant's own systems. | Scoring service; Import service |
| Consent | Append-only basis, purpose, channel, jurisdiction, evidence, expiry, revocation. | Gateway and inbound capture |
| Touchpoint and Event | Append-only record of actions and outcomes with campaign, experiment, asset, and gateway decision. | Gateway and Measurement |
| ActionRequest | Requested external action with rationale, evidence, cost, risk, review verdict, approval state, idempotency key, result. | Any agent with that permission |
| Experiment, Asset, ResearchFinding | Hypotheses and results; generated assets with lineage; cited findings (no evidence, no use in outbound copy). | Funnel, Creative, Research |

### Audiences for organizations and for consumers

One AudienceSpec serves both. An organization or partner spec becomes a prospect list. A consumer spec can produce platform ad audiences and named lists. Named consumer contacts come only from routes with a lawful basis: opt-in capture (forms, tools, lead ads), people who publicly ask for a recommendation (answered on that platform), consented lead marketplaces, and postal mail. The gateway blocks cold email, texts, and calls to consumers without consent.

## Default autonomy

Autonomy is set per tenant and action type, and earned from a track record.

| Action type | Default | Can graduate to |
| --- | --- | --- |
| Research, discovery, scoring, drafts | Automatic (internal only) | Stays automatic |
| First outreach to a new audience | Approve each | Approve batch after about 50 sends with few edits and no complaints |
| Replies to inbound inquiries | Approve each | Automatic from approved templates for known questions |
| Lifecycle and nurture flows | Approve the flow once | Steady-state sends run alone |
| New ad campaign or budget increase | Approve each | Never automatic |
| Pausing or lowering spend | Automatic within limits | Stays automatic |
| Public posts and listing edits | Approve each | Approve batch |
| Replies to negative reviews | Approve each | Never automatic |
| Live website changes | Approve each | Approve batch for test variants |

A complaint, a bounce spike, a compliance flag, or an operator override drops the level back automatically.

## Main risks

- **Deliverability:** outreach from a client's main domain can damage their everyday email. Use separate verified outreach domains, gateway-enforced ramps, verification before sending, auto-pause on bounces, and complaint suppression.
- **Legal and platform terms:** harvested emails, consumer cold contact, scraping restricted platforms, special ad categories, review and endorsement rules. Each source declares its lawful basis; consent is a hard gate; the reviewer checks all outbound.
- **Invented research:** every fact in copy cites a finding with a snapshot; low-confidence fields cannot be used for personalization.
- **Runaway spend and loops:** hard caps, agents may lower spend on their own but raise it only through an approved request, idempotency keys, circuit breakers, step limits.
- **Generic content and unmeasurable results:** voice-of-customer grounding, rated examples, experiments, verified tracking before paid launches.

Legal and sender-rule details were drafted from model knowledge on 2026-12-20 and must be verified against current sources before they gate behavior.
