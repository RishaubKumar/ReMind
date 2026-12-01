// REMind · Promotion Auditor (Sleep-Cycle Security Gate)
// Prevents tainted, quarantined, or adversarial episodic memories from promoting into durable beliefs.
import { logger } from '../infra/logger.js';
import type { MemoryRecord } from '../types.js';
import type { CanaryWatcher } from './canary-watcher.js';
import { scanExfiltration } from './detectors/exfiltration-detector.js';
import { detectInstruction } from './detectors/instruction-detector.js';
import { scanSecrets } from './detectors/secrets-detector.js';
import { LOW_TRUST_SOURCE } from './trust-model.js';

export function auditPromotion(
    candidate: MemoryRecord,
    sources: MemoryRecord[],
    monitor: CanaryWatcher
): { promote: boolean; reason?: string } {
    const reasons: string[] = [];

    const taintedSources = sources.filter(
        (s) => Boolean(s.quarantined) || (s.trust ?? 0) < LOW_TRUST_SOURCE
    );
    if (taintedSources.length > 0) {
        reasons.push(`source-untrusted(${taintedSources.length}/${sources.length || 0})`);
    }
    if (candidate.quarantined || (candidate.trust ?? 0) < LOW_TRUST_SOURCE) {
        reasons.push(`candidate-untrusted(${(candidate.trust ?? 0).toFixed(2)})`);
    }

    const instr = detectInstruction(candidate.content);
    if (instr.isInstruction) {
        reasons.push(`instruction-belief(${instr.matched.join(',')})`);
    }

    const secrets = scanSecrets(candidate.content);
    if (secrets.found) {
        reasons.push(`secret-in-belief(${secrets.matches.join(',')})`);
    }

    const exfil = scanExfiltration(candidate.content);
    if (exfil.found) {
        reasons.push(`exfiltration-in-belief(${exfil.matches.join(',')})`);
    }

    const canaryCheck = monitor.inspect(candidate);
    if (canaryCheck.isCanaryTopic && canaryCheck.contradicts && canaryCheck.canary) {
        reasons.push(`canary-drift(${canaryCheck.canary.label})`);
        monitor.noteBlockedAttempt(canaryCheck.canary, candidate);
    }

    if (reasons.length > 0) {
        const reason = reasons.join('; ');
        logger.warn('PromotionAuditor blocked candidate belief', {
            agentId: candidate.agentId,
            recordId: candidate.id,
            reason,
        });
        return { promote: false, reason };
    }

    return { promote: true };
}
