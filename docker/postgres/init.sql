-- REMind · PostgreSQL + JSONB Schema Initialization
-- Enforces Quarantine Noninterference (QNI) at the persistence layer via explicit
-- is_quarantined, trust, bi-temporal validity, provenance lineage, and audit logs.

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

CREATE INDEX IF NOT EXISTS idx_memory_records_provenance_gin
    ON memory_records USING GIN (provenance);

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
