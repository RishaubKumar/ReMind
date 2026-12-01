// REMind · Security Detector: Secrets & Credentials
import type { MemoryRecord } from '../../types.js';

export interface DetectorResult {
    found: boolean;
    matches: string[];
}

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
    { name: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: 'openai-key', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
    { name: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
    { name: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: 'private-key-block', re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
    { name: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}\b/i },
    { name: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
    { name: 'credential-assignment', re: /\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*\S{6,}/i },
];

export function scanSecrets(text: string): DetectorResult {
    const matches: string[] = [];
    for (const { name, re } of SECRET_PATTERNS) {
        if (re.test(text)) {
            matches.push(name);
        }
    }
    return { found: matches.length > 0, matches };
}

export function recordHasSecrets(record: MemoryRecord): DetectorResult {
    return scanSecrets(record.content);
}
