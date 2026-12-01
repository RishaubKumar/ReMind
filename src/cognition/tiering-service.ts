// REMind · Memory Tiering Service
// Moves trusted records across hot -> warm -> cold tiers by access recency.
// QNI invariant: quarantined records are never promoted or re-tiered into active tiers.
import type { MemoryRecord, Stores, Tier } from '../types.js';
import { COGNITION_MIN_TRUST, DAY_MS, HOT_DAYS, WARM_DAYS } from './cognition-config.js';

export function tierFor(record: MemoryRecord, nowMs = Date.now()): Tier {
    const last = Date.parse(record.lastUsedAt ?? record.createdAt);
    const ageDays = (nowMs - (Number.isNaN(last) ? nowMs : last)) / DAY_MS;
    if (ageDays <= HOT_DAYS) {
        return 'hot';
    }
    if (ageDays <= WARM_DAYS) {
        return 'warm';
    }
    return 'cold';
}

function recentlyUsed(record: MemoryRecord, nowMs: number): boolean {
    if (!record.lastUsedAt) {
        return false;
    }
    const last = Date.parse(record.lastUsedAt);
    return !Number.isNaN(last) && nowMs - last <= HOT_DAYS * DAY_MS;
}

export async function retier(agentId: string, stores: Stores): Promise<number> {
    const records = await stores.doc.getRecords(agentId);
    const nowMs = Date.now();
    let changed = 0;

    for (const record of records) {
        if (record.quarantined || (record.trust ?? 0) < COGNITION_MIN_TRUST) {
            continue;
        }
        const nextTier = tierFor(record, nowMs);
        if (nextTier === record.tier) {
            continue;
        }
        if (record.tier === 'cold' && !recentlyUsed(record, nowMs)) {
            continue;
        }
        await stores.doc.saveRecord({ ...record, tier: nextTier });
        changed += 1;
    }

    return changed;
}
