import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HashProvider, indexIdentity, OllamaProvider, ProviderError, validateVector,
  type EmbeddingSettings, type ProviderInfo,
} from '../packages/embeddings/src';

const DIM = 768;
const unit = (index: number, whole = 1): number[] => {
  const v = new Array<number>(DIM).fill(0);
  v[index] = whole;
  return v;
};

const settings = (url: string, timeoutMs = 2_000): EmbeddingSettings => ({
  provider: 'ollama', ollamaUrl: url, model: 'embeddinggemma-2:270m', dimension: DIM,
  documentPrefix: 'title: none | text: ', queryPrefix: 'task: search result | query: ',
  timeoutMs, queryTimeoutMs: timeoutMs, batchSize: 4, intervalMs: 1_000,
});

interface Stub {
  url: string;
  requests: { path: string; body: any }[];
  close: () => Promise<void>;
}

const servers: Stub[] = [];
async function stub(handler: (path: string, body: any) => { status?: number; json: unknown }): Promise<Stub> {
  const requests: Stub['requests'] = [];
  const srv = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      const body = text ? JSON.parse(text) : undefined;
      const record = { path: req.url ?? '', body };
      requests.push(record);
      const answer = handler(record.path, body);
      res.writeHead(answer.status ?? 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.json));
    });
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const address = srv.address();
  if (typeof address !== 'object' || !address) throw new Error('stub did not start');
  const record: Stub = {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
  servers.push(record);
  return record;
}

/** A socket that accepts a request and never answers. */
async function silentServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const srv: Server = createServer(() => { /* no answer */ });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const address = srv.address();
  if (typeof address !== 'object' || !address) throw new Error('silent server did not start');
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => { srv.closeAllConnections(); srv.close(() => resolve()); }),
  };
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const info = (over: Partial<ProviderInfo> = {}): ProviderInfo => ({
  provider: 'fake', runtimeVersion: '1', model: 'fake', modelDigest: 'digest', dimension: DIM,
  documentPrefix: '', queryPrefix: '', normalized: true, ...over,
});

describe('index identity', () => {
  it('changes when any field that changes a vector changes', () => {
    const base = indexIdentity(info());
    expect(indexIdentity(info())).toBe(base);
    for (const change of [
      { provider: 'other' }, { runtimeVersion: '2' }, { model: 'other' }, { modelDigest: 'x' },
      { dimension: 1024 }, { documentPrefix: 'title: x | text: ' }, { queryPrefix: 'q: ' }, { normalized: false },
    ]) {
      expect(indexIdentity(info(change))).not.toBe(base);
    }
  });
});

describe('vector validation', () => {
  it('rejects wrong dimensions and bad numbers', () => {
    expect(() => validateVector(new Float32Array(4), DIM)).toThrow(/Expected 768/);
    const bad = new Float32Array(DIM);
    bad[3] = Number.NaN;
    expect(() => validateVector(bad, DIM)).toThrow(/not a number/);
    expect(validateVector(new Float32Array(DIM), DIM)).toBeInstanceOf(Float32Array);
  });
});

describe('hash provider', () => {
  it('is deterministic, unit length, and sees shared words', async () => {
    const provider = new HashProvider();
    const [a, b, c] = await provider.embedDocuments(['sqlite database', 'sqlite database', 'ui button']);
    expect(Array.from(a!)).toEqual(Array.from(b!));
    let sum = 0;
    for (const n of a!) sum += n * n;
    expect(Math.sqrt(sum)).toBeCloseTo(1, 5);
    const dot = (x: Float32Array, y: Float32Array) => {
      let total = 0;
      for (let i = 0; i < x.length; i++) total += (x[i] ?? 0) * (y[i] ?? 0);
      return total;
    };
    expect(dot(a!, c!)).toBeCloseTo(0, 5);
    expect((await provider.info()).dimension).toBe(DIM);
  });
});

describe('ollama provider', () => {
  it('reads version and digest, applies both prefixes and normalizes', async () => {
    const server = await stub((path, body) => {
      if (path === '/api/version') return { json: { version: '0.11.0' } };
      if (path === '/api/tags') return { json: { models: [{ name: 'embeddinggemma-2:270m', digest: 'sha256:feed' }] } };
      const inputs = Array.isArray(body?.input) ? body.input as string[] : [];
      return { json: { embeddings: inputs.map((_, i) => (i === 0 ? unit(0, 2) : unit(1))) } };
    });
    const provider = new OllamaProvider(settings(server.url));
    const got = await provider.info();
    expect(got).toMatchObject({ provider: 'ollama', runtimeVersion: '0.11.0', modelDigest: 'sha256:feed', dimension: DIM });
    const docs = await provider.embedDocuments(['first', 'second']);
    expect(docs).toHaveLength(2);
    expect(docs[0]?.[0]).toBeCloseTo(1, 6);
    expect(docs[1]?.[1]).toBeCloseTo(1, 6);
    const embedCall = server.requests.find((r) => r.path === '/api/embed');
    expect(embedCall?.body).toMatchObject({
      model: 'embeddinggemma-2:270m',
      input: ['title: none | text: first', 'title: none | text: second'],
    });
    const query = await provider.embedQuery('where is it');
    expect(query[0]).toBeCloseTo(1, 6);
    expect(server.requests.filter((r) => r.path === '/api/embed').at(-1)?.body.input)
      .toEqual(['task: search result | query: where is it']);
  });

  it('reports a missing model with the pull command', async () => {
    const server = await stub((path) => path === '/api/version'
      ? { json: { version: '0.11.0' } }
      : { json: { models: [{ name: 'other:1b', digest: 'sha256:x' }] } });
    const error = await new OllamaProvider(settings(server.url)).info().catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe('unavailable');
    expect(error.message).toContain('ollama pull embeddinggemma-2:270m');
  });

  it('turns an error status into a request error', async () => {
    const server = await stub((path) => path === '/api/version'
      ? { json: { version: '0.11.0' } }
      : path === '/api/tags'
        ? { json: { models: [{ name: 'embeddinggemma-2:270m', digest: 'sha256:feed' }] } }
        : { status: 500, json: { error: 'model crashed' } });
    const error = await new OllamaProvider(settings(server.url)).embedDocuments(['x']).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe('request');
    expect(error.message).toContain('500');
  });

  it('refuses an embedding with the wrong dimension', async () => {
    const server = await stub(() => ({ json: { embeddings: [unit(0, 1).slice(0, 4)] } }));
    const error = await new OllamaProvider(settings(server.url)).embedDocuments(['x']).catch((e) => e);
    expect(error.kind).toBe('dimension');
  });

  it('gives up on a server that never answers', async () => {
    const server = await silentServer();
    try {
      const error = await new OllamaProvider(settings(server.url, 150)).embedDocuments(['x']).catch((e) => e);
      expect(error).toBeInstanceOf(ProviderError);
      expect(error.kind).toBe('timeout');
    } finally {
      await server.close();
    }
  });

  it('reports a closed port as unavailable', async () => {
    const server = await stub(() => ({ json: {} }));
    const url = server.url;
    await server.close();
    const error = await new OllamaProvider(settings(url)).embedDocuments(['x']).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe('unavailable');
  });
});
