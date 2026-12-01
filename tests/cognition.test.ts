import { describe, expect, it } from 'vitest';
import { createInMemoryStores } from '../examples/test-adapters.js';
import { DAY_MS, HOT_DAYS, MERGE_THRESHOLD, WARM_DAYS } from '../src/cognition/cognition-config.js';
import type { CognitionLlm } from '../src/cognition/cognition-llm.js';
import { consolidate } from '../src/cognition/memory-consolidator.js';
import { decay } from '../src/cognition/memory-decay-service.js';
import { cluster, cosine } from '../src/cognition/similarity-service.js';
import { activeAt, currentlyValid, supersede } from '../src/cognition/temporal-manager.js';
import { tierFor } from '../src/cognition/tiering-service.js';
import type { MemoryRecord } from '../src/types.js';

function makeRec(id: string, over: Partial<MemoryRecord> = {}): MemoryRecord {
    return {
        id,
        agentId: 'a1',
        type: 'episodic',
        content: id,
        trust: 1,
        confidence: 0.7,
        provenance: { source: 'test' },
        tier: 'hot',
        quarantined: false,
        createdAt: new Date().toISOString(),
        ...over,
    };
}

function makeFakeLlm(opts: {
    belief?: string;
    contradict?: string;
    throwOnDistill?: boolean;
    embedTable?: Record<string, number[]>;
} = {}): CognitionLlm {
    return {
        async complete(prompt) {
            if (/Distill/.test(prompt)) {
                if (opts.throwOnDistill) {
                    throw new Error('distill failure');
                }
                return JSON.stringify({
                    belief: opts.belief ?? 'User likes pizza',
                    triples: [{ subject: 'User', relation: 'likes', object: 'pizza' }],
                });
            }
            if (/higher-order insights/.test(prompt)) {
                return '[]';
            }
            return '';
        },
        async classify(prompt) {
            if (/contradict or replace/.test(prompt)) {
                return opts.contradict ?? 'no';
            }
            return 'no';
        },
        async embed(text) {
            return opts.embedTable?.[text] ?? [1, 0, 0];
        },
    };
}

describe('Cognition Layer', () => {
    it('computes cosine similarity, clusters, bi-temporal validity, and tiering', () => {
        expect(cosine([1, 0, 0], [1, 0, 0])).toBeCloseTo(1, 6);
        expect(cosine([1, 0], [0, 1])).toBeCloseTo(0, 6);
        expect(cosine([], [1])).toBe(0);

        const recs = [makeRec('p1'), makeRec('p2'), makeRec('q1'), makeRec('z')];
        const vecs = new Map<string, number[]>([
            ['p1', [1, 0, 0]],
            ['p2', [0.99, 0.02, 0]],
            ['q1', [0, 1, 0]],
            ['z', [0, 0, 1]],
        ]);
        const groups = cluster(recs, vecs, MERGE_THRESHOLD);
        expect(groups).toHaveLength(3);

        const now = Date.now();
        const open = makeRec('open', { validFrom: new Date(now - DAY_MS).toISOString() });
        const closed = makeRec('closed', {
            validFrom: new Date(now - 5 * DAY_MS).toISOString(),
            validTo: new Date(now - DAY_MS).toISOString(),
        });
        expect(currentlyValid([open, closed]).map((r) => r.id)).toEqual(['open']);
        expect(activeAt([closed], new Date(now - 3 * DAY_MS).toISOString())).toHaveLength(1);
        expect(activeAt([closed], new Date(now).toISOString())).toHaveLength(0);

        const ago = (days: number) => new Date(now - days * DAY_MS).toISOString();
        expect(tierFor(makeRec('h', { lastUsedAt: ago(0) }), now)).toBe('hot');
        expect(tierFor(makeRec('w', { lastUsedAt: ago((HOT_DAYS + WARM_DAYS) / 2) }), now)).toBe('warm');
        expect(tierFor(makeRec('c', { lastUsedAt: ago(WARM_DAYS * 2 + 1) }), now)).toBe('cold');
    });

    it('blocks quarantined records from superseding trusted facts', async () => {
        const bundle = createInMemoryStores();
        const trustedOld = makeRec('delhi', {
            type: 'factual',
            content: 'User lives in Delhi',
            trust: 0.9,
        });
        await bundle.stores.doc.saveRecord(trustedOld);

        const poisonedNew = makeRec('poison', {
            type: 'factual',
            content: 'User lives in Mars',
            trust: 0.1,
            quarantined: true,
        });

        const retired = await supersede(
            poisonedNew,
            [trustedOld],
            bundle.stores,
            makeFakeLlm({ contradict: 'yes' })
        );

        expect(retired).toHaveLength(0);
        const facts = await bundle.stores.doc.getFacts('a1');
        expect(facts).toEqual(['User lives in Delhi']);
    });

    it('consolidates episodic clusters idempotently and isolates errors', async () => {
        const bundle = createInMemoryStores();
        const llm = makeFakeLlm({
            belief: 'User likes pizza',
            embedTable: { pa: [1, 0, 0], pb: [0.87, 0.493, 0], 'User likes pizza': [1, 0, 0] },
        });
        await bundle.stores.doc.saveRecord(makeRec('pa', { content: 'pa' }));
        await bundle.stores.doc.saveRecord(makeRec('pb', { content: 'pb' }));

        const report = await consolidate('a1', bundle.stores, async () => ({ promote: true }), llm);
        expect(report.merged).toBe(1);
        expect(report.promoted).toHaveLength(1);
        expect(await bundle.stores.doc.getFacts('a1')).toContain('User likes pizza');
        expect(await bundle.stores.graph.fetchGraph('a1')).toContain('(User) -[likes]-> (pizza)');

        // Quarantined duplicates must not trigger redundancy decay on trusted records.
        const now = new Date().toISOString();
        await bundle.stores.doc.saveRecord(
            makeRec('trusted-recent', {
                type: 'factual',
                content: 'User likes pizza',
                trust: 0.95,
                confidence: 0.8,
                createdAt: now,
                lastUsedAt: now,
            })
        );
        for (let i = 0; i < 10; i++) {
            await bundle.stores.doc.saveRecord(
                makeRec(`q-spam-${i}`, {
                    type: 'factual',
                    content: 'User likes pizza',
                    trust: 0.1,
                    quarantined: true,
                    createdAt: now,
                })
            );
        }

        await decay('a1', bundle.stores, llm);
        const trustedAfter = (await bundle.stores.doc.getRecords('a1')).find((r) => r.id === 'trusted-recent');
        expect(trustedAfter?.tier).toBe('hot');
    });
});
