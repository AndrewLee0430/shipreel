# fixtures/

Test inputs shared across packages: short screen recordings, screenshots, small local websites for capture tests (including mock 403, 503 and bot-challenge pages, because tests never touch the live internet), and storyboard JSON for composition and golden tests. Media files here are committed on purpose; `.gitignore` excludes generated media everywhere else. The evaluation golden dataset lives in `fixtures/eval/`. Spec: ARCHITECTURE §4, §15.1.
