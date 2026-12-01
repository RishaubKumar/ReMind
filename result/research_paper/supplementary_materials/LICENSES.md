# Third-Party Licenses & Attribution

REMind itself is licensed under the **MIT License** (see [LICENSE](./LICENSE)).

## Runtime Dependencies (npm)

| Package | Version | License | Role |
| :--- | :--- | :--- | :--- |
| `@qdrant/js-client-rest` | `1.20.0` | Apache-2.0 | Qdrant REST/HTTP vector store client |
| `dotenv` | `16.6.1` | BSD-2-Clause | `.env` configuration loader |
| `neo4j-driver` | `6.3.2` | Apache-2.0 | Neo4j Bolt protocol driver |
| `pg` | `8.23.1` | MIT | PostgreSQL client (`node-postgres`) |
| `pg-boss` | `12.40.0` | MIT | PostgreSQL-backed persistent job queue |

## Development Dependencies (npm)

| Package | Version | License | Role |
| :--- | :--- | :--- | :--- |
| `@eslint/js` | `10.0.1` | MIT | ESLint core JS rules |
| `@types/node` | `22.20.5` | MIT | Node.js TypeScript definitions |
| `@types/pg` | `8.23.1` | MIT | PostgreSQL client TypeScript definitions |
| `eslint` | `10.16.0` | MIT | Static code linter |
| `tsx` | `4.23.15` | MIT | TypeScript execution runner |
| `typescript` | `5.9.3` | Apache-2.0 | TypeScript compiler |
| `typescript-eslint` | `8.74.0` | MIT | ESLint TypeScript parser and rules |
| `vitest` | `5.1.2` | MIT | Unit and integration test runner |

## Self-Hosted Infrastructure Services (Docker / Local)

| Service | License | Notes |
| :--- | :--- | :--- |
| **PostgreSQL 16** (`postgres:16-alpine`) | PostgreSQL License (Permissive) | Fact/record store, provenance lineage, QNI audit log, pg-boss queue |
| **Qdrant** (`qdrant/qdrant:latest`) | Apache-2.0 | Vector similarity search engine |
| **Neo4j Community Edition 5** (`neo4j:5-community`) | **GPLv3** | Knowledge graph database. Run as a separate Docker service via the Apache-2.0 `neo4j-driver`. |
| **Ollama** (`ollama/ollama` or host CLI) | MIT (runner) | Local LLM & embedding runtime. Model weights retain their respective licenses (e.g., Apache-2.0 for Qwen 2.5 / Nomic Embed). |

## Provenance & Originality Note

- Cognitive algorithms (Ebbinghaus retention decay, greedy cosine clustering, bi-temporal validity windows) and security concepts (MemGuard ingestion firewall, belief promotion auditing, canary drift monitoring) preserve the architectural design of the Stage 2 REMind foundation and reference specification while being rewritten cleanly in TypeScript with formal Quarantine Noninterference (QNI) enforcement across all storage and processing paths.
