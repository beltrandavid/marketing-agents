# Infrastructure research: worker host, database, and outreach email

Researched 2026-12-20 from vendor pages; prices and policies change, so re-check before buying. The owner approved this setup on 2026-12-20; the design's Decisions record it.

## Recommendation

| Component | Choice | Why | 3 tenants | ~20 tenants |
|---|---|---|---|---|
| Web console | Vercel (decided) | Already chosen | ~$20/mo | ~$20–40/mo |
| Worker | Railway (fallback: Fly.io) | Always-on container, enough RAM for headless Chromium, usage billing, low ops | ~$20–30 | ~$50–80 |
| Database | Neon, Postgres 17 + PostGIS 3.5 | PostGIS supported, branch per Vercel preview, no minimum | ~$20–40 | ~$80–90 |
| Durable workflows | DBOS Transact (MIT, free) | Runs inside the worker; Conductor ($99/mo) optional later | $0 | $0–99 |
| Sequencer and warmup | Instantly Growth, later Hypergrowth or Smartlead Pro for webhooks | Built for cold outreach; shared warmup network; API for replies | $47 | $107 |
| Outreach mailboxes | Low-cost SMTP/IMAP mailboxes (~$2.50) or Google Workspace ($7) per tenant | Isolated per tenant | ~$38 | ~$250 |
| Outreach domains | Cloudflare Registrar API + DNS (fallback: Porkbun API) | Register and set SPF/DKIM/DMARC by API | ~$6 | ~$35 |
| Main-domain email | Forward Email (existing) | Inbox and forwarding only | $3–9 | $3–9 |
| **Total** | | | **~$155–210/mo** | **~$545–710/mo** (incl. optional Conductor) |

Assumes two outreach domains and five mailboxes per tenant. Instantly Growth includes 5,000 emails a month (unverified). The $47 figure assumes at most 5,000 sends a month across all tenants; three tenants' 15 mailboxes at 15 cold sends a day reach about 6,750 a month, which needs Hypergrowth, so budget the ~20-tenant sequencer figure ($107) once volume passes the cap. Mailbox and domain costs grow per tenant and can be billed to clients. None of this counts against the $100 monthly data-vendor cap.

## Worker host

- Vercel Functions stop at 300 s by default and 800 s at most on Pro (1800 s in beta), with 4 GB memory; headless Chromium needs about 1.6 GB and a large bundle ([Vercel limits](https://vercel.com/docs/functions/limitations)). DBOS needs a long-lived process with a direct Postgres connection and LISTEN/NOTIFY ([DBOS checklist](https://docs.dbos.dev/production/checklist)), so the worker does not belong on Vercel Functions. Vercel Workflows would replace DBOS rather than host it.
- Railway: Hobby $5/mo or Pro $20/mo with matching usage credit; RAM $10/GB-month, CPU $20/vCPU-month ([Railway pricing](https://docs.railway.com/pricing/plans.md)).
- Fly.io: shared-cpu-1x 2 GB about $10.70/mo ([Fly pricing](https://fly.io/docs/about/pricing/)); prices may have risen in 2026 (unverified).
- Render: background worker 2 GB from $25/mo ([Render pricing](https://render.com/pricing.md)).
- DBOS Cloud as an app host could not be confirmed on the current pricing page ([DBOS pricing](https://www.dbos.dev/dbos-pricing)).

## Database

- Neon: PostGIS 3.5.7 on Postgres 17 ([Neon extensions](https://neon.com/docs/extensions/pg-extensions)); Launch plan $0.106 per CU-hour, storage $0.35/GB-month, 7-day restore ([Neon pricing](https://neon.com/pricing)). Its pooler is transaction-mode PgBouncer without LISTEN/NOTIFY ([Neon pooling](https://neon.com/docs/manage/connection-pooling)): the DBOS worker uses the direct connection and Vercel uses the pooled one. DBOS polling likely keeps compute awake (inference; measure after deploying).
- Supabase (runner-up): PostGIS available; Pro $25/mo; PITR $100/mo per 7 days ([Supabase pricing](https://supabase.com/pricing.md)); direct connection IPv6-only without an add-on ([Supabase connecting](https://supabase.com/docs/guides/database/connecting-to-postgres)).
- Railway Postgres (runner-up): PostGIS available, sits next to the worker, no preview branching ([Railway Postgres](https://docs.railway.com/databases/postgresql)).

## Outreach email

- **Forward Email is not for cold sending.** Its terms require recipients to have actively opted in and bar providing the service to third parties ([Forward Email terms](https://forwardemail.net/de/terms)). Keep it for main-domain inboxes.
- Transactional providers ban cold outreach: Amazon SES ([FAQ](https://docs.aws.amazon.com/ses/latest/DeveloperGuide/faqs-enforcement.html)), Postmark ([ToS](https://postmarkapp.com/terms-of-service)), Resend ([AUP](https://resend.com/legal/acceptable-use)), SendGrid ([policy](https://support.sendgrid.com/hc/en-us/articles/4404316003483-Email-Prohibited-Content-Types-and-Uses)), Mailgun ([AUP](https://www.mailgun.com/legal/aup/)).
- Google Workspace and Microsoft 365 ban unsolicited bulk email; low-volume, one-to-one B2B email is a gray area ([Workspace AUP](https://workspace.google.com/terms/use_policy/)).
- Cold-email tools are built for this: Instantly Growth $47/mo, Hypergrowth $107/mo with webhooks ([Instantly pricing](https://instantly.ai/pricing.md)); Smartlead Pro $94/mo with API and webhooks ([Smartlead pricing](https://www.smartlead.ai/pricing.md)).
- Domains: Cloudflare Registrar API (beta) registers .com and others at roughly cost; renewals not yet in the API ([Cloudflare](https://developers.cloudflare.com/registrar/registrar-api/)). Porkbun has a full purchase API ([Porkbun](https://porkbun.com/llms/guides/register-a-domain)). About $9–15 per domain per year.
- Sender rules: Gmail requires SPF or DKIM, reverse DNS, TLS, and spam rate under 0.3% for all senders, with DMARC and one-click unsubscribe above 5,000 a day ([Gmail](https://support.google.com/mail/answer/81126?hl=en)); Yahoo and Microsoft are similar ([Yahoo](https://senders.yahooinc.com/best-practices/), [Microsoft](https://techcommunity.microsoft.com/blog/microsoftdefenderforoffice365blog/strengthening-email-ecosystem/4399730)). Set SPF, DKIM, and DMARC on every outreach domain anyway, include an opt-out line and postal address (CAN-SPAM), and keep complaints under 0.1%.
- Warmup (vendor guidance): two weeks of warmup only, then 15–20 cold sends a day rising to about 30 per mailbox, two or three mailboxes per domain, warmup kept running.

## Not verified

DBOS Cloud availability; Fly.io's 2026 prices; Forward Email's outbound cap; low-cost mailbox vendor prices; Cloudflare API TLD prices; Supabase's default Postgres version; Vercel Pro seat price; whether DBOS keeps Neon awake; GDPR and CASL rules if a tenant targets the EU or Canada.
