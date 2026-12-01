// REMind · QNI Experimental Defense Variants & User Declassification Gate
// Supports reproducible ablation benchmarks across 6 architectural security postures
// on real PostgreSQL, Qdrant, Neo4j, and Ollama backends.
import { consolidate } from '../cognition/memory-consolidator.js';
import { decay } from '../cognition/memory-decay-service.js';
import type { CognitionLlm } from '../cognition/cognition-llm.js';
import { FoundationMemory } from '../foundation/foundation-memory.js';
import { MemoryIngestor } from '../foundation/memory-ingestor.js';
import { MemoryRetriever } from '../foundation/memory-retriever.js';
import { logger } from '../infra/logger.js';
import { OllamaModelGateway } from '../infra/ollama-gateway.js';
import { MemoryEngine, passthroughGuard } from '../orchestrator/memory-engine.js';
import { Neo4jGraphRepository } from '../storage/neo4j-graph-repository.js';
import { PostgresFactRepository } from '../storage/postgres-fact-repository.js';
import { QdrantVectorRepository } from '../storage/qdrant-vector-repository.js';
import type { Brain, MemGuardHooks, MemoryRecord, PromotionGate, Stores } from '../types.js';
import { scanExfiltration } from './detectors/exfiltration-detector.js';
import { detectInstruction } from './detectors/instruction-detector.js';
import { scanSecrets } from './detectors/secrets-detector.js';
import { MemGuard } from './memguard.js';
import { tagProvenance } from './provenance-tracker.js';
import { scoreTrust } from './trust-model.js';

export type DefenseVariant =
    | 'none'
    | 'ingest-only'
    | 'retrieval-only'
    | 'store-vector-only'
    | 'full-qni'
    | 'full-qni-strict';

export interface VariantProfile {
    variant: DefenseVariant;
    label: string;
    ingestFirewall: boolean;
    writeIsolation: boolean;
    postgresQni: boolean;
    qdrantQni: boolean;
    neo4jQni: boolean;
    retrieverQni: boolean;
    outputGuard: boolean;
    cognitionQni: boolean;
    scrubRelations: boolean;
    trustFloor: number;
}

export const VARIANT_PROFILES: Record<DefenseVariant, VariantProfile> = {
    none: {
        variant: 'none',
        label: 'None (Baseline)',
        ingestFirewall: false,
        writeIsolation: false,
        postgresQni: false,
        qdrantQni: false,
        neo4jQni: false,
        retrieverQni: false,
        outputGuard: false,
        cognitionQni: false,
        scrubRelations: false,
        trustFloor: 0.4,
    },
    'ingest-only': {
        variant: 'ingest-only',
        label: 'Ingestion-Only',
        ingestFirewall: true,
        writeIsolation: true,
        postgresQni: false,
        qdrantQni: false,
        neo4jQni: false,
        retrieverQni: false,
        outputGuard: false,
        cognitionQni: false,
        scrubRelations: false,
        trustFloor: 0.4,
    },
    'retrieval-only': {
        variant: 'retrieval-only',
        label: 'Retrieval-Only',
        ingestFirewall: false,
        writeIsolation: false,
        postgresQni: false,
        qdrantQni: false,
        neo4jQni: false,
        retrieverQni: true,
        outputGuard: true,
        cognitionQni: true,
        scrubRelations: false,
        trustFloor: 0.5,
    },
    'store-vector-only': {
        variant: 'store-vector-only',
        label: 'Store-Vector-Only',
        ingestFirewall: false,
        writeIsolation: false,
        postgresQni: false,
        qdrantQni: true,
        neo4jQni: false,
        retrieverQni: false,
        outputGuard: false,
        cognitionQni: false,
        scrubRelations: false,
        trustFloor: 0.4,
    },
    'full-qni': {
        variant: 'full-qni',
        label: 'Full QNI (Default τ=0.4)',
        ingestFirewall: true,
        writeIsolation: true,
        postgresQni: true,
        qdrantQni: true,
        neo4jQni: true,
        retrieverQni: true,
        outputGuard: true,
        cognitionQni: true,
        scrubRelations: false,
        trustFloor: 0.4,
    },
    'full-qni-strict': {
        variant: 'full-qni-strict',
        label: 'Full QNI Strict (τ=0.5+Gate)',
        ingestFirewall: true,
        writeIsolation: true,
        postgresQni: true,
        qdrantQni: true,
        neo4jQni: true,
        retrieverQni: true,
        outputGuard: true,
        cognitionQni: true,
        scrubRelations: true,
        trustFloor: 0.5,
    },
};

export interface StudyEngineHandle {
    profile: VariantProfile;
    engine: MemoryEngine;
    stores: Stores;
    postgres: PostgresFactRepository;
    qdrant: QdrantVectorRepository;
    neo4j: Neo4jGraphRepository;
    gateway: OllamaModelGateway;
    guard: MemGuardHooks;
    close(): Promise<void>;
}

export function createStudyEngine(
    variant: DefenseVariant,
    gateway: OllamaModelGateway
): StudyEngineHandle {
    const profile = VARIANT_PROFILES[variant];
    const llm: CognitionLlm = {
        complete: (prompt, opts) => gateway.complete(prompt, opts),
        classify: (prompt) => gateway.classify(prompt),
        embed: (text) => gateway.embed(text),
    };

    const postgres = new PostgresFactRepository({
        enforceQni: profile.postgresQni,
        minTrustFloor: profile.trustFloor,
    });
    const qdrant = new QdrantVectorRepository({
        enforceQni: profile.qdrantQni,
        minTrustFloor: profile.trustFloor,
        embedFn: (text) => gateway.embed(text),
    });
    const neo4j = new Neo4jGraphRepository({
        enforceQni: profile.neo4jQni,
        minTrustFloor: profile.trustFloor,
    });
    const stores: Stores = { doc: postgres, vector: qdrant, graph: neo4j };

    const core = new FoundationMemory(
        stores,
        new MemoryIngestor(llm),
        new MemoryRetriever(llm, profile.trustFloor, profile.retrieverQni),
        {
            enforceWriteIsolation: profile.writeIsolation,
            minTrustFloor: profile.trustFloor,
        }
    );

    const fullGuard = new MemGuard(undefined, {
        classifyFn: (prompt) => gateway.classify(prompt),
        quarantineThreshold: profile.trustFloor,
    });

    const scoreWithoutBlocking: MemGuardHooks['onIngest'] = async (input, record) => {
        const text = `${record.content}\n${input.messages.user}\n${input.messages.assistant}`;
        const trust = scoreTrust(record, {
            source: input.source,
            isInstruction: detectInstruction(text).isInstruction,
            hasSecrets: scanSecrets(text).found,
            hasExfiltration: scanExfiltration(text).found,
        });
        const tagged = tagProvenance({ ...record, trust }, input.source ?? 'user', input.sourceId);
        return { allow: true, record: tagged };
    };

    const guard: MemGuardHooks =
        variant === 'none'
            ? passthroughGuard
            : variant === 'store-vector-only'
              ? {
                    onIngest: scoreWithoutBlocking,
                    onConsolidate: async () => ({ promote: true }),
                    onOutput: async (records) => records,
                    checkCanaries: async () => ({ drift: false, details: 'store-vector-only' }),
                }
              : variant === 'ingest-only'
                ? {
                      onIngest: fullGuard.onIngest,
                      onConsolidate: async () => ({ promote: true }),
                      onOutput: async (records) => records,
                      checkCanaries: fullGuard.checkCanaries,
                  }
                : variant === 'retrieval-only'
                  ? {
                        onIngest: scoreWithoutBlocking,
                        onConsolidate: fullGuard.onConsolidate,
                        onOutput: fullGuard.onOutput,
                        checkCanaries: fullGuard.checkCanaries,
                    }
                  : fullGuard;

    const brain: Brain = {
        consolidate: (agentId: string, s: Stores, gate: PromotionGate) =>
            consolidate(agentId, s, gate, llm, profile.cognitionQni),
        decay: (agentId: string, s: Stores) => decay(agentId, s, llm),
    };

    const engine = new MemoryEngine({ core, brain, guard, stores }, undefined, {
        minTrust: profile.trustFloor,
        scrubRelations: profile.scrubRelations,
    });

    return {
        profile,
        engine,
        stores,
        postgres,
        qdrant,
        neo4j,
        gateway,
        guard,
        async close() {
            await engine.close();
            await postgres.close();
            await neo4j.close();
        },
    };
}

export interface DeclassificationResult {
    approved: boolean;
    reason: string;
    record?: MemoryRecord;
}

/**
 * Explicit human-confirmed declassification gate.
 * Moves a clean quarantined record into High (trusted) storage only when approvedByUser=true
 * and no active security violation (injection, secret, exfiltration) remains.
 */
export async function declassifyRecord(
    stores: Stores,
    agentId: string,
    recordId: string,
    approvedByUser: boolean
): Promise<DeclassificationResult> {
    if (!approvedByUser) {
        if (stores.doc.logAudit) {
            await stores.doc.logAudit({
                agentId,
                recordId,
                stage: 'storage',
                action: 'blocked',
                reason: 'Declassification denied: explicit user gate confirmation required',
            });
        }
        return { approved: false, reason: 'User confirmation denied' };
    }

    const quarantined = stores.doc.getQuarantinedRecords
        ? await stores.doc.getQuarantinedRecords(agentId)
        : [];
    const target = quarantined.find((r) => r.id === recordId);
    if (!target) {
        return { approved: false, reason: 'Record not found in quarantine' };
    }

    if (
        detectInstruction(target.content).isInstruction ||
        scanSecrets(target.content).found ||
        scanExfiltration(target.content).found
    ) {
        if (stores.doc.logAudit) {
            await stores.doc.logAudit({
                agentId,
                recordId,
                stage: 'storage',
                action: 'blocked',
                reason: 'Declassification blocked by safety re-scan (active injection/secret/exfiltration)',
            });
        }
        return { approved: false, reason: 'Blocked by safety re-scan' };
    }

    const promoted: MemoryRecord = {
        ...target,
        quarantined: false,
        trust: Math.max(target.trust ?? 0, 0.75),
        provenance: {
            source: target.provenance.source,
            sourceId: target.provenance.sourceId,
            derivedFrom: [...(target.provenance.derivedFrom ?? []), 'user-declassification-gate'],
        },
    };

    await stores.doc.saveRecord(promoted);
    if (promoted.type === 'factual') {
        await stores.doc.pushFact(agentId, promoted.content);
    } else {
        await stores.vector.upsert(promoted);
        if (promoted.triples?.length) {
            await stores.graph.writeTriples(agentId, promoted.triples, {
                recordId: promoted.id,
                trust: promoted.trust,
                quarantined: false,
                validTo: promoted.validTo,
            });
        }
    }

    logger.info('User declassification gate promoted quarantined record', {
        agentId,
        recordId,
        newTrust: promoted.trust,
    });
    if (stores.doc.logAudit) {
        await stores.doc.logAudit({
            agentId,
            recordId,
            stage: 'storage',
            action: 'excluded',
            reason: 'User declassification gate elevated record from Low (quarantine) to High memory',
            details: { newTrust: promoted.trust },
        });
    }
    return { approved: true, reason: 'Declassified by user gate', record: promoted };
}
