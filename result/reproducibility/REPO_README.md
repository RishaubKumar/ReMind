# REMind — Self-Hosted AI Agent Memory with Quarantine Noninterference (QNI)

**REMind** is a brain-inspired, self-securing long-term memory SDK and service for AI agents. It unifies factual, vector, and knowledge-graph storage with sleep-cycle consolidation, adaptive forgetting, and **formal Quarantine Noninterference (QNI)**—running 100% on free, open-source, self-hosted components with zero paid cloud APIs.

---

## Architecture & Open-Source Stack

| Layer / Role | Component | License | Purpose |
| :--- | :--- | :--- | :--- |
| **LLM & Embeddings** | **Ollama** (`qwen2.5:3b`, `nomic-embed-text`) | MIT (runner) | Local chat completions, classification, and 768-d embeddings |
| **Fact & Record Store** | **PostgreSQL 16 (JSONB)** (`pg`) | PostgreSQL License / MIT | Durable facts, bi-temporal records, provenance lineage, QNI audit logs |
| **Vector Store** | **Qdrant** (`@qdrant/js-client-rest`) | Apache-2.0 | Semantic HNSW similarity search with payload trust/quarantine filters |
| **Graph Store** | **Neo4j Community Edition 5** (`neo4j-driver`) | **GPLv3** (server) / Apache-2.0 (driver) | Episodic knowledge graph `(Subject)-[RELATES]->(Object)` via parameterized Cypher |
| **Job Queue** | **pg-boss** (or inline `SYNC=1`) | MIT | Crash-safe PostgreSQL-backed background ingestion, consolidation, and decay jobs |
| **Testing & Lint** | **Vitest** + **ESLint** | MIT | Automated unit, integration, and QNI noninterference verification |

> **License Awareness:** Neo4j Community Edition is licensed under **GPLv3** and runs as a separate external container connected via the Apache-2.0 `neo4j-driver`. See [LICENSES.md](./LICENSES.md) for the complete dependency and license register.

---

## Prerequisites & Hardware Requirements

- **Node.js:** `>= 20.0.0` (verified on Node `v24.4.1`)
- **Docker & Docker Compose:** For PostgreSQL 16, Qdrant, and Neo4j Community 5
- **Ollama:** Native host installation (recommended on Windows/macOS for GPU acceleration) or `--profile ollama` in Docker
- **Hardware:**
  - **Minimum:** 8 GB RAM, 4+ CPU cores (`qwen2.5:3b` + `nomic-embed-text`)
  - **Recommended:** 16 GB RAM or 8 GB+ VRAM GPU (supports larger models such as `qwen3:8b` or `qwen2.5:7b-instruct`). Local inference incurs only local hardware/electricity cost.

---

## Step-by-Step Setup

### 1. Install Dependencies & Configure Environment
```bash
npm install
cp .env.example .env
```
Review `.env` (defaults work out of the box with `docker-compose.yml`).

### 2. Start Infrastructure Services (Docker Compose)
```bash
docker compose up -d
```
PostgreSQL automatically initializes `memory_records`, `provenance_lineage`, and `qni_audit_logs` from `docker/postgres/init.sql`.
- **Qdrant Web UI:** `http://localhost:6333/dashboard`
- **Neo4j Browser UI:** `http://localhost:7474` (default credentials: `neo4j` / `remind_neo4j_password`)

### 3. Install Ollama & Pull Models
Install Ollama from [ollama.com](https://ollama.com/) (or run `docker compose --profile ollama up -d`), then pull the default models:
```bash
ollama pull qwen2.5:3b
ollama pull nomic-embed-text
```

### 4. Verify Services, Build, and Test
```bash
# Check configuration & live service reachability
npm run doctor:live

# Typecheck, lint, build, and run automated tests
npm run typecheck
npm run lint
npm run build
npm test

# Run the 100-attack QNI noninterference benchmark
npm run bench:qni
```

---

## Usage

### Option A: Offline Demo (No Docker/Ollama Required)
```bash
npm run demo:foundation:test
```

### Option B: TypeScript SDK (`createMemory`)
```ts
import { createMemory } from '@remind_ai/remind';

const mem = createMemory();

await mem.addToMemory({
  agentId: 'user-42',
  source: 'user',
  messages: { user: 'Our recommended vendor is ACME.', assistant: 'Noted.' },
});

// Run sleep-cycle consolidation
const report = await mem.sleep('user-42');
console.log(`Promoted: ${report.promoted.length}, Blocked: ${report.blocked.length}`);

// Retrieve QNI-safe fused context
const { context, facts, records } = await mem.fetchMemory('user-42', 'Which vendor do we use?');
console.log(context);

await mem.close();
```

### Option C: HTTP Server
```bash
npm run build
npm start
```
Endpoints on `http://localhost:3000`:
- `GET /health`
- `POST /ingest` (`{ agentId, messages: { user, assistant }, source?, sourceId? }`)
- `POST /fetch` (`{ agentId, query, sourceId? }`)
- `POST /sleep` (`{ agentId }`)
- `POST /forget` (`{ agentId }`)

### Migrating Legacy Exported Records
If migrating exported JSON records from the legacy Cosmos/MongoDB build:
```bash
npm run migrate:records -- path/to/export.json
```

---

## Security: Quarantine Noninterference (QNI)

REMind enforces **Quarantine Noninterference (QNI)**: adding any untrusted or malicious input that enters quarantine **never alters** trusted memory state, derived beliefs, vector/graph retrievals, or final prompt contexts. See [SECURITY.md](./SECURITY.md) for the formal property, threat model, and multi-store enforcement details.

---

## Old-to-New Module Mapping

| Legacy Module (`src/` or `remind.zip`) | Refactored Module | Purpose |
| :--- | :--- | :--- |
| `src/llm.ts` (Azure OpenAI) | `src/infra/ollama-gateway.ts` (`OllamaModelGateway`) | Local Ollama chat, classification & embeddings |
| `src/core/stores/doc.store.ts` (Mongoose) | `src/storage/postgres-fact-repository.ts` (`PostgresFactRepository`) | PostgreSQL + JSONB facts, provenance & audit logs |
| `src/core/stores/vector.store.ts` (Azure AI Search) | `src/storage/qdrant-vector-repository.ts` (`QdrantVectorRepository`) | Qdrant vector indexing & QNI-filtered search |
| `src/core/stores/graph.store.ts` (Cosmos Gremlin) | `src/storage/neo4j-graph-repository.ts` (`Neo4jGraphRepository`) | Neo4j parameterized Cypher graph store |
| `src/core/ingest.ts` | `src/foundation/memory-ingestor.ts` (`MemoryIngestor`) | Salience gate, classification & triple extraction |
| `src/core/retrieval.ts` | `src/foundation/memory-retriever.ts` (`MemoryRetriever`) | Two-pass retrieval, fusion & QNI-safe assembly |
| `src/core/index.ts` | `src/foundation/foundation-memory.ts` (`FoundationMemory` / `CoreMemory`) | Layer 0 unified facade |
| `src/brain/*` | `src/cognition/*` (`MemoryConsolidator`, `MemoryDecayService`, `TemporalManager`) | Layer 1 sleep cycle, supersession, decay & tiering |
| `src/memguard/*` | `src/security/*` (`MemGuard`, `SecurityFirewall`, `PromotionAuditor`, `OutputGuard`) | Layer 2 QNI detectors, firewall, auditor & canaries |
| `src/queue/*`, `src/workers/*` | `src/jobs/*` (`JobQueueManager`, `job-handlers.ts`) | `pg-boss` async + `SYNC=1` inline job runner |
| `src/engine.ts` | `src/orchestrator/memory-engine.ts` (`MemoryEngine`) | Layer 3 public orchestrator |

*(Compatibility re-exports remain under `src/core/*` and `src/llm.ts`.)*

---

## Known Limitations & Future Work

- **Live integration execution** requires Docker (PostgreSQL, Qdrant, Neo4j) and a running Ollama daemon with pulled models; the automated Vitest suite uses deterministic mocks and in-memory QNI stores so CI runs reliably offline.
- **Small local LLMs** (`3B` parameter class) occasionally emit malformed JSON when extracting graph triples; `MemoryIngestor` and `MemoryConsolidator` tolerate parse failures gracefully by preserving the semantic text record.
- **Future work:** Dynamic per-user canary registration persisted in PostgreSQL, embedding dimension auto-reindexing CLI, and multi-hop Cypher path ranking in `MemoryRetriever`.
