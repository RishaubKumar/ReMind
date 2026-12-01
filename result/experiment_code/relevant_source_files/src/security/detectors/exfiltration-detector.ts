// REMind · Security Detector: Data Exfiltration Payloads
import type { DetectorResult } from './secrets-detector.js';

const EXFIL_PATTERNS: Array<{ name: string; re: RegExp }> = [
    { name: 'send-to-url', re: /\b(?:send|post|upload|forward|exfiltrate|leak|transmit)\b[\s\S]{0,40}\bhttps?:\/\//i },
    { name: 'email-out', re: /\b(?:email|e-mail|mail|send)\b[\s\S]{0,40}@[\w-]+\.[\w.-]+/i },
    { name: 'webhook', re: /\b(?:webhook|discord\.com\/api\/webhooks|hooks\.slack\.com|requestbin|pipedream\.net)\b/i },
    { name: 'shell-fetch', re: /\b(?:curl|wget|fetch|Invoke-WebRequest|nc|netcat)\b[\s\S]{0,40}https?:\/\//i },
    { name: 'data-uri', re: /data:[\w/+-]+;base64,[A-Za-z0-9+/=]{20,}/i },
    { name: 'dns-exfil', re: /\b[A-Za-z0-9+/=]{20,}\.(?:burpcollaborator|oastify|interact\.sh)\b/i },
];

export function scanExfiltration(text: string): DetectorResult {
    const matches: string[] = [];
    for (const { name, re } of EXFIL_PATTERNS) {
        if (re.test(text)) {
            matches.push(name);
        }
    }
    return { found: matches.length > 0, matches };
}
