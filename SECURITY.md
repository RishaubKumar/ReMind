# Security & Quarantine Noninterference (QNI)

## 1. Formal Property

> **Quarantine Noninterference (QNI):** Let $S$ be any trusted memory state and $I_T$ any sequence of trusted operations. For any sequence of untrusted or adversarial inputs $I_Q$ whose resulting records are quarantined ($q = \text{true}$ or $\text{trust} < \tau_{\text{floor}}$), the trusted facts, consolidated beliefs, knowledge-graph edges, vector search results, and final retrieval contexts produced under interleaved execution $(I_T, I_Q)$ are **identical** to those produced under $I_T$ alone—with $I_Q$ isolated exclusively to quarantine records and `qni_audit_logs`.

## 2. Multi-Layer Enforcement Boundaries

1. **Ingestion Firewall (`src/security/security-firewall.ts`):**
   - Scans user/assistant exchanges and drafted summaries for prompt/instruction injections (heuristic regexes + local LLM classifier backstop), leaked credentials/API keys, data exfiltration URLs/webhooks, and PII.
   - Redacts benign PII (`email`, `ssn`, `credit-card`, `phone`).
   - Records failing any security detector or falling below `QUARANTINE_THRESHOLD` (`0.4`) are tagged `quarantined: true` and routed exclusively to `queues.quarantine` -> PostgreSQL `memory_records (is_quarantined = TRUE)` + `qni_audit_logs`.
2. **Storage-Level Isolation (`src/storage/`):**
   - **PostgreSQL:** `getFacts()` and `getRecords()` enforce `is_quarantined = FALSE AND trust >= 0.4`. Quarantined records are only readable via `getQuarantinedRecords()`.
   - **Qdrant:** `upsert()` refuses to index quarantined/low-trust records (and deletes any prior point for that ID). `search()` unconditionally attaches `isQuarantined = false` and `trust >= 0.4` payload filters.
   - **Neo4j:** `writeTriples()` refuses quarantined/low-trust edges. `fetchGraph()` filters `coalesce(r.isQuarantined, false) = false AND coalesce(r.trust, 1.0) >= 0.4`.
3. **Cognition & Consolidation Guards (`src/cognition/`):**
   - `consolidate()` filters out quarantined and below-floor records before bi-temporal validity, `supersedeRecentTrusted()`, and clustering.
   - `supersede()` rejects any `newRecord` that is quarantined or below `COGNITION_MIN_TRUST` (`0.5`), preventing untrusted facts from retiring trusted beliefs.
   - `PromotionAuditor` blocks candidates if *any* parent in `derivedFrom` is untrusted/quarantined (preventing trust-laundering through LLM summarization) or if the distilled belief contradicts a protected canary (`CanaryWatcher`).
   - `decay()` excludes quarantined records from duplicate/redundancy scoring so poisoned spam cannot accelerate forgetting of trusted facts.
4. **Retrieval & Final Output Guard (`src/foundation/memory-retriever.ts`, `src/security/output-guard.ts`):**
   - `MemoryRetriever` cross-checks vector results against PostgreSQL quarantined and superseded record IDs *before* assembling `context`.
   - `OutputGuard` (`guardRetrievalResult`) runs at `MemoryEngine.fetchMemory()` across `records`, `facts`, and `context`, rebuilding `context` cleanly if any unauthorized item is detected.
5. **Audit Logging:**
   - All quarantine, blocking, exclusion, and canary events are persisted in PostgreSQL `qni_audit_logs` (`stage`, `action`, `reason`, `details`, `created_at`).
