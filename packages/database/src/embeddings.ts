import { randomUUID } from 'node:crypto';
import {
  AppError, EMBEDDING_DIMENSION, type EmbeddingIndex, type EmbeddingJobStatus,
  type EmbeddingIndexStatus, type Memory,
} from '@agentmemory/shared';
import type { Db } from './db';
import { MEMORY_COLUMNS } from './repositories';

export const VECTOR_TABLE = 'vec_768';

const INDEX_COLUMNS = `id, identity, provider, runtime_version AS runtimeVersion, model,
  model_digest AS modelDigest, dimension, document_prefix AS documentPrefix,
  query_prefix AS queryPrefix, normalized, distance_metric AS distanceMetric, status,
  created_at AS createdAt, activated_at AS activatedAt`;

type IndexRow = Omit<EmbeddingIndex, 'normalized'> & { normalized: number };
const toIndex = (row: IndexRow): EmbeddingIndex => ({ ...row, normalized: row.normalized === 1 });

export interface ClaimedJob {
  id: string;
  memoryId: string;
  indexId: string;
  attempts: number;
}

export interface SemanticHit extends Memory {
  distance: number;
}

export interface SemanticFilter {
  projectId: string | null;
  category: string | null;
  includeInactive: boolean;
  limit: number;
  offset: number;
}

export class EmbeddingRepository {
  constructor(private readonly db: Db) {}

  // ---- indexes ----

  findIndexByIdentity(identity: string): EmbeddingIndex | undefined {
    const row = this.db.prepare(`SELECT ${INDEX_COLUMNS} FROM embedding_indexes WHERE identity = ?`)
      .get(identity) as IndexRow | undefined;
    return row && toIndex(row);
  }

  findIndex(id: string): EmbeddingIndex | undefined {
    const row = this.db.prepare(`SELECT ${INDEX_COLUMNS} FROM embedding_indexes WHERE id = ?`)
      .get(id) as IndexRow | undefined;
    return row && toIndex(row);
  }

  listIndexes(): EmbeddingIndex[] {
    return (this.db.prepare(`SELECT ${INDEX_COLUMNS} FROM embedding_indexes ORDER BY created_at DESC`)
      .all() as IndexRow[]).map(toIndex);
  }

  insertIndex(index: EmbeddingIndex): void {
    this.db.prepare(`INSERT INTO embedding_indexes (id, identity, provider, runtime_version, model,
      model_digest, dimension, document_prefix, query_prefix, normalized, distance_metric, status,
      created_at, activated_at)
      VALUES (@id, @identity, @provider, @runtimeVersion, @model, @modelDigest, @dimension,
      @documentPrefix, @queryPrefix, @normalized, @distanceMetric, @status, @createdAt, @activatedAt)`)
      .run({ ...index, normalized: index.normalized ? 1 : 0 });
  }

  setIndexStatus(id: string, status: EmbeddingIndexStatus, activatedAt: string | null = null): void {
    this.db.prepare('UPDATE embedding_indexes SET status = ?, activated_at = coalesce(?, activated_at) WHERE id = ?')
      .run(status, activatedAt, id);
  }

  /** Makes one index the only active one for the same provider, model and dimension. */
  retireSiblings(index: EmbeddingIndex): void {
    this.db.prepare(`UPDATE embedding_indexes SET status = 'retired'
      WHERE id <> @id AND provider = @provider AND model = @model AND dimension = @dimension
        AND status = 'active'`).run(index);
  }

  // ---- jobs ----

  counts(indexId: string): { pending: number; processing: number; completed: number; failed: number } {
    const rows = this.db.prepare(`SELECT status, count(*) AS count FROM embedding_jobs
      WHERE index_id = ? GROUP BY status`).all(indexId) as { status: EmbeddingJobStatus; count: number }[];
    const out = { pending: 0, processing: 0, completed: 0, failed: 0 };
    for (const row of rows) out[row.status] = row.count;
    return out;
  }

  /** One job per memory and index. A finished job becomes pending again. */
  enqueue(indexId: string, memoryId: string, at = new Date().toISOString()): void {
    this.db.prepare(`INSERT INTO embedding_jobs (id, memory_id, index_id, status, attempts, created_at, updated_at)
      VALUES (@id, @memoryId, @indexId, 'pending', 0, @at, @at)
      ON CONFLICT(memory_id, index_id) DO UPDATE SET
        status = 'pending', attempts = 0, error = NULL, next_attempt_at = NULL, updated_at = excluded.updated_at
      WHERE embedding_jobs.status NOT IN ('pending', 'processing')`)
      .run({ id: randomUUID(), memoryId, indexId, at });
  }

  /** Memories without a current vector for this index. */
  missingMemoryIds(indexId: string, limit: number): string[] {
    return this.db.prepare(`SELECT m.id FROM memories m
      JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
      LEFT JOIN embedding_items i ON i.memory_id = m.id AND i.index_id = @indexId
      WHERE m.deleted_at IS NULL
        AND (i.id IS NULL OR i.content_version <> m.content_version)
      ORDER BY m.created_at LIMIT @limit`).pluck().all({ indexId, limit }) as string[];
  }

  claimJobs(indexId: string, limit: number, now = new Date().toISOString()): ClaimedJob[] {
    return this.db.transaction(() => {
      const rows = this.db.prepare(`SELECT id, memory_id AS memoryId, index_id AS indexId, attempts
        FROM embedding_jobs
        WHERE index_id = @indexId AND status = 'pending'
          AND (next_attempt_at IS NULL OR next_attempt_at <= @now)
        ORDER BY created_at, id LIMIT @limit`).all({ indexId, now, limit }) as ClaimedJob[];
      const claim = this.db.prepare(`UPDATE embedding_jobs SET status = 'processing', started_at = @now,
        attempts = attempts + 1, updated_at = @now WHERE id = @id`);
      for (const row of rows) claim.run({ id: row.id, now });
      return rows.map((row) => ({ ...row, attempts: row.attempts + 1 }));
    })();
  }

  completeJob(id: string, at = new Date().toISOString()): void {
    this.db.prepare(`UPDATE embedding_jobs SET status = 'completed', error = NULL, next_attempt_at = NULL,
      updated_at = ? WHERE id = ?`).run(at, id);
  }

  failJob(id: string, error: string, nextAttemptAt: string | null, at = new Date().toISOString()): void {
    this.db.prepare(`UPDATE embedding_jobs SET status = 'failed', error = ?, next_attempt_at = ?, updated_at = ?
      WHERE id = ?`).run(error.slice(0, 500), nextAttemptAt, at, id);
  }

  /** Keeps the job pending but holds it back until the backoff has passed. */
  retryLater(id: string, error: string, nextAttemptAt: string, at = new Date().toISOString()): void {
    this.db.prepare(`UPDATE embedding_jobs SET status = 'pending', error = ?, next_attempt_at = ?,
      updated_at = ? WHERE id = ?`).run(error.slice(0, 500), nextAttemptAt, at, id);
  }

  deleteJob(id: string): void {
    this.db.prepare('DELETE FROM embedding_jobs WHERE id = ?').run(id);
  }

  /** Called at startup: a job left processing was cut off by a crash. */
  recoverProcessing(): number {
    return this.db.prepare(`UPDATE embedding_jobs SET status = 'pending', started_at = NULL,
      updated_at = ? WHERE status = 'processing'`).run(new Date().toISOString()).changes;
  }

  /** Also drops the backoff of pending jobs, so a retry happens now. */
  retryFailed(): number {
    return this.db.prepare(`UPDATE embedding_jobs SET status = 'pending', next_attempt_at = NULL,
      updated_at = ? WHERE status = 'failed' OR (status = 'pending' AND next_attempt_at IS NOT NULL)`)
      .run(new Date().toISOString()).changes;
  }

  // ---- items and vectors ----

  itemVersion(indexId: string, memoryId: string): { id: number; contentVersion: number } | undefined {
    return this.db.prepare('SELECT id, content_version AS contentVersion FROM embedding_items\n      WHERE index_id = ? AND memory_id = ?').get(indexId, memoryId) as
      { id: number; contentVersion: number } | undefined;
  }

  itemsCount(indexId: string): number {
    return this.db.prepare('SELECT count(*) FROM embedding_items WHERE index_id = ?').pluck().get(indexId) as number;
  }

  vectorCount(indexId: string): number {
    return this.db.prepare('SELECT count(*) FROM vec_768 WHERE index_id = ?').pluck().get(indexId) as number;
  }

  /**
   * Writes the vector and its mapping, and completes the job, in one transaction.
   * The mapping row id is also the vector row id.
   */
  completeWithVector(jobId: string, indexId: string, memoryId: string, contentVersion: number, vector: Float32Array): number {
    if (vector.length !== EMBEDDING_DIMENSION) {
      throw new AppError('invalid', `Embedding has ${vector.length} numbers. Expected ${EMBEDDING_DIMENSION}.`);
    }
    return this.db.transaction(() => {
      const existing = this.itemVersion(indexId, memoryId);
      if (existing) {
        this.db.prepare('DELETE FROM vec_768 WHERE rowid = ?').run(existing.id);
        this.db.prepare('DELETE FROM embedding_items WHERE id = ?').run(existing.id);
      }
      const at = new Date().toISOString();
      const info = this.db.prepare('INSERT INTO vec_768 (embedding, index_id) VALUES (?, ?)')
        .run(Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength), indexId);
      const rowid = Number(info.lastInsertRowid);
      this.db.prepare(`INSERT INTO embedding_items (id, index_id, memory_id, content_version, created_at)
        VALUES (?, ?, ?, ?, ?)`).run(rowid, indexId, memoryId, contentVersion, at);
      this.completeJob(jobId, at);
      return rowid;
    })();
  }

  deleteItem(indexId: string, memoryId: string): void {
    const existing = this.itemVersion(indexId, memoryId);
    if (!existing) return;
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM vec_768 WHERE rowid = ?').run(existing.id);
      this.db.prepare('DELETE FROM embedding_items WHERE id = ?').run(existing.id);
    })();
  }

  /** Removes vectors, mappings and jobs of a memory from every index. */
  removeMemory(memoryId: string): void {
    this.db.transaction(() => {
      const rows = this.db.prepare('SELECT id, index_id AS indexId FROM embedding_items WHERE memory_id = ?')
        .all(memoryId) as { id: number; indexId: string }[];
      const drop = this.db.prepare('DELETE FROM vec_768 WHERE rowid = ?');
      for (const row of rows) drop.run(row.id);
      this.db.prepare('DELETE FROM embedding_items WHERE memory_id = ?').run(memoryId);
      this.db.prepare('DELETE FROM embedding_jobs WHERE memory_id = ?').run(memoryId);
    })();
  }

  clearIndex(indexId: string): number {
    return this.db.transaction(() => {
      const rows = this.db.prepare('SELECT id FROM embedding_items WHERE index_id = ?')
        .pluck().all(indexId) as number[];
      const drop = this.db.prepare('DELETE FROM vec_768 WHERE rowid = ?');
      for (const id of rows) drop.run(id);
      this.db.prepare('DELETE FROM embedding_items WHERE index_id = ?').run(indexId);
      this.db.prepare(`DELETE FROM embedding_jobs WHERE index_id = ?`).run(indexId);
      return rows.length;
    })();
  }

  /** Deleted or outdated rows never reach the results. */
  semanticSearch(indexId: string, vector: Float32Array, filter: SemanticFilter): SemanticHit[] {
    if (vector.length !== EMBEDDING_DIMENSION) throw new AppError('invalid', 'Query vector has the wrong dimension');
    return this.db.prepare(`SELECT ${MEMORY_COLUMNS}, k.distance FROM (
        SELECT rowid, distance FROM vec_768
        WHERE embedding MATCH @vector AND k = @k AND index_id = @indexId
      ) k
      JOIN embedding_items i ON i.id = k.rowid
      JOIN memories m ON m.id = i.memory_id
      JOIN projects p ON p.id = m.project_id AND p.deleted_at IS NULL
      WHERE m.deleted_at IS NULL
        AND i.content_version = m.content_version
        AND (@projectId IS NULL OR m.project_id = @projectId)
        AND (@category IS NULL OR m.category = @category)
        AND (@includeInactive = 1 OR m.status = 'active')
      ORDER BY k.distance LIMIT @limit OFFSET @offset`).all({
        vector: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
        k: Math.min(500, Math.max(50, (filter.limit + filter.offset) * 5)),
        indexId,
        projectId: filter.projectId,
        category: filter.category,
        includeInactive: filter.includeInactive ? 1 : 0,
        limit: filter.limit,
        offset: filter.offset,
      }) as SemanticHit[];
  }
}
