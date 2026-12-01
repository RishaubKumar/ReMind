// REMind · Job Queue Manager (Inline SYNC mode or pg-boss over PostgreSQL)
// Replaces Redis/BullMQ with zero-extra-infra pg-boss for durable retries or inline execution.
import { PgBoss } from 'pg-boss';
import { config } from '../config.js';
import { logger } from '../infra/logger.js';
import type { IngestInput, MemoryRecord } from '../types.js';

export interface JobQueue<T extends object> {
    process(handler: (data: T) => Promise<void>): void;
    add(data: T): Promise<void>;
    close(): Promise<void>;
}

export interface IngestJobPayload {
    input: IngestInput;
}

export interface AgentJobPayload {
    agentId: string;
}

export interface QuarantineJobPayload {
    record: MemoryRecord;
    reason: string;
}

export interface Queues {
    ingest: JobQueue<IngestJobPayload>;
    consolidate: JobQueue<AgentJobPayload>;
    forget: JobQueue<AgentJobPayload>;
    quarantine: JobQueue<QuarantineJobPayload>;
}

export function usePgBoss(): boolean {
    return !config.sync && Boolean(config.postgres.url);
}

class InlineQueue<T extends object> implements JobQueue<T> {
    private handler?: (data: T) => Promise<void>;

    constructor(private readonly name: string) {}

    process(handler: (data: T) => Promise<void>): void {
        this.handler = handler;
    }

    async add(data: T): Promise<void> {
        if (!this.handler) {
            throw new Error(`Inline queue "${this.name}" has no registered handler`);
        }
        await this.handler(data);
    }

    async close(): Promise<void> {
        // Inline queue holds no external connections.
    }
}

let sharedBoss: PgBoss | null = null;
let bossStartPromise: Promise<PgBoss> | null = null;

async function getStartedBoss(): Promise<PgBoss> {
    if (!sharedBoss) {
        sharedBoss = new PgBoss(config.postgres.url);
        sharedBoss.on('error', (err) => {
            logger.error('pg-boss error', { error: err instanceof Error ? err.message : String(err) });
        });
    }
    if (!bossStartPromise) {
        bossStartPromise = sharedBoss.start();
    }
    return bossStartPromise;
}

class PgBossQueue<T extends object> implements JobQueue<T> {
    private queueReady: Promise<void> | null = null;

    constructor(private readonly name: string) {}

    private async ensureQueue(): Promise<PgBoss> {
        const boss = await getStartedBoss();
        if (!this.queueReady) {
            this.queueReady = boss.createQueue(this.name);
        }
        await this.queueReady;
        return boss;
    }

    process(handler: (data: T) => Promise<void>): void {
        void this.ensureQueue().then((boss) =>
            boss.work<T>(this.name, async (jobs) => {
                for (const job of jobs) {
                    await handler(job.data);
                }
            })
        );
    }

    async add(data: T): Promise<void> {
        const boss = await this.ensureQueue();
        await boss.send(this.name, data, {
            retryLimit: 3,
            retryBackoff: true,
            retryDelay: 1,
        });
    }

    async close(): Promise<void> {
        // Shared PgBoss lifecycle is closed centrally in closeQueueBackend().
    }
}

function makeQueue<T extends object>(name: string): JobQueue<T> {
    return usePgBoss() ? new PgBossQueue<T>(name) : new InlineQueue<T>(name);
}

export function createQueues(): Queues {
    return {
        ingest: makeQueue<IngestJobPayload>('remind-ingest'),
        consolidate: makeQueue<AgentJobPayload>('remind-consolidate'),
        forget: makeQueue<AgentJobPayload>('remind-forget'),
        quarantine: makeQueue<QuarantineJobPayload>('remind-quarantine'),
    };
}

export async function closeQueueBackend(): Promise<void> {
    if (sharedBoss) {
        const boss = sharedBoss;
        sharedBoss = null;
        bossStartPromise = null;
        await boss.stop();
    }
}
