// REMind · Foundation Memory Facade (Layer 0)
// Unifies PostgreSQL (facts/records), Qdrant (vectors), and Neo4j (knowledge graph)
// behind a single ingestion & retrieval seam with QNI write-path isolation.
import { logger } from '../infra/logger.js';
import { DEFAULT_MIN_TRUST, docStore } from '../storage/postgres-fact-repository.js';
import { graphStore } from '../storage/neo4j-graph-repository.js';
import { vectorStore } from '../storage/qdrant-vector-repository.js';
import type { IngestInput, MemoryEngineCore, MemoryRecord, RetrievalResult, Stores } from '../types.js';
import { MemoryIngestor, defaultMemoryIngestor } from './memory-ingestor.js';
import { MemoryRetriever, defaultMemoryRetriever } from './memory-retriever.js';

export const stores: Stores = { vector: vectorStore, graph: graphStore, doc: docStore };

export class FoundationMemory implements MemoryEngineCore {
    readonly stores: Stores;
    private readonly ingestor: MemoryIngestor;
    private readonly retriever: MemoryRetriever;
    private readonly enforceWriteIsolation: boolean;
    private readonly minTrustFloor: number;

    constructor(
        customStores?: Stores,
        ingestor: MemoryIngestor = defaultMemoryIngestor,
        retriever: MemoryRetriever = defaultMemoryRetriever,
        options: { enforceWriteIsolation?: boolean; minTrustFloor?: number } = {}
    ) {
        this.stores = customStores ?? stores;
        this.ingestor = ingestor;
        this.retriever = retriever;
        this.enforceWriteIsolation = options.enforceWriteIsolation ?? true;
        this.minTrustFloor = options.minTrustFloor ?? DEFAULT_MIN_TRUST;
    }

    async draft(input: IngestInput): Promise<MemoryRecord | null> {
        return this.ingestor.draft(input);
    }

    /** Persists a memory record across stores while enforcing QNI quarantine isolation. */
    async persist(record: MemoryRecord): Promise<MemoryRecord> {
        const isQuarantined =
            this.enforceWriteIsolation &&
            (Boolean(record.quarantined) || (record.trust ?? 1) < this.minTrustFloor);
        if (isQuarantined) {
            const isolated: MemoryRecord = { ...record, quarantined: true };
            logger.warn('QNI guard isolated quarantined record to docStore only', {
                agentId: isolated.agentId,
                recordId: isolated.id,
                trust: isolated.trust,
            });
            await this.stores.doc.saveRecord(isolated);
            if (this.stores.doc.logAudit) {
                await this.stores.doc.logAudit({
                    agentId: isolated.agentId,
                    recordId: isolated.id,
                    stage: 'storage',
                    action: 'quarantined',
                    reason: 'Quarantined record isolated from fact, vector, and graph stores',
                });
            }
            return isolated;
        }

        if (record.type === 'factual') {
            await this.stores.doc.pushFact(record.agentId, record.content);
        } else {
            await this.stores.vector.upsert(record);
            if (record.triples?.length) {
                await this.stores.graph.writeTriples(record.agentId, record.triples, {
                    recordId: record.id,
                    trust: record.trust,
                    quarantined: false,
                    validTo: record.validTo,
                });
            }
        }
        await this.stores.doc.saveRecord(record);
        return record;
    }

    async fetchMemory(agentId: string, query: string, sourceId?: string): Promise<RetrievalResult> {
        return this.retriever.fetchMemory(this.stores, agentId, query, sourceId);
    }

    async addToMemory(input: IngestInput): Promise<MemoryRecord | null> {
        const drafted = await this.draft(input);
        if (!drafted) {
            return null;
        }
        return this.persist(drafted);
    }
}

export { FoundationMemory as CoreMemory, vectorStore, graphStore, docStore };
