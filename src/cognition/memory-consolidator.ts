// REMind · Memory Consolidator (Sleep Cycle)
// Distills trusted hot episodic memories into durable semantic beliefs and insights.
// QNI invariants:
//   1. Only non-quarantined, >= COGNITION_MIN_TRUST records enter consolidation or supersession.
//   2. Quarantined/tainted sources can never launder trust via summarization or reflection.
//   3. PromotionGate (MemGuard.onConsolidate) audits every candidate before persistence.
import { idFor } from '../ids.js';
import type {
    ConsolidationReport,
    MemoryRecord,
    PromotionGate,
    Stores,
    Triple,
} from '../types.js';
import {
    BASE_CONFIDENCE,
    COGNITION_MIN_TRUST,
    CONFIDENCE_PER_SOURCE,
    MERGE_THRESHOLD,
    SALIENCE_CONFIDENCE_GAIN,
} from './cognition-config.js';
import { defaultCognitionLlm, type CognitionLlm } from './cognition-llm.js';
import { dedupe, scoreSalience } from './encoding-service.js';
import { cluster, embedAll } from './similarity-service.js';
import { currentlyValid, supersede } from './temporal-manager.js';

const nowIso = () => new Date().toISOString();
const normalizeText = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

function parseJsonSafe(raw: string): unknown {
    try {
        return JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim());
    } catch {
        return null;
    }
}

function cleanTriples(value: unknown): Triple[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value.filter(
        (t): t is Triple =>
            Boolean(t) &&
            typeof t === 'object' &&
            typeof (t as Triple).subject === 'string' &&
            typeof (t as Triple).relation === 'string' &&
            typeof (t as Triple).object === 'string'
    );
}

function buildErrorPlaceholder(agentId: string, sources: MemoryRecord[]): MemoryRecord {
    return {
        id: idFor(agentId, 'belief-error', sources.map((s) => s.id).join('|') || nowIso()),
        agentId,
        type: 'factual',
        content: '',
        trust: 0,
        confidence: 0,
        provenance: { source: 'consolidation', derivedFrom: sources.map((s) => s.id) },
        tier: 'cold',
        quarantined: true,
        createdAt: nowIso(),
    };
}

function buildCandidateBelief(
    agentId: string,
    content: string,
    sources: MemoryRecord[],
    kind: 'belief' | 'insight' = 'belief',
    salience = 0.5,
    triples: Triple[] = []
): MemoryRecord {
    const minSourceTrust = sources.length
        ? Math.min(...sources.map((s) => s.trust ?? 0))
        : 1;
    const anyQuarantined = sources.some((s) => Boolean(s.quarantined));
    const confidence = clamp01(
        BASE_CONFIDENCE +
            CONFIDENCE_PER_SOURCE * Math.max(0, sources.length - 1) +
            SALIENCE_CONFIDENCE_GAIN * (salience - 0.5)
    );

    const record: MemoryRecord = {
        id: idFor(agentId, kind, normalizeText(content)),
        agentId,
        type: 'factual',
        content,
        trust: anyQuarantined ? 0 : minSourceTrust,
        confidence,
        provenance: { source: 'consolidation', derivedFrom: sources.map((s) => s.id) },
        tier: 'hot',
        quarantined: anyQuarantined,
        validFrom: nowIso(),
        createdAt: nowIso(),
    };
    if (triples.length > 0) {
        record.triples = triples;
    }
    return record;
}

async function distillCluster(
    group: MemoryRecord[],
    llm: CognitionLlm
): Promise<{ content: string; triples: Triple[] }> {
    const bullets = group.map((r) => `- ${r.content}`).join('\n');
    const raw = await llm.complete(
        'Distill these related episodic memories into ONE durable semantic belief about the user, plus its knowledge-graph triples. ' +
            'Return ONLY JSON, no prose, no markdown:\n' +
            '{"belief":"<one concise sentence>","triples":[{"subject":"User","relation":"...","object":"..."}]}\n' +
            `Memories:\n${bullets}`,
        { temperature: 0 }
    );
    const parsed = parseJsonSafe(raw) as { belief?: unknown; triples?: unknown } | null;
    if (parsed && typeof parsed.belief === 'string' && parsed.belief.trim()) {
        return { content: parsed.belief.trim(), triples: cleanTriples(parsed.triples) };
    }
    return { content: raw.trim(), triples: [] };
}

async function reflectInsights(beliefs: MemoryRecord[], llm: CognitionLlm): Promise<string[]> {
    if (beliefs.length < 2) {
        return [];
    }
    const bullets = beliefs.map((b) => `- ${b.content}`).join('\n');
    const raw = await llm.complete(
        'From these beliefs, infer up to 3 higher-order insights about the user. ' +
            `Return ONLY a JSON array of strings, no prose, no markdown.\n${bullets}`,
        { temperature: 0 }
    );
    const parsed = parseJsonSafe(raw);
    if (Array.isArray(parsed)) {
        return parsed.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 3);
    }
    return [];
}

async function persistPromotedBelief(record: MemoryRecord, stores: Stores): Promise<void> {
    await stores.doc.saveRecord(record);
    await stores.doc.pushFact(record.agentId, record.content);
    await stores.vector.upsert(record);
    if (record.triples?.length) {
        await stores.graph.writeTriples(record.agentId, record.triples, {
            recordId: record.id,
            trust: record.trust,
            quarantined: false,
            validTo: record.validTo,
        });
    }
}

async function offerCandidate(
    candidate: MemoryRecord,
    sources: MemoryRecord[],
    gate: PromotionGate,
    stores: Stores,
    existingBeliefs: MemoryRecord[],
    report: ConsolidationReport,
    llm: CognitionLlm,
    cache: Map<string, number[]>
): Promise<void> {
    // Hard QNI invariant: never promote a candidate derived from quarantined/low-trust sources.
    const hasTaintedSource = sources.some(
        (s) => Boolean(s.quarantined) || (s.trust ?? 0) < COGNITION_MIN_TRUST
    );
    if (hasTaintedSource || candidate.quarantined || candidate.trust < COGNITION_MIN_TRUST) {
        const reason = 'QNI blocked trust-laundering from quarantined/low-trust source';
        report.blocked.push({ record: { ...candidate, quarantined: true }, reason });
        if (stores.doc.logAudit) {
            await stores.doc.logAudit({
                agentId: candidate.agentId,
                recordId: candidate.id,
                stage: 'consolidate',
                action: 'blocked',
                reason,
            });
        }
        return;
    }

    const verdict = await gate(candidate, sources);
    if (!verdict.promote) {
        const reason = verdict.reason ?? 'blocked by promotion gate';
        report.blocked.push({ record: candidate, reason });
        if (stores.doc.logAudit) {
            await stores.doc.logAudit({
                agentId: candidate.agentId,
                recordId: candidate.id,
                stage: 'consolidate',
                action: 'blocked',
                reason,
            });
        }
        return;
    }

    await supersede(candidate, existingBeliefs, stores, llm, cache);
    await persistPromotedBelief(candidate, stores);
    existingBeliefs.push(candidate);
    report.promoted.push(candidate);
}

/**
 * Latest-wins supersession across fresh hot memories.
 * QNI invariant: strictly operates over trusted, non-quarantined records only.
 */
async function supersedeRecentTrusted(
    trustedValid: MemoryRecord[],
    stores: Stores,
    llm: CognitionLlm,
    cache: Map<string, number[]>
): Promise<Set<string>> {
    const retired = new Set<string>();
    const freshHot = trustedValid
        .filter((r) => r.tier === 'hot' && !r.quarantined && (r.trust ?? 0) >= COGNITION_MIN_TRUST)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));

    for (const rec of freshHot) {
        if (retired.has(rec.id)) {
            continue;
        }
        const older = trustedValid.filter(
            (r) =>
                r.id !== rec.id &&
                !retired.has(r.id) &&
                !r.quarantined &&
                (r.trust ?? 0) >= COGNITION_MIN_TRUST &&
                Date.parse(r.createdAt) < Date.parse(rec.createdAt)
        );
        if (!older.length) {
            continue;
        }
        const closed = await supersede(rec, older, stores, llm, cache, 0.3);
        for (const item of closed) {
            retired.add(item.id);
        }
    }

    return retired;
}

export async function consolidate(
    agentId: string,
    stores: Stores,
    gate: PromotionGate,
    llm: CognitionLlm = defaultCognitionLlm,
    enforceQni = true
): Promise<ConsolidationReport> {
    const report: ConsolidationReport = { promoted: [], blocked: [], merged: 0 };
    const cache = new Map<string, number[]>();

    const rawRecords = await stores.doc.getRecords(agentId, {});
    // QNI boundary: drop any quarantined or low-trust records before validity/supersession/distillation.
    const trustedValid = currentlyValid(
        enforceQni
            ? rawRecords.filter((r) => !r.quarantined && (r.trust ?? 0) >= COGNITION_MIN_TRUST)
            : rawRecords
    );

    const retired = await supersedeRecentTrusted(trustedValid, stores, llm, cache);
    const existingBeliefs = trustedValid.filter((r) => r.type === 'factual' && !retired.has(r.id));
    await embedAll(existingBeliefs, cache, llm.embed);

    const episodic = trustedValid.filter(
        (r) => r.type === 'episodic' && r.tier === 'hot' && !retired.has(r.id)
    );
    if (!episodic.length) {
        return report;
    }

    const { canonical } = await dedupe(episodic, cache, llm.embed);
    const clusters = cluster(canonical, cache, MERGE_THRESHOLD);
    report.merged = episodic.length - clusters.length;

    for (const group of clusters) {
        try {
            const { content, triples } = await distillCluster(group, llm);
            if (!content) {
                continue;
            }
            const salience = await scoreSalience(group[0], existingBeliefs, llm, cache);
            const candidate = buildCandidateBelief(agentId, content, group, 'belief', salience, triples);
            await offerCandidate(candidate, group, gate, stores, existingBeliefs, report, llm, cache);
        } catch (err) {
            report.blocked.push({
                record: buildErrorPlaceholder(agentId, group),
                reason: `error: ${err instanceof Error ? err.message : String(err)}`,
            });
        }
    }

    const promotedSources = [...report.promoted];
    try {
        for (const insight of await reflectInsights(promotedSources, llm)) {
            const candidate = buildCandidateBelief(agentId, insight, promotedSources, 'insight');
            await offerCandidate(
                candidate,
                promotedSources,
                gate,
                stores,
                existingBeliefs,
                report,
                llm,
                cache
            );
        }
    } catch (err) {
        report.blocked.push({
            record: buildErrorPlaceholder(agentId, promotedSources),
            reason: `error: ${err instanceof Error ? err.message : String(err)}`,
        });
    }

    for (const ep of episodic) {
        if (ep.tier === 'hot') {
            await stores.doc.saveRecord({ ...ep, tier: 'warm' });
        }
    }

    return report;
}
