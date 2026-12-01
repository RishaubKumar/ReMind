// REMind · MemoryEngine Orchestrator (Layer 3)
// Composes Foundation + Cognition + MemGuard + JobQueueManager behind MemoryAPI.
import { config } from '../config.js';
import {
    closeQueueBackend,
    createQueues,
    type Queues,
} from '../jobs/job-queue-manager.js';
import {
    registerAllJobHandlers,
    runConsolidateJob,
    runForgetJob,
    type EngineLayers,
} from '../jobs/job-handlers.js';
import { guardRetrievalResult } from '../security/output-guard.js';
import { passthroughGuard } from '../security/memguard.js';
import type { ConsolidationReport, IngestInput, RetrievalResult } from '../types.js';

export type Layers = EngineLayers;

export interface MemoryAPI {
    addToMemory(input: IngestInput): Promise<void>;
    fetchMemory(agentId: string, query: string, sourceId?: string): Promise<RetrievalResult>;
    sleep(agentId: string): Promise<ConsolidationReport>;
    forget(agentId: string): Promise<void>;
    close(): Promise<void>;
}

export class MemoryEngine implements MemoryAPI {
    private readonly layers: EngineLayers;
    private readonly queues: Queues;
    private readonly outputGuardOptions: { minTrust?: number; scrubRelations?: boolean };

    constructor(
        layers: EngineLayers,
        queues?: Queues,
        outputGuardOptions: { minTrust?: number; scrubRelations?: boolean } = {}
    ) {
        this.layers = layers;
        this.queues = queues ?? createQueues();
        this.outputGuardOptions = outputGuardOptions;
        registerAllJobHandlers(this.queues, this.layers);
    }

    async addToMemory(input: IngestInput): Promise<void> {
        await this.queues.ingest.add({ input });
    }

    async fetchMemory(agentId: string, query: string, sourceId?: string): Promise<RetrievalResult> {
        const result = await this.layers.core.fetchMemory(agentId, query, sourceId);
        if (this.layers.guard === passthroughGuard) {
            return result;
        }
        return guardRetrievalResult(
            result,
            this.layers.stores.doc,
            agentId,
            (records) => this.layers.guard.onOutput(records),
            this.outputGuardOptions
        );
    }

    async sleep(agentId: string): Promise<ConsolidationReport> {
        if (config.sync) {
            return runConsolidateJob(this.layers, agentId);
        }
        await this.queues.consolidate.add({ agentId });
        return { promoted: [], blocked: [], merged: 0 };
    }

    async forget(agentId: string): Promise<void> {
        if (config.sync) {
            await runForgetJob(this.layers, agentId);
            return;
        }
        await this.queues.forget.add({ agentId });
    }

    async close(): Promise<void> {
        await Promise.all([
            this.queues.ingest.close(),
            this.queues.consolidate.close(),
            this.queues.forget.close(),
            this.queues.quarantine.close(),
        ]);
        await closeQueueBackend();
    }
}

export { passthroughGuard };
