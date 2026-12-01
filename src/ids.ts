// REMind · Deterministic Record IDs
// Produces a stable SHA-256 hex digest for idempotent writes across stores and retries.
import { createHash } from 'node:crypto';

export function idFor(agentId: string, kind: string, content: string): string {
    return createHash('sha256').update(`${agentId}:${kind}:${content}`).digest('hex').slice(0, 40);
}
