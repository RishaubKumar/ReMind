import { describe, expect, it, vi } from 'vitest';
import { OllamaModelGateway } from '../src/infra/ollama-gateway.js';

describe('OllamaModelGateway', () => {
    it('caches temperature=0 completions and normalizes classify output', async () => {
        const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
            new Response(JSON.stringify({ message: { content: '  YES  ' } }), { status: 200 })
        );
        const gateway = new OllamaModelGateway({
            baseUrl: 'http://localhost:11434',
            chatModel: 'qwen2.5:3b',
            fetchFn: fetchMock,
        });

        const first = await gateway.classify('Is this salient?');
        const second = await gateway.classify('Is this salient?');

        expect(first).toBe('yes');
        expect(second).toBe('yes');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('falls back from /api/embed 404 to legacy /api/embeddings', async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(new Response('not found', { status: 404 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({ embedding: [0.1, 0.2, 0.3] }), { status: 200 }));

        const gateway = new OllamaModelGateway({
            baseUrl: 'http://localhost:11434',
            embedModel: 'nomic-embed-text',
            fetchFn: fetchMock,
        });

        const vec = await gateway.embed('hello world');
        expect(vec).toEqual([0.1, 0.2, 0.3]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('retries transient 503 responses and succeeds', async () => {
        const fetchMock = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(new Response('busy', { status: 503 }))
            .mockResolvedValueOnce(
                new Response(JSON.stringify({ message: { content: 'User likes tea' } }), { status: 200 })
            );

        const gateway = new OllamaModelGateway({
            baseUrl: 'http://localhost:11434',
            maxRetries: 2,
            fetchFn: fetchMock,
        });

        const out = await gateway.complete('Extract fact', { temperature: 0.2 });
        expect(out).toBe('User likes tea');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
});
