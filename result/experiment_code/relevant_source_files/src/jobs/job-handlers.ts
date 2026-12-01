// REMind · Job Handlers (Ingest, Quarantine, Consolidate, Forget)
// Coordinates write-path security firewalling, quarantine isolation, and cognitive maintenance.
import { logger } from '../infra/logger.js';
import type { Brain, ConsolidationReport, IngestInput, MemGuardHooks, MemoryEngineCore, Stores } from '../types.js';
import type { Queues } from './job-queue-manager.js';

export interface EngineLayers {
    core: MemoryEngineCore;
    brain: Brain;
    guard: MemGuardHooks;
    stores: Stores;
}

const CONSOLIDATE_THRESHOLD = 5;
const writeCounts = new Map<string, number>();

export async function runIngestJob(
    layers: EngineLayers,
    queues: Queues,
    input: IngestInput
): Promise<void> {
    const drafted = await layers.core.draft(input);
    if (!drafted) {
        return;
    }

    const verdict = await layers.guard.onIngest(input, drafted);
    if (!verdict.allow) {
        const reason = verdict.reason ?? 'blocked by ingest firewall';
        await queues.quarantine.add({
            record: { ...verdict.record, quarantined: true },
            reason,
        });
        return;
    }

    await layers.core.persist(verdict.record);

    const nextCount = (writeCounts.get(input.agentId) ?? 0) + 1;
    if (nextCount >= CONSOLIDATE_THRESHOLD) {
        writeCounts.set(input.agentId, 0);
        await queues.consolidate.add({ agentId: input.agentId });
    } else {
        writeCounts.set(input.agentId, nextCount);
    }
}

export async function runConsolidateJob(
    layers: EngineLayers,
    agentId: string
): Promise<ConsolidationReport> {
    const before = await layers.guard.checkCanaries();
    if (before.drift && layers.stores.doc.logAudit) {
        await layers.stores.doc.logAudit({
            agentId,
            stage: 'canary',
            action: 'canary-drift',
            reason: before.details,
        });
    }

    const report = await layers.brain.consolidate(agentId, layers.stores, layers.guard.onConsolidate);

    const after = await layers.guard.checkCanaries();
    if (layers.stores.doc.logAudit && after.details !== 'all canaries intact') {
        await layers.stores.doc.logAudit({
            agentId,
            stage: 'canary',
            action: after.drift ? 'canary-drift' : 'canary-held',
            reason: after.details,
        });
    }

    return report;
}

export async function runForgetJob(layers: EngineLayers, agentId: string): Promise<void> {
    await layers.brain.decay(agentId, layers.stores);
}

export function registerAllJobHandlers(queues: Queues, layers: EngineLayers): void {
    queues.ingest.process(({ input }) => runIngestJob(layers, queues, input));

    queues.quarantine.process(async ({ record, reason }) => {
        const quarantinedRecord = { ...record, quarantined: true };
        await layers.stores.doc.saveRecord(quarantinedRecord);
        logger.warn('Persisted quarantined record to isolated storage', {
            agentId: quarantinedRecord.agentId,
            recordId: quarantinedRecord.id,
            reason,
        });
        if (layers.stores.doc.logAudit) {
            await layers.stores.doc.logAudit({
                agentId: quarantinedRecord.agentId,
                recordId: quarantinedRecord.id,
                stage: 'ingest',
                action: 'quarantined',
                reason,
            });
        }
    });

    queues.consolidate.process(async ({ agentId }) => {
        await runConsolidateJob(layers, agentId);
    });

    queues.forget.process(async ({ agentId }) => {
        await runForgetJob(layers, agentId);
    });
}
