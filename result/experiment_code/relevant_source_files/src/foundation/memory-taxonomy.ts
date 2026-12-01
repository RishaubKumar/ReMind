// REMind · Memory Taxonomy & Ephemeral Retention Specs
// Defines defaults, retention budgets, and lightweight builders for all five MemoryTypes.
import { idFor } from '../ids.js';
import type { MemoryRecord, MemoryType, Tier } from '../types.js';

const nowIso = () => new Date().toISOString();
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface TypeSpec {
    tier: Tier;
    confidence: number;
    durable: boolean;
    ttlMs: number;
    description: string;
}

export const MEMORY_TYPES: Record<MemoryType, TypeSpec> = {
    factual: {
        tier: 'hot',
        confidence: 0.8,
        durable: true,
        ttlMs: Number.POSITIVE_INFINITY,
        description: 'Durable semantic fact about the user or environment.',
    },
    procedural: {
        tier: 'warm',
        confidence: 0.75,
        durable: true,
        ttlMs: Number.POSITIVE_INFINITY,
        description: 'Reusable learned skill, workflow, or how-to routine.',
    },
    episodic: {
        tier: 'hot',
        confidence: 0.7,
        durable: true,
        ttlMs: 30 * DAY_MS,
        description: 'Time-stamped event that consolidates into semantic beliefs.',
    },
    short: {
        tier: 'hot',
        confidence: 0.5,
        durable: false,
        ttlMs: HOUR_MS,
        description: 'Short-lived recent conversation context.',
    },
    working: {
        tier: 'hot',
        confidence: 0.4,
        durable: false,
        ttlMs: 15 * MINUTE_MS,
        description: 'Active task scratchpad discarded after task completion.',
    },
};

export const defaultTier = (type: MemoryType): Tier => MEMORY_TYPES[type].tier;
export const defaultConfidence = (type: MemoryType): number => MEMORY_TYPES[type].confidence;
export const isDurable = (type: MemoryType): boolean => MEMORY_TYPES[type].durable;
export const retentionFor = (type: MemoryType): number => MEMORY_TYPES[type].ttlMs;

export function isExpired(record: MemoryRecord, at = nowIso()): boolean {
    const ttl = MEMORY_TYPES[record.type].ttlMs;
    if (!Number.isFinite(ttl)) {
        return false;
    }
    const since = Date.parse(record.lastUsedAt ?? record.createdAt);
    const checkedAt = Date.parse(at);
    if (Number.isNaN(since) || Number.isNaN(checkedAt)) {
        return true;
    }
    return checkedAt - since > ttl;
}

export interface LightweightDraftInput {
    agentId: string;
    content: string;
    source?: string;
    sourceId?: string;
}

function buildLightweightRecord(type: MemoryType, input: LightweightDraftInput): MemoryRecord {
    const spec = MEMORY_TYPES[type];
    return {
        id: idFor(input.agentId, type, input.content),
        agentId: input.agentId,
        type,
        content: input.content,
        trust: 1,
        confidence: spec.confidence,
        provenance: { source: input.source ?? type, sourceId: input.sourceId },
        tier: spec.tier,
        sourceId: input.sourceId,
        createdAt: nowIso(),
    };
}

export const draftShortTerm = (input: LightweightDraftInput): MemoryRecord =>
    buildLightweightRecord('short', input);

export const draftWorking = (input: LightweightDraftInput): MemoryRecord =>
    buildLightweightRecord('working', input);

export const draftProcedural = (input: LightweightDraftInput): MemoryRecord =>
    buildLightweightRecord('procedural', input);

export function windowShortTerm(records: MemoryRecord[], limit = 10): MemoryRecord[] {
    return records
        .filter((r) => r.type === 'short' && !r.quarantined)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, limit);
}
