// REMind · Neo4j Community Knowledge Graph Repository
// Replaces Azure Cosmos DB (Gremlin API) with parameterized Cypher over Neo4j Bolt.
// Enforces Quarantine Noninterference (QNI): triples carry trust, recordId, validTo,
// and isQuarantined metadata, and all graph reads exclude quarantined or untrusted edges.
import neo4j, { type Driver } from 'neo4j-driver';
import { config } from '../config.js';
import { logger } from '../infra/logger.js';
import type { GraphStore, GraphTripleMetadata, Triple } from '../types.js';
import { DEFAULT_MIN_TRUST } from './postgres-fact-repository.js';

export interface Neo4jQueryResult {
    records: Array<{ get(key: string): unknown }>;
}

export interface Neo4jRunner {
    run(cypher: string, params?: Record<string, unknown>): Promise<Neo4jQueryResult>;
    close?(): Promise<void>;
}

export interface Neo4jRepositoryOptions {
    runner?: Neo4jRunner;
    uri?: string;
    user?: string;
    password?: string;
    database?: string;
    minTrustFloor?: number;
    enforceQni?: boolean;
}

class DriverRunner implements Neo4jRunner {
    constructor(
        private readonly driver: Driver,
        private readonly database: string
    ) {}

    async run(cypher: string, params: Record<string, unknown> = {}): Promise<Neo4jQueryResult> {
        const session = this.driver.session({ database: this.database });
        try {
            const res = await session.run(cypher, params);
            return {
                records: res.records.map((rec) => ({
                    get: (key: string) => rec.get(key),
                })),
            };
        } finally {
            await session.close();
        }
    }

    async close(): Promise<void> {
        await this.driver.close();
    }
}

export class Neo4jGraphRepository implements GraphStore {
    private runner: Neo4jRunner | null;
    private readonly uri: string;
    private readonly user: string;
    private readonly password: string;
    private readonly database: string;
    private readonly minTrustFloor: number;
    private readonly enforceQni: boolean;

    constructor(options: Neo4jRepositoryOptions = {}) {
        this.runner = options.runner ?? null;
        this.uri = options.uri ?? config.neo4j.uri;
        this.user = options.user ?? config.neo4j.user;
        this.password = options.password ?? config.neo4j.password;
        this.database = options.database ?? config.neo4j.database;
        this.minTrustFloor = options.minTrustFloor ?? DEFAULT_MIN_TRUST;
        this.enforceQni = options.enforceQni ?? true;
    }

    private getRunner(): Neo4jRunner {
        if (!this.runner) {
            const driver = neo4j.driver(this.uri, neo4j.auth.basic(this.user, this.password));
            this.runner = new DriverRunner(driver, this.database);
        }
        return this.runner;
    }

    async writeTriples(
        agentId: string,
        triples: Triple[],
        meta: GraphTripleMetadata = {}
    ): Promise<void> {
        const trust = meta.trust ?? 1;
        const isQuarantined = Boolean(meta.quarantined);
        // QNI boundary: never insert quarantined or low-trust triples into the trusted graph.
        if (this.enforceQni && (isQuarantined || trust < this.minTrustFloor)) {
            logger.warn('QNI guard blocked graph triple write for quarantined/low-trust memory', {
                agentId,
                recordId: meta.recordId,
                trust,
                quarantined: isQuarantined,
            });
            return;
        }

        const cleanTriples = triples.filter(
            (t) => Boolean(t.subject?.trim() && t.relation?.trim() && t.object?.trim())
        );
        if (!cleanTriples.length) {
            return;
        }

        const runner = this.getRunner();
        for (const t of cleanTriples) {
            await runner.run(
                `MERGE (s:Entity { agentId: $agentId, name: $subject })
                 MERGE (o:Entity { agentId: $agentId, name: $object })
                 MERGE (s)-[r:RELATES { agentId: $agentId, relation: $relation, recordId: $recordId }]->(o)
                 SET r.trust = $trust,
                     r.isQuarantined = $isQuarantined,
                     r.validTo = $validTo`,
                {
                    agentId,
                    subject: t.subject.trim(),
                    object: t.object.trim(),
                    relation: t.relation.trim(),
                    recordId: meta.recordId ?? 'unlinked',
                    trust,
                    isQuarantined,
                    validTo: meta.validTo ?? null,
                }
            );
        }
    }

    async fetchGraph(agentId: string): Promise<string> {
        const runner = this.getRunner();
        const now = new Date().toISOString();
        const result = this.enforceQni
            ? await runner.run(
                  `MATCH (s:Entity { agentId: $agentId })-[r:RELATES]->(o:Entity { agentId: $agentId })
                   WHERE coalesce(r.isQuarantined, false) = false
                     AND coalesce(r.trust, 1.0) >= $minTrust
                     AND (r.validTo IS NULL OR r.validTo > $now)
                   RETURN s.name AS subject, r.relation AS relation, o.name AS object
                   ORDER BY s.name, r.relation, o.name`,
                  { agentId, minTrust: this.minTrustFloor, now }
              )
            : await runner.run(
                  `MATCH (s:Entity { agentId: $agentId })-[r:RELATES]->(o:Entity { agentId: $agentId })
                   WHERE (r.validTo IS NULL OR r.validTo > $now)
                   RETURN s.name AS subject, r.relation AS relation, o.name AS object
                   ORDER BY s.name, r.relation, o.name`,
                  { agentId, now }
              );

        let lines = '';
        for (const row of result.records) {
            const subject = row.get('subject');
            const relation = row.get('relation');
            const object = row.get('object');
            if (subject && relation && object) {
                lines += `(${String(subject)}) -[${String(relation)}]-> (${String(object)})\n`;
            }
        }
        return lines;
    }

    /** Closes or quarantines graph edges belonging to a superseded or tainted record. */
    async retireRecordTriples(agentId: string, recordId: string, validTo: string): Promise<void> {
        const runner = this.getRunner();
        await runner.run(
            `MATCH (:Entity { agentId: $agentId })-[r:RELATES { agentId: $agentId, recordId: $recordId }]->(:Entity { agentId: $agentId })
             SET r.validTo = $validTo`,
            { agentId, recordId, validTo }
        );
    }

    async ping(): Promise<boolean> {
        await this.getRunner().run('RETURN 1 AS ok', {});
        return true;
    }

    async close(): Promise<void> {
        if (this.runner?.close) {
            await this.runner.close();
        }
        this.runner = null;
    }
}

export const neo4jGraphRepository = new Neo4jGraphRepository();
export const graphStore: GraphStore = neo4jGraphRepository;
