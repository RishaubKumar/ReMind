// REMind · Salience Scoring & Deduplication Service
import type { MemoryRecord } from '../types.js';
import {
    COGNITION_MIN_TRUST,
    DEDUP_THRESHOLD,
    SALIENCE_WEIGHTS,
    USE_LLM_SURPRISE,
} from './cognition-config.js';
import { defaultCognitionLlm, type CognitionLlm } from './cognition-llm.js';
import { cluster, cosine, embedAll } from './similarity-service.js';

const recordKey = (r: MemoryRecord): string => r.id || r.content;
const clamp01 = (n: number): number => Math.max(0, Math.min(1, n));
const timestampOf = (iso?: string): number => (iso ? Date.parse(iso) : 0);

/** Computes a [0, 1] salience score relative to trusted prior context. */
export async function scoreSalience(
    record: MemoryRecord,
    context: MemoryRecord[],
    llm: CognitionLlm = defaultCognitionLlm,
    cache: Map<string, number[]> = new Map()
): Promise<number> {
    // QNI guard: never compute novelty/surprise against quarantined or untrusted priors.
    const trustedContext = context.filter((c) => !c.quarantined && (c.trust ?? 0) >= COGNITION_MIN_TRUST);
    const vecs = await embedAll([record, ...trustedContext], cache, llm.embed);
    const targetVec = vecs.get(recordKey(record));
    if (!targetVec) {
        return 0.5;
    }

    let maxSim = 0;
    for (const prior of trustedContext) {
        const priorVec = vecs.get(recordKey(prior));
        if (priorVec) {
            maxSim = Math.max(maxSim, cosine(targetVec, priorVec));
        }
    }

    const novelty = 1 - maxSim;
    let surprise = novelty;
    if (USE_LLM_SURPRISE && trustedContext.length > 0) {
        const priorBullets = trustedContext
            .slice(0, 5)
            .map((c) => `- ${c.content}`)
            .join('\n');
        const ans = await llm.classify(
            `Prior beliefs:\n${priorBullets}\n\nNew statement: "${record.content}"\n` +
                "Is the new statement surprising or contradictory versus the priors? Answer 'yes' or 'no'."
        );
        surprise = ans.startsWith('yes') ? 1 : 0;
    }

    return clamp01(SALIENCE_WEIGHTS.novelty * novelty + SALIENCE_WEIGHTS.surprise * surprise);
}

/** Collapses near-duplicate records, keeping the earliest record as canonical. */
export async function dedupe(
    records: MemoryRecord[],
    cache: Map<string, number[]> = new Map(),
    embedFn: (text: string) => Promise<number[]> = defaultCognitionLlm.embed
): Promise<{ canonical: MemoryRecord[]; duplicates: MemoryRecord[] }> {
    if (records.length <= 1) {
        return { canonical: records.slice(), duplicates: [] };
    }
    const vecs = await embedAll(records, cache, embedFn);
    const groups = cluster(records, vecs, DEDUP_THRESHOLD);
    const canonical: MemoryRecord[] = [];
    const duplicates: MemoryRecord[] = [];

    for (const group of groups) {
        const sorted = [...group].sort((a, b) => timestampOf(a.createdAt) - timestampOf(b.createdAt));
        canonical.push(sorted[0]);
        duplicates.push(...sorted.slice(1));
    }

    return { canonical, duplicates };
}
