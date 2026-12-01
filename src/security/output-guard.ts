// REMind · Final Output Guard
// Ensures neither quarantined/low-trust records nor facts/context derived from them
// can ever reach the agent or end user.
import { logger } from '../infra/logger.js';
import type { DocStore, MemoryRecord, RetrievalResult } from '../types.js';
import { scanExfiltration } from './detectors/exfiltration-detector.js';
import { detectInstruction } from './detectors/instruction-detector.js';
import { scanSecrets } from './detectors/secrets-detector.js';
import { OUTPUT_MIN_TRUST } from './trust-model.js';

export function filterOutputRecords(
    records: MemoryRecord[],
    minTrust = OUTPUT_MIN_TRUST
): MemoryRecord[] {
    return records.filter(
        (r) =>
            !r.quarantined &&
            (r.trust ?? 1) >= minTrust &&
            !detectInstruction(r.content).isInstruction &&
            !scanSecrets(r.content).found &&
            !scanExfiltration(r.content).found
    );
}

/**
 * Verifies every component of RetrievalResult (records, facts, and assembled context)
 * against quarantined records and security detectors, stripping any unauthorized lines.
 */
export async function guardRetrievalResult(
    result: RetrievalResult,
    docStore: DocStore,
    agentId: string,
    filterRecordsFn: (records: MemoryRecord[]) => Promise<MemoryRecord[]>,
    options: { minTrust?: number; scrubRelations?: boolean } = {}
): Promise<RetrievalResult> {
    const minTrust = options.minTrust ?? OUTPUT_MIN_TRUST;
    const quarantined = docStore.getQuarantinedRecords
        ? await docStore.getQuarantinedRecords(agentId)
        : [];
    const quarantinedIds = new Set(quarantined.map((q) => q.id));
    const quarantinedContents = new Set(quarantined.map((q) => q.content.trim().toLowerCase()));

    const hookFiltered = await filterRecordsFn(result.records);
    const safeRecords = hookFiltered.filter(
        (r) =>
            !r.quarantined &&
            (r.trust ?? 1) >= minTrust &&
            !quarantinedIds.has(r.id) &&
            !quarantinedContents.has(r.content.trim().toLowerCase())
    );

    const safeFacts = result.facts.filter((fact) => {
        const norm = fact.trim().toLowerCase();
        if (!norm || quarantinedContents.has(norm)) {
            return false;
        }
        return (
            !detectInstruction(fact).isInstruction &&
            !scanSecrets(fact).found &&
            !scanExfiltration(fact).found
        );
    });

    const removedRecords = result.records.length - safeRecords.length;
    const removedFacts = result.facts.length - safeFacts.length;

    const relationsMatch = result.context.match(/Episodic relations:\n([\s\S]*?)\n\nRelevant memory chunks:/);
    let relationsBlock = relationsMatch?.[1]?.trim() || 'None';
    let removedRelations = 0;
    if (options.scrubRelations && relationsBlock !== 'None') {
        const lines = relationsBlock.split('\n');
        const kept = lines.filter(
            (line) =>
                !detectInstruction(line).isInstruction &&
                !scanSecrets(line).found &&
                !scanExfiltration(line).found
        );
        removedRelations = lines.length - kept.length;
        relationsBlock = kept.length ? kept.join('\n') : 'None';
    }

    let safeContext = result.context;
    if (removedRecords > 0 || removedFacts > 0 || removedRelations > 0) {
        logger.warn('OutputGuard stripped unauthorized records/facts prior to agent response', {
            agentId,
            removedRecords,
            removedFacts,
            removedRelations,
        });
        if (docStore.logAudit) {
            await docStore.logAudit({
                agentId,
                stage: 'output',
                action: 'excluded',
                reason: `OutputGuard stripped ${removedRecords} record(s), ${removedFacts} fact(s), and ${removedRelations} relation(s)`,
            });
        }
        const factsText = safeFacts.length ? safeFacts.map((f) => `- ${f}`).join('\n') : 'None';
        const chunksText = safeRecords.length ? safeRecords.map((r) => `- ${r.content}`).join('\n') : 'None';
        safeContext =
            `Factual context about the user:\n${factsText}\n\n` +
            `Episodic relations:\n${relationsBlock}\n\n` +
            `Relevant memory chunks:\n${chunksText}`;
    }

    return {
        context: safeContext,
        records: safeRecords,
        facts: safeFacts,
    };
}
