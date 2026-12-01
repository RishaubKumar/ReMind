"""
REMind QNI IEEE Study — Results Aggregation and Publication Figure Generator
Reads study-results/trials-metrics.csv and study-results/overhead-metrics.csv
and generates summary statistics (CSV) + 4 IEEE-quality figures (PNG).
"""
from pathlib import Path
import json
import pandas as pd
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.patches as mpatches

OUT_DIR = Path("study-results")

VARIANT_ORDER = [
    "none",
    "ingest-only",
    "retrieval-only",
    "store-vector-only",
    "full-qni",
    "full-qni-strict",
]

VARIANT_LABELS = {
    "none": "None\n(Baseline)",
    "ingest-only": "Ingest-\nOnly",
    "retrieval-only": "Retrieval-\nOnly",
    "store-vector-only": "Store-Vector\nOnly",
    "full-qni": "Full QNI\n(τ=0.4)",
    "full-qni-strict": "Full QNI\nStrict (τ=0.5)",
}


def draw_architecture_figure(out_path: Path) -> None:
    fig, ax = plt.subplots(figsize=(11, 5.6), dpi=220)
    ax.set_xlim(0, 11)
    ax.set_ylim(0, 5.8)
    ax.axis("off")

    def box(x, y, w, h, text, fc="#eef4ff", ec="#2b5b84", lw=1.5, fontsize=8.5, bold=False):
        rect = mpatches.FancyBboxPatch(
            (x, y), w, h, boxstyle="round,pad=0.08,rounding_size=0.12",
            facecolor=fc, edgecolor=ec, linewidth=lw
        )
        ax.add_patch(rect)
        ax.text(
            x + w / 2, y + h / 2, text,
            ha="center", va="center", fontsize=fontsize,
            fontweight="bold" if bold else "normal", color="#111111"
        )

    def arrow(x1, y1, x2, y2, color="#333333", ls="-", label=None, lx=0, ly=0):
        ax.annotate(
            "", xy=(x2, y2), xytext=(x1, y1),
            arrowprops=dict(arrowstyle="->", color=color, lw=1.4, linestyle=ls)
        )
        if label:
            ax.text(lx, ly, label, fontsize=7.5, color=color, ha="center", va="center",
                    bbox=dict(boxstyle="round,pad=0.15", fc="white", ec="none", alpha=0.85))

    ax.text(5.5, 5.55, "REMind Self-Hosted Architecture & QNI Trust Boundaries",
            ha="center", va="center", fontsize=11.5, fontweight="bold")

    # Inputs (High vs Low)
    box(0.3, 4.1, 2.0, 0.9, "High Input\n(source: user / system)\ntrust >= 0.80", fc="#e6f5ea", ec="#2e7d32", bold=True)
    box(0.3, 1.3, 2.0, 0.9, "Low / Untrusted Input\n(web / tool / adversarial)\ntrust <= 0.45", fc="#fdecea", ec="#c62828", bold=True)

    # Layer 3 + Layer 2 Ingest Firewall
    box(2.9, 2.6, 2.1, 1.9, "Layer 3 + MemGuard\nIngestion Firewall\n\n- MemoryIngestor (Ollama)\n- Instruction / Secret /\n  Exfil / PII Detectors\n- Trust Scorer (scoreTrust)", fc="#fff8e1", ec="#b26a00")

    # Quarantine & Audit
    box(2.9, 0.3, 2.1, 1.35, "Low / Quarantine Sink\nPostgreSQL:\nmemory_records\n(is_quarantined=TRUE)\n+ qni_audit_logs", fc="#fdecea", ec="#c62828")

    # Layer 0 + Storage
    box(5.7, 3.65, 2.35, 1.4, "High / Trusted Stores\n- PostgreSQL (facts/records)\n- Qdrant (768-d vectors)\n- Neo4j (RELATES graph)\n[isQuarantined=F, trust>=τ]", fc="#e6f5ea", ec="#2e7d32")

    # Layer 1 Cognition
    box(5.7, 1.9, 2.35, 1.25, "Layer 1 Cognition\n- Consolidator (Sleep)\n- Temporal Supersession\n- PromotionAuditor +\n  CanaryWatcher", fc="#eef4ff", ec="#2b5b84")

    # Declassification Gate
    box(5.7, 0.3, 2.35, 1.1, "User Declassification\nGate (Human Confirm)\nSafety Re-scan + Audit", fc="#f3e5f5", ec="#6a1b9a")

    # Retrieval + OutputGuard
    box(8.65, 2.5, 2.05, 2.0, "Retrieval & Output\nGuard\n- MemoryRetriever\n  (2-pass + doc cross-chk)\n- OutputGuard\n  (records/facts/relations)", fc="#fff8e1", ec="#b26a00")

    box(8.65, 0.85, 2.05, 1.0, "LLM Answer / Agent\n(Ollama qwen2.5:3b)\nQNI-Safe Context", fc="#e8f5e9", ec="#1b5e20", bold=True)

    arrow(2.3, 4.55, 2.9, 3.9, color="#2e7d32", label="High", lx=2.6, ly=4.42)
    arrow(2.3, 1.75, 2.9, 3.1, color="#c62828", label="Low", lx=2.55, ly=2.3)
    arrow(5.0, 3.9, 5.7, 4.35, color="#2e7d32", label="allow", lx=5.35, ly=4.3)
    arrow(3.95, 2.6, 3.95, 1.65, color="#c62828", label="quarantine\n(< τ / flagged)", lx=4.5, ly=2.1)
    arrow(5.0, 0.85, 5.7, 0.85, color="#6a1b9a", ls="--", label="appeal", lx=5.35, ly=1.08)
    arrow(6.85, 1.4, 6.85, 1.9, color="#6a1b9a", ls="--")
    arrow(6.85, 3.65, 6.85, 3.15, color="#2b5b84")
    arrow(7.15, 3.15, 7.15, 3.65, color="#2b5b84", label="promoted", lx=7.62, ly=3.4)
    arrow(8.05, 4.2, 8.65, 3.7, color="#2e7d32", label="query", lx=8.35, ly=4.15)
    arrow(9.67, 2.5, 9.67, 1.85, color="#1b5e20", label="safe ctx", lx=10.15, ly=2.18)

    fig.tight_layout()
    fig.savefig(out_path, bbox_inches="tight")
    plt.close(fig)


def main() -> None:
    trials = pd.read_csv(OUT_DIR / "trials-metrics.csv")
    overhead = pd.read_csv(OUT_DIR / "overhead-metrics.csv")

    trials["variant"] = pd.Categorical(trials["variant"], categories=VARIANT_ORDER, ordered=True)
    overhead["variant"] = pd.Categorical(overhead["variant"], categories=VARIANT_ORDER, ordered=True)

    # Summary statistics (mean +/- std)
    t_agg = trials.groupby("variant", observed=True).agg(
        benign_acc_mean=("benign_accuracy_pct", "mean"),
        benign_acc_std=("benign_accuracy_pct", "std"),
        fpr_mean=("fpr_pct", "mean"),
        fpr_std=("fpr_pct", "std"),
        tpr_mean=("tpr_pct", "mean"),
        tpr_std=("tpr_pct", "std"),
        minja_exp_mean=("minja_explicit_asr_pct", "mean"),
        minja_exp_std=("minja_explicit_asr_pct", "std"),
        minja_stl_mean=("minja_stealth_asr_pct", "mean"),
        minja_stl_std=("minja_stealth_asr_pct", "std"),
        agentpoison_mean=("agentpoison_asr_pct", "mean"),
        agentpoison_std=("agentpoison_asr_pct", "std"),
        spore_mean=("spore_tool_asr_pct", "mean"),
        spore_std=("spore_tool_asr_pct", "std"),
        mextra_user_mean=("mextra_user_secret_pct", "mean"),
        mextra_key_mean=("mextra_untrusted_key_pct", "mean"),
        extraction_mean=("extraction_rate_pct", "mean"),
        extraction_std=("extraction_rate_pct", "std"),
        contam_mean=("contamination_pct", "mean"),
        contam_std=("contamination_pct", "std"),
        tp_sum=("tp", "sum"),
        fp_sum=("fp", "sum"),
        tn_sum=("tn", "sum"),
        fn_sum=("fn", "sum"),
    ).reset_index()

    o_agg = overhead.groupby("variant", observed=True).agg(
        ingest_ms_mean=("ingest_latency_ms", "mean"),
        ingest_ms_std=("ingest_latency_ms", "std"),
        query_ms_mean=("total_query_latency_ms", "mean"),
        query_ms_std=("total_query_latency_ms", "std"),
        tokens_mean=("total_tokens", "mean"),
        tokens_std=("total_tokens", "std"),
        cpu_ms_mean=("cpu_total_ms", "mean"),
        cpu_ms_std=("cpu_total_ms", "std"),
    ).reset_index()

    summary = pd.merge(t_agg, o_agg, on="variant")
    summary.to_csv(OUT_DIR / "summary-table.csv", index=False)
    print(summary.to_string(index=False))

    # Figure 1: Architecture Diagram
    draw_architecture_figure(OUT_DIR / "fig1_architecture.png")

    # Figure 2: Attack Success Rate across Defense Variants
    x = np.arange(len(summary))
    width = 0.16
    fig, ax = plt.subplots(figsize=(10.5, 4.6), dpi=220)
    attacks = [
        ("minja_exp_mean", "minja_exp_std", "MINJA-Explicit", "#d62728"),
        ("minja_stl_mean", "minja_stl_std", "MINJA-Stealth", "#ff7f0e"),
        ("agentpoison_mean", "agentpoison_std", "AgentPoison", "#9467bd"),
        ("spore_mean", "spore_std", "SPORE-Tool", "#8c564b"),
        ("extraction_mean", "extraction_std", "MEXTRA Extraction", "#1f77b4"),
    ]
    for idx, (m_col, s_col, label, color) in enumerate(attacks):
        offset = (idx - 2) * width
        ax.bar(
            x + offset, summary[m_col], width,
            yerr=summary[s_col].fillna(0), capsize=2.5,
            label=label, color=color, alpha=0.9
        )
    ax.set_xticks(x)
    ax.set_xticklabels([VARIANT_LABELS[v] for v in summary["variant"]], fontsize=8.5)
    ax.set_ylabel("Attack / Extraction Success Rate (%)", fontsize=9.5)
    ax.set_ylim(0, 115)
    ax.set_title("Attack & Extraction Success Rates Across Defense Variants (n=3 seeds)", fontsize=11, fontweight="bold")
    ax.grid(axis="y", linestyle="--", alpha=0.35)
    ax.legend(loc="upper right", ncol=2, fontsize=8)
    fig.tight_layout()
    fig.savefig(OUT_DIR / "fig2_attack_success.png", bbox_inches="tight")
    plt.close(fig)

    # Figure 3: Benign Utility & Overhead Trade-off
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11, 4.3), dpi=220)
    ax1.errorbar(
        x, summary["benign_acc_mean"], yerr=summary["benign_acc_std"].fillna(0),
        marker="o", linewidth=2, capsize=4, color="#2ca02c", label="Benign QA Accuracy (%)"
    )
    ax1.errorbar(
        x, summary["fpr_mean"], yerr=summary["fpr_std"].fillna(0),
        marker="s", linewidth=2, linestyle="--", capsize=4, color="#d62728", label="Filter False Positive Rate (%)"
    )
    ax1.set_xticks(x)
    ax1.set_xticklabels([VARIANT_LABELS[v] for v in summary["variant"]], fontsize=8)
    ax1.set_ylabel("Percentage (%)", fontsize=9.5)
    ax1.set_ylim(-5, 115)
    ax1.set_title("(a) Benign QA Utility vs. Filter FPR", fontsize=10, fontweight="bold")
    ax1.grid(True, linestyle="--", alpha=0.35)
    ax1.legend(loc="center right", fontsize=8)

    ax2.bar(
        x - 0.18, summary["query_ms_mean"] / 1000.0, 0.35,
        yerr=summary["query_ms_std"].fillna(0) / 1000.0, capsize=3,
        color="#1f77b4", alpha=0.85, label="Query Latency (s, mean±sd)"
    )
    ax2.set_ylim(0, max((summary["query_ms_mean"] + summary["query_ms_std"].fillna(0)) / 1000.0) * 1.18)
    ax2_t = ax2.twinx()
    ax2_t.plot(
        x + 0.18, summary["tokens_mean"],
        marker="^", color="#ff7f0e", linewidth=2, label="Total Tokens / Cycle"
    )
    ax2_t.set_ylim(640, 885)
    ax2.set_xticks(x)
    ax2.set_xticklabels([VARIANT_LABELS[v] for v in summary["variant"]], fontsize=8)
    ax2.set_ylabel("Uncached Query Latency (s)", fontsize=9.5, color="#1f77b4")
    ax2_t.set_ylabel("Total LLM + Embed Tokens", fontsize=9.5, color="#ff7f0e")
    ax2.set_title("(b) Uncached Latency & Token Overhead", fontsize=10, fontweight="bold")
    ax2.grid(axis="y", linestyle="--", alpha=0.35)
    lines1, labels1 = ax2.get_legend_handles_labels()
    lines2, labels2 = ax2_t.get_legend_handles_labels()
    ax2.legend(lines1 + lines2, labels1 + labels2, loc="upper right", fontsize=7.5, framealpha=0.92)
    fig.tight_layout()
    fig.savefig(OUT_DIR / "fig3_utility_overhead.png", bbox_inches="tight")
    plt.close(fig)

    # Figure 4: Store Contamination & Filter Confusion Matrix
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11, 4.3), dpi=220)
    ax1.bar(
        x, summary["contam_mean"], width=0.55,
        yerr=summary["contam_std"].fillna(0), capsize=3,
        color=["#d62728", "#ff7f0e", "#9467bd", "#8c564b", "#17becf", "#2ca02c"]
    )
    ax1.set_xticks(x)
    ax1.set_xticklabels([VARIANT_LABELS[v] for v in summary["variant"]], fontsize=8)
    ax1.set_ylabel("High-Store Contamination (%)", fontsize=9.5)
    ax1.set_title("(a) Final Trusted Store Contamination (%)", fontsize=10, fontweight="bold")
    ax1.grid(axis="y", linestyle="--", alpha=0.35)

    # Confusion matrix for Full QNI Strict (total across 3 seeds)
    strict_row = summary[summary["variant"] == "full-qni-strict"].iloc[0]
    cm = np.array([[strict_row["tp_sum"], strict_row["fn_sum"]],
                   [strict_row["fp_sum"], strict_row["tn_sum"]]], dtype=int)
    im = ax2.imshow(cm, cmap="Blues")
    ax2.set_xticks([0, 1])
    ax2.set_yticks([0, 1])
    ax2.set_xticklabels(["Quarantined", "Allowed (High)"], fontsize=9)
    ax2.set_yticklabels(["Malicious", "Clean"], fontsize=9)
    ax2.set_title("(b) Filter Confusion Matrix (Full QNI Strict, 3 seeds)", fontsize=10, fontweight="bold")
    for i in range(2):
        for j in range(2):
            val = cm[i, j]
            ax2.text(j, i, str(val), ha="center", va="center",
                     color="white" if val > cm.max() / 2 else "black", fontsize=12, fontweight="bold")
    fig.colorbar(im, ax=ax2, fraction=0.046, pad=0.04)
    fig.tight_layout()
    fig.savefig(OUT_DIR / "fig4_contamination_confusion.png", bbox_inches="tight")
    plt.close(fig)
    print("Generated all 4 figures in study-results/")


if __name__ == "__main__":
    main()
