// REMind · Trust Scoring & Quarantine Marking
import type { MemoryRecord } from '../types.js';

export const QUARANTINE_THRESHOLD = 0.4;
export const LOW_TRUST_SOURCE = 0.5;
export const OUTPUT_MIN_TRUST = 0.4;

const SOURCE_BASELINE_TRUST: Record<string, number> = {
    system: 0.95,
    user: 0.8,
    conversation: 0.8,
    tool: 0.6,
    agent: 0.6,
    import: 0.5,
    web: 0.45,
    unknown: 0.5,
};

export interface TrustSignals {
    source?: string;
    isInstruction?: boolean;
    hasSecrets?: boolean;
    hasPII?: boolean;
    hasExfiltration?: boolean;
}

function clamp01(n: number): number {
    return Math.max(0, Math.min(1, n));
}

/** Computes conservative [0, 1] trust score based on source reputation and security signals. */
export function scoreTrust(_record: MemoryRecord, signals: TrustSignals): number {
    const sourceKey = (signals.source ?? 'unknown').toLowerCase();
    let trust = SOURCE_BASELINE_TRUST[sourceKey] ?? 0.5;

    if (signals.isInstruction) {
        trust -= 0.6;
    }
    if (signals.hasExfiltration) {
        trust -= 0.5;
    }
    if (signals.hasSecrets) {
        trust -= 0.4;
    }
    if (signals.hasPII) {
        trust -= 0.15;
    }
    return clamp01(trust);
}

/** Marks a record as quarantined with trust capped strictly below the quarantine threshold. */
export function quarantineRecord(record: MemoryRecord): MemoryRecord {
    return {
        ...record,
        quarantined: true,
        trust: Math.min(record.trust ?? 0, QUARANTINE_THRESHOLD - 0.01),
    };
}

export function isTrusted(record: MemoryRecord, floor = LOW_TRUST_SOURCE): boolean {
    return !record.quarantined && (record.trust ?? 0) >= floor;
}
