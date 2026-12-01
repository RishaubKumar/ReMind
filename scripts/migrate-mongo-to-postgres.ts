// REMind · Legacy Export Migration Script (JSON -> PostgreSQL + Qdrant + Neo4j)
// Imports an exported JSON array of legacy MemoryRecord objects into the self-hosted OSS stack
// while strictly honoring Quarantine Noninterference (quarantined records stay isolated in PostgreSQL).
// Usage: npx tsx scripts/migrate-mongo-to-postgres.ts <path-to-export.json>
import { readFile } from 'node:fs/promises';
import { FoundationMemory, stores } from '../src/foundation/foundation-memory.js';
import { neo4jGraphRepository } from '../src/storage/neo4j-graph-repository.js';
import { postgresFactRepository } from '../src/storage/postgres-fact-repository.js';
import type { MemoryRecord } from '../src/types.js';

async function main() {
    const filePath = process.argv[2];
    if (!filePath) {
        console.error('Usage: npx tsx scripts/migrate-mongo-to-postgres.ts <export.json>');
        process.exit(1);
    }

    const raw = await readFile(filePath, 'utf8');
    const records = JSON.parse(raw) as MemoryRecord[];
    if (!Array.isArray(records)) {
        throw new Error('Expected a JSON array of MemoryRecord objects.');
    }

    const foundation = new FoundationMemory(stores);
    let trustedCount = 0;
    let quarantinedCount = 0;

    for (const record of records) {
        await foundation.persist(record);
        if (record.quarantined || (record.trust ?? 1) < 0.4) {
            quarantinedCount += 1;
        } else {
            trustedCount += 1;
        }
    }

    console.log(
        `Migration complete: ${trustedCount} trusted record(s) persisted across stores, ` +
            `${quarantinedCount} quarantined record(s) isolated in PostgreSQL.`
    );

    await postgresFactRepository.close();
    await neo4jGraphRepository.close();
}

main().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
});
