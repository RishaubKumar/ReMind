// REMind · Configuration Loader
// Loads environment variables from .env and exposes self-hosted OSS service settings.
import 'dotenv/config';

function opt(name: string, fallback = ''): string {
    return process.env[name] ?? fallback;
}

function numOpt(name: string, fallback: number): number {
    const raw = process.env[name];
    if (raw === undefined || raw.trim() === '') {
        return fallback;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
    ollama: {
        baseUrl: opt('OLLAMA_BASE_URL', 'http://localhost:11434').replace(/\/+$/, ''),
        chatModel: opt('OLLAMA_CHAT_MODEL', 'qwen2.5:3b'),
        embedModel: opt('OLLAMA_EMBED_MODEL', 'nomic-embed-text'),
        embedDimensions: numOpt('OLLAMA_EMBED_DIMENSIONS', 768),
        timeoutMs: numOpt('OLLAMA_TIMEOUT_MS', 60_000),
    },
    qdrant: {
        url: opt('QDRANT_URL', 'http://localhost:6333').replace(/\/+$/, ''),
        collection: opt('QDRANT_COLLECTION', 'remind_memories'),
        apiKey: opt('QDRANT_API_KEY') || undefined,
    },
    postgres: {
        url: opt('POSTGRES_URL', 'postgresql://remind:remind@localhost:5432/remind'),
    },
    neo4j: {
        uri: opt('NEO4J_URI', 'bolt://localhost:7687'),
        user: opt('NEO4J_USER', 'neo4j'),
        password: opt('NEO4J_PASSWORD', 'remind_neo4j_password'),
        database: opt('NEO4J_DATABASE', 'neo4j'),
    },
    sync: opt('SYNC', '1') === '1',
    fastDecay: opt('BRAIN_FAST_DECAY', '0') === '1',
    logLevel: opt('REMIND_LOG_LEVEL', 'info'),
    port: numOpt('PORT', 3000),
};

/**
 * Validates that core service URLs/credentials are present before connecting.
 * Throws an actionable error if any required setting is empty.
 */
export function requireConfig(): void {
    const missing: string[] = [];
    const need = (value: unknown, name: string) => {
        if (!value) {
            missing.push(name);
        }
    };

    need(config.ollama.baseUrl, 'OLLAMA_BASE_URL');
    need(config.ollama.chatModel, 'OLLAMA_CHAT_MODEL');
    need(config.ollama.embedModel, 'OLLAMA_EMBED_MODEL');
    need(config.qdrant.url, 'QDRANT_URL');
    need(config.postgres.url, 'POSTGRES_URL');
    need(config.neo4j.uri, 'NEO4J_URI');
    need(config.neo4j.user, 'NEO4J_USER');
    need(config.neo4j.password, 'NEO4J_PASSWORD');

    if (missing.length > 0) {
        throw new Error(
            `REMind is missing required environment variables:\n  - ${missing.join('\n  - ')}\n` +
                'Copy .env.example to .env and fill these in.'
        );
    }
}
