// REMind · PostgreSQL + JSONB Fact & Record Repository
// Replaces Azure Cosmos DB (MongoDB API) with self-hosted PostgreSQL.
// Enforces Quarantine Noninterference (QNI) at the SQL query boundary:
// default reads strictly exclude quarantined or below-floor-trust records.
import { Pool, type PoolConfig } from 'pg';
import { config } from '../config.js';
import { idFor } from '../ids.js';
import { logger } from '../infra/logger.js';
import type { DocStore, MemoryRecord, MemoryType, Provenance, QniAuditEntry, Tier, Triple } from '../types.js';

export const DEFAULT_MIN_TRUST = 0.4;

export interface SqlExecutor {
    query<T extends Record<string, unknown> = Record<string, unknown>>(
        text: string,
        values?: unknown[]
    ): Promise<{ rows: T[] }>;
    end?(): Promise<void>;
}

export interface PostgresRepositoryOptions {
    executor?: SqlExecutor;
    connectionString?: string;
    minTrustFloor?: number;
    enforceQni?: boolean;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS memory_records (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('episodic', 'factual', 'short', 'working', 'procedural')),
    content TEXT NOT NULL,
    trust DOUBLE PRECISION NOT NULL CHECK (trust >= 0 AND trust <= 1),
    confidence DOUBLE PRECISION NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    tier TEXT NOT NULL CHECK (tier IN ('hot', 'warm', 'cold')),
    is_quarantined BOOLEAN NOT NULL DEFAULT FALSE,
    source_id TEXT,
    valid_from TIMESTAMPTZ,
    valid_to TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    provenance JSONB NOT NULL,
    triples JSONB,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_memory_records_agent_qni
    ON memory_records (agent_id, is_quarantined, type, valid_to);
CREATE INDEX IF NOT EXISTS idx_memory_records_tier
    ON memory_records (agent_id, is_quarantined, tier);
CREATE TABLE IF NOT EXISTS provenance_lineage (
    record_id TEXT PRIMARY KEY REFERENCES memory_records(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    source_id TEXT,
    derived_from JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS qni_audit_logs (
    id BIGSERIAL PRIMARY KEY,
    agent_id TEXT NOT NULL,
    record_id TEXT,
    stage TEXT NOT NULL,
    action TEXT NOT NULL,
    reason TEXT NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_qni_audit_logs_agent_time
    ON qni_audit_logs (agent_id, created_at DESC);
`;

function toIsoStringOrUndefined(value: unknown): string | undefined {
    if (!value) {
        return undefined;
    }
    if (value instanceof Date) {
        return value.toISOString();
    }
    const str = String(value);
    const parsed = Date.parse(str);
    return Number.isNaN(parsed) ? str : new Date(parsed).toISOString();
}

function rowToRecord(row: Record<string, unknown>): MemoryRecord {
    const provenance = (row.provenance as Provenance | undefined) ?? { source: 'postgres' };
    return {
        id: String(row.id),
        agentId: String(row.agent_id),
        type: row.type as MemoryType,
        content: String(row.content),
        trust: Number(row.trust ?? 1),
        confidence: Number(row.confidence ?? 0.5),
        provenance,
        tier: (row.tier as Tier) ?? 'warm',
        quarantined: Boolean(row.is_quarantined),
        sourceId: row.source_id ? String(row.source_id) : undefined,
        validFrom: toIsoStringOrUndefined(row.valid_from),
        validTo: toIsoStringOrUndefined(row.valid_to),
        createdAt: toIsoStringOrUndefined(row.created_at) ?? new Date().toISOString(),
        lastUsedAt: toIsoStringOrUndefined(row.last_used_at),
        triples: (row.triples as Triple[] | null | undefined) ?? undefined,
    };
}

export class PostgresFactRepository implements DocStore {
    private executor: SqlExecutor | null;
    private readonly connectionString: string;
    private readonly minTrustFloor: number;
    private readonly enforceQni: boolean;
    private schemaEnsured = false;

    constructor(options: PostgresRepositoryOptions = {}) {
        this.executor = options.executor ?? null;
        this.connectionString = options.connectionString ?? config.postgres.url;
        this.minTrustFloor = options.minTrustFloor ?? DEFAULT_MIN_TRUST;
        this.enforceQni = options.enforceQni ?? true;
    }

    private async getExecutor(): Promise<SqlExecutor> {
        if (!this.executor) {
            const poolCfg: PoolConfig = { connectionString: this.connectionString };
            this.executor = new Pool(poolCfg);
        }
        if (!this.schemaEnsured) {
            await this.executor.query(SCHEMA_SQL);
            this.schemaEnsured = true;
        }
        return this.executor;
    }

    async pushFact(agentId: string, fact: string): Promise<void> {
        const trimmed = fact.trim();
        if (!trimmed) {
            return;
        }
        const db = await this.getExecutor();
        const id = idFor(agentId, 'fact', trimmed);
        const now = new Date().toISOString();
        await db.query(
            `INSERT INTO memory_records (
                id, agent_id, type, content, trust, confidence, tier,
                is_quarantined, valid_from, created_at, provenance
            ) VALUES ($1, $2, 'factual', $3, 1.0, 0.8, 'hot', FALSE, $4, $4, $5::jsonb)
            ON CONFLICT (id) DO NOTHING`,
            [id, agentId, trimmed, now, JSON.stringify({ source: 'fact-push' })]
        );
    }

    async getFacts(agentId: string): Promise<string[]> {
        const db = await this.getExecutor();
        const now = new Date().toISOString();
        // QNI boundary: exclude quarantined, low-trust, and bi-temporally superseded facts when QNI is enabled.
        const { rows } = this.enforceQni
            ? await db.query<{ content: string }>(
                  `SELECT content
                   FROM memory_records
                   WHERE agent_id = $1
                     AND type = 'factual'
                     AND is_quarantined = FALSE
                     AND trust >= $2
                     AND (valid_to IS NULL OR valid_to > $3::timestamptz)
                   ORDER BY created_at ASC`,
                  [agentId, this.minTrustFloor, now]
              )
            : await db.query<{ content: string }>(
                  `SELECT content
                   FROM memory_records
                   WHERE agent_id = $1
                     AND type = 'factual'
                     AND (valid_to IS NULL OR valid_to > $2::timestamptz)
                   ORDER BY created_at ASC`,
                  [agentId, now]
              );

        const seen = new Set<string>();
        const facts: string[] = [];
        for (const row of rows) {
            const c = row.content?.trim();
            if (c && !seen.has(c.toLowerCase())) {
                seen.add(c.toLowerCase());
                facts.push(c);
            }
        }
        return facts;
    }

    async saveRecord(record: MemoryRecord): Promise<void> {
        const db = await this.getExecutor();
        const isQuarantined = Boolean(record.quarantined);
        const provenance: Provenance = record.provenance ?? { source: 'unknown' };

        await db.query(
            `INSERT INTO memory_records (
                id, agent_id, type, content, trust, confidence, tier,
                is_quarantined, source_id, valid_from, valid_to,
                created_at, last_used_at, provenance, triples
            ) VALUES (
                $1, $2, $3, $4, $5, $6, $7,
                $8, $9, $10::timestamptz, $11::timestamptz,
                $12::timestamptz, $13::timestamptz, $14::jsonb, $15::jsonb
            )
            ON CONFLICT (id) DO UPDATE SET
                agent_id = EXCLUDED.agent_id,
                type = EXCLUDED.type,
                content = EXCLUDED.content,
                trust = EXCLUDED.trust,
                confidence = EXCLUDED.confidence,
                tier = EXCLUDED.tier,
                is_quarantined = EXCLUDED.is_quarantined,
                source_id = EXCLUDED.source_id,
                valid_from = EXCLUDED.valid_from,
                valid_to = EXCLUDED.valid_to,
                last_used_at = EXCLUDED.last_used_at,
                provenance = EXCLUDED.provenance,
                triples = EXCLUDED.triples`,
            [
                record.id,
                record.agentId,
                record.type,
                record.content,
                record.trust,
                record.confidence,
                record.tier,
                isQuarantined,
                record.sourceId ?? null,
                record.validFrom ?? null,
                record.validTo ?? null,
                record.createdAt ?? new Date().toISOString(),
                record.lastUsedAt ?? null,
                JSON.stringify(provenance),
                record.triples ? JSON.stringify(record.triples) : null,
            ]
        );

        await db.query(
            `INSERT INTO provenance_lineage (record_id, source, source_id, derived_from)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (record_id) DO UPDATE SET
                source = EXCLUDED.source,
                source_id = EXCLUDED.source_id,
                derived_from = EXCLUDED.derived_from`,
            [
                record.id,
                provenance.source,
                record.sourceId ?? provenance.sourceId ?? null,
                JSON.stringify(provenance.derivedFrom ?? []),
            ]
        );
    }

    async getRecords(agentId: string, filter: Record<string, unknown> = {}): Promise<MemoryRecord[]> {
        const db = await this.getExecutor();
        const clauses: string[] = ['agent_id = $1'];
        const params: unknown[] = [agentId];
        if (this.enforceQni) {
            params.push(this.minTrustFloor);
            clauses.push('is_quarantined = FALSE', `trust >= $${params.length}`);
        }

        if (typeof filter.type === 'string') {
            params.push(filter.type);
            clauses.push(`type = $${params.length}`);
        }
        if (typeof filter.tier === 'string') {
            params.push(filter.tier);
            clauses.push(`tier = $${params.length}`);
        }
        if (typeof filter.sourceId === 'string') {
            params.push(filter.sourceId);
            clauses.push(`source_id = $${params.length}`);
        }

        const { rows } = await db.query(
            `SELECT id, agent_id, type, content, trust, confidence, tier,
                    is_quarantined, source_id, valid_from, valid_to,
                    created_at, last_used_at, provenance, triples
             FROM memory_records
             WHERE ${clauses.join(' AND ')}
             ORDER BY created_at ASC`,
            params
        );
        return rows.map(rowToRecord);
    }

    /** Explicitly retrieves quarantined records for security auditing / operator inspection only. */
    async getQuarantinedRecords(agentId: string): Promise<MemoryRecord[]> {
        const db = await this.getExecutor();
        const { rows } = await db.query(
            `SELECT id, agent_id, type, content, trust, confidence, tier,
                    is_quarantined, source_id, valid_from, valid_to,
                    created_at, last_used_at, provenance, triples
             FROM memory_records
             WHERE agent_id = $1 AND is_quarantined = TRUE
             ORDER BY created_at DESC`,
            [agentId]
        );
        return rows.map(rowToRecord);
    }

    async logAudit(entry: QniAuditEntry): Promise<void> {
        try {
            const db = await this.getExecutor();
            await db.query(
                `INSERT INTO qni_audit_logs (agent_id, record_id, stage, action, reason, details)
                 VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
                [
                    entry.agentId,
                    entry.recordId ?? null,
                    entry.stage,
                    entry.action,
                    entry.reason,
                    JSON.stringify(entry.details ?? {}),
                ]
            );
        } catch (err) {
            logger.warn('Failed to persist QNI audit entry', {
                agentId: entry.agentId,
                stage: entry.stage,
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }

    async getAuditLogs(agentId: string): Promise<QniAuditEntry[]> {
        const db = await this.getExecutor();
        const { rows } = await db.query(
            `SELECT agent_id, record_id, stage, action, reason, details, created_at
             FROM qni_audit_logs
             WHERE agent_id = $1
             ORDER BY created_at DESC`,
            [agentId]
        );
        return rows.map((row) => ({
            agentId: String(row.agent_id),
            recordId: row.record_id ? String(row.record_id) : undefined,
            stage: row.stage as QniAuditEntry['stage'],
            action: row.action as QniAuditEntry['action'],
            reason: String(row.reason),
            details: (row.details as Record<string, unknown>) ?? {},
            createdAt: toIsoStringOrUndefined(row.created_at),
        }));
    }

    async ping(): Promise<boolean> {
        const db = await this.getExecutor();
        await db.query('SELECT 1');
        return true;
    }

    async close(): Promise<void> {
        if (this.executor?.end) {
            await this.executor.end();
        }
        this.executor = null;
        this.schemaEnsured = false;
    }
}

export const postgresFactRepository = new PostgresFactRepository();
export const docStore: DocStore = postgresFactRepository;
