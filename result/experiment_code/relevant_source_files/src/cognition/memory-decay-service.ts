// REMind · Ebbinghaus Decay & Adaptive Forgetting Service
// Archives stale or redundant trusted memories to the cold tier.
// QNI invariant: quarantined/low-trust records are completely excluded from
// redundancy calculations and retention decay so poisoning cannot accelerate forgetting.
import type { MemoryRecord, Stores } from '../types.js';
import {
    COGNITION_MIN_TRUST,
    DEDUP_THRESHOLD,
    FORGET_R,
    RECENCY_TAU_MS,
    STABILITY_BASE_MS,
} from './cognition-config.js';
import { defaultCognitionLlm, type CognitionLlm } from './cognition-llm.js';
import { cosine, embedAll } from './similarity-service.js';
import { retier } from './tiering-service.js';

const recordKey = (r: MemoryRecord): string => r.id || r.content;

export async function decay(
    agentId: string,
    stores: Stores,
    llm: CognitionLlm = defaultCognitionLlm
): Promise<void> {
    const allRecords = await stores.doc.getRecords(agentId);
    const trusted = allRecords.filter((r) => !r.quarantined && (r.trust ?? 0) >= COGNITION_MIN_TRUST);

    if (trusted.length > 0) {
        const nowMs = Date.now();
        const vecs = await embedAll(trusted, new Map(), llm.embed);

        const redundancy = new Map<string, number>();
        for (const r of trusted) {
            const rv = vecs.get(recordKey(r));
            let duplicates = 0;
            if (rv) {
                for (const other of trusted) {
                    if (other === r) {
                        continue;
                    }
                    const ov = vecs.get(recordKey(other));
                    if (ov && cosine(rv, ov) >= DEDUP_THRESHOLD) {
                        duplicates += 1;
                    }
                }
            }
            redundancy.set(recordKey(r), duplicates);
        }

        for (const r of trusted) {
            if (r.tier === 'cold') {
                continue;
            }
            const last = Date.parse(r.lastUsedAt ?? r.createdAt);
            const dt = nowMs - (Number.isNaN(last) ? nowMs : last);
            const stability = STABILITY_BASE_MS * (1 + (r.confidence ?? 0.5));
            const retention = Math.exp(-dt / stability);

            const recency = Math.exp(-dt / RECENCY_TAU_MS);
            const salience = r.confidence ?? 0.5;
            const dups = redundancy.get(recordKey(r)) ?? 0;
            const utility = recency * salience * (1 / (1 + dups));

            if (retention < FORGET_R || utility < FORGET_R * 0.5) {
                await stores.doc.saveRecord({ ...r, tier: 'cold' });
            }
        }
    }

    await retier(agentId, stores);
}
