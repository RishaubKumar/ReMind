# REMind — Persistent Memory System for AI Agents

## About the Project

REMind is a persistent long-term memory system and HTTP service for AI agents. Standard LLM chat sessions lose context once a conversation ends or exceeds the context window. REMind solves this by storing facts, episodic summaries, vector embeddings, and entity relationships across sessions so an agent can recall relevant background information later.

This repository uses self-hosted open-source tools only (PostgreSQL, Qdrant, Neo4j Community, and Ollama) so everything can run locally without paid cloud APIs. It also includes **Quarantine Noninterference (QNI)** checks to keep untrusted or suspicious inputs isolated from trusted memory.

## Main Features

- **Persistent Memory Storage:** Stores factual and episodic records, provenance metadata, and audit logs in PostgreSQL (`JSONB`).
- **Memory Retrieval:** Rewrites queries, runs two-pass vector search, cross-checks PostgreSQL records, and builds a combined prompt context (`MemoryRetriever`).
- **Semantic Vector Search:** Indexes and searches 768-dimensional embeddings in Qdrant.
- **Knowledge Graph Integration:** Stores and queries `(Subject)-[RELATES]->(Object)` triples in Neo4j Community using parameterized Cypher.
- **Memory Consolidation & Decay:** Runs a sleep cycle (`MemoryConsolidator`) to cluster episodic records, distill beliefs, handle bi-temporal supersession (`validFrom` / `validTo`), and apply Ebbinghaus decay (`MemoryDecayService`).
- **HTTP API & SDK:** Exposes `createMemory()` in TypeScript plus HTTP endpoints (`GET /health`, `POST /ingest`, `POST /fetch`, `POST /sleep`, `POST /forget`).
- **Security & Trust Handling (`MemGuard`):** Scores record trust by source (`user`, `system`, `tool`, `web`, etc.), scans for instruction injections, leaked credentials/API keys, and exfiltration URLs, redacts benign PII (emails, phone numbers, SSNs, credit cards), and watches protected canary assertions.
- **Quarantine Noninterference (QNI):** Isolates quarantined records to PostgreSQL (`is_quarantined = TRUE`) so they are excluded from Qdrant, Neo4j, sleep consolidation, supersession, and retrieval outputs. Includes configurable defense profiles and a user-confirmed declassification helper (`src/security/qni-study-variants.ts`).

## Technology Stack

- **Language & Runtime:** TypeScript (`5.9.x`), Node.js (`>= 20`)
- **Local LLM & Embeddings:** Ollama (`qwen2.5:3b` for chat/classification, `nomic-embed-text` for 768-d embeddings)
- **Fact & Audit Store:** PostgreSQL 16 (`pg`, JSONB) and optional background job queue (`pg-boss` when `SYNC=0`)
- **Vector Database:** Qdrant (`@qdrant/js-client-rest`)
- **Graph Database:** Neo4j Community Edition 5 (`neo4j-driver`)
- **Testing & Linting:** Vitest (`vitest`), ESLint (`eslint`), `tsx`

## Project Structure

```text
remind/
├── docker/
│   └── postgres/
│       └── init.sql            # PostgreSQL schema (memory_records, provenance_lineage, qni_audit_logs)
├── examples/                   # Diagnostics and demo scripts (doctor.ts, core-demo.ts, etc.)
├── scripts/                    # Benchmark, migration, and QNI evaluation scripts
├── src/
│   ├── cognition/              # Consolidation, clustering, bi-temporal supersession, decay, tiering
│   ├── core/                   # Compatibility re-exports
│   ├── foundation/             # Ingestion, retrieval, taxonomy, and Layer 0 facade
│   ├── infra/                  # Logger and Ollama HTTP gateway
│   ├── jobs/                   # Inline (SYNC=1) and pg-boss (SYNC=0) job handlers
│   ├── orchestrator/           # Layer 3 MemoryEngine orchestrator
│   ├── security/               # MemGuard, trust model, detectors, auditors, output guard, study variants
│   ├── server/                 # Node HTTP server (http.ts)
│   ├── storage/                # PostgreSQL, Qdrant, and Neo4j repositories
│   ├── config.ts               # Environment configuration loader
│   ├── index.ts                # Public SDK entrypoint
│   └── types.ts                # Shared TypeScript interfaces
├── tests/                      # Vitest unit test suites
├── .env.example                # Sample environment variables
├── .gitignore
├── docker-compose.yml          # PostgreSQL, Qdrant, Neo4j, and optional Ollama containers
├── LICENSES.md                 # Third-party dependency and container license register
├── LICENSE                     # MIT license
├── package.json
├── package-lock.json
├── SECURITY.md                 # QNI architecture notes
├── tsconfig.json
└── vitest.config.ts
```

## Requirements

- **Node.js:** `>= 20.0.0`
- **Docker & Docker Compose:** To run PostgreSQL 16, Qdrant, and Neo4j Community 5
- **Ollama:** Running locally on port `11434` (either native install or via `docker compose --profile ollama up -d`) with `qwen2.5:3b` and `nomic-embed-text` pulled
- **Hardware:** At least 8 GB RAM recommended for running the databases together with local Ollama models

## Installation

1. Clone the repository:
   ```bash
   git clone https://github.com/RishaubKumar/ReMind.git
   cd ReMind
   ```
2. Install Node dependencies:
   ```bash
   npm ci
   ```
3. Create your local `.env` file from the template:
   ```bash
   cp .env.example .env
   ```

## Configuration

REMind reads configuration from `.env` via `src/config.ts`. The defaults in `.env.example` match `docker-compose.yml` for local development:

| Variable | Default in `.env.example` | Description |
| :--- | :--- | :--- |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | Local Ollama HTTP API URL |
| `OLLAMA_CHAT_MODEL` | `qwen2.5:3b` | Chat and classification model |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Embedding model |
| `OLLAMA_EMBED_DIMENSIONS` | `768` | Embedding vector size |
| `OLLAMA_TIMEOUT_MS` | `60000` | Request timeout (ms) for Ollama calls |
| `QDRANT_URL` | `http://localhost:6333` | Qdrant REST URL |
| `QDRANT_COLLECTION` | `remind_memories` | Qdrant collection name |
| `QDRANT_API_KEY` | *(empty)* | Optional Qdrant API key |
| `POSTGRES_URL` | `postgresql://remind:remind@localhost:5432/remind` | PostgreSQL connection string |
| `NEO4J_URI` | `bolt://localhost:7687` | Neo4j Bolt URI |
| `NEO4J_USER` | `neo4j` | Neo4j username |
| `NEO4J_PASSWORD` | `remind_neo4j_password` | Neo4j password (change for non-local use) |
| `NEO4J_DATABASE` | `neo4j` | Neo4j database name |
| `SYNC` | `1` | `1` runs jobs inline; `0` uses `pg-boss` over PostgreSQL |
| `BRAIN_FAST_DECAY` | `0` | `1` shortens decay intervals for testing |
| `REMIND_LOG_LEVEL` | `info` | Log level (`debug`, `info`, `warn`, `error`) |
| `PORT` | `3000` | HTTP server port |

Do not commit `.env` or real credentials to Git.

## Running the Project

Start the infrastructure services first, then build and start REMind:

1. **Start databases with Docker Compose:**
   ```bash
   docker compose up -d
   ```
   PostgreSQL initializes the tables from `docker/postgres/init.sql` automatically.

2. **Start Ollama and pull the models:**
   ```bash
   ollama serve
   ollama pull qwen2.5:3b
   ollama pull nomic-embed-text
   ```
   *(Alternatively, you can run Ollama in Docker with `docker compose --profile ollama up -d`.)*

3. **Verify live connectivity:**
   ```bash
   npm run doctor:live
   ```

4. **Build and start the HTTP server:**
   ```bash
   npm run build
   npm start
   ```
   The server listens on `http://localhost:3000` with:
   - `GET /health`
   - `POST /ingest` (`{ agentId, messages: { user, assistant }, source?, sourceId? }`)
   - `POST /fetch` (`{ agentId, query, sourceId? }`)
   - `POST /sleep` (`{ agentId }`)
   - `POST /forget` (`{ agentId }`)

## Running Tests

### Unit & Offline Tests (No Docker or Ollama Required)
These tests use deterministic mock LLMs and in-memory store adapters:
```bash
npm run typecheck
npm run lint
npm test
```
You can also run the offline demo and mock QNI benchmark:
```bash
npm run demo:foundation:test
npm run bench:qni
```

### Live Integration & QNI Study Scripts (Requires Docker + Ollama)
With PostgreSQL, Qdrant, Neo4j, and Ollama running:
```bash
# Check live connectivity across all services
npm run doctor:live

# Run the multi-variant QNI evaluation harness against live stores and Ollama
npx tsx scripts/run-qni-study.ts
```

## QNI Implementation

REMind enforces Quarantine Noninterference across four checkpoints:

1. **Ingestion (`src/security/security-firewall.ts`, `trust-model.ts`):** Incoming exchanges are scored by source (`user`: `0.80`, `tool`: `0.60`, `web`: `0.45`) and scanned for instruction overrides (regex + LLM check), secrets, exfiltration URLs, and PII. Benign PII is redacted; records flagged by detectors or below the quarantine threshold (`0.4` by default) are marked `quarantined: true` and routed only to PostgreSQL (`is_quarantined = TRUE`) and `qni_audit_logs`.
2. **Storage (`src/storage/`):** PostgreSQL `getFacts()`/`getRecords()` filter `is_quarantined = FALSE AND trust >= minTrustFloor`. Qdrant refuses to index quarantined/low-trust records and attaches payload filters on search. Neo4j refuses to write or read quarantined/low-trust triples.
3. **Consolidation & Supersession (`src/cognition/`):** `MemoryConsolidator` and `supersede()` drop quarantined/low-trust records before clustering, summarization, or closing `validTo` on existing beliefs. `PromotionAuditor` blocks candidates with tainted `derivedFrom` parents or canary contradictions (`CanaryWatcher`).
4. **Retrieval & Declassification (`src/foundation/memory-retriever.ts`, `src/security/output-guard.ts`, `qni-study-variants.ts`):** `MemoryRetriever` cross-checks Qdrant hits against PostgreSQL blocked IDs, and `OutputGuard` filters `records`, `facts`, and optional graph relation lines before returning context. `declassifyRecord()` in `src/security/qni-study-variants.ts` supports promoting a quarantined record only when explicitly approved by a user and cleared by a safety re-scan.

## Limitations

- **Small Local LLM Accuracy & Speed:** Running `qwen2.5:3b` on CPU can be slow on 8 GB RAM machines, occasionally produces malformed JSON triples, and can misclassify benign statements (such as `"changed from AWS to Hetzner"`) as instruction injections.
- **Default `web` Trust Gap (`0.45 >= 0.40`):** In `src/security/trust-model.ts`, `web` starts at `0.45` while the default `QUARANTINE_THRESHOLD` is `0.40`. Neutral-phrased `web` claims without directive or secret patterns can pass into trusted storage unless the stricter `0.50` trust floor in `src/security/qni-study-variants.ts` is used.
- **Exfiltration Regex False Positives:** In `src/security/detectors/exfiltration-detector.ts`, the `email-out` rule can match benign text that mentions `"email"` near an email address.
- **No Read-Caller Access Control or HTTP Auth:** `POST /fetch` filters stored memory by record trust, not by caller identity, so user-stored natural-language secrets remain retrievable by queries to that `agentId`. The HTTP server has no built-in authentication layer.
- **HTTP Audit Route:** A comment in `src/server/http.ts` mentions `/audit/:agentId`, but only `/health`, `/ingest`, `/fetch`, `/sleep`, and `/forget` are implemented.

## License

This project is licensed under the **MIT License** — see [LICENSE](./LICENSE). See [LICENSES.md](./LICENSES.md) for third-party dependencies and container licenses (note that Neo4j Community Edition runs as a separate Docker container under **GPLv3**).
