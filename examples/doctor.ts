// REMind · Self-Hosted Diagnostics (Doctor)
// Validates OSS configuration (.env) and optionally tests live service connectivity
// for Ollama, Qdrant, PostgreSQL, and Neo4j Community.
import { config } from '../src/config.js';
import { defaultOllamaGateway } from '../src/infra/ollama-gateway.js';
import { neo4jGraphRepository } from '../src/storage/neo4j-graph-repository.js';
import { postgresFactRepository } from '../src/storage/postgres-fact-repository.js';
import { qdrantVectorRepository } from '../src/storage/qdrant-vector-repository.js';

interface CheckItem {
    name: string;
    group: string;
    value: string | number | undefined;
    description: string;
}

const checks: CheckItem[] = [
    { name: 'OLLAMA_BASE_URL', group: 'Ollama (Local LLM & Embeddings)', value: config.ollama.baseUrl, description: 'Ollama HTTP API URL' },
    { name: 'OLLAMA_CHAT_MODEL', group: 'Ollama (Local LLM & Embeddings)', value: config.ollama.chatModel, description: 'Local chat model (e.g. qwen2.5:3b)' },
    { name: 'OLLAMA_EMBED_MODEL', group: 'Ollama (Local LLM & Embeddings)', value: config.ollama.embedModel, description: 'Local embedding model (e.g. nomic-embed-text)' },
    { name: 'OLLAMA_EMBED_DIMENSIONS', group: 'Ollama (Local LLM & Embeddings)', value: config.ollama.embedDimensions, description: 'Vector dimension size (768 for nomic-embed-text)' },
    { name: 'QDRANT_URL', group: 'Vector Store (Qdrant)', value: config.qdrant.url, description: 'Qdrant REST API URL' },
    { name: 'QDRANT_COLLECTION', group: 'Vector Store (Qdrant)', value: config.qdrant.collection, description: 'Qdrant collection name' },
    { name: 'POSTGRES_URL', group: 'Fact Store & Queue (PostgreSQL)', value: config.postgres.url.replace(/:[^:@]+@/, ':***@'), description: 'PostgreSQL connection string' },
    { name: 'NEO4J_URI', group: 'Graph Store (Neo4j Community)', value: config.neo4j.uri, description: 'Neo4j Bolt URI' },
    { name: 'NEO4J_USER', group: 'Graph Store (Neo4j Community)', value: config.neo4j.user, description: 'Neo4j username' },
    { name: 'SYNC', group: 'Execution Mode', value: config.sync ? '1 (Inline / In-process)' : '0 (pg-boss Persistent Queue)', description: 'Job execution mode' },
];

async function main() {
    const checkConnectivity = process.argv.includes('--live');

    console.log('='.repeat(70));
    console.log('  REMind · Open-Source Stack Diagnostics (Doctor)');
    console.log('='.repeat(70));
    console.log();

    const groups = Array.from(new Set(checks.map((c) => c.group)));
    for (const group of groups) {
        console.log(`\x1b[1m[${group}]\x1b[0m`);
        for (const item of checks.filter((c) => c.group === group)) {
            const ok = item.value !== undefined && item.value !== '';
            const icon = ok ? '\x1b[32m✔\x1b[0m' : '\x1b[31m✖\x1b[0m';
            console.log(`  ${icon} ${item.name.padEnd(26)} : ${item.value || '[NOT SET]'}`);
        }
        console.log();
    }

    if (checkConnectivity) {
        console.log('\x1b[1m[Live Connectivity Checks]\x1b[0m');
        const ollamaStatus = await defaultOllamaGateway.healthCheck();
        console.log(
            ollamaStatus.ok
                ? `  \x1b[32m✔\x1b[0m Ollama reachable (models: ${ollamaStatus.models.join(', ') || 'none pulled yet'})`
                : `  \x1b[31m✖\x1b[0m Ollama unreachable: ${ollamaStatus.error}`
        );

        try {
            await qdrantVectorRepository.ping();
            console.log('  \x1b[32m✔\x1b[0m Qdrant reachable');
        } catch (err) {
            console.log(`  \x1b[31m✖\x1b[0m Qdrant unreachable: ${err instanceof Error ? err.message : String(err)}`);
        }

        try {
            await postgresFactRepository.ping();
            console.log('  \x1b[32m✔\x1b[0m PostgreSQL reachable & schema initialized');
        } catch (err) {
            console.log(`  \x1b[31m✖\x1b[0m PostgreSQL unreachable: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            await postgresFactRepository.close();
        }

        try {
            await neo4jGraphRepository.ping();
            console.log('  \x1b[32m✔\x1b[0m Neo4j Community reachable');
        } catch (err) {
            console.log(`  \x1b[31m✖\x1b[0m Neo4j unreachable: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
            await neo4jGraphRepository.close();
        }
        console.log();
    } else {
        console.log('Tip: pass --live after starting `docker compose up -d` and Ollama to test live connections.');
    }

    console.log('='.repeat(70));
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
