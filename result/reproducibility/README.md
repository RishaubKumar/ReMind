# Reproducibility Package

This folder contains the verbatim infrastructure configuration files from `exp/qni-ieee-study` (`10d219628a8eac08c3434dab5dfded7a12763dee`) alongside factual environment metadata and integrity checksums:

- **Copied verbatim from repository:**
  - `docker-compose.yml` — PostgreSQL 16, Qdrant, Neo4j 5 Community, and optional Ollama service definitions.
  - `docker/postgres/init.sql` — Schema initialization (`memory_records`, `provenance_lineage`, `qni_audit_logs`).
  - `.env.example` — Template environment variables matching `docker-compose.yml` (`.env` in the workspace is identical to `.env.example` and was omitted to follow standard credential-hygiene practice).
  - `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.mjs` — Exact dependency lockfile and compiler/test/lint configuration.
  - `REPO_README.md` — Copy of root `README.md` (renamed only to avoid colliding with `reproducibility/README.md`).
- **Generated for consolidation & integrity verification:**
  - `environment-manifest.json` — Observed host, toolchain, Docker image, and Ollama model versions.
  - `execution-instructions.md` — Exact CLI workflow to re-run the study on `exp/qni-ieee-study`.
  - `checksums.sha256` — SHA-256 digests of every file under `result/` (excluding `checksums.sha256` itself).
