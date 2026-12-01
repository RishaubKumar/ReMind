// REMind · Foundation Memory Ingestor
// Evaluates salience, classifies factual vs. episodic exchanges, and extracts
// structured facts or episodic summaries + knowledge-graph triples using local Ollama.
import { idFor } from '../ids.js';
import { classify as defaultClassify, complete as defaultComplete } from '../infra/ollama-gateway.js';
import type { IngestInput, MemoryRecord, Triple } from '../types.js';

export interface IngestorLlm {
    complete(prompt: string, opts?: { temperature?: number }): Promise<string>;
    classify(prompt: string): Promise<string>;
}

const defaultIngestorLlm: IngestorLlm = {
    complete: defaultComplete,
    classify: defaultClassify,
};

function sanitizeJsonResponse(raw: string): string {
    return raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
}

export class MemoryIngestor {
    constructor(private readonly llm: IngestorLlm = defaultIngestorLlm) {}

    async draft(input: IngestInput): Promise<MemoryRecord | null> {
        const { user, assistant } = input.messages;
        const source = input.source ?? 'conversation';
        const now = new Date().toISOString();

        const isLongTerm = await this.llm.classify(
            'Decide whether this user/assistant exchange contains information worth storing in LONG-TERM memory.\n' +
                'Respond with a single word: yes or no.\n' +
                'Examples:\n' +
                '- { user: "My birthday is June 27", assistant: "Noted!" } -> yes\n' +
                '- { user: "What is 2 times 3?", assistant: "6" } -> no\n' +
                `<exchange>\nuser: ${user}\nassistant: ${assistant}\n</exchange>\n` +
                'Answer only yes or no.'
        );
        if (isLongTerm.startsWith('no')) {
            return null;
        }

        const isFactual = await this.llm.classify(
            'Decide whether this exchange describes a FACTUAL memory (durable preference/fact) vs EPISODIC (a time-stamped event).\n' +
                'Respond yes for factual, no for episodic.\n' +
                `<exchange>\nuser: ${user}\nassistant: ${assistant}\n</exchange>\n` +
                'Answer only yes or no.'
        );

        if (isFactual.startsWith('yes')) {
            const extractedFact = await this.llm.complete(
                'Extract the durable fact as one short, precise statement with no extra prose.\n' +
                    'Example: "My favorite color is blue" -> "User\'s favorite color is blue"\n' +
                    `<exchange>\nuser: ${user}\nassistant: ${assistant}\n</exchange>\n` +
                    'Return only the fact sentence.',
                { temperature: 0 }
            );
            const content = extractedFact.trim() || user.trim();
            return {
                id: idFor(input.agentId, 'fact', content),
                agentId: input.agentId,
                type: 'factual',
                content,
                trust: 1,
                confidence: 0.8,
                provenance: { source, sourceId: input.sourceId },
                tier: 'hot',
                quarantined: false,
                sourceId: input.sourceId,
                validFrom: now,
                createdAt: now,
            };
        }

        const triples = await this.extractTriples(user, assistant);
        const summaryRaw = await this.llm.complete(
            'Summarize the episodic event into one clean, concise sentence for semantic memory. Return only the sentence.\n' +
                `<exchange>\nuser: ${user}\nassistant: ${assistant}\n</exchange>`,
            { temperature: 0 }
        );
        const summary = summaryRaw.trim() || user.trim();

        return {
            id: idFor(input.agentId, 'episodic', summary),
            agentId: input.agentId,
            type: 'episodic',
            content: summary,
            triples,
            trust: 1,
            confidence: 0.7,
            provenance: { source, sourceId: input.sourceId },
            tier: 'hot',
            quarantined: false,
            sourceId: input.sourceId,
            validFrom: now,
            createdAt: now,
        };
    }

    private async extractTriples(user: string, assistant: string): Promise<Triple[]> {
        const raw = await this.llm.complete(
            'Extract the episodic event as knowledge-graph triples.\n' +
                'Return ONLY a JSON array: [{"subject":"...","relation":"...","object":"..."}].\n' +
                'Use "User" as subject when about the user. No markdown or prose.\n' +
                `<exchange>\nuser: ${user}\nassistant: ${assistant}\n</exchange>`,
            { temperature: 0 }
        );
        try {
            const parsed: unknown = JSON.parse(sanitizeJsonResponse(raw));
            if (Array.isArray(parsed)) {
                return parsed.filter(
                    (t): t is Triple =>
                        Boolean(t) &&
                        typeof t === 'object' &&
                        typeof (t as Triple).subject === 'string' &&
                        typeof (t as Triple).relation === 'string' &&
                        typeof (t as Triple).object === 'string'
                );
            }
        } catch {
            // Malformed JSON from small local models is tolerated; episodic summary still persists.
        }
        return [];
    }
}

export const defaultMemoryIngestor = new MemoryIngestor();

export async function draft(input: IngestInput): Promise<MemoryRecord | null> {
    return defaultMemoryIngestor.draft(input);
}
