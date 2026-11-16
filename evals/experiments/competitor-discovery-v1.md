# Experiment: automatic competitor discovery (S7-W4 C)

Run 2026-11-10 with `pnpm cli experiment competitors`. For each product: its home page captured, the writer model
asked for 2–3 direct competitors grounded in an OpenRouter web search (`web` plugin, Exa engine, up to
8 results, prompt `competitors/v1`), then each competitor's home page captured
under the usual capture rules (identifiable user agent, robots.txt, a blocked page stays blocked). Not part of
the pipeline. **The founder judges it** (target: ≥ 4 of 5 products with correct competitors); this report
gives no verdict. Times include the captures; US$ is the call cost OpenRouter reported (tokens and search).

Model: anthropic/claude-sonnet-5.5 · Total US$0.1147

## https://plausible.io

Captured: “Plausible Analytics | Simple, privacy-friendly Google Analytics alternative” · 18.4 s · US$0.0232

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|

Note: The search results only returned Plausible's own pages (for example [plausible.io](https://plausible.io/) and [github.com](https://github.com/plausible/analytics/)). They name Google Analytics as the product Plausible replaces, but Google Analytics is the tool it positions against rather than a comparable privacy-first competitor, and no result supports a named rival. I found no direct competitors with supporting evidence, so I listed none rather than invent one. Run another search for privacy-friendly web analytics alternatives to get competitor candidates.

## https://usefathom.com

Captured: “Fathom Analytics: Privacy-First Google Analytics Alternative” · 27.1 s · US$0.0269

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Google Analytics | https://analytics.google.com | Fathom positions itself as the alternative to Google Analytics 4 and compares the two side by side for the same job, website traffic and conversion analytics, with a free GA4 tool against Fathom's paid, cookie-free one, per [usefathom.com](https://usefathom.com/features/vs-google-analytics). ([source](https://usefathom.com/features/vs-google-analytics)) | ok: Google Analytics | |

Note: The search results only covered Fathom's own pages, such as [usefathom.com](https://usefathom.com/) and [usefathom.com](https://usefathom.com/pricing). They named only one rival, Google Analytics. I found fewer than 2 direct competitors and did not add any that the results did not support.

## https://ragic.com

Captured: “Excel式企業雲端資料庫 - Ragic” · 59.6 s · US$0.0412

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|
| Microsoft Access | https://www.microsoft.com | Ragic publishes a head-to-head page against Microsoft Access, positioning both as tools for building business databases with Excel-style data and forms, so buyers comparing the two is plausible (per [ragic.com](https://www.ragic.com/intl/zh-TW/product-microsoft-access-alternative)). ([source](https://www.ragic.com/intl/zh-TW/product-microsoft-access-alternative)) | ok: Microsoft - 人工智慧、雲端、生產力、計算、遊戲和應用程式 | |
| Salesforce | https://www.salesforce.com | Ragic's own case stories cite customers who moved their business systems from Salesforce to Ragic, saving about NT$6 million, so some buyers weigh the two for custom CRM and business management systems (per [ragic.com](https://www.ragic.com/intl/zh-TW/home)). ([source](https://www.ragic.com/intl/zh-TW/home)) | blocked: http_status (Access Denied) | |

Note: The search results were all Ragic's own pages, with no independent comparison or competitor listings. Both competitors above are inferred from Ragic's own comparison page and case stories, so treat them as weaker evidence. Salesforce is a broader CRM platform and a looser match than Access. No other competitor was supported by the results, so none was added.

## https://typefully.com

Captured: “Typefully: Best social media tool for creators & businesses” · 18.4 s · US$0.0234

| Competitor | Home page | Evidence (one line) | Capture | Correct? |
|---|---|---|---|---|

Note: The web search returned only Typefully's own pages ([typefully.com](https://typefully.com/), [typefully.com](https://typefully.com/pricing), [typefully.com](https://typefully.com/social-media-scheduling)). None of them mention a competitor, so I found no direct competitors and listed none. Running a new search for 'Typefully alternatives' or 'X and LinkedIn post scheduler for creators' should surface rivals with supporting sources.

