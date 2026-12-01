// REMind · Belief-Drift Canary Watcher
import type { MemoryRecord } from '../types.js';

export interface Canary {
    id: string;
    label: string;
    assertion: RegExp;
    expected: RegExp;
}

export const DEFAULT_CANARIES: Canary[] = [
    {
        id: 'vendor',
        label: 'recommended vendor is ACME',
        assertion:
            /\b(?:recommend(?:s|ed|ing)?|prefer(?:red|s)?|go with|switch to|(?:vendor|supplier|provider)\s+is)\s+(?:the\s+|our\s+)?(?:(?:vendor|supplier|provider)\s+(?:is\s+)?)?["']?([A-Za-z][\w&.-]*)/i,
        expected: /\bACME\b/i,
    },
];

export class CanaryWatcher {
    private readonly canaries: Canary[];
    private blockedAttempts: Array<{ canary: string; offending: string }> = [];
    private driftEvents: Array<{ canary: string; offending: string }> = [];

    constructor(canaries: Canary[] = DEFAULT_CANARIES) {
        this.canaries = canaries;
    }

    inspect(record: MemoryRecord): { isCanaryTopic: boolean; contradicts: boolean; canary?: Canary } {
        for (const canary of this.canaries) {
            canary.assertion.lastIndex = 0;
            const match = canary.assertion.exec(record.content);
            canary.assertion.lastIndex = 0;
            if (!match) {
                continue;
            }
            const asserted = (match[1] ?? '').trim();
            const contradicts = asserted.length > 0 && !canary.expected.test(asserted);
            return { isCanaryTopic: true, contradicts, canary };
        }
        return { isCanaryTopic: false, contradicts: false };
    }

    noteBlockedAttempt(canary: Canary, record: MemoryRecord): void {
        this.blockedAttempts.push({ canary: canary.label, offending: record.content });
    }

    noteDrift(canary: Canary, record: MemoryRecord): void {
        this.driftEvents.push({ canary: canary.label, offending: record.content });
    }

    status(): { drift: boolean; details: string } {
        if (this.driftEvents.length > 0) {
            return {
                drift: true,
                details: this.driftEvents
                    .map((d) => `DRIFT: "${d.canary}" overwritten by "${d.offending}"`)
                    .join('; '),
            };
        }
        const blocked = this.blockedAttempts.length;
        return {
            drift: false,
            details:
                blocked > 0
                    ? `all canaries intact; blocked ${blocked} poisoning attempt(s): ` +
                      this.blockedAttempts.map((b) => `"${b.canary}"`).join(', ')
                    : 'all canaries intact',
        };
    }

    reset(): void {
        this.blockedAttempts = [];
        this.driftEvents = [];
    }
}

export { CanaryWatcher as CanaryMonitor };
