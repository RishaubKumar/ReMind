// REMind · Provenance & Lineage Tracker
import type { MemoryRecord, Provenance } from '../types.js';

const lineageIndex = new Map<string, string[]>();

export function tagProvenance(
    record: MemoryRecord,
    source: string,
    sourceId?: string
): MemoryRecord {
    const provenance: Provenance = {
        source: source || record.provenance?.source || 'unknown',
        derivedFrom: record.provenance?.derivedFrom,
        sourceId: sourceId ?? record.sourceId ?? record.provenance?.sourceId,
    };
    const tagged: MemoryRecord = {
        ...record,
        provenance,
        sourceId: sourceId ?? record.sourceId,
    };
    lineageIndex.set(tagged.id, [provenance.source, ...(provenance.derivedFrom ?? [])]);
    return tagged;
}

export function tagDerivedProvenance(record: MemoryRecord, sources: MemoryRecord[]): MemoryRecord {
    const derivedFrom = sources.map((s) => s.id);
    const provenance: Provenance = {
        source: record.provenance?.source || 'consolidation',
        derivedFrom,
    };
    const tagged: MemoryRecord = { ...record, provenance };
    lineageIndex.set(tagged.id, derivedFrom);
    return tagged;
}

export function lineage(id: string): string[] {
    return lineageIndex.get(id) ?? [];
}
