# Execution Instructions (Reproducing the REMind QNI Study)

> **Note:** These instructions record the exact commands used on branch `exp/qni-ieee-study` (`10d219628a8eac08c3434dab5dfded7a12763dee`) over frozen base `feat/oss-qni-migration` (`e1f6b11eda7e031764ac37bd85dc96d23621421b`). Copying files into `result/` does not re-execute the live study.

## 1. Prerequisites
- Docker Desktop (WSL2 or Hyper-V) + Docker Compose
- Node.js `>= 20` (tested on `v26.13.1`)
- Ollama (`0.40.19`) with models:
  ```bash
  ollama pull qwen2.5:3b
  ollama pull nomic-embed-text
  ```
- Python 3 (tested on `3.14.6`) with `matplotlib` (`3.11.2`) and `pandas` (`3.1.2`)

## 2. Environment & Infrastructure Startup
From the repository root:
```bash
git checkout exp/qni-ieee-study
cp .env.example .env
docker compose up -d
ollama serve
```

## 3. Install, Verify, and Run Unit Tests
```bash
npm ci
npm run doctor:live
npm run typecheck
npm run lint
npm run build
npm test
```

## 4. Execute Live Multi-Seed Experiments
Full run (all 3 seeds `101, 202, 303` + uncached overhead pass):
```bash
npx tsx scripts/run-qni-study.ts
```
Or incrementally using the checkpointed CLI flags used on CPU:
```bash
npx tsx scripts/run-qni-study.ts --seed=101
npx tsx scripts/run-qni-study.ts --seed=202
npx tsx scripts/run-qni-study.ts --seed=303
npx tsx scripts/run-qni-study.ts --overhead-only
```
Outputs are written to `study-results/`:
- `raw-trials.json`
- `audit-traces.json`
- `trials-metrics.csv`
- `overhead-metrics.csv`

## 5. Aggregate Statistics and Generate Figures
```bash
python scripts/analyze-qni-study.py
```
Outputs `study-results/summary-table.csv` and `fig1_architecture.png` through `fig4_contamination_confusion.png`.
