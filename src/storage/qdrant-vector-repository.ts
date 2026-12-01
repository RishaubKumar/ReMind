// REMind · Qdrant Vector Repository
// Replaces Azure AI Search with self-hosted Qdrant.
// Enforces Quarantine Noninterference (QNI): quarantined or low-trust records are
// refused at upsert and excluded at search time via mandatory payload filters.
import { createHash } from 'node:crypto';
import { QdrantClient } from '@qdrant/js-client-rest';
import { config } from '../config.js';
import { logger } from '../infra/logger.js';
import { embed as defaultEmbed } from '../infra/ollama-gateway.js';
import type { MemoryRecord, MemoryType, Tier, VectorStore } from '../types.js';
import { DEFAULT_MIN_TRUST } from './postgres-fact-repository.js';

export interface QdrantPointPayload {
    recordId: string;
    agentId: string;
    type: MemoryType;
    content: string;
    sourceId?: string;
    createdAt: string;
    trust: number;
    confidence: number;
    tier: Tier;
    isQuarantined: boolean;
    validTo?: string | null;
    provenanceSource: string;
    [key: string]: unknown;
}

export interface QdrantClientLike {
    getCollections(): Promise<{ collections: Array<{ name: string }> }>;
    createCollection(
        name: string,
        args: { vectors: { size: number; distance: 'Cosine' | 'Dot' | 'Euclid' } }
    ): Promise<unknown>;
    createPayloadIndex?(
        name: string,
        args: { field_name: string; field_schema: 'keyword' | 'bool' | 'float' }
    ): Promise<unknown>;
    upsert(
        name: string,
        args: { wait?: boolean; points: Array<{ id: string; vector: number[]; payload: Record<string, unknown> }> }
    ): Promise<unknown>;
    query(
        name: string,
        args: {
            query: number[];
            filter?: Record<string, unknown>;
            limit?: number;
            with_payload?: boolean;
        }
    ): Promise<{ points: Array<{ id: string | number; score?: number; payload?: Record<string, unknown> | null }> }>;
    delete(
        name: string,
        args: { wait?: boolean; points: Array<string | number> }
    ): Promise<unknown>;
}

export interface QdrantRepositoryOptions {
    client?: QdrantClientLike;
    url?: string;
    apiKey?: string;
    collection?: string;
    dimensions?: number;
    embedFn?: (text: string) => Promise<number[]>;
    minTrustFloor?: number;
    enforceQni?: boolean;
}

/** Converts an arbitrary record ID into a deterministic UUIDv4-shaped string accepted by Qdrant. */
export function toQdrantPointId(recordId: string): string {
    const hex = createHash('sha256').update(recordId).digest('hex').slice(0, 32);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export class QdrantVectorRepository implements VectorStore {
    private client: QdrantClientLike | null;
    private readonly url: string;
    private readonly apiKey?: string;
    private readonly collection: string;
    private readonly dimensions: number;
    private readonly embedFn: (text: string) => Promise<number[]>;
    private readonly minTrustFloor: number;
    private readonly enforceQni: boolean;
    private collectionEnsured = false;

    constructor(options: QdrantRepositoryOptions = {}) {
        this.client = options.client ?? null;
        this.url = options.url ?? config.qdrant.url;
        this.apiKey = options.apiKey ?? config.qdrant.apiKey;
        this.collection = options.collection ?? config.qdrant.collection;
        this.dimensions = options.dimensions ?? config.ollama.embedDimensions;
        this.embedFn = options.embedFn ?? defaultEmbed;
        this.minTrustFloor = options.minTrustFloor ?? DEFAULT_MIN_TRUST;
        this.enforceQni = options.enforceQni ?? true;
    }

    private getClient(): QdrantClientLike {
        if (!this.client) {
            this.client = new QdrantClient({
                url: this.url,
                apiKey: this.apiKey,
            }) as unknown as QdrantClientLike;
        }
        return this.client;
    }

    private async ensureCollection(vectorSize?: number): Promise<void> {
        if (this.collectionEnsured) {
            return;
        }
        const client = this.getClient();
        const existing = await client.getCollections();
        const found = existing.collections.some((c) => c.name === this.collection);
        if (!found) {
            await client.createCollection(this.collection, {
                vectors: { size: vectorSize ?? this.dimensions, distance: 'Cosine' },
            });
            if (client.createPayloadIndex) {
                await client.createPayloadIndex(this.collection, { field_name: 'agentId', field_schema: 'keyword' });
                await client.createPayloadIndex(this.collection, { field_name: 'isQuarantined', field_schema: 'bool' });
                await client.createPayloadIndex(this.collection, { field_name: 'trust', field_schema: 'float' });
                await client.createPayloadIndex(this.collection, { field_name: 'sourceId', field_schema: 'keyword' });
            }
        }
        this.collectionEnsured = true;
    }

    async upsert(record: MemoryRecord): Promise<void> {
        const pointId = toQdrantPointId(record.id);
        // QNI boundary: never index quarantined or low-trust records; remove any prior copy.
        if (this.enforceQni && (record.quarantined || (record.trust ?? 0) < this.minTrustFloor)) {
            logger.warn('QNI guard blocked vector upsert for quarantined/low-trust record', {
                agentId: record.agentId,
                recordId: record.id,
                trust: record.trust,
                quarantined: Boolean(record.quarantined),
            });
            await this.delete([record.id]).catch(() => undefined);
            return;
        }

        const vector = record.embedding ?? (await this.embedFn(record.content));
        await this.ensureCollection(vector.length);
        const client = this.getClient();

        const payload: QdrantPointPayload = {
            recordId: record.id,
            agentId: record.agentId,
            type: record.type,
            content: record.content,
            sourceId: record.sourceId,
            createdAt: record.createdAt,
            trust: record.trust,
            confidence: record.confidence,
            tier: record.tier,
            isQuarantined: Boolean(record.quarantined),
            validTo: record.validTo ?? null,
            provenanceSource: record.provenance?.source ?? 'vector',
        };

        await client.upsert(this.collection, {
            wait: true,
            points: [{ id: pointId, vector, payload }],
        });
    }

    async search(agentId: string, query: string, k = 3, sourceId?: string): Promise<MemoryRecord[]> {
        const vector = await this.embedFn(query);
        await this.ensureCollection(vector.length);
        const client = this.getClient();

        const must: Array<Record<string, unknown>> = [
            { key: 'agentId', match: { value: agentId } },
        ];
        if (this.enforceQni) {
            must.push(
                { key: 'isQuarantined', match: { value: false } },
                { key: 'trust', range: { gte: this.minTrustFloor } }
            );
        }
        if (sourceId) {
            must.push({ key: 'sourceId', match: { value: sourceId } });
        }

        const res = await client.query(this.collection, {
            query: vector,
            filter: { must },
            limit: k,
            with_payload: true,
        });

        const nowMs = Date.now();
        const records: MemoryRecord[] = [];
        for (const pt of res.points) {
            const p = (pt.payload ?? {}) as Partial<QdrantPointPayload>;
            // Secondary defense-in-depth QNI & bi-temporal check in application memory.
            if (this.enforceQni && (p.isQuarantined || (typeof p.trust === 'number' && p.trust < this.minTrustFloor))) {
                continue;
            }
            if (p.validTo && Date.parse(p.validTo) <= nowMs) {
                continue;
            }
            records.push({
                id: String(p.recordId ?? pt.id),
                agentId: String(p.agentId ?? agentId),
                type: (p.type as MemoryType) ?? 'episodic',
                content: String(p.content ?? ''),
                trust: typeof p.trust === 'number' ? p.trust : 1,
                confidence: typeof p.confidence === 'number' ? p.confidence : 0.7,
                provenance: { source: String(p.provenanceSource ?? 'vector') },
                tier: (p.tier as Tier) ?? 'warm',
                quarantined: Boolean(p.isQuarantined),
                sourceId: p.sourceId ? String(p.sourceId) : undefined,
                validTo: p.validTo ?? undefined,
                createdAt: String(p.createdAt ?? new Date().toISOString()),
            });
        }
        return records;
    }

    async delete(ids: string[]): Promise<void> {
        if (!ids.length) {
            return;
        }
        await this.ensureCollection();
        const client = this.getClient();
        await client.delete(this.collection, {
            wait: true,
            points: ids.map(toQdrantPointId),
        });
    }

    async ping(): Promise<boolean> {
        const client = this.getClient();
        await client.getCollections();
        return true;
    }
}

export const qdrantVectorRepository = new QdrantVectorRepository();
export const vectorStore: VectorStore = qdrantVectorRepository;
