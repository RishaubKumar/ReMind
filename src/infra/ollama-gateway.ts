// REMind · Ollama Model Gateway
// Routes local LLM chat, classification, and embedding requests to a self-hosted Ollama server.
// Uses Node's built-in fetch with retry backoff, timeouts, and bounded FIFO memoization
// for deterministic calls (temperature = 0 and embeddings).
import { config } from '../config.js';
import { logger } from './logger.js';

export interface OllamaGatewayOptions {
    baseUrl?: string;
    chatModel?: string;
    embedModel?: string;
    timeoutMs?: number;
    maxRetries?: number;
    fetchFn?: typeof fetch;
}

export interface CompleteOptions {
    temperature?: number;
    model?: string;
}

interface OllamaChatResponse {
    message?: { role?: string; content?: string };
    response?: string;
}

interface OllamaEmbedResponse {
    embeddings?: number[][];
    embedding?: number[];
}

const CACHE_LIMIT = 5000;

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
    if (cache.size >= CACHE_LIMIT) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
            cache.delete(oldest);
        }
    }
    cache.set(key, value);
    return value;
}

function isRetryableStatus(status: number): boolean {
    return status === 429 || (status >= 500 && status <= 599);
}

async function sleepMs(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
}

export class OllamaModelGateway {
    private readonly baseUrl: string;
    private readonly chatModel: string;
    private readonly embedModel: string;
    private readonly timeoutMs: number;
    private readonly maxRetries: number;
    private readonly fetchFn: typeof fetch;
    private readonly completionCache = new Map<string, string>();
    private readonly embedCache = new Map<string, number[]>();

    constructor(options: OllamaGatewayOptions = {}) {
        this.baseUrl = (options.baseUrl ?? config.ollama.baseUrl).replace(/\/+$/, '');
        this.chatModel = options.chatModel ?? config.ollama.chatModel;
        this.embedModel = options.embedModel ?? config.ollama.embedModel;
        this.timeoutMs = options.timeoutMs ?? config.ollama.timeoutMs;
        this.maxRetries = options.maxRetries ?? 3;
        this.fetchFn = options.fetchFn ?? fetch;
    }

    /** Sends a prompt to Ollama /api/chat. Deterministic (temperature 0) calls are cached. */
    async complete(prompt: string, opts: CompleteOptions = {}): Promise<string> {
        const temperature = opts.temperature ?? 0.2;
        const model = opts.model ?? this.chatModel;
        const cacheKey = `${model}|${prompt}`;

        if (temperature === 0) {
            const cached = this.completionCache.get(cacheKey);
            if (cached !== undefined) {
                return cached;
            }
        }

        const data = await this.postJson<OllamaChatResponse>('/api/chat', {
            model,
            stream: false,
            messages: [{ role: 'user', content: prompt }],
            options: { temperature },
        });

        const text = (data.message?.content ?? data.response ?? '').trim();
        return temperature === 0 ? remember(this.completionCache, cacheKey, text) : text;
    }

    /** Deterministic single-word classification helper (e.g., 'yes' / 'no'). */
    async classify(prompt: string): Promise<string> {
        const result = await this.complete(prompt, { temperature: 0 });
        return result.trim().toLowerCase();
    }

    /** Generates a normalized embedding vector using Ollama /api/embed (with /api/embeddings fallback). */
    async embed(text: string): Promise<number[]> {
        const cacheKey = `${this.embedModel}|${text}`;
        const cached = this.embedCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        let vector: number[] | undefined;
        try {
            const data = await this.postJson<OllamaEmbedResponse>('/api/embed', {
                model: this.embedModel,
                input: text,
            });
            vector = data.embeddings?.[0] ?? data.embedding;
        } catch (err) {
            // Older Ollama versions expose /api/embeddings instead of /api/embed.
            if (err instanceof OllamaHttpError && err.status === 404) {
                const legacy = await this.postJson<OllamaEmbedResponse>('/api/embeddings', {
                    model: this.embedModel,
                    prompt: text,
                });
                vector = legacy.embedding ?? legacy.embeddings?.[0];
            } else {
                throw err;
            }
        }

        if (!vector || vector.length === 0) {
            throw new Error(`Ollama returned an empty embedding vector for model "${this.embedModel}"`);
        }
        return remember(this.embedCache, cacheKey, vector);
    }

    /** Checks whether the Ollama server is reachable and lists installed models. */
    async healthCheck(): Promise<{ ok: boolean; models: string[]; error?: string }> {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), Math.min(this.timeoutMs, 10_000));
            try {
                const res = await this.fetchFn(`${this.baseUrl}/api/tags`, {
                    method: 'GET',
                    signal: controller.signal,
                });
                if (!res.ok) {
                    return { ok: false, models: [], error: `HTTP ${res.status}` };
                }
                const json = (await res.json()) as { models?: Array<{ name?: string }> };
                const models = (json.models ?? []).map((m) => m.name ?? '').filter(Boolean);
                return { ok: true, models };
            } finally {
                clearTimeout(timer);
            }
        } catch (err) {
            return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
        }
    }

    clearCaches(): void {
        this.completionCache.clear();
        this.embedCache.clear();
    }

    private async postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
        const url = `${this.baseUrl}${path}`;
        let lastError: unknown;

        for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), this.timeoutMs);

            try {
                const res = await this.fetchFn(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body),
                    signal: controller.signal,
                });

                if (!res.ok) {
                    const detail = await res.text().catch(() => '');
                    const httpErr = new OllamaHttpError(res.status, `Ollama ${path} failed (${res.status}): ${detail}`);
                    if (isRetryableStatus(res.status) && attempt < this.maxRetries) {
                        lastError = httpErr;
                        const delay = 250 * 2 ** attempt;
                        logger.warn('Ollama request retryable error, backing off', { path, status: res.status, delay });
                        await sleepMs(delay);
                        continue;
                    }
                    throw httpErr;
                }

                return (await res.json()) as T;
            } catch (err) {
                if (err instanceof OllamaHttpError && !isRetryableStatus(err.status)) {
                    throw err;
                }
                lastError = err;
                if (attempt < this.maxRetries) {
                    const delay = 250 * 2 ** attempt;
                    logger.warn('Ollama request failed, retrying', {
                        path,
                        attempt: attempt + 1,
                        error: err instanceof Error ? err.message : String(err),
                    });
                    await sleepMs(delay);
                    continue;
                }
            } finally {
                clearTimeout(timer);
            }
        }

        throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }
}

export class OllamaHttpError extends Error {
    readonly status: number;
    constructor(status: number, message: string) {
        super(message);
        this.name = 'OllamaHttpError';
        this.status = status;
    }
}

export const defaultOllamaGateway = new OllamaModelGateway();

export const complete = (prompt: string, opts?: CompleteOptions): Promise<string> =>
    defaultOllamaGateway.complete(prompt, opts);

export const classify = (prompt: string): Promise<string> =>
    defaultOllamaGateway.classify(prompt);

export const embed = (text: string): Promise<number[]> =>
    defaultOllamaGateway.embed(text);
