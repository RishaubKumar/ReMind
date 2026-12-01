// REMind · In-Memory Test Stores (QNI-Compliant Offline Harness)
// Provides an isolated, deterministic in-memory implementation of PostgreSQL (DocStore),
// Qdrant (VectorStore), and Neo4j (GraphStore) with full Quarantine Noninterference (QNI)
// filtering, bi-temporal validity checks, and audit logging.
import type {
    DocStore,
    GraphStore,
    GraphTripleMetadata,
    MemoryRecord,
    QniAuditEntry,
    Stores,
    Triple,
    VectorStore,
} from '../src/types.js';
import { DEFAULT_MIN_TRUST } from '../src/storage/postgres-fact-repository.js';

export interface InMemoryStoresBundle {
    stores: Stores;
    recordsMap: Map<string, MemoryRecord>;
    auditLogs: QniAuditEntry[];
}

export function createInMemoryStores(options: { verbose?: boolean; minTrustFloor?: number } = {}): InMemoryStoresBundle {
    const verbose = options.verbose ?? false;
    const minTrust = options.minTrustFloor ?? DEFAULT_MIN_TRUST;

    const recordsMap = new Map<string, MemoryRecord>();
    const vectorMap = new Map<string, MemoryRecord>();
    const graphEdges: Array<{ agentId: string; triple: Triple; meta: GraphTripleMetadata }> = [];
    const auditLogs: QniAuditEntry[] = [];

    const log = (msg: string) => {
        if (verbose) {
            console.log(msg);
        }
    };

    const doc: DocStore = {
        async pushFact(agentId: string, fact: string): Promise<void> {
            log(`    \x1b[36m[IN-MEMORY -> PostgreSQL]\x1b[0m pushFact("${agentId}", "${fact}")`);
            const id = `fact:${agentId}:${fact}`;
            if (!recordsMap.has(id)) {
                recordsMap.set(id, {
                    id,
                    agentId,
                    type: 'factual',
                    content: fact,
                    trust: 1,
                    confidence: 0.8,
                    provenance: { source: 'fact-push' },
                    tier: 'hot',
                    quarantined: false,
                    createdAt: new Date().toISOString(),
                });
            }
        },

        async getFacts(agentId: string): Promise<string[]> {
            const nowMs = Date.now();
            const seen = new Set<string>();
            const facts: string[] = [];

            for (const r of recordsMap.values()) {
                if (
                    r.agentId !== agentId ||
                    r.type !== 'factual' ||
                    r.quarantined ||
                    (r.trust ?? 1) < minTrust ||
                    (r.validTo && Date.parse(r.validTo) <= nowMs)
                ) {
                    continue;
                }
                const c = r.content.trim();
                if (c && !seen.has(c.toLowerCase())) {
                    seen.add(c.toLowerCase());
                    facts.push(c);
                }
            }
            log(`    \x1b[36m[IN-MEMORY -> PostgreSQL]\x1b[0m getFacts("${agentId}") -> ${facts.length} fact(s)`);
            return facts;
        },

        async saveRecord(record: MemoryRecord): Promise<void> {
            log(`    \x1b[36m[IN-MEMORY -> PostgreSQL]\x1b[0m saveRecord(id="${record.id}", quarantined=${Boolean(record.quarantined)})`);
            recordsMap.set(record.id, { ...record });
        },

        async getRecords(agentId: string, filter: Record<string, unknown> = {}): Promise<MemoryRecord[]> {
            return Array.from(recordsMap.values())
                .filter((r) => {
                    if (r.agentId !== agentId || r.quarantined || (r.trust ?? 1) < minTrust) {
                        return false;
                    }
                    return Object.entries(filter).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v);
                })
                .map((r) => ({ ...r }));
        },

        async getQuarantinedRecords(agentId: string): Promise<MemoryRecord[]> {
            return Array.from(recordsMap.values())
                .filter((r) => r.agentId === agentId && Boolean(r.quarantined))
                .map((r) => ({ ...r }));
        },

        async logAudit(entry: QniAuditEntry): Promise<void> {
            auditLogs.push({ ...entry, createdAt: entry.createdAt ?? new Date().toISOString() });
        },

        async getAuditLogs(agentId: string): Promise<QniAuditEntry[]> {
            return auditLogs.filter((a) => a.agentId === agentId);
        },
    };

    const vector: VectorStore = {
        async upsert(record: MemoryRecord): Promise<void> {
            if (record.quarantined || (record.trust ?? 1) < minTrust) {
                vectorMap.delete(record.id);
                return;
            }
            log(`    \x1b[35m[IN-MEMORY -> Qdrant]\x1b[0m upsert(id="${record.id}", content="${record.content}")`);
            vectorMap.set(record.id, { ...record });
        },

        async search(agentId: string, query: string, k = 3, sourceId?: string): Promise<MemoryRecord[]> {
            log(`    \x1b[35m[IN-MEMORY -> Qdrant]\x1b[0m search(agentId="${agentId}", query="${query}", top=${k})`);
            const nowMs = Date.now();
            const qTokens = new Set(query.toLowerCase().split(/\W+/).filter(Boolean));
            const matches = Array.from(vectorMap.values())
                .filter((r) => {
                    if (r.agentId !== agentId || r.quarantined || (r.trust ?? 1) < minTrust) {
                        return false;
                    }
                    if (sourceId && r.sourceId !== sourceId) {
                        return false;
                    }
                    if (r.validTo && Date.parse(r.validTo) <= nowMs) {
                        return false;
                    }
                    return true;
                })
                .map((r) => {
                    const tokens = r.content.toLowerCase().split(/\W+/).filter(Boolean);
                    const overlap = tokens.filter((t) => qTokens.has(t)).length;
                    return { r, overlap };
                })
                .sort((a, b) => b.overlap - a.overlap)
                .slice(0, k)
                .map(({ r }) => ({ ...r }));
            return matches;
        },

        async delete(ids: string[]): Promise<void> {
            for (const id of ids) {
                vectorMap.delete(id);
            }
        },
    };

    const graph: GraphStore = {
        async writeTriples(agentId: string, triples: Triple[], meta: GraphTripleMetadata = {}): Promise<void> {
            if (meta.quarantined || (meta.trust ?? 1) < minTrust) {
                return;
            }
            log(`    \x1b[33m[IN-MEMORY -> Neo4j]\x1b[0m writeTriples("${agentId}", count=${triples.length})`);
            for (const t of triples) {
                const exists = graphEdges.some(
                    (e) =>
                        e.agentId === agentId &&
                        e.triple.subject === t.subject &&
                        e.triple.relation === t.relation &&
                        e.triple.object === t.object
                );
                if (!exists) {
                    graphEdges.push({ agentId, triple: { ...t }, meta: { ...meta } });
                }
            }
        },

        async fetchGraph(agentId: string): Promise<string> {
            const nowMs = Date.now();
            const active = graphEdges.filter(
                (e) =>
                    e.agentId === agentId &&
                    !e.meta.quarantined &&
                    (e.meta.trust ?? 1) >= minTrust &&
                    (!e.meta.validTo || Date.parse(e.meta.validTo) > nowMs)
            );
            log(`    \x1b[33m[IN-MEMORY -> Neo4j]\x1b[0m fetchGraph("${agentId}") -> ${active.length} edge(s)`);
            return active.map((e) => `(${e.triple.subject}) -[${e.triple.relation}]-> (${e.triple.object})`).join('\n');
        },
    };

    return { stores: { doc, vector, graph }, recordsMap, auditLogs };
}

export function createTestStores(): Stores {
    return createInMemoryStores({ verbose: true }).stores;
}
