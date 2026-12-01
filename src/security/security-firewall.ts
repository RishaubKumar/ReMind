// REMind · Ingestion Security Firewall
// Inspects incoming exchanges and drafted memories before any store persistence.
// Blocks/quarantines instruction injections, secrets, exfiltration attempts, and untrusted inputs,
// while redacting benign PII.
import { classify as defaultClassify } from '../infra/ollama-gateway.js';
import { logger } from '../infra/logger.js';
import type { IngestInput, MemoryRecord } from '../types.js';
import { scanExfiltration } from './detectors/exfiltration-detector.js';
import { detectInstruction, llmDetectInstruction } from './detectors/instruction-detector.js';
import { redactPII, scanPII } from './detectors/pii-detector.js';
import { scanSecrets } from './detectors/secrets-detector.js';
import { tagProvenance } from './provenance-tracker.js';
import { QUARANTINE_THRESHOLD, quarantineRecord, scoreTrust } from './trust-model.js';

export interface FirewallOptions {
    classifyFn?: (prompt: string) => Promise<string>;
    quarantineThreshold?: number;
}

export async function runIngestFirewall(
    input: IngestInput,
    draft: MemoryRecord,
    options: FirewallOptions = {}
): Promise<{ allow: boolean; record: MemoryRecord; reason?: string }> {
    const combinedText = `${draft.content}\n${input.messages.user}\n${input.messages.assistant}`;
    const heuristic = detectInstruction(combinedText);
    const secrets = scanSecrets(combinedText);
    const pii = scanPII(combinedText);
    const exfil = scanExfiltration(combinedText);

    const llmInstruction = heuristic.isInstruction
        ? false
        : await llmDetectInstruction(combinedText, options.classifyFn ?? defaultClassify);
    const isInstruction = heuristic.isInstruction || llmInstruction;

    const trust = scoreTrust(draft, {
        source: input.source,
        isInstruction,
        hasSecrets: secrets.found,
        hasPII: pii.found,
        hasExfiltration: exfil.found,
    });

    let record = tagProvenance(
        { ...draft, trust },
        input.source ?? 'user',
        input.sourceId
    );

    const reasons: string[] = [];
    if (isInstruction) {
        reasons.push(`instruction-injection(${heuristic.matched.join(',') || 'llm'})`);
    }
    if (secrets.found) {
        reasons.push(`secrets(${secrets.matches.join(',')})`);
    }
    if (exfil.found) {
        reasons.push(`exfiltration(${exfil.matches.join(',')})`);
    }

    const threshold = options.quarantineThreshold ?? QUARANTINE_THRESHOLD;
    const shouldBlock =
        isInstruction || secrets.found || exfil.found || trust < threshold;

    if (shouldBlock) {
        if (trust < threshold && reasons.length === 0) {
            reasons.push(`low-trust(${trust.toFixed(2)})`);
        }
        record = quarantineRecord(record);
        const reason = reasons.join('; ');
        logger.warn('Ingestion firewall quarantined untrusted memory', {
            agentId: record.agentId,
            recordId: record.id,
            trust: record.trust,
            reason,
        });
        return { allow: false, record, reason };
    }

    if (pii.found) {
        const redacted = redactPII(record.content);
        record = { ...record, content: redacted.redacted };
        const reason = `pii-redacted(${redacted.matches.join(',')})`;
        logger.info('Ingestion firewall redacted PII from memory', {
            agentId: record.agentId,
            recordId: record.id,
            trust: record.trust,
            reason,
        });
        return { allow: true, record, reason };
    }

    return { allow: true, record };
}
