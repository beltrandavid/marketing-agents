---
id: WI-11
title: Conversation agent sends outreach and answers inquiries by email
status: planned
tier: mvp
owner: unassigned
delivery_group: PG-05
requirements: &id001
- REQ-012
depends_on:
- WI-10
required_reading:
- ../kickoff.md#req-012-the-conversation-agent-runs-one-to-one-email
- ../design.md#the-first-loop
tests:
- id: WI-11-T01
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-11-T01
- id: WI-11-T02
  requirements: *id001
  kind: integration
  selector:
    runner: vitest
    name: msf WI-11-T02
- id: WI-11-T03
  requirements: *id001
  kind: manual
evidence: []
---

# WI-11: Conversation agent sends outreach and answers inquiries by email

## Current state

- **Blockers:** Partial. Live sending (WI-11-T03) waits on buying the first outreach domains, mailboxes, and the Instantly account. Sequencing, reply handling, and handoff can be built and tested in dry-run.
- **Next action:** Wait for this item's group to be selected; then read the required reading and write the first failing scenario test.
- **Required reading:** Read the ordered metadata links before implementing.

## Who

Conversation agent; operators approve and receive handoffs. Owner unassigned.

## What

Delivers REQ-012: sequences to approved prospects, inbound inquiry replies, qualification, meeting proposal, handoff packet; single owner per contact. Sends only from the tenant's own warmed outreach domains, within each mailbox's daily cap.

## When

After WI-10. Live sending waits on outreach domains.

## Where

Planned: `apps/worker/src/agents/conversation/`.

## How

Replies stop sequences. Threads link to the event log.

## Testing

### WI-11-T01: A contact cannot be in two sequences

- **Preconditions/input:** A contact already in a sequence.
- **Action:** Start a second sequence.
- **Expected result:** Refused with a reason.
- **Implementation/location:** Vitest. Selector name: `msf WI-11-T01`.

### WI-11-T02: A reply stops the sequence and drafts a response

- **Preconditions/input:** An active sequence and a fake inbound reply.
- **Action:** Deliver the reply event.
- **Expected result:** Remaining steps cancel; a reply draft goes to approval.
- **Implementation/location:** Vitest. Selector name: `msf WI-11-T02`.

### WI-11-T03: Both first tenants send and hand off

- **Preconditions/input:** Both first tenants (wedding partners and agency prospects), each with approved recipients and a test inbox.
- **Action:** For each tenant, run a small approved batch and reply from the test inbox.
- **Expected result:** For each tenant, messages arrive threaded; the reply is qualified with a recorded qualification result; a meeting proposal is sent; and a handoff packet with the qualification and the proposed meeting reaches the operator.
- **Implementation/location:** Manual run by the owner.

## Delivery

- **Implementation:** Not started. Delivery group: PG-05.
- **Pull request:** Not opened yet.
- **Acceptance verification:** Not run; `evidence` owns revision-specific results.
- **Deployment/release:** Local development until the slice deploys to Vercel (console), Railway (worker), and Neon (Postgres).
- **Documentation:** Update the affected feature entry when delivered.
- **Remaining limitations:** None beyond the open decisions in the kickoff.
