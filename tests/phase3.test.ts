import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryService, ProjectService } from '../packages/core/src';
import {
  closeDatabase, EmbeddingRepository, openDatabase, type Db,
} from '../packages/database/src';
import { EmbeddingRuntime } from '../packages/embeddings/src';
import type { EmbeddingIndex, SearchRequest } from '../packages/shared/src';
import { DIM, FakeProvider, mix, settings, unit, waitFor } from './helpers/phase3';

let dir: string;
let db: Db;
let projects: ProjectService;
let memories: MemoryService;
const runtimes: EmbeddingRuntime[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'am p3 '));
  db = openDatabase(join(dir, 'a.db'));
  projects = new ProjectService(db);
  memories = new MemoryService(db, projects);
});
afterEach(async () => {
  for (const runtime of runtimes.splice(0)) await runtime.stop();
  closeDatabase(db);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function startRuntime(provider = new FakeProvider(), over = {}): EmbeddingRuntime {
  const runtime = new EmbeddingRuntime({ db, provider, settings: settings(over), log: () => {} });
  runtime.start();
  runtimes.push(runtime);
  return runtime;
}

const request = (q: string, over: Partial<SearchRequest> = {}): SearchRequest => ({
  q, includeInactive: false, limit: 20, offset: 0, mode: 'hybrid', ...over,
});

const filter = (over: Partial<{ projectId: string | null; category: string | null; includeInactive: boolean; limit: number; offset: number }> = {}) => ({
  projectId: null, category: null, includeInactive: false, limit: 20, offset: 0, ...over,
});

function makeIndex(store: EmbeddingRepository, id: string): EmbeddingIndex {
  const now = new Date().toISOString();
  const index: EmbeddingIndex = {
    id, identity: `identity-${id}`, provider: 'fake', runtimeVersion: '1.0', model: 'fake-embed',
    modelDigest: 'digest-1', dimension: DIM, documentPrefix: 'doc: ', queryPrefix: 'ask: ',
    normalized: true, distanceMetric: 'cosine', status: 'active', createdAt: now, activatedAt: now,
  };
  store.insertIndex(index);
  return index;
}

function embedDirect(store: EmbeddingRepository, indexId: string, memoryId: string, vector: Float32Array) {
  store.enqueue(indexId, memoryId);
  const [job] = store.claimJobs(indexId, 10);
  if (!job) throw new Error('no job');
  return store.completeWithVector(job.id, indexId, memoryId, 1, vector);
}

describe('vector storage', () => {
  it('keeps vectors and results separate per index', () => {
    const store = new EmbeddingRepository(db);
    const a = makeIndex(store, 'index-a');
    const b = makeIndex(store, 'index-b');
    const p = projects.create({ name: 'Alpha' });
    const m1 = memories.saveManual(p.id, { category: 'discovery', content: 'memory one' });
    const m2 = memories.saveManual(p.id, { category: 'discovery', content: 'memory two' });

    embedDirect(store, a.id, m1.id, unit(0));
    embedDirect(store, b.id, m2.id, unit(1));

    expect(store.vectorCount(a.id)).toBe(1);
    expect(store.itemsCount(a.id)).toBe(1);
    expect(store.semanticSearch(a.id, unit(0), filter()).map((h) => h.id)).toEqual([m1.id]);
    expect(store.semanticSearch(b.id, unit(1), filter()).map((h) => h.id)).toEqual([m2.id]);
    // Asking index B with index A's direction must never find index A's row.
    expect(store.semanticSearch(b.id, unit(0), filter())).toHaveLength(1);
    expect(store.semanticSearch(b.id, unit(0), filter())[0]?.id).toBe(m2.id);
  });

  it('rejects a vector with the wrong dimension and leaves no mapping', () => {
    const store = new EmbeddingRepository(db);
    const index = makeIndex(store, 'index-a');
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'one' });
    store.enqueue(index.id, m.id);
    const [job] = store.claimJobs(index.id, 10);
    expect(() => store.completeWithVector(job!.id, index.id, m.id, 1, new Float32Array(4)))
      .toThrow(/Expected 768/);
    expect(store.itemVersion(index.id, m.id)).toBeUndefined();
    expect(store.vectorCount(index.id)).toBe(0);
  });

  it('ignores vector rows without a mapping, and cleans up on remove', () => {
    const store = new EmbeddingRepository(db);
    const index = makeIndex(store, 'index-a');
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'one' });
    db.prepare('INSERT INTO vec_768 (embedding, index_id) VALUES (?, ?)')
      .run(Buffer.from(unit(0).buffer), index.id);
    expect(store.semanticSearch(index.id, unit(0), filter())).toHaveLength(0);

    embedDirect(store, index.id, m.id, unit(0));
    expect(store.semanticSearch(index.id, unit(0), filter())).toHaveLength(1);
    store.removeMemory(m.id);
    expect(store.semanticSearch(index.id, unit(0), filter())).toHaveLength(0);
    expect(store.vectorCount(index.id)).toBe(1); // the orphan above stays; no mapping, no result
    expect(store.itemsCount(index.id)).toBe(0);
    expect(store.counts(index.id).pending).toBe(0);
  });

  it('never returns deleted, outdated or superseded memories by default', () => {
    const store = new EmbeddingRepository(db);
    const index = makeIndex(store, 'index-a');
    const p = projects.create({ name: 'Alpha' });
    const active = memories.saveManual(p.id, { category: 'discovery', content: 'active words' });
    const outdated = memories.saveManual(p.id, { category: 'discovery', content: 'outdated words' });
    const superseded = memories.saveManual(p.id, { category: 'discovery', content: 'superseded words' });
    const deleted = memories.saveManual(p.id, { category: 'discovery', content: 'deleted words' });
    for (const m of [active, outdated, superseded, deleted]) embedDirect(store, index.id, m.id, unit(0));
    memories.update(outdated.id, { status: 'outdated' });
    memories.supersede(superseded.id, { category: 'discovery', content: 'replacement words' });
    memories.delete(deleted.id);

    expect(store.semanticSearch(index.id, unit(0), filter()).map((h) => h.id)).toEqual([active.id]);
    const inactive = store.semanticSearch(index.id, unit(0), filter({ includeInactive: true }))
      .map((h) => h.id);
    expect(inactive).toHaveLength(3);
    expect(new Set(inactive)).toEqual(new Set([active.id, outdated.id, superseded.id]));
  });
});

describe('embedding jobs', () => {
  it('queues one job per memory and index', () => {
    const store = new EmbeddingRepository(db);
    const index = makeIndex(store, 'index-a');
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'one' });
    store.enqueue(index.id, m.id);
    store.enqueue(index.id, m.id);
    store.enqueue(index.id, m.id);
    expect(store.counts(index.id).pending).toBe(1);
  });

  it('builds the index in the background and searches it', async () => {
    const provider = new FakeProvider();
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'architecture', content: 'Routes use Fastify' });
    await waitFor(async () => {
      const status = await runtime.status();
      return status.index?.status === 'active' && status.index.items === 1;
    }, 'index ready');

    const store = new EmbeddingRepository(db);
    expect(store.itemVersion((await runtime.status()).index!.id, m.id)?.contentVersion).toBe(1);
    expect(provider.embedded).toEqual(['Routes use Fastify']);
    const result = await runtime.search(p.id, request('ask: routes'));
    expect(result.mode).toBe('hybrid');
    expect(result.semantic.available).toBe(true);
    expect((result.results as { id: string }[]).map((h) => h.id)).toEqual([m.id]);
    expect(store.vectorCount((await runtime.status()).index!.id)).toBe(1);
  });

  it('keeps the memory when embedding fails, then retries', async () => {
    const provider = new FakeProvider();
    provider.failEmbed = true;
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'refused embedding' });
    await waitFor(async () => (await runtime.status()).index?.jobs.pending === 1, 'failed job');
    expect(memories.get(m.id).content).toBe('refused embedding');
    expect(memories.search(p.id, { q: 'refused' }).count).toBe(1);
    expect((await runtime.search(p.id, request('refused'))).mode).toBe('keyword');

    provider.failEmbed = false;
    expect(runtime.retryFailed()).toBe(1);
    await waitFor(async () => {
      const status = await runtime.status();
      return status.index?.status === 'active' && status.index.items === 1;
    }, 'retry done');
  });

  it('puts a processing job back in the queue after a crash', () => {
    const store = new EmbeddingRepository(db);
    const index = makeIndex(store, 'index-a');
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'one' });
    store.enqueue(index.id, m.id);
    expect(store.claimJobs(index.id, 10)).toHaveLength(1);
    expect(store.counts(index.id).processing).toBe(1);
    expect(store.recoverProcessing()).toBe(1);
    expect(store.counts(index.id).pending).toBe(1);
  });

  it('re-embeds the latest words when a memory changes and ignores stale vectors', async () => {
    const provider = new FakeProvider();
    provider.vectorFor('old words', unit(0));
    provider.vectorFor('new words', unit(1));
    provider.vectorFor('old topic', unit(0));
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'old words' });
    await waitFor(async () => (await runtime.status()).index?.items === 1, 'first vector');

    provider.failEmbed = true;
    memories.update(m.id, { content: 'new words' });
    runtime.syncMemory(m.id);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const stale = await runtime.search(p.id, request('old topic', { mode: 'semantic' }));
    expect(stale.results).toHaveLength(0);
    expect(memories.get(m.id).contentVersion).toBe(2);

    provider.failEmbed = false;
    runtime.retryFailed();
    await waitFor(async () => {
      const store = new EmbeddingRepository(db);
      const index = (await runtime.status()).index;
      return index !== null && store.itemVersion(index.id, m.id)?.contentVersion === 2 && index.items === 1;
    }, 'second vector');
    expect(provider.embedded).toContain('new words');
    const fresh = await runtime.search(p.id, request('new words', { mode: 'semantic' }));
    expect(fresh.results).toHaveLength(1);
  });
});

describe('semantic search', () => {
  async function seed() {
    const provider = new FakeProvider();
    provider.vectorFor('Routes use Fastify', unit(0));
    provider.vectorFor('The API layer', mix([0, 0.6], [1, 0.8]));
    provider.vectorFor('Uses React', unit(1));
    provider.vectorFor('near', unit(0));
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const other = projects.create({ name: 'Beta' });
    const m1 = memories.saveManual(p.id, { category: 'architecture', content: 'Routes use Fastify' });
    const m2 = memories.saveManual(p.id, { category: 'architecture', content: 'The API layer' });
    const m3 = memories.saveManual(p.id, { category: 'completed_work', content: 'Uses React' });
    const m4 = memories.saveManual(other.id, { category: 'architecture', content: 'Uses React' });
    await waitFor(async () => (await runtime.status()).index?.items === 4, 'four vectors');
    return { runtime, p, other, m1, m2, m3, m4 };
  }

  it('ranks by cosine distance and maps it to 1 - distance', async () => {
    const { runtime, p, m1, m2, m3 } = await seed();
    const result = await runtime.search(p.id, request('near', { mode: 'semantic' }));
    const hits = result.results as { id: string; distance: number; similarity: number; score: number }[];
    expect(result.mode).toBe('semantic');
    expect(result.semantic).toMatchObject({ available: true, distanceMetric: 'cosine' });
    expect(hits.map((h) => h.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(hits[0]?.distance).toBeCloseTo(0, 4);
    expect(hits[0]?.similarity).toBeCloseTo(1, 4);
    expect(hits[1]?.similarity).toBeCloseTo(0.6, 2);
    expect(hits[2]?.similarity).toBeCloseTo(0, 2);
    expect(hits[1]?.score).toBeCloseTo(hits[1]!.similarity, 4);

    const page = await runtime.search(p.id, request('near', { mode: 'semantic', limit: 1, offset: 1 }));
    expect((page.results as { id: string }[]).map((h) => h.id)).toEqual([m2.id]);
  });

  it('stays inside the project and honours category and status filters', async () => {
    const { runtime, p, other, m1, m2, m3 } = await seed();
    const scoped = await runtime.search(p.id, request('near', { mode: 'semantic' }));
    expect((scoped.results as { id: string }[]).map((h) => h.id)).toEqual([m1.id, m2.id, m3.id]);

    const beta = await runtime.search(other.id, request('near', { mode: 'semantic' }));
    expect((beta.results as { id: string }[]).map((h) => h.id)).toHaveLength(1);

    const byCategory = await runtime.search(p.id, request('near', { mode: 'semantic', category: 'architecture' }));
    expect((byCategory.results as { id: string }[]).map((h) => h.id)).toEqual([m1.id, m2.id]);

    memories.update(m3.id, { status: 'outdated' });
    const active = await runtime.search(p.id, request('near', { mode: 'semantic' }));
    expect((active.results as { id: string }[]).map((h) => h.id)).not.toContain(m3.id);
    const all = await runtime.search(p.id, request('near', { mode: 'semantic', includeInactive: true }));
    expect((all.results as { id: string }[]).map((h) => h.id)).toContain(m3.id);
  });
});

describe('hybrid search', () => {
  async function seed() {
    const provider = new FakeProvider();
    provider.vectorFor('sqlite wal mode', unit(1));
    provider.vectorFor('storage engine choice', unit(0));
    provider.vectorFor('button colour', mix([0, 0.5], [1, 0.8660254]));
    provider.vectorFor('sqlite', unit(0));
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const exact = memories.saveManual(p.id, { category: 'configuration', content: 'sqlite wal mode' });
    const similar = memories.saveManual(p.id, { category: 'technical_decision', content: 'storage engine choice' });
    const unrelated = memories.saveManual(p.id, { category: 'discovery', content: 'button colour' });
    await waitFor(async () => (await runtime.status()).index?.items === 3, 'three vectors');
    return { runtime, p, exact, similar, unrelated };
  }

  it('fuses the two rankings with reciprocal rank fusion', async () => {
    const { runtime, p, exact, similar, unrelated } = await seed();
    const hybrid = await runtime.search(p.id, request('sqlite'));
    expect(hybrid.mode).toBe('hybrid');
    const hits = hybrid.results as {
      id: string; score: number; matchedBy: string[]; keywordRank: number | null; semanticRank: number | null;
    }[];
    expect(hits.map((h) => h.id)).toEqual([exact.id, similar.id, unrelated.id]);
    expect(hits[0]?.matchedBy).toEqual(['keyword', 'semantic']);
    expect(hits[0]?.score).toBeCloseTo(1 / 61 + 1 / 63, 4);
    expect(hits[1]?.matchedBy).toEqual(['semantic']);
    expect(hits[1]?.score).toBeCloseTo(1 / 61, 4);

    const keyword = await runtime.search(p.id, request('sqlite', { mode: 'keyword' }));
    expect(keyword.mode).toBe('keyword');
    expect((keyword.results as { id: string }[]).map((h) => h.id)).toEqual([exact.id]);

    const semantic = await runtime.search(p.id, request('sqlite', { mode: 'semantic' }));
    expect(semantic.mode).toBe('semantic');
    expect((semantic.results as { id: string }[]).map((h) => h.id)).toEqual([similar.id, unrelated.id, exact.id]);
  });

  it('matches what keyword search returned before Phase 3', async () => {
    const { runtime, p } = await seed();
    const legacy = memories.search(p.id, { q: 'sqlite' });
    const keyword = await runtime.search(p.id, request('sqlite', { mode: 'keyword' }));
    expect((keyword.results as { id: string }[]).map((h) => h.id)).toEqual(legacy.results.map((h) => h.id));
  });

  it('falls back to keyword when the provider is down', async () => {
    const provider = new FakeProvider();
    provider.failInfo = true;
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    const m = memories.saveManual(p.id, { category: 'discovery', content: 'fallback works' });
    const result = await runtime.search(p.id, request('fallback'));
    expect(result.mode).toBe('keyword');
    expect(result.semantic.available).toBe(false);
    expect(result.semantic.reason).toContain('down');
    expect((result.results as { id: string }[]).map((h) => h.id)).toEqual([m.id]);
    expect(memories.get(m.id).content).toBe('fallback works');
  });
});

describe('persistence', () => {
  it('keeps indexes and vectors after a restart', async () => {
    const provider = new FakeProvider();
    provider.vectorFor('persisted memory', unit(0));
    provider.vectorFor('persisted query', unit(0));
    const runtime = startRuntime(provider);
    const p = projects.create({ name: 'Alpha' });
    memories.saveManual(p.id, { category: 'discovery', content: 'persisted memory' });
    await waitFor(async () => (await runtime.status()).index?.items === 1, 'vector built');
    await runtime.stop();
    runtimes.splice(runtimes.indexOf(runtime), 1);
    closeDatabase(db);

    db = openDatabase(join(dir, 'a.db'));
    projects = new ProjectService(db);
    memories = new MemoryService(db, projects);
    const store = new EmbeddingRepository(db);
    const index = store.listIndexes()[0]!;
    expect(index.status).toBe('active');
    expect(store.itemsCount(index.id)).toBe(1);

    const again = startRuntime(provider);
    await waitFor(async () => (await again.status()).index?.status === 'active', 'index loaded');
    const result = await again.search(p.id, request('persisted query', { mode: 'semantic' }));
    expect(result.mode).toBe('semantic');
    expect(result.results).toHaveLength(1);
  });
});
