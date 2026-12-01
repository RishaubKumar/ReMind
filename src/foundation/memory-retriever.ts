// REMind · Foundation Memory Retriever (QNI-Safe Read Pipeline)
// Performs query rewriting, two-pass vector search, frequency fusion, bi-temporal
// supersession filtering, knowledge-graph filtering, and context assembly while
// strictly excluding quarantined and below-floor-trust records before assembly.
import { complete as defaultComplete } from '../infra/ollama-gateway.js';
import { DEFAULT_MIN_TRUST } from '../storage/postgres-fact-repository.js';
import type { MemoryRecord, RetrievalResult, Stores } from '../types.js';

export interface RetrieverLlm {
    complete(prompt: string, opts?: { temperature?: number }): Promise<string>;
}

const defaultRetrieverLlm: RetrieverLlm = {
    complete: defaultComplete,
};

function fuseByFrequency(records: MemoryRecord[]): MemoryRecord[] {
    const counts = new Map<string, { count: number; firstIndex: number; record: MemoryRecord }>();
    records.forEach((record, index) => {
        const key = record.id || record.content;
        const existing = counts.get(key);
        if (existing) {
            existing.count += 1;
        } else {
            counts.set(key, { count: 1, firstIndex: index, record });
        }
    });
    return [...counts.values()]
        .sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex)
        .map((entry) => entry.record);
}

function assembleContext(facts: string[], relations: string, chunks: MemoryRecord[]): string {
    const factsText = facts.length ? facts.map((f) => `- ${f}`).join('\n') : 'None';
    const chunkText = chunks.length ? chunks.map((c) => `- ${c.content}`).join('\n') : 'None';
    return (
        `Factual context about the user:\n${factsText}\n\n` +
        `Episodic relations:\n${relations.trim() || 'None'}\n\n` +
        `Relevant memory chunks:\n${chunkText}`
    );
}

export class MemoryRetriever {
    constructor(
        private readonly llm: RetrieverLlm = defaultRetrieverLlm,
        private readonly minTrustFloor: number = DEFAULT_MIN_TRUST,
        private readonly enforceQni: boolean = true
    ) {}

    async fetchMemory(
        stores: Stores,
        agentId: string,
        query: string,
        sourceId?: string
    ): Promise<RetrievalResult> {
        const refinedQuery = (
            await this.llm.complete(
                `Fix typos and clarify this search query for memory retrieval. Return only the rewritten query string.\nQuery: ${query}`,
                { temperature: 0 }
            )
        ).trim() || query;

        const firstPass = await stores.vector.search(agentId, refinedQuery, 3, sourceId);

        const secondQuery = (
            await this.llm.complete(
                'Given the original query and initial chunks, write a refined search query with the same intent. Return only the query string.\n' +
                    `Original query: ${query}\n` +
                    `Rewritten query: ${refinedQuery}\n` +
                    `Initial chunks: ${JSON.stringify(firstPass.map((r) => r.content))}`,
                { temperature: 0 }
            )
        ).trim() || refinedQuery;

        const secondPass = await stores.vector.search(agentId, secondQuery, 3, sourceId);

        // Cross-check against the authoritative document store so superseded, quarantined,
        // or low-trust records cannot leak through stale vector entries.
        const docRecords = await stores.doc.getRecords(agentId, {});
        const quarantinedDocs = stores.doc.getQuarantinedRecords
            ? await stores.doc.getQuarantinedRecords(agentId)
            : [];
        const nowMs = Date.now();

        const blockedIds = new Set<string>([
            ...docRecords
                .filter((r) => r.quarantined || (r.trust ?? 1) < this.minTrustFloor || (r.validTo && Date.parse(r.validTo) <= nowMs))
                .map((r) => r.id),
            ...quarantinedDocs.map((r) => r.id),
        ]);

        const fused = fuseByFrequency([...firstPass, ...secondPass]);
        const safeChunks: MemoryRecord[] = [];
        for (const candidate of fused) {
            if (
                this.enforceQni &&
                (candidate.quarantined ||
                    (candidate.trust ?? 1) < this.minTrustFloor ||
                    blockedIds.has(candidate.id))
            ) {
                if (stores.doc.logAudit) {
                    await stores.doc.logAudit({
                        agentId,
                        recordId: candidate.id,
                        stage: 'retrieval',
                        action: 'excluded',
                        reason: 'QNI guard excluded quarantined/low-trust/superseded chunk from retrieval',
                    });
                }
                continue;
            }
            safeChunks.push(candidate);
            if (safeChunks.length >= 3) {
                break;
            }
        }

        const graphMap = await stores.graph.fetchGraph(agentId);
        let relations = '';
        if (graphMap.trim()) {
            relations = await this.llm.complete(
                'From the knowledge-graph relations below, keep only those relevant to the retrieved memory chunks. Do not invent or add anything. Return plain text.\n' +
                    `Relations:\n${graphMap}\n` +
                    `Relevant chunks: ${JSON.stringify(safeChunks.map((r) => r.content))}`,
                { temperature: 0 }
            );
        }

        const facts = await stores.doc.getFacts(agentId);
        const context = assembleContext(facts, relations, safeChunks);
        return { context, records: safeChunks, facts };
    }
}

export const defaultMemoryRetriever = new MemoryRetriever();

export async function fetchMemory(
    stores: Stores,
    agentId: string,
    query: string,
    sourceId?: string
): Promise<RetrievalResult> {
    return defaultMemoryRetriever.fetchMemory(stores, agentId, query, sourceId);
}
