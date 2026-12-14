import { randomUUID } from 'node:crypto';
import { MemoryService, ProjectService } from '@agentmemory/core';
import {
  EmbeddingRepository, MemoryRepository, type Db,
} from '@agentmemory/database';
import {
  EMBEDDING_DIMENSION, type EmbeddingIndex, type SearchMode, type SearchRequest,
} from '@agentmemory/shared';
import {
  indexIdentity, ProviderError, validateVector,
  type EmbeddingProvider, type EmbeddingSettings, type ProviderInfo,
} from './provider';
import { fuse, page, toSemanticHits, type FusedHit } from './rank';

const MAX_ATTEMPTS = 5;
const INFO_TTL_MS = 60_000;

export interface RuntimeLog {
  (level: 'info' | 'error', message: string): void;
}

export interface EmbeddingRuntimeOptions {
  db: Db;
  provider: EmbeddingProvider;
  settings: EmbeddingSettings;
  log: RuntimeLog;
}

export interface SemanticInfo {
  available: boolean;
  reason?: string;
  provider?: string;
  model?: string;
  dimension?: number;
  distanceMetric?: 'cosine';
  indexId?: string;
  indexStatus?: string;
  candidates?: number;
}

export interface SearchResponse {
  query: string;
  requestedMode: SearchMode;
  mode: SearchMode;
  count: number;
  limit: number;
  offset: number;
  semantic: SemanticInfo;
  results: unknown[];
}

export interface RuntimeStatus {
  enabled: boolean;
  provider: {
    reachable: boolean;
    name?: string;
    model?: string;
    modelDigest?: string;
    runtimeVersion?: string;
    dimension?: number;
    error?: string;
  };
  index: (EmbeddingIndex & {
    items: number;
    jobs: { pending: number; processing: number; completed: number; failed: number };
  }) | null;
  indexes: EmbeddingIndex[];
  lastError: string | null;
  lastTickAt: string | null;
}

/**
 * Owns the embedding worker, the active index and the search modes.
 * Nothing here may block memory writes: work goes through jobs.
 */
export class EmbeddingRuntime {
  private readonly store: EmbeddingRepository;
  private readonly memories: MemoryService;
  private readonly memoryRepo: MemoryRepository;
  private readonly provider: EmbeddingProvider;
  private readonly settings: EmbeddingSettings;
  private readonly log: RuntimeLog;
  private index: EmbeddingIndex | null = null;
  private cachedInfo: ProviderInfo | null = null;
  private cachedAt = 0;
  private timer: NodeJS.Timeout | undefined;
  private runningPromise: Promise<void> | null = null;
  private stopped = false;
  private lastError: string | null = null;
  private lastTickAt: string | null = null;

  constructor(options: EmbeddingRuntimeOptions) {
    this.store = new EmbeddingRepository(options.db);
    this.memoryRepo = new MemoryRepository(options.db);
    const projects = new ProjectService(options.db);
    this.memories = new MemoryService(options.db, projects);
    this.provider = options.provider;
    this.settings = options.settings;
    this.log = options.log;
  }

  start(): void {
    const recovered = this.store.recoverProcessing();
    if (recovered > 0) this.log('info', `Embeddings: ${recovered} cut-off job(s) put back in the queue`);
    this.kick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (this.runningPromise) await this.runningPromise.catch(() => {});
  }

  kick(): void {
    if (this.stopped || this.runningPromise) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.runOnce();
    }, 0);
  }

  private schedule(delay = this.settings.intervalMs): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.runOnce();
    }, delay);
  }

  private async runOnce(): Promise<void> {
    if (this.stopped) return;
    this.runningPromise = (async () => {
      try {
        await this.tick();
        this.lastError = null;
      } catch (error) {
        this.lastError = (error as Error).message;
      } finally {
        this.lastTickAt = new Date().toISOString();
        this.runningPromise = null;
        this.schedule();
      }
    })();
    await this.runningPromise;
  }

  private async tick(): Promise<void> {
    const index = await this.ensureIndex();
    const ids = this.store.missingMemoryIds(index.id, 200);
    for (const id of ids) this.store.enqueue(index.id, id);
    await this.processJobs(index);
    this.activateIfDrained(index);
  }

  private async getInfo() {
    if (this.cachedInfo && Date.now() - this.cachedAt < INFO_TTL_MS) return this.cachedInfo;
    const info = await this.provider.info();
    if (info.dimension !== EMBEDDING_DIMENSION) {
      throw new ProviderError('dimension',
        `Provider dimension ${info.dimension} is not supported. A new dimension needs a database migration.`);
    }
    this.cachedInfo = info;
    this.cachedAt = Date.now();
    return info;
  }

  private async ensureIndex(): Promise<EmbeddingIndex> {
    const info = await this.getInfo();
    const identity = indexIdentity(info);
    let index = this.store.findIndexByIdentity(identity);
    if (!index) {
      index = {
        id: randomUUID(), identity, ...info, distanceMetric: 'cosine',
        status: 'building', createdAt: new Date().toISOString(), activatedAt: null,
      };
      this.store.insertIndex(index);
      this.log('info', `Embeddings: new index for ${info.provider} ${info.model} (${info.dimension} numbers)`);
    } else if (index.status === 'retired') {
      this.store.setIndexStatus(index.id, 'active');
      index = this.store.findIndex(index.id) ?? index;
      this.log('info', `Embeddings: index ${index.id.slice(0, 8)} is in use again`);
    }
    this.index = index;
    return index;
  }

  private async processJobs(index: EmbeddingIndex): Promise<void> {
    const jobs = this.store.claimJobs(index.id, this.settings.batchSize);
    if (jobs.length === 0) return;
    const work: { jobId: string; memoryId: string; contentVersion: number; content: string; attempts: number }[] = [];
    for (const job of jobs) {
      const memory = this.memoryRepo.find(job.memoryId);
      if (!memory) {
        this.store.deleteItem(index.id, job.memoryId);
        this.store.deleteJob(job.id);
        continue;
      }
      const current = this.store.itemVersion(index.id, job.memoryId);
      if (current && current.contentVersion === memory.contentVersion) {
        this.store.completeJob(job.id);
        continue;
      }
      work.push({
        jobId: job.id, memoryId: job.memoryId, contentVersion: memory.contentVersion,
        content: memory.content, attempts: job.attempts,
      });
    }
    if (work.length === 0) return;
    await this.embedBatch(index, work);
  }

  private async embedBatch(
    index: EmbeddingIndex,
    work: { jobId: string; memoryId: string; contentVersion: number; content: string; attempts: number }[],
  ): Promise<void> {
    let vectors: Float32Array[];
    try {
      vectors = await this.provider.embedDocuments(work.map((item) => item.content));
    } catch (error) {
      this.lastError = (error as Error).message;
      this.log('error', `Embeddings: batch failed: ${this.lastError}`);
      for (const item of work) this.fail(item, (error as Error).message);
      return;
    }
    for (let i = 0; i < work.length; i++) {
      const item = work[i];
      const vector = vectors[i];
      const memory = item && this.memoryRepo.find(item.memoryId);
      if (!item || !vector || !memory) {
        if (item) {
          this.store.deleteItem(index.id, item.memoryId);
          this.store.deleteJob(item.jobId);
        }
        continue;
      }
      try {
        validateVector(vector, this.settings.dimension);
        this.store.completeWithVector(item.jobId, index.id, item.memoryId, memory.contentVersion, vector);
      } catch (error) {
        this.fail(item, (error as Error).message);
      }
    }
    this.activateIfDrained(index);
  }

  private fail(item: { jobId: string; attempts: number }, message: string): void {
    if (item.attempts >= MAX_ATTEMPTS) {
      this.store.failJob(item.jobId, message, null);
      return;
    }
    const delay = Math.min(600_000, 15_000 * 2 ** Math.max(0, item.attempts - 1));
    this.store.retryLater(item.jobId, message, new Date(Date.now() + delay).toISOString());
  }

  private activateIfDrained(index: EmbeddingIndex): void {
    if (index.status !== 'building') return;
    const counts = this.store.counts(index.id);
    if (counts.pending + counts.processing > 0) return;
    this.store.setIndexStatus(index.id, 'active', new Date().toISOString());
    this.store.retireSiblings(index);
    this.index = this.store.findIndex(index.id) ?? index;
    this.log('info', `Embeddings: index ${index.id.slice(0, 8)} is ready (${this.store.itemsCount(index.id)} memories)`);
  }

  /** Fast path after a save or an edit. The tick sweeps anything missed. */
  syncMemory(memoryId: string): void {
    if (!this.index) return;
    this.store.enqueue(this.index.id, memoryId);
    this.kick();
  }

  removeMemory(memoryId: string): void {
    this.store.removeMemory(memoryId);
  }

  retryFailed(): number {
    const count = this.store.retryFailed();
    this.kick();
    return count;
  }

  async reindex(): Promise<{ indexId: string; cleared: number }> {
    const index = await this.ensureIndex();
    const cleared = this.store.clearIndex(index.id);
    this.store.setIndexStatus(index.id, 'building');
    this.index = this.store.findIndex(index.id) ?? index;
    for (let i = 0; i < 20; i++) {
      const ids = this.store.missingMemoryIds(index.id, 500);
      if (ids.length === 0) break;
      for (const id of ids) this.store.enqueue(index.id, id);
    }
    this.kick();
    return { indexId: index.id, cleared };
  }

  async status(): Promise<RuntimeStatus> {
    let provider: RuntimeStatus['provider'];
    try {
      const info = await this.getInfo();
      provider = {
        reachable: true, name: info.provider, model: info.model, modelDigest: info.modelDigest,
        runtimeVersion: info.runtimeVersion, dimension: info.dimension,
      };
    } catch (error) {
      provider = { reachable: false, error: (error as Error).message };
    }
    const indexes = this.store.listIndexes();
    const current = this.index ? this.store.findIndex(this.index.id) : undefined;
    return {
      enabled: true,
      provider,
      index: current
        ? { ...current, items: this.store.itemsCount(current.id), jobs: this.store.counts(current.id) }
        : null,
      indexes,
      lastError: this.lastError,
      lastTickAt: this.lastTickAt,
    };
  }

  async search(projectId: string | null, query: SearchRequest): Promise<SearchResponse> {
    // Validates the project and runs the keyword half first.
    const candidates = Math.min(200, query.limit + query.offset);
    const keyword = this.memories.keyword(projectId, { ...query, limit: candidates, offset: 0 });
    const semanticInfo: SemanticInfo = { available: false, reason: 'not_tried' };

    if (query.mode === 'keyword') {
      return this.envelope(query, 'keyword', page(keyword.results, query.offset, query.limit),
        { available: false, reason: 'keyword_mode' });
    }

    let semantic: Awaited<ReturnType<EmbeddingRepository['semanticSearch']>> = [];
    try {
      // Ask the provider first, so a provider problem is the reported reason.
      const info = await this.getInfo();
      const index = this.index;
      if (!index) throw new Error('No embedding index exists yet');
      if (index.status !== 'active') throw new Error(`Embedding index is ${index.status}`);
      const vector = validateVector(await this.provider.embedQuery(query.q), info.dimension);
      semantic = this.store.semanticSearch(index.id, vector, {
        projectId, category: query.category ?? null,
        includeInactive: query.includeInactive, limit: candidates, offset: 0,
      });
      Object.assign(semanticInfo, {
        available: true, provider: index.provider, model: index.model, dimension: index.dimension,
        distanceMetric: 'cosine', indexId: index.id, indexStatus: index.status, candidates: semantic.length,
      });
    } catch (error) {
      semanticInfo.reason = (error as Error).message;
      this.lastError = semanticInfo.reason;
    }

    if (!semanticInfo.available) {
      return this.envelope(query, 'keyword', page(keyword.results, query.offset, query.limit), semanticInfo);
    }
    if (query.mode === 'semantic') {
      const hits = page(toSemanticHits(semantic), query.offset, query.limit);
      return this.envelope(query, 'semantic', hits, semanticInfo);
    }
    const fused: FusedHit[] = fuse(keyword.results, semantic);
    return this.envelope(query, 'hybrid', page(fused, query.offset, query.limit), semanticInfo);
  }

  private envelope(
    query: SearchRequest, mode: SearchMode, results: unknown[], semantic: SemanticInfo,
  ): SearchResponse {
    return {
      query: query.q, requestedMode: query.mode, mode, count: results.length,
      limit: query.limit, offset: query.offset, semantic, results,
    };
  }
}
