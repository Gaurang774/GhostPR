# Why `GhostPR.db` is committed here

Normally, binary database files should **not** be committed to Git. `data/GhostPR.db` is an **intentional architectural choice** for this repository because it acts as a compiled, read-mostly knowledge snapshot (~48 KB) of **public** PR decisions rather than a live transactional user database.

### Why it is tracked right now
1. **Zero-infra hosted demo (`render.yaml`):** The hosted MCP server runs on Render's free tier without a managed Postgres instance or persistent disk. Copying `data/` in `apps/mcp-server/Dockerfile` lets the container boot immediately with the repo's real ingested PR decisions.
2. **Daily CI snapshot (`ingest.yml`):** A scheduled GitHub Action runs daily at `02:00 UTC`, ingests newly merged PRs, and updates `data/GhostPR.db` via `git add -f data/GhostPR.db` (overriding `*.db` in `.gitignore`).
3. **Zero-setup local onboarding:** Anyone cloning the repo gets the decision memory locally right away without needing a `GROQ_API_KEY` or running a full PR backfill first.
4. **No PII or secrets:** It contains only LLM summaries of public GitHub PRs and agent retrieval logs.

### Known tradeoffs (acknowledged)
- **Binary diffs & commit history:** Git cannot line-diff SQLite binaries, and automated ingestion commits accumulate binary snapshots over time.
- **Ephemeral runtime writes on Render:** Calls to `markDeprecated` / `ignoreDecision` on the free-tier hosted server persist only in the running container until the next deploy/restart.

### Clean upgrade paths
- Export/commit plain-text `data/decisions.json` (human-readable diffs) and build `GhostPR.db` on startup/build, **or**
- Move `decisions` and `agent_log` to an external hosted database (e.g. Turso / LibSQL or Postgres) and untrack `data/*.db`.
