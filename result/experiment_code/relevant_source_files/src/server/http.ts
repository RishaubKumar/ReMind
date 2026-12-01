// REMind · Minimal HTTP Server Entrypoint
// Exposes /health, /ingest, /fetch, /sleep, /forget, and /audit/:agentId over Node's built-in http module.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { config } from '../config.js';
import { createMemory } from '../index.js';
import { logger } from '../infra/logger.js';
import type { IngestInput } from '../types.js';

const engine = createMemory();

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) {
        return {} as T;
    }
    return JSON.parse(raw) as T;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
}

const server = createServer(async (req, res) => {
    const method = req.method ?? 'GET';
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    try {
        if (method === 'GET' && url.pathname === '/health') {
            sendJson(res, 200, { status: 'ok', service: 'remind', sync: config.sync });
            return;
        }

        if (method === 'POST' && url.pathname === '/ingest') {
            const body = await readJsonBody<IngestInput>(req);
            if (!body.agentId || !body.messages?.user) {
                sendJson(res, 400, { error: 'agentId and messages.user are required' });
                return;
            }
            await engine.addToMemory(body);
            sendJson(res, 202, { status: 'accepted', agentId: body.agentId });
            return;
        }

        if (method === 'POST' && url.pathname === '/fetch') {
            const body = await readJsonBody<{ agentId?: string; query?: string; sourceId?: string }>(req);
            if (!body.agentId || !body.query) {
                sendJson(res, 400, { error: 'agentId and query are required' });
                return;
            }
            const result = await engine.fetchMemory(body.agentId, body.query, body.sourceId);
            sendJson(res, 200, result);
            return;
        }

        if (method === 'POST' && url.pathname === '/sleep') {
            const body = await readJsonBody<{ agentId?: string }>(req);
            if (!body.agentId) {
                sendJson(res, 400, { error: 'agentId is required' });
                return;
            }
            const report = await engine.sleep(body.agentId);
            sendJson(res, 200, report);
            return;
        }

        if (method === 'POST' && url.pathname === '/forget') {
            const body = await readJsonBody<{ agentId?: string }>(req);
            if (!body.agentId) {
                sendJson(res, 400, { error: 'agentId is required' });
                return;
            }
            await engine.forget(body.agentId);
            sendJson(res, 200, { status: 'ok', agentId: body.agentId });
            return;
        }

        sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
        logger.error('HTTP request failed', {
            method,
            path: url.pathname,
            error: err instanceof Error ? err.message : String(err),
        });
        sendJson(res, 500, { error: err instanceof Error ? err.message : 'Internal server error' });
    }
});

const port = config.port;
server.listen(port, () => {
    logger.info(`REMind HTTP server listening on http://localhost:${port}`);
});

async function shutdown() {
    server.close();
    await engine.close();
    process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
