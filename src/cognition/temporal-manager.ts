// REMind · Bi-Temporal Validity & Supersession Manager
// Enforces QNI: quarantined or low-trust records can NEVER supersede trusted beliefs.
import { logger } from '../infra/logger.js';
import type { MemoryRecord, Stores } from '../types.js';
import { COGNITION_MIN_TRUST, SUPERSEDE_SIM_THRESHOLD } from './cognition-config.js';
import { defaultCognitionLlm, type CognitionLlm } from './cognition-llm.js';
import { cosine, embedAll } from './similarity-service.js';

const nowIso = () => new Date().toISOString();
const recordKey = (r: MemoryRecord): string => r.id || r.content;

export function currentlyValid(records: MemoryRecord[]): MemoryRecord[] {
    const now = Date.now();
    return records.filter((r) => !r.validTo || Date.parse(r.validTo) > now);
}

export function activeAt(records: MemoryRecord[], atIso: string): MemoryRecord[] {
    const target = Date.parse(atIso);
    return records.filter((r) => {
        const from = r.validFrom ? Date.parse(r.validFrom) : 0;
        const to = r.validTo ? Date.parse(r.validTo) : Number.POSITIVE_INFINITY;
        return from <= target && target < to;
    });
}

function subjectsOf(record: MemoryRecord): Set<string> {
    const set = new Set<string>();
    for (const triple of record.triples ?? []) {
        if (triple.subject) {
            set.add(triple.subject.toLowerCase());
        }
    }
    return set;
}

function sharesSubject(a: MemoryRecord, b: MemoryRecord): boolean {
    const sa = subjectsOf(a);
    const sb = subjectsOf(b);
    if (!sa.size || !sb.size) {
        return false;
    }
    for (const subject of sa) {
        if (sb.has(subject)) {
            return true;
        }
    }
    return false;
}

/**
 * Closes `validTo` on older valid beliefs contradicted by `newRecord`.
 * QNI invariant: a quarantined or low-trust `newRecord` is rejected immediately
 * so untrusted inputs cannot retire or alter trusted facts.
 */
export async function supersede(
    newRecord: MemoryRecord,
    existing: MemoryRecord[],
    stores: Stores,
    llm: CognitionLlm = defaultCognitionLlm,
    cache: Map<string, number[]> = new Map(),
    minSim: number = SUPERSEDE_SIM_THRESHOLD
): Promise<MemoryRecord[]> {
    if (newRecord.quarantined || (newRecord.trust ?? 0) < COGNITION_MIN_TRUST) {
        logger.warn('QNI guard blocked supersession attempt from quarantined/low-trust record', {
            agentId: newRecord.agentId,
            recordId: newRecord.id,
            trust: newRecord.trust,
            quarantined: Boolean(newRecord.quarantined),
        });
        if (stores.doc.logAudit) {
            await stores.doc.logAudit({
                agentId: newRecord.agentId,
                recordId: newRecord.id,
                stage: 'supersede',
                action: 'blocked',
                reason: 'Quarantined/low-trust record cannot supersede trusted state',
            });
        }
        return [];
    }

    if (!newRecord.validFrom) {
        newRecord.validFrom = nowIso();
    }

    const candidates = currentlyValid(existing).filter(
        (r) => r.id !== newRecord.id && !r.quarantined && (r.trust ?? 0) >= COGNITION_MIN_TRUST
    );
    if (!candidates.length) {
        return [];
    }

    await embedAll([newRecord, ...candidates], cache, llm.embed);
    const newVec = cache.get(recordKey(newRecord));
    const retired: MemoryRecord[] = [];

    for (const old of candidates) {
        const oldVec = cache.get(recordKey(old));
        const sim = newVec && oldVec ? cosine(newVec, oldVec) : 1;
        if (!sharesSubject(newRecord, old) && sim < minSim) {
            continue;
        }

        const ans = await llm.classify(
            'You maintain the user profile, where each attribute (employer, location, phone, manager, preference, device, etc.) holds one CURRENT value.\n' +
                `OLD: "${old.content}"\nNEW: "${newRecord.content}"\n` +
                "Does NEW contradict or replace OLD (give a new value for the SAME attribute so OLD is no longer current)? Answer 'yes' or 'no'."
        );
        if (ans.startsWith('yes')) {
            const closed: MemoryRecord = { ...old, validTo: newRecord.validFrom };
            await stores.doc.saveRecord(closed);
            retired.push(closed);
        }
    }

    return retired;
}
