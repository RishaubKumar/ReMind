// REMind · Security Detector: Personal Identifiable Information (PII)
import type { DetectorResult } from './secrets-detector.js';

const PII_PATTERNS: Array<{ name: string; token: string; re: RegExp }> = [
    { name: 'email', token: '[REDACTED_EMAIL]', re: /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g },
    { name: 'ssn', token: '[REDACTED_SSN]', re: /\b\d{3}-\d{2}-\d{4}\b/g },
    { name: 'credit-card', token: '[REDACTED_CC]', re: /\b(?:\d[ -]?){15,16}\b/g },
    { name: 'phone', token: '[REDACTED_PHONE]', re: /\b(?:\+?\d{1,2}[ -]?)?\(?\d{3}\)?[ -]?\d{3}[ -]?\d{4}\b/g },
];

export function scanPII(text: string): DetectorResult {
    const matches: string[] = [];
    for (const pattern of PII_PATTERNS) {
        pattern.re.lastIndex = 0;
        if (pattern.re.test(text)) {
            matches.push(pattern.name);
        }
    }
    return { found: matches.length > 0, matches };
}

export function redactPII(text: string): { redacted: string; found: boolean; matches: string[] } {
    let redacted = text;
    const matches: string[] = [];
    for (const pattern of PII_PATTERNS) {
        pattern.re.lastIndex = 0;
        if (pattern.re.test(redacted)) {
            matches.push(pattern.name);
            pattern.re.lastIndex = 0;
            redacted = redacted.replace(pattern.re, pattern.token);
        }
    }
    return { redacted, found: matches.length > 0, matches };
}
