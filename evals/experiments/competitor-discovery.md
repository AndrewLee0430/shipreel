# Experiment: automatic competitor discovery (S7-W4 C)

Run 2026-11-10 with `pnpm cli experiment competitors`. For each product: its home page captured, the writer model
asked for 2–3 direct competitors grounded in an OpenRouter web search (`web` plugin, Exa engine, up to
8 results, the query "Direct competitors and alternatives to <page title> (<domain>)", the product's own
domain excluded, prompt `competitors/v2`), then each competitor's home page captured
under the usual capture rules (identifiable user agent, robots.txt, a blocked page stays blocked). Not part of
the pipeline. **The founder judges it** (target: ≥ 4 of 5 products with correct competitors); this report
gives no verdict. Times include the captures; US$ is the call cost OpenRouter reported (tokens and search).

Run 1 (prompt `competitors/v1`, the captured page as the search input, no domain excluded) is kept in
`competitor-discovery-v1.md`: its search returned only the products’ own pages (the model’s notes say so for all
four), US$0.1147. A first v2 run stopped on ragic.com when a capture threw (the logo screenshot timed out); its two
calls (plausible.io, usefathom.com) cost about US$0.05 (the same two calls cost US$0.0511 below) and their
results are not kept. Captures that throw are now reported as "capture failed" and the run goes on. All three
runs: about US$0.29.

Model: anthropic/claude-sonnet-5.5 · Total US$0.1243

## https://plausible.io

Captured: “Plausible Analytics | Simple, privacy-friendly Google Analytics alternative” · 58.0 s · US$0.0254

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Fathom Analytics | https://usefathom.com | Fathom is described as the closest competitor to Plausible: a managed, cookie-free, privacy-first analytics tool with an EU-hosting option that serves the same website owners who want a simple Google Analytics alternative. ([source](https://fromscratch.dev/alternatives/plausible)) | ok: Fathom Analytics: Privacy-First Google Analytics Alternative | Y |
| Simple Analytics | https://www.simpleanalytics.com | Simple Analytics is named alongside Fathom and Pirsch as sitting closest to Plausible in philosophy and daily use, with a small script, a minimal data footprint and EU-based processing for marketing sites. ([source](https://salespanel.io/blog/marketing/plausible-analytics-alternatives/)) | ok: Simple Analytics | Y |
| Umami | https://umami.is | Umami is an open-source, cookie-free, lightweight web analytics tool with cloud and self-hosted options and a near-identical feature set, so buyers weighing Plausible's hosted or self-hosted versions compare the two directly. ([source](https://fromscratch.dev/alternatives/plausible)) | ok: Umami – Open-Source Web and Product Analytics | Y |

Note: Fathom is ranked closest across several comparison articles. Pirsch, Matomo and GoatCounter also appear as alternatives in the search results but were not listed, to keep to the closest three. PostHog is a broader product analytics platform, so it was left out.

## https://usefathom.com

Captured: “Fathom Analytics: Privacy-First Google Analytics Alternative” · 55.8 s · US$0.0256

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Plausible Analytics | https://plausible.io | Named as the closest like-for-like swap for Fathom: a lightweight, cookieless, EU-hosted Google Analytics alternative with a one-page dashboard, sold as a subscription (from $9/mo vs Fathom's $15/mo). ([source](https://www.lilachbullock.com/fathom-analytics-alternatives/)) | ok: Plausible Analytics / Simple, privacy-friendly Google Analytics alternative | Y |
| Simple Analytics | https://www.simpleanalytics.com | Listed as an alternative to Fathom for the same job: fully managed, cookieless, EU-owned (Amsterdam) privacy analytics SaaS used as a Google Analytics replacement. ([source](https://www.4analytics.com/tools/fathom-analytics/alternatives/)) | ok: Simple Analytics | Y |
| Umami | https://umami.is | Compared head-to-head with Fathom and Plausible by people migrating off Google Analytics: a cookieless, privacy-first website analytics tool with a cloud plan and a self-host option. ([source](https://blog.authon.dev/i-migrated-off-google-analytics-plausible-vs-fathom-vs-umami-after-6-months)) | ok: Umami – Open-Source Web and Product Analytics | Y |

Note: Plausible was listed as the closest match across several of the search results (lilachbullock.com, posthog.com, insg.io, solodevstack.com). Other candidates that surfaced but were not included: Pirsch, Matomo, GoatCounter, Open Analytics, Rybbit.

## https://ragic.com

Captured: “Excel式企業雲端資料庫 - Ragic” · 148.0 s · US$0.0398

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Airtable | https://www.airtable.com | Comparison articles name Airtable as the product that competes directly with Ragic: both are no-code, spreadsheet-style online databases for business teams, and Airtable is the usual shortlist alternative for companies moving Excel data into a shared database. ([source](https://cloudinsight.cc/zh/blog/ragic-cloud-database-review)) | capture failed: locator.screenshot: Timeout 29986.060999999987ms exceeded. | Y |
| Lark Base | https://www.larksuite.com | A Lark Taiwan reseller article compares Lark Base with Ragic and Airtable as the three options on an IT manager's shortlist for replacing scattered Excel files with a no-code online database. ([source](https://lark.irent.com.tw/insights/base-vs-ragic-vs-airtable/)) | ok: Context-Aware AI Workspace for Teams / Lark | Y |
| kintone | https://kintone.com | An Excel-alternative roundup lists kintone as a no-code database and business-app builder for replacing Excel-managed business data, the same job and customers as Ragic. ([source](https://loftal.jp/blog/detail/excel-alternative)) | ok: Kintone - All your team's workflows & AI in one place | Y |

Note: Closest rival first. Airtable and Lark Base are named against Ragic directly in comparison articles. kintone appears only in a general Excel-alternatives roundup and does not mention Ragic, so it is a weaker match. SeaTable (seatable.com/excel-alternative) is a similar spreadsheet-style database product but was not found in a Ragic comparison, so I left it out.

## https://typefully.com

Captured: “Typefully: Best social media tool for creators & businesses” · 71.9 s · US$0.0334

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Buffer | https://buffer.com | Buffer is ranked the strongest overall Typefully alternative for founders and creators, with 11+ platforms including Bluesky and Mastodon, a free tier, and native X posting, per [elems.ai](https://elems.ai/blog/typefully-alternatives.html), and it is named a closest multi-network swap by [getsocialclaw.com](https://getsocialclaw.com/typefully-alternatives). ([source](https://elems.ai/blog/typefully-alternatives.html)) | ok: Buffer: Social media management for everyone | Y |
| Postiz | https://postiz.com | Postiz is an open-source, hosted or self-hosted scheduler covering X, Bluesky, Mastodon and more, with agent/MCP access, which makes it one of the closest multi-network swaps for Typefully, per [getsocialclaw.com](https://getsocialclaw.com/typefully-alternatives). ([source](https://getsocialclaw.com/typefully-alternatives)) | ok: Postiz: The Agentic Social Media Scheduling Platform | Y |
| Hypefury | https://hypefury.com | Hypefury is the rival Typefully compares itself against on its own site, offering threads, scheduling and growth automation for Threads, Bluesky and LinkedIn, though it dropped X support in 2026, per [getsocialclaw.com](https://getsocialclaw.com/typefully-alternatives) and [elems.ai](https://elems.ai/blog/typefully-alternatives.html). ([source](https://getsocialclaw.com/typefully-alternatives)) | ok: Hypefury: know what to post next, then post it everywhere | Y |

Note: Tweet Hunter (X-only) and Taplio (LinkedIn-only) also appear in the alternatives lists but cover narrower scope, so they were left out of the top three.


## Founder verdict (2026-11-11)

All four products have correct competitors (4 of 4); every row above is marked Y. I17 stays an idea: wiring comes
after the S7 exit, with one more run on the founder's own product first.
