# Agent Negotiator: does the marketing system's design fit?

Date: 2026-12-20. Copied from the project's research folder. On 2026-12-20 the owner chose to add the schema changes as a new migration in PG-03 and to add the two work items below; the design's Decisions record it. One point changed when planned: this system computes the propensity score from Agent Negotiator's imported outcomes, instead of importing a finished score, so one scorer can also use market signals and contact history. Reviewed: `videofactsai/marketing-agents` main plus open PR 2 (PG-02 schema), and `videofactsai/agentnegotiator` main (M2 S10 persistence schema and docs). Nothing was changed in either repository.

## Verdict

The architecture fits. Agent Negotiator becomes one more tenant, and both asks (car buyers, and a dealership contact database) map onto the existing Prospect Discovery, Paid Media and Funnel agents. The **data model in PR 2 is too thin for this use case** in five places, and "most likely to give a great discount" needs a new score type fed by Agent Negotiator's own negotiation results. None of it needs Neo4j.

## What Agent Negotiator already has

Agent Negotiator is a buyer-side car negotiation product. A buyer enters a brief, gets a ranked shortlist of real dealer inventory (MarketCheck), approves vehicles, and the dealers' representatives are invited into a negotiation room where they post discounts. Its Postgres schema already holds:

- `car.dealership` (name, domain, city, state, ZIP, do-not-contact, provenance) and `car.dealership_source_ref` (MarketCheck dealer IDs).
- `car.dealer_representative` and `car.dealership_membership` (role representative or manager, verification level, active/revoked).
- `car.discount_amendment` (opening, improvement, correction, withdrawal; discount in USD; the representative who made it) and `car.room_outcome` (selected dealer, winning amendment).
- `car.listing_observation` (advertised price over time, availability).

That discount history is the best possible input for "which reps and dealerships give the best discounts". Its docs also say real dealer outreach (S7) is not yet authorized there, so the marketing system would be the first thing to contact dealers for real.

## Mapping the asks to the design

| Ask | Where it lands | Fit |
| --- | --- | --- |
| Find US consumers interested in buying cars | Paid Media (in-market auto audiences), Organic Search, Funnel (Agent Negotiator's own sign-up as the opt-in) | Fits, with the existing rule: named consumer lists only via lawful routes (opt-in, public requests, consented marketplaces, postal). Calls and texts to buyers need prior express written consent under the TCPA. |
| Quality database of sales, marketing and decision-maker contacts at US dealerships | Prospect Discovery (WI-06, WI-07) | Fits the pipeline; the schema needs the changes below. Scale is modest: 18,398 franchised rooftops at the end of 2025 (Urban Science), plus independents. |
| Repeatable "contacts by type and decision makers for a given company" | A generic account map: people at an organization grouped by function, seniority and decision role | Business-agnostic, also useful for the agency tenant. Needs a role taxonomy. |
| Whether contacts are active | Employment status plus contact-point verification plus organization status | Not modeled today. |
| Which reps and dealerships are most likely to give a great discount | New "propensity" score from negotiation outcomes and market signals | Not modeled today. |

## Gaps in PR 2's schema

1. **One person, one organization, one free-text title.** `people.organization_id` and `people.role_title` cannot express that a rep moved dealers, holds roles at two rooftops, or is a decision maker. Proposal: an `employments` table (person, organization, raw title, normalized function, seniority, decision role, status active/departed/unknown, first seen, last verified, ended at, provenance). "Active" means seen on a current source within a freshness window.
2. **No organization hierarchy.** Dealer groups own many rooftops, and rooftops hold OEM franchises. Proposal: an `organization_relationships` edge table (from, to, kind such as `parent_of` or `franchise_of`, valid from/to, provenance).
3. **No location or status on organizations.** PostGIS is in the stack but organizations have no address, point or open/closed status. Proposal: address, `geography(Point)`, status, last verified.
4. **Contact points have consent but no deliverability.** Proposal: verification status (unverified, valid, risky, invalid, bounced), last verified, verifier. Kept separate from consent and suppression.
5. **Review queue only handles organizations, and only one score per lead.** Person merges (same rep, name variants, two rooftops) need review too. Proposal: allow `person` in `entity_review_items`, and add a `scores` table (entity, scorer name, version, value, confidence, breakdown) so one entity can carry a fit score and a discount propensity side by side.

Role names (dealer principal, GM, general sales manager, internet sales manager, F&I, marketing director) belong in the tenant's AudienceSpec, mapped to the generic function, seniority and decision-role fields. Shared code stays industry-free.

## Discount propensity

- **Who owns it:** Agent Negotiator owns the outcome data, so it should compute the score and send it to the marketing system as an imported signal. That keeps one writer per object. An `external_refs` table (system, external id, entity) links the two, mirroring Agent Negotiator's `dealership_source_ref`.
- **Inputs:** per rep and per dealership, how often they join, opening discount versus advertised price, improvement after competition, win rate; plus market signals that work before there is history: days on market and price drops from listing observations, inventory size, month and quarter end.
- **Method:** deterministic and versioned, per the architecture rules. Shrink small samples toward dealership, group and brand averages so one lucky deal doesn't put a rep at the top. Show the evidence behind each score.
- **Cold start:** until there are enough negotiations, the score runs on market signals only, at the dealership level.

## Is Neo4j a good fit?

Not now. Neo4j is a graph database rather than a relational one, and it shines on deep, variable-length path queries and graph algorithms. This data is a shallow graph: group, rooftop, person, contact point, a few hops at most, at well under a million people. Postgres handles that with edge tables, indexes and recursive CTEs.

Adding Neo4j would mean a second datastore to host and pay for, keeping it in sync with Postgres, and re-enforcing tenant isolation, consent and provenance in a second place. The design keeps those in one Postgres on purpose, and DBOS workflows already live there. Apache AGE (a graph extension for Postgres) is not on Neon's supported extension list, so it isn't an in-place option either.

The cheap insurance is to model relationships as explicit edge tables now (items 1 and 2 above). If path queries or graph algorithms become important later, such as mapping how reps move between dealer groups, a read-only Neo4j projection can be fed from the event log without redesigning anything.

## Other things to settle

- **Sources for dealership contacts:** dealer websites' staff pages (common on dealer site platforms), state dealer-license lookups for whether a dealership is still licensed, OEM dealer locators (terms vary), MarketCheck's dealer data (already integrated in Agent Negotiator), and a low-cost data vendor within the $100/month cap. No LinkedIn scraping. Google Places allows storing only place IDs long term.
- **Privacy:** California's privacy law has covered business contact data since the B2B exemption ended on 2023-01-01, so dealership staff in California get notice and deletion rights. Ranking individual reps should rely only on observed negotiation behavior, with evidence shown.
- **Tenant boundary:** as a tenant, Agent Negotiator's dealer database stays private to it. Sharing it with the car-dealership test tenant or any other tenant would need a separate reference-data layer and licensing review.

## Proposed next steps

1. Add the five schema changes as a new additive migration in PG-03, so PG-02 can merge as is.
2. Add two work items: account maps and contact freshness (WI-06/07 scope), and imported outcome signals with a propensity score.
3. Agree with Agent Negotiator's owners on the export of discount outcomes and on when real dealer outreach is allowed.

Sources: [Urban Science 2025 year-end count via Auto Remarketing](https://www.autoremarketing.com/ar/analysis/dealership-count-steady-in-2025-but-change-is-still-ahead-urban-science-says/), [Neon supported extensions](https://neon.com/docs/extensions/pg-extensions).
