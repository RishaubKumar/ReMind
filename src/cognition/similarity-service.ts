// REMind · Similarity & Greedy Clustering Service
import { embed as defaultEmbed } from '../infra/ollama-gateway.js';
import type { MemoryRecord } from '../types.js';

const recordKey = (record: MemoryRecord): string => record.id || record.content;

export async function embedAll(
    records: MemoryRecord[],
    cache: Map<string, number[]> = new Map(),
    embedFn: (text: string) => Promise<number[]> = defaultEmbed
): Promise<Map<string, number[]>> {
    for (const record of records) {
        const key = recordKey(record);
        if (cache.has(key)) {
            continue;
        }
        cache.set(key, record.embedding ?? (await embedFn(record.content)));
    }
    return cache;
}

export function cosine(a: number[], b: number[]): number {
    if (!a?.length || !b?.length || a.length !== b.length) {
        return 0;
    }
    let dot = 0;
    let normA = 0;
    let normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    if (normA === 0 || normB === 0) {
        return 0;
    }
    return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function recenterCentroid(centroid: number[], vec: number[], count: number): number[] {
    if (!centroid.length) {
        return vec.slice();
    }
    const updated = centroid.slice();
    for (let i = 0; i < updated.length; i++) {
        updated[i] += (vec[i] - updated[i]) / count;
    }
    return updated;
}

/** Deterministic single-pass greedy clustering over cosine similarity. */
export function cluster(
    records: MemoryRecord[],
    vecs: Map<string, number[]>,
    threshold: number
): MemoryRecord[][] {
    const groups: Array<{ centroid: number[]; items: MemoryRecord[] }> = [];

    for (const record of records) {
        const vec = vecs.get(recordKey(record));
        if (!vec) {
            groups.push({ centroid: [], items: [record] });
            continue;
        }
        let best: { group: { centroid: number[]; items: MemoryRecord[] }; sim: number } | null = null;
        for (const group of groups) {
            const sim = cosine(vec, group.centroid);
            if (sim >= threshold && (!best || sim > best.sim)) {
                best = { group, sim };
            }
        }
        if (best) {
            best.group.items.push(record);
            best.group.centroid = recenterCentroid(best.group.centroid, vec, best.group.items.length);
        } else {
            groups.push({ centroid: vec.slice(), items: [record] });
        }
    }

    return groups.map((g) => g.items);
}
