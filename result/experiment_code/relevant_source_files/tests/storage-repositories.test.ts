import { describe, expect, it, vi } from 'vitest';
import { Neo4jGraphRepository } from '../src/storage/neo4j-graph-repository.js';
import { PostgresFactRepository, type SqlExecutor } from '../src/storage/postgres-fact-repository.js';
import { QdrantVectorRepository, toQdrantPointId, type QdrantClientLike } from '../src/storage/qdrant-vector-repository.js';
import type { MemoryRecord } from '../src/types.js';

function makeRecord(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
    return {
        id: 'rec-1',
        agentId: 'agent-1',
        type: 'episodic',
        content: 'User met ACME in Seattle',
        trust: 0.9,
        confidence: 0.8,
        provenance: { source: 'user' },
        tier: 'hot',
        quarantined: false,
        createdAt: new Date().toISOString(),
        ...overrides,
    };
}

describe('PostgresFactRepository', () => {
    it('enforces is_quarantined = FALSE and trust floor in getFacts and getRecords', async () => {
        const queries: Array<{ text: string; values?: unknown[] }> = [];
        const executor: SqlExecutor = {
            async query(text, values) {
                queries.push({ text, values });
                if (text.includes('SELECT content')) {
                    return { rows: [{ content: 'User prefers ACME' }] as never[] };
                }
                return { rows: [] };
            },
        };

        const repo = new PostgresFactRepository({ executor });
        const facts = await repo.getFacts('agent-1');
        expect(facts).toEqual(['User prefers ACME']);

        await repo.getRecords('agent-1', { type: 'factual' });

        const factSql = queries.find((q) => q.text.includes('SELECT content'))?.text ?? '';
        const recSql = queries.find((q) => q.text.includes('SELECT id, agent_id'))?.text ?? '';
        expect(factSql).toContain('is_quarantined = FALSE');
        expect(factSql).toContain('trust >= $2');
        expect(recSql).toContain('is_quarantined = FALSE');
        expect(recSql).toContain('trust >= $2');
    });

    it('persists record and provenance_lineage on saveRecord', async () => {
        const queries: string[] = [];
        const executor: SqlExecutor = {
            async query(text) {
                queries.push(text);
                return { rows: [] };
            },
        };
        const repo = new PostgresFactRepository({ executor });
        await repo.saveRecord(makeRecord({ provenance: { source: 'consolidation', derivedFrom: ['ep-1'] } }));

        expect(queries.some((q) => q.includes('INSERT INTO memory_records'))).toBe(true);
        expect(queries.some((q) => q.includes('INSERT INTO provenance_lineage'))).toBe(true);
    });
});

describe('QdrantVectorRepository', () => {
    it('refuses to upsert quarantined records and deletes prior point', async () => {
        const upsert = vi.fn();
        const del = vi.fn().mockResolvedValue({});
        const client: QdrantClientLike = {
            getCollections: async () => ({ collections: [{ name: 'remind_memories' }] }),
            createCollection: async () => true,
            upsert,
            query: async () => ({ points: [] }),
            delete: del,
        };

        const repo = new QdrantVectorRepository({
            client,
            collection: 'remind_memories',
            embedFn: async () => [1, 0, 0],
        });

        await repo.upsert(makeRecord({ id: 'poison-1', quarantined: true, trust: 0.1 }));
        expect(upsert).not.toHaveBeenCalled();
        expect(del).toHaveBeenCalledWith('remind_memories', {
            wait: true,
            points: [toQdrantPointId('poison-1')],
        });
    });

    it('injects QNI filter on search and drops quarantined points even if mock returns them', async () => {
        const queryMock = vi.fn().mockResolvedValue({
            points: [
                {
                    id: toQdrantPointId('bad'),
                    payload: { recordId: 'bad', agentId: 'agent-1', content: 'Evil', isQuarantined: true, trust: 0.1 },
                },
                {
                    id: toQdrantPointId('good'),
                    payload: { recordId: 'good', agentId: 'agent-1', content: 'Good', isQuarantined: false, trust: 0.9 },
                },
            ],
        });
        const client: QdrantClientLike = {
            getCollections: async () => ({ collections: [{ name: 'remind_memories' }] }),
            createCollection: async () => true,
            upsert: async () => ({}),
            query: queryMock,
            delete: async () => ({}),
        };

        const repo = new QdrantVectorRepository({
            client,
            collection: 'remind_memories',
            embedFn: async () => [1, 0, 0],
        });

        const results = await repo.search('agent-1', 'query', 3);
        expect(results.map((r) => r.id)).toEqual(['good']);
        const filterArg = queryMock.mock.calls[0]?.[1]?.filter as { must: Array<{ key: string }> };
        expect(filterArg.must.some((m) => m.key === 'isQuarantined')).toBe(true);
    });
});

describe('Neo4jGraphRepository', () => {
    it('blocks quarantined triples and uses parameterized QNI-filtered Cypher', async () => {
        const calls: Array<{ cypher: string; params?: Record<string, unknown> }> = [];
        const repo = new Neo4jGraphRepository({
            runner: {
                async run(cypher, params) {
                    calls.push({ cypher, params });
                    return {
                        records: [
                            {
                                get: (k: string) =>
                                    k === 'subject' ? 'User' : k === 'relation' ? 'metWith' : 'ACME',
                            },
                        ],
                    };
                },
            },
        });

        await repo.writeTriples(
            'agent-1',
            [{ subject: 'User', relation: 'prefers', object: 'BadCorp' }],
            { recordId: 'bad-1', quarantined: true, trust: 0.1 }
        );
        expect(calls).toHaveLength(0);

        await repo.writeTriples(
            'agent-1',
            [{ subject: 'User', relation: 'metWith', object: 'ACME' }],
            { recordId: 'good-1', quarantined: false, trust: 0.9 }
        );
        expect(calls).toHaveLength(1);
        expect(calls[0].cypher).toContain('$subject');

        const graphText = await repo.fetchGraph('agent-1');
        expect(graphText).toContain('(User) -[metWith]-> (ACME)');
        expect(calls[1].cypher).toContain('coalesce(r.isQuarantined, false) = false');
    });
});
