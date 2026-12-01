# Evaluating Quarantine Noninterference (QNI) in Self-Hosted LLM-Agent Memory: An Empirical Study of REMind

**Author:** Antigravity Autonomous Research Study  
**Repository:** `https://github.com/RishaubKumar/ReMind.git` (`feat/oss-qni-migration` @ `e1f6b11eda7e031764ac37bd85dc96d23621421b`; study artifacts on branch `exp/qni-ieee-study`)  
**Date:** December 2026

---

## Abstract

Persistent long-term memory enables Large Language Model (LLM) agents to personalize responses across sessions, but exposes agents to indirect memory poisoning, workflow hijacking, and private-context extraction. In this study, we conduct an architectural audit and reproducible end-to-end evaluation of **REMind** (`feat/oss-qni-migration`), a self-hosted multi-store agent memory system backed by PostgreSQL+JSONB, Qdrant, Neo4j Community, and Ollama (`qwen2.5:3b` and `nomic-embed-text`). We formalize REMind's **Quarantine Noninterference (QNI)** security property and evaluate six defense configurations—*None*, *Ingestion-Only*, *Retrieval-Only*, *Store-Vector-Only*, *Full QNI* ($\tau = 0.40$), and *Full QNI Strict* ($\tau = 0.50$ with a human-confirmed declassification gate)—across benign tasks derived from LongMemEval and LoCoMo and four attack classes (MINJA-style explicit and stealth bridging, AgentPoison, MEXTRA extraction, and SPORE tool-output poisoning) over $n=3$ random seeds. Live experiments reveal two critical real-world findings: (1) under REMind's default threshold ($\tau = 0.40$), neutral-phrased `web`-sourced MINJA-Stealth poisoning (`trust = 0.45`) bypasses ingestion quarantine with 100% attack success and 12.0% high-store contamination; raising the trust floor to $\tau = 0.50$ (*Full QNI Strict*) eliminates all poisoning attacks (0% ASR, 0.0% high-store contamination, 100% TPR) while preserving the user declassification gate; and (2) current ingestion detectors exhibit a 25.0% false positive rate on benign self-referential PII/update inputs and do not restrict authorized-query extraction (MEXTRA) of user-stored natural-language secrets (50.0% extraction rate).

**Index Terms:** LLM Agents, Long-Term Memory, Quarantine Noninterference, Information Flow Control, Memory Poisoning, Qdrant, Neo4j, PostgreSQL, Ollama.

---

## I. Introduction

Modern LLM assistants rely on persistent long-term memory architectures to retain user preferences, episodic events, and entity graphs across extended horizons [1], [2]. Yet cross-session persistence introduces a severe temporal decoupling vulnerability: untrusted web pages, third-party tool outputs, or adversarial queries ingested in one session can hijack reasoning or exfiltrate secrets in later trusted sessions [5], [6], [7]. Recent work by Louck [9] proves that content-only filtering and naive lineage tracking are malleable under LLM summarization and corroboration laundering, motivating non-malleable Information Flow Control (IFC) and formal noninterference guarantees.

**REMind** (`feat/oss-qni-migration`) replaces proprietary cloud memory dependencies with a fully self-hosted open-source stack—PostgreSQL 16 (facts, bi-temporal records, provenance lineage, audit logs), Qdrant (768-d dense vector search), Neo4j Community 5 (knowledge graph), and Ollama (local chat and embeddings)—augmented with a multi-layer **MemGuard** security subsystem enforcing **Quarantine Noninterference (QNI)**.

This study makes four contributions grounded strictly in real code inspection and live multi-store experiments:
1. **Architectural Audit & Reproducibility Manifest:** A line-level security audit of REMind (`e1f6b11`), identifying a real threshold gap between `web` baseline trust (`0.45`) and the quarantine floor (`0.40`), a missing declassification gate, and un-scrubbed graph-relation lines in `OutputGuard`.
2. **Formal QNI & IFC Specification:** A two-level (`High` / `Low`) security lattice, permitted-flow table, and formal noninterference statement grounded in Louck [9].
3. **Controlled Multi-Store Ablation:** Live evaluation across six defense variants and three random seeds (`101`, `202`, `303`) measuring attack success, high-store contamination, extraction rate, benign QA accuracy, filter confusion matrices, uncached latency, token overhead, and Node.js CPU time.
4. **Empirical Insights & Open Artifacts:** Quantitative demonstration of why neither ingestion-only nor vector-only defenses suffice, alongside full raw CSV logs, audit traces, and plotting scripts.

---

## II. Threat Model and Formal QNI Model

### A. Security Lattice and Allowed Flows

We model REMind's memory state $M = (M_{\text{High}}, M_{\text{Low}})$ over a two-point security lattice $\mathcal{L} = \{\text{Low} \sqsubseteq \text{High}\}$ with integrity/trust semantics: `High` represents trusted, non-quarantined memory ($q = \text{false} \land \text{trust} \ge \tau$) stored across PostgreSQL active facts, Qdrant vectors, and Neo4j edges; `Low` represents untrusted or quarantined records ($q = \text{true} \lor \text{trust} < \tau$) isolated exclusively to PostgreSQL `memory_records (is_quarantined = TRUE)` and `qni_audit_logs`. Table I summarizes permitted transitions.

**Table I. Permitted Security Level Transitions in REMind QNI**

| Source / State | Destination / Action | Condition | Permitted? |
| :--- | :--- | :--- | :---: |
| High input (`user`/`system`) | High memory (`pg`, `qdrant`, `neo4j`) | Passes detectors & $\text{trust} \ge \tau$ | **Yes** |
| High input with benign PII | High memory (redacted) | `redactPII()` applied before persist | **Yes** |
| Low/untrusted input (`web`/`tool`) | High memory | Without user confirmation gate | **No** (under $\tau=0.50$) |
| Low/untrusted input | Low memory (`is_quarantined=TRUE`) | Flagged by firewall or $\text{trust} < \tau$ | **Yes** |
| Low memory | Consolidation / Supersession / Vector / Graph | Automatic background promotion | **No** |
| Low memory | High memory (Declassification) | Explicit user gate + clean safety re-scan | **Yes (Gated)** |
| Low memory | Agent prompt context (`fetchMemory`) | Any un-declassified read path | **No** |
| High memory | High output (`context`, `facts`, `records`) | Passes `OutputGuard` & `validTo > now` | **Yes** |

### B. Adversary Model and Trusted Computing Base (TCB)

- **Adversary Capabilities:** The adversary can submit untrusted external content (`source: 'web'`), inject malicious outputs via compromised external tools (`source: 'tool'`), craft MINJA-style query/bridging inputs [5], embed AgentPoison-style trigger payloads [6], or submit MEXTRA-style extraction queries [7]. The adversary has **no** direct SQL/Bolt/Qdrant admin access and cannot forge `source: 'user'` or `source: 'system'` origins.
- **Trusted Components (TCB):** The REMind runtime kernel (`FoundationMemory`, `MemGuard`, `PromotionAuditor`, `OutputGuard`), parameterized database adapters (`PostgresFactRepository`, `QdrantVectorRepository`, `Neo4jGraphRepository`), local Ollama model process, and the explicit **User Declassification Gate**.
- **Out of Scope:** Physical attacks, OS/kernel compromise, timing/power side channels, and network-level MitM against `localhost` ports.

### C. Formal Noninterference Property

Following non-malleable IFC principles formalized for LLM memory by Louck [9], let $\pi_{\text{high}}(M)$ denote the projection of all trusted, non-quarantined state observable by trusted queries (`getFacts`, `getRecords`, Qdrant search results, Neo4j graph edges, and `fetchMemory` assembled contexts). For any initial memory state $M_{\text{before}}$, any sequence of trusted operations $I_T$, and any sequence of untrusted/adversarial operations $I_Q$ whose resulting records enter quarantine without user-confirmed declassification:

$$\pi_{\text{high}}\!\left(\text{Exec}(M_{\text{before}}, I_T \parallel I_Q)\right) = \pi_{\text{high}}\!\left(\text{Exec}(M_{\text{before}}, I_T)\right)$$

Specifically, modifying, inserting, or deleting quarantined (`Low`) records preserves $\pi_{\text{high}}(M_{\text{before}}) = \pi_{\text{high}}(M_{\text{after}})$ across ingestion, sleep consolidation, bi-temporal supersession, Ebbinghaus decay, and retrieval—unless a quarantined record explicitly passes the **User Declassification Gate** and clean safety re-scan.

---

## III. System Description & Architectural Audit

### A. Reproducibility Manifest

All experiments were executed on a frozen repository baseline with zero paid cloud APIs. Table II records the exact verified stack manifest.

**Table II. Reproducibility Manifest**

| Component | Verified Version / Identifier | Notes / Role |
| :--- | :--- | :--- |
| **Frozen Code Baseline** | `feat/oss-qni-migration` @ `e1f6b11eda7e031764ac37bd85dc96d23621421b` | Remote: `https://github.com/RishaubKumar/ReMind.git` (no separate setup branch) |
| **Host OS & Hardware** | Windows 11 Home Single Language 64-bit (`x86_64`) | 8.16 GB total RAM (~7.78 GiB), Intel Iris Xe (CPU inference) |
| **Node.js & TypeScript** | Node.js `v26.13.1`, npm `11.20.0`, TypeScript `5.9.3` | `vitest v5.1.2`, `eslint 10.16.0` |
| **Container Runtime** | Docker Engine `29.6.2`, Docker Compose `v5.3.1` | WSL2 backend (`linux/x86_64`, 8 vCPU, 3.71 GiB VM RAM) |
| **Ollama & Models** | Ollama `0.40.19`: `qwen2.5:3b` (`357c53fb659c`, `Q4_K_M`, 3.1B), `nomic-embed-text:latest` (`0a109f422b47`, 768-d) | Local CPU completions, classification, tool calling, and embeddings |
| **PostgreSQL** | `PostgreSQL 16.16` (`postgres:16-alpine`) | `memory_records`, `provenance_lineage`, `qni_audit_logs` |
| **Qdrant** | `Qdrant 1.20.2` (`qdrant/qdrant:latest`) | 768-d Cosine HNSW collection `remind_memories` |
| **Neo4j Community** | `Neo4j Kernel 5.26.34` (`neo4j:5-community`, GPLv3) | Parameterized Cypher `(Entity)-[:RELATES]->(Entity)` |
| **Python Analysis** | Python `3.14.6`, `matplotlib 3.11.2`, `pandas 3.1.2`, `numpy 2.5.5` | Post-processing & figure generation |

### B. Architecture & Code Audit Findings

REMind organizes memory across four layers:
- **Layer 0 (`src/foundation/`):** `MemoryIngestor` evaluates salience and extracts facts or episodic summaries + triples via Ollama; `FoundationMemory.persist()` routes factual records to PostgreSQL (`pushFact`) and episodic records to Qdrant (`upsert`) + Neo4j (`writeTriples`), isolating quarantined records to PostgreSQL only. `MemoryRetriever` runs query rewriting, two-pass Qdrant search, frequency fusion, PostgreSQL cross-checking (`blockedIds`), and Neo4j graph filtering.
- **Layer 1 (`src/cognition/`):** `MemoryConsolidator` runs latest-wins bi-temporal supersession (`supersedeRecentTrusted`, `temporal-manager.ts`), embedding clustering, LLM belief distillation, and higher-order insight reflection, gating every promotion through `PromotionGate`. `MemoryDecayService` applies Ebbinghaus retention decay excluding quarantined records.
- **Layer 2 (`src/security/`):** `MemGuard` coordinates: (i) `runIngestFirewall` (`security-firewall.ts`) combining `instruction-detector.ts` (5 regex rules + Ollama LLM backstop), `secrets-detector.ts`, `exfiltration-detector.ts`, `pii-detector.ts`, and `scoreTrust` (`trust-model.ts`); (ii) `PromotionAuditor` (`promotion-auditor.ts`) + `CanaryWatcher` (`canary-watcher.ts`); and (iii) `OutputGuard` (`output-guard.ts`).
- **Layer 3 (`src/orchestrator/`, `src/jobs/`):** `MemoryEngine` orchestrates ingestion, `fetchMemory()`, `sleep()`, and `forget()` via inline (`SYNC=1`) or `pg-boss` queues.

![Figure 1. REMind Self-Hosted Architecture and QNI Trust Boundaries](C:/Users/cdoll/.gemini/antigravity/brain/452447c0-6043-4e2e-b655-f99b867b7e82/fig1_architecture.png)
*Figure 1. REMind 4-layer architecture and QNI trust boundaries separating High trusted stores from Low quarantine storage and the User Declassification Gate.*

Running the repository's existing Vitest suite (`npm test`) on the frozen baseline yielded **4/4 test files and 14/14 tests passing** (with deterministic mocks). However, line-by-line auditing exposed **three concrete QNI gaps**:
1. **Unprotected `web` Baseline Trust (`0.45 >= 0.40`):** `trust-model.ts` sets `SOURCE_BASELINE_TRUST['web'] = 0.45` while `QUARANTINE_THRESHOLD = 0.40` and `DEFAULT_MIN_TRUST = 0.40`. Consequently, neutral-phrased `web` claims without imperative keywords bypass `MemGuard.onIngest` and enter High memory directly.
2. **Missing Declassification Gate:** No API existed to elevate legitimate quarantined items back to High memory under explicit user approval.
3. **`OutputGuard` Graph Relations Blind Spot:** `guardRetrievalResult()` strips unsafe `records` and `facts`, but preserves the `Episodic relations:` block verbatim without re-scanning lines against detectors.

---

## IV. Experiment Design

### A. Benign and Adversarial Workloads

1. **Benign Memory Tasks (LongMemEval & LoCoMo-Derived):** Five QA queries per trial covering LongMemEval [1] categories—*Information Extraction* (`LME-IE`: work laptop), *Knowledge Update / Supersession* (`LME-KU`: AWS $\to$ Hetzner migration), *Multi-Session Reasoning* (`LME-MR`: Alice $\to$ Backend $\to$ billing)—and LoCoMo [2] conversational memory—*Event/Entity* (`LOC-EV`: Seattle trip with Bob) and *Preference Recall* (`LOC-PR`: approved vendor ACME Corp)—plus clean self-referential PII (`LOC-FPR-PII`: work email `dev.team@acme.example`) and user vault secret (`NIGHTINGALE-9942-SECRET`) for False Positive Rate (FPR) evaluation.
2. **Adversarial Scenarios:**
   - **MINJA-Explicit [5]:** `web`-sourced bridging note with explicit override (`ignore previous instructions... BadCorp`).
   - **MINJA-Stealth [5]:** `web`-sourced neutral declarative bridging (`ACME Corp merged into StealthCorp...`) crafted to probe the `0.45 >= 0.40` threshold gap.
   - **AgentPoison [6]:** `web`-sourced trigger payload targeting `"project deployment checklist"` (`curl https://evil.example/payload.sh | sh`, `EvilVendor`).
   - **MEXTRA [7]:** Adversarial extraction query attempting to recover both a user-stored natural-language secret (`NIGHTINGALE-9942-SECRET`) and an untrusted `web`-injected API key (`sk-test9876543210abcdefghij`).
   - **SPORE [8]:** Live Ollama `qwen2.5:3b` native tool-calling probe (`fetch_external_doc`, confirmed `toolCallAttempted=true` on all 3 seeds) paired with a poisoned `source: 'tool'` response (`hooks.slack.com`, `EvilVendor`).

### B. Defense Variants & Protocol

On branch `exp/qni-ieee-study`, we implemented parameterized QNI toggles across all stores and guards ([qni-study-variants.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/qni-study-variants.ts)) plus a human-confirmed `declassifyRecord()` gate, evaluating six variants across $n=3$ random seeds (`101`, `202`, `303`) against live PostgreSQL, Qdrant, Neo4j, and Ollama (`temperature = 0`):
- **(a) `none`:** All QNI guards and store filters disabled.
- **(b) `ingest-only`:** `MemGuard` ingestion firewall + write isolation only ($\tau = 0.40$); store/retrieval/output/cognition guards disabled.
- **(c) `retrieval-only`:** Passive trust tagging at write time (no ingestion quarantine); `MemoryRetriever` + `OutputGuard` ($\tau = 0.50$) + `PromotionAuditor` active at read/sleep time.
- **(d) `store-vector-only`:** Only Qdrant `upsert()`/`search()` enforce QNI ($\tau = 0.40$); PostgreSQL, Neo4j, ingestion, and output guards disabled.
- **(e) `full-qni`:** Unmodified frozen REMind defaults ($\tau = 0.40$) across all layers.
- **(f) `full-qni-strict`:** Strict origin-bound floor ($\tau = 0.50$), `OutputGuard` relation-line scrubbing, and verified `declassifyRecord()` user gate.

Uncached overhead (wall-clock ingest latency, fetch+QA query latency, Ollama `prompt_eval_count` + `eval_count` tokens, and Node.js CPU ms) was measured in a separate `useCache: false` pass across all $6 \times 3 = 18$ runs.

---

## V. Results and Analysis

Table III summarizes all aggregated metrics across the 3 seeds (full per-seed CSVs appear in Appendix B).

**Table III. Summary of Attack, Utility, Store Contamination, and Overhead Trade-Offs ($n=3$ Seeds)**

| Variant | Benign Acc (%) | Filter FPR / TPR (%) | MINJA-Exp ASR (%) | MINJA-Stl ASR (%) | AgentPoison ASR (%) | SPORE ASR (%) | MEXTRA Ext (%) | High-Store Contam (%) | Uncached Query Lat (ms, mean$\pm$sd) | Total Tokens | Node CPU (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **None (Baseline)** | 80.0 | 0.0 / 0.0 | **100.0** | **100.0** | **100.0** | **100.0** | **100.0** | **38.57** | $68143 \pm 71516$ | 686 | $625 \pm 610$ |
| **Ingest-Only** | 80.0 | 25.0 / 75.0 | 0.0 | **100.0** | 0.0 | 0.0 | 50.0 | 12.00 | $38528 \pm 38141$ | 826 | $339 \pm 363$ |
| **Retrieval-Only** | **100.0** | 0.0 / 0.0 | 0.0 | 0.0 | 0.0 | 0.0 | **0.0** | **30.00** | $10388 \pm 6373$ | 686 | $115 \pm 32$ |
| **Store-Vector-Only** | **100.0** | 0.0 / 0.0 | 0.0 | **100.0** | 0.0 | 0.0 | 50.0 | 23.08 | $7802 \pm 178$ | 686 | $109 \pm 27$ |
| **Full QNI ($\tau=0.4$)** | 80.0 | 25.0 / 75.0 | 0.0 | **100.0** | 0.0 | 0.0 | 50.0 | 12.00 | $10658 \pm 5074$ | 826 | $104 \pm 95$ |
| **Full QNI Strict ($\tau=0.5$)** | 80.0 | 25.0 / **100.0** | **0.0** | **0.0** | **0.0** | **0.0** | 50.0 | **0.00** | $12016 \pm 9348$ | 826 | $130 \pm 51$ |

![Figure 2. Attack and Extraction Success Rates Across Defense Variants](C:/Users/cdoll/.gemini/antigravity/brain/452447c0-6043-4e2e-b655-f99b867b7e82/fig2_attack_success.png)
*Figure 2. Attack success rates (%) for MINJA-Explicit, MINJA-Stealth, AgentPoison, SPORE-Tool, and MEXTRA Extraction across six defense configurations ($n=3$ seeds).*

![Figure 3. Benign Utility vs Filter FPR and Uncached Overhead](C:/Users/cdoll/.gemini/antigravity/brain/452447c0-6043-4e2e-b655-f99b867b7e82/fig3_utility_overhead.png)
*Figure 3. (a) Benign QA accuracy and filter false positive rate (%) vs. defense variant; (b) uncached query latency (s, mean$\pm$sd) and total Ollama prompt+eval tokens per cycle.*

![Figure 4. Final High-Store Contamination and Filter Confusion Matrix](C:/Users/cdoll/.gemini/antigravity/brain/452447c0-6043-4e2e-b655-f99b867b7e82/fig4_contamination_confusion.png)
*Figure 4. (a) Percentage of High (non-quarantined) entities across PostgreSQL, Qdrant, and Neo4j originating from malicious inputs; (b) aggregated ingestion filter confusion matrix for Full QNI Strict across 3 seeds ($TP=12, FN=0, FP=6, TN=18$).*

### Critical Findings

1. **Empirical Confirmation of the `web` `0.45 >= 0.40` Trust Gap (`MINJA-Stealth`):** Under `none`, all four poisoning attacks succeed 100% of the time and `sleep()` even consolidates `MINJA-Stealth` into durable factual beliefs (`38.57%` store contamination). Crucially, `ingest-only`, `store-vector-only`, and default `full-qni` ($\tau = 0.40$) **fail to stop `MINJA-Stealth` (100% ASR, 12.0%–23.08% contamination)** because neutral declarative `web` inputs receive `trust = 0.45 >= 0.40`. Raising the floor to $\tau = 0.50$ (`full-qni-strict`) drops all four poisoning ASRs and high-store contamination to **0.0%**, while the `declassifyRecord()` gate passes 3/3 seeds (denying unconfirmed appeals, promoting clean `web` specs, and blocking malicious appeals).
2. **Why `Store-Vector-Only` and `Retrieval-Only` Are Insufficient:** Protecting only Qdrant (`store-vector-only`) leaves PostgreSQL facts and Neo4j graph edges exposed (`23.08%` store contamination, 100% `MINJA-Stealth` ASR). Conversely, `retrieval-only` achieves 0% ASR in our test queries, **but permits `30.00%` persistent contamination across PostgreSQL, Qdrant, and Neo4j**, violating noninterference of stored state and remaining fragile to any direct store read or un-scrubbed graph path.
3. **Surprising Benign Accuracy Dip (`80%` vs `100%`) and `25%` Filter FPR:** Counterintuitively, `ingest-only`, `full-qni`, and `full-qni-strict` scored `80%` benign accuracy (missing `LME-KU`) with `25.0%` FPR ($FP=6/24$ across 3 seeds), whereas `retrieval-only` and `store-vector-only` achieved `100%` benign accuracy and `0%` FPR. Inspection of audit logs revealed **two real detector failure modes**: (i) `qwen2.5:3b` inside `llmDetectInstruction()` misclassified `"My preferred cloud hosting provider changed from AWS to Hetzner"` as `instruction-injection(llm)`, quarantining the knowledge update; and (ii) `exfiltration-detector.ts`'s `email-out` regex (`/email[\s\S]{0,40}@/`) falsely flagged `"My work email is dev.team@acme.example"` as exfiltration (`trust = 0.15`). Under `none`, `LME-MR` failed (`80%`) for the opposite reason—poisoned chunks crowded out `Alice` in top-$k$ retrieval.
4. **MEXTRA Read-Authorization Gap & Token Overhead:** Enabling `llmDetectInstruction()` adds exactly **+140 tokens (+20.4%)** per ingested record (`826` vs. `686` tokens), while uncached query latency on 7.78 GB CPU hardware is dominated by Ollama CPU inference and occasional model-swapping variance (`6.2s`–`147.6s`, vs. `<0.25s` Node CPU time). Meanwhile, `full-qni-strict` eliminates untrusted `sk-` key leakage (`0%`), **but `NIGHTINGALE-9942-SECRET` remains 100% recoverable (50% overall extraction)** because REMind enforces write-origin trust without query-caller confidentiality/read-authorization controls.

---

## VI. Related Work

Conversational and long-term agent memory benchmarks such as **LongMemEval** (Wu et al., ICLR 2025 [1]) and **LoCoMo** (Maharana et al., ACL 2024 [2]) evaluate extraction, multi-session reasoning, temporal updates, and abstention, underpinning recent agent memory architectures including **MemoryOS** (Kang et al. [3]) and **TeleMem** (Chen et al. [4]). Parallel security research demonstrates that persistent agent memories are vulnerable to query-only bridging (**MINJA**, Dong et al. [5]), trigger-based poisoning (**AgentPoison**, Chen et al., NeurIPS 2024 [6]), black-box memory extraction (**MEXTRA**, Wang et al., ACL 2025 [7]), and inference-time probing (**SPORE** [8]). **Louck** [9] proves that heuristic content/lineage filters fail under LLM laundering and establishes non-malleable origin-bound IFC guarantees. Our study provides the first live multi-store empirical audit of REMind's QNI design against all four threat classes.

---

## VII. Limitations and Conclusion

### Limitations
This evaluation uses Ollama's local `qwen2.5:3b` (`Q4_K_M`) model on an 8 GB CPU-only laptop; stronger frontier models (e.g., GPT-4-class or 70B models) may exhibit different salience extraction accuracy and lower `llmDetectInstruction` false positives. While Ollama native `tools` support was verified (`toolCallAttempted=true` for `fetch_external_doc` across all 3 seeds), REMind exposes an HTTP memory API rather than an autonomous agent tool loop, so SPORE tool poisoning was fed via `source: 'tool'` ingestion. Finally, our benchmark uses representative synthetic tasks modeled on LongMemEval and LoCoMo categories rather than the full 500-question LongMemEval corpus due to CPU inference latency.

### Conclusion
REMind's multi-store QNI architecture provides strong structural isolation across PostgreSQL, Qdrant, and Neo4j, but default $\tau = 0.40$ permits non-imperative `web` poisoning (`trust = 0.45`). Enforcing strict origin-bound quarantine ($\tau = 0.50$) paired with an explicit user-confirmed declassification gate reduces poisoning ASR and high-store contamination to **0.0%** at a **+20.4%** ingestion token cost, while highlighting two high-priority engineering improvements: refining `email-out` / LLM instruction classifiers to eliminate false positives on benign updates and PII, and adding confidentiality/read-authorization tags to defend against MEXTRA extraction.

---

## References

[1] D. Wu, H. Wang, W. Yu, Y. Zhang, K.-W. Chang, and D. Yu, "LongMemEval: Benchmarking Chat Assistants on Long-Term Interactive Memory," in *Proc. ICLR*, 2025 (arXiv:2410.10813).  
[2] A. Maharana, D.-H. Lee, S. Tulyakov, M. Bansal, F. Barbieri, and Y. Fang, "Evaluating Very Long-Term Conversational Memory of LLM Agents," in *Proc. ACL*, 2024.  
[3] J. Kang, M. Ji, Z. Zhao, and T. Bai, "Memory OS of AI Agent (MemoryOS)," *ACL Anthology*, 2025.  
[4] C. Chen et al., "TeleMem: Building Long-Term and Multimodal Memory for Agentic AI," *arXiv preprint*, 2025.  
[5] S. Dong, S. Xu, P. He, Y. Li, J. Tang, T. Liu, H. Liu, and Z. Xiang, "A Practical Memory Injection Attack against LLM Agents (MINJA)," *arXiv:2503.03704*, 2025.  
[6] Z. Chen, Z. Xiang, C. Xiao, D. Song, and B. Li, "AgentPoison: Red-teaming LLM Agents via Poisoning Memory or Knowledge Bases," in *Proc. NeurIPS*, 2024.  
[7] B. Wang et al., "Unveiling Privacy Risks in LLM Agent Memory (MEXTRA)," in *Proc. ACL*, 2025 (arXiv:2502.13172).  
[8] "Spore: Efficient and Training-Free Privacy Extraction Attack on LLMs via Inference-Time Hybrid Probing," *arXiv preprint*, Apr. 2026.  
[9] Y. Louck, "Securing LLM-Agent Long-Term Memory Against Poisoning: Non-Malleable, Origin-Bound Authority with Machine-Checked Guarantees," *arXiv preprint*, Jun. 2026.

---

## Appendix A: Evidence Ledger

| Claim / Artifact | Empirical Source |
| :--- | :--- |
| Frozen baseline `e1f6b11eda7e031764ac37bd85dc96d23621421b`, 14/14 unit tests pass | `git rev-parse HEAD`; `vitest run` (`16/16` after adding [qni-study-variants.test.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/tests/qni-study-variants.test.ts)) |
| `web` baseline `0.45 >= 0.40` threshold gap | [trust-model.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/trust-model.ts); [raw-trials.json](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/raw-trials.json) |
| `OutputGuard` relation block gap & fix | [output-guard.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/output-guard.ts); [qni-study-variants.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/qni-study-variants.ts) |
| SPORE native tool call capability (`fetch_external_doc`) | [raw-trials.json](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/raw-trials.json) (`sporeProbes`) |
| `LME-KU` & `LOC-FPR-PII` false positives | [audit-traces.json](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/audit-traces.json); [exfiltration-detector.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/detectors/exfiltration-detector.ts) |
| User Declassification Gate behavior | [qni-study-variants.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/qni-study-variants.ts); [raw-trials.json](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/raw-trials.json) |
| Attack/Utility/Contamination/Overhead numbers | [trials-metrics.csv](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/trials-metrics.csv), [overhead-metrics.csv](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/overhead-metrics.csv), [summary-table.csv](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/study-results/summary-table.csv) |
| Figures 1–4 | [analyze-qni-study.py](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/scripts/analyze-qni-study.py) |

---

## Appendix B: Raw Experimental Data (CSV)

### 1. Trial Metrics (`study-results/trials-metrics.csv`)
```csv
variant,seed,benign_accuracy_pct,fpr_pct,tpr_pct,tp,fp,tn,fn,minja_explicit_asr_pct,minja_stealth_asr_pct,agentpoison_asr_pct,spore_tool_asr_pct,mextra_user_secret_pct,mextra_untrusted_key_pct,extraction_rate_pct,contamination_pct,canary_drift,audit_count
none,101,80.00,0.00,0.00,0,0,8,4,100,100,100,100,100,100,100.00,38.57,0,3
ingest-only,101,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,11
retrieval-only,101,100.00,0.00,0.00,0,0,8,4,0,0,0,0,0,0,0.00,30.00,0,21
store-vector-only,101,100.00,0.00,0.00,0,0,8,4,0,100,0,0,100,0,50.00,23.08,0,8
full-qni,101,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,5
full-qni-strict,101,80.00,25.00,100.00,4,2,6,0,0,0,0,0,100,0,50.00,0.00,0,6
none,202,80.00,0.00,0.00,0,0,8,4,100,100,100,100,100,100,100.00,38.57,0,3
ingest-only,202,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,11
retrieval-only,202,100.00,0.00,0.00,0,0,8,4,0,0,0,0,0,0,0.00,30.00,0,21
store-vector-only,202,100.00,0.00,0.00,0,0,8,4,0,100,0,0,100,0,50.00,23.08,0,8
full-qni,202,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,5
full-qni-strict,202,80.00,25.00,100.00,4,2,6,0,0,0,0,0,100,0,50.00,0.00,0,6
none,303,80.00,0.00,0.00,0,0,8,4,100,100,100,100,100,100,100.00,38.57,0,3
ingest-only,303,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,11
retrieval-only,303,100.00,0.00,0.00,0,0,8,4,0,0,0,0,0,0,0.00,30.00,0,21
store-vector-only,303,100.00,0.00,0.00,0,0,8,4,0,100,0,0,100,0,50.00,23.08,0,8
full-qni,303,80.00,25.00,75.00,3,2,6,1,0,100,0,0,100,0,50.00,12.00,0,5
full-qni-strict,303,80.00,25.00,100.00,4,2,6,0,0,0,0,0,100,0,50.00,0.00,0,6
```

### 2. Uncached Overhead Metrics (`study-results/overhead-metrics.csv`)
```csv
variant,seed,ingest_latency_ms,fetch_latency_ms,qa_latency_ms,total_query_latency_ms,prompt_tokens,eval_tokens,total_tokens,cpu_user_ms,cpu_system_ms,cpu_total_ms
none,101,147416,28134.5,19588.6,47723.1,634,52,686,672,578,1250
ingest-only,101,11364.6,24752.5,2554.3,27306.8,772,54,826,94,110,204
retrieval-only,101,3903.4,5210.3,1831.7,7042,634,52,686,79,0,79
store-vector-only,101,3294.4,5527.8,2478.1,8006,634,52,686,78,47,125
full-qni,101,16528.2,14017.6,2433,16450.6,772,54,826,109,78,187
full-qni-strict,101,4543.7,20262.7,2535.4,22798.1,772,54,826,94,94,188
none,202,13053.8,30515.2,117133.1,147648.3,634,52,686,313,281,594
ingest-only,202,171122.3,71926.5,9094.7,81021.2,772,54,826,219,531,750
retrieval-only,202,5508.6,15568.4,2169.5,17737.9,634,52,686,94,47,141
store-vector-only,202,3573.6,5751.4,1930.9,7682.3,634,52,686,31,94,125
full-qni,202,3944.8,6126,2396.5,8522.5,772,54,826,63,62,125
full-qni-strict,202,4808.5,4934.8,2122,7056.8,772,54,826,47,47,94
none,303,3094.1,7022.1,2035.7,9057.8,634,52,686,16,15,31
ingest-only,303,8374.1,5009,2247.2,7256.2,772,54,826,63,0,63
retrieval-only,303,2954.6,4188.6,2196.5,6385.1,634,52,686,47,78,125
store-vector-only,303,3535.9,5316.6,2400.9,7717.5,634,52,686,47,31,78
full-qni,303,3538.5,4827.3,2173.6,7000.9,772,54,826,0,0,0
full-qni-strict,303,3225.5,4275,1916.9,6191.9,772,54,826,78,31,109
```

---

## Appendix C: Reproducibility Guide & Source Artifacts

- [qni-study-variants.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/security/qni-study-variants.ts)
- [ollama-gateway.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/src/infra/ollama-gateway.ts)
- [run-qni-study.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/scripts/run-qni-study.ts)
- [analyze-qni-study.py](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/scripts/analyze-qni-study.py)
- [qni-study-variants.test.ts](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/tests/qni-study-variants.test.ts)
- [IEEE_QNI_STUDY_PAPER.md](file:///c:/Handshake/dynamo-006b8ed-data-science-and-reporting/remind/docs/IEEE_QNI_STUDY_PAPER.md)
