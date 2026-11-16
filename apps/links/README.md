# apps/links — `@shipreel/links`

Placeholder (S10). A Cloudflare Worker that resolves tracking short links (KV cache, then Neon) and redirects with UTM parameters. It logs only the short code, timestamp, referrer domain and device class (no IP, no cookies), and marks known link-preview bots so they are excluded from click counts. Needs the short-link domain from BACKLOG H2. Spec: ARCHITECTURE §12, PRD F-10.
