import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MemoryService, ProjectService } from '../packages/core/src';
import { closeDatabase, openDatabase, type Db } from '../packages/database/src';
import {
  EmbeddingRuntime, HashProvider, OllamaProvider, loadEmbeddingSettings, type EmbeddingProvider,
} from '../packages/embeddings/src';
import type { SearchMode } from '../packages/shared/src';
import { MEMORIES, PROJECTS, QUERIES } from './eval/dataset';
import { waitFor } from './helpers/phase3';

const K = 5;
const tempDirs: string[] = [];

interface Metrics {
  mode: SearchMode;
  recall: number;
  precision: number;
  avgMs: number;
  misses: string[];
}

function measure(ids: string[], expected: string[]): { recall: number; precision: number; hits: number } {
  const top = ids.slice(0, K);
  const hits = expected.filter((id) => top.includes(id)).length;
  return { recall: hits / expected.length, precision: hits / K, hits };
}

async function seed(db: Db) {
  const projects = new ProjectService(db);
  const memories = new MemoryService(db, projects);
  const projectIds = PROJECTS.map((name) => projects.create({ name }).id);
  const ids = new Map<string, string>();
  for (const seedMemory of MEMORIES) {
    const memory = memories.saveManual(projectIds[seedMemory.project]!, {
      category: seedMemory.category, content: seedMemory.content,
    });
    ids.set(seedMemory.key, memory.id);
  }
  return { projectIds, ids };
}

async function evaluate(db: Db, provider: EmbeddingProvider, label: string): Promise<Metrics[]> {
  const { projectIds, ids } = await seed(db);
  const runtime = new EmbeddingRuntime({
    db, provider, settings: { ...loadEmbeddingSettings(), intervalMs: 20, batchSize: 8 },
    log: () => {},
  });
  runtime.start();
  try {
    await waitFor(async () => {
      const status = await runtime.status();
      return status.index?.status === 'active' && status.index.items === MEMORIES.length;
    }, `${label} index`, 20_000);

    const modes: SearchMode[] = ['keyword', 'semantic', 'hybrid'];
    const metrics: Metrics[] = [];
    for (const mode of modes) {
      let recall = 0;
      let precision = 0;
      let ms = 0;
      const misses: string[] = [];
      for (const query of QUERIES) {
        const expected = query.expected.map((key) => ids.get(key)!);
        for (let project = 0; project < projectIds.length; project++) {
          const started = performance.now();
          const result = await runtime.search(projectIds[project]!, {
            q: query.q, includeInactive: false, limit: 20, offset: 0, mode,
          });
          ms += performance.now() - started;
          const scoped = query.expected.every((key) => {
            const memory = MEMORIES.find((m) => m.key === key)!;
            return memory.project === project;
          });
          if (!scoped) continue;
          const scored = measure((result.results as { id: string }[]).map((hit) => hit.id), expected);
          recall += scored.recall;
          precision += scored.precision;
          if (scored.recall < 1) misses.push(query.q);
        }
      }
      metrics.push({
        mode, recall: recall / QUERIES.length, precision: precision / QUERIES.length,
        avgMs: ms / (QUERIES.length * projectIds.length), misses,
      });
    }
    return metrics;
  } finally {
    await runtime.stop();
  }
}

function report(label: string, metrics: Metrics[]) {
  const lines = [`\nRetrieval benchmark (${label}, k=${K}, ${MEMORIES.length} memories, ${QUERIES.length} queries)`];
  lines.push('mode      recall@5  precision@5  avg ms');
  for (const m of metrics) {
    lines.push(`${m.mode.padEnd(9)} ${m.recall.toFixed(3).padEnd(9)} ${m.precision.toFixed(3).padEnd(11)} ${m.avgMs.toFixed(1)}`);
  }
  const hybrid = metrics.find((m) => m.mode === 'hybrid');
  if (hybrid && hybrid.misses.length > 0) lines.push(`hybrid misses: ${hybrid.misses.join(' | ')}`);
  console.log(lines.join('\n'));
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('retrieval benchmark', () => {
  it('measures keyword, semantic and hybrid with the offline provider', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'am eval '));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, 'eval.db'));
    try {
      const metrics = await evaluate(db, new HashProvider(), 'offline hash provider');
      report('offline hash provider: pipeline check, NOT model quality', metrics);
      for (const m of metrics) {
        expect(m.recall).toBeGreaterThanOrEqual(0);
        expect(m.recall).toBeLessThanOrEqual(1);
        expect(Number.isFinite(m.avgMs)).toBe(true);
      }
    } finally {
      closeDatabase(db);
    }
  }, 60_000);

  it('runs the same benchmark against Ollama when asked', async () => {
    const settings = loadEmbeddingSettings();
    if (process.env.AGENTMEMORY_EVAL_OLLAMA !== '1') {
      console.log('\nOllama benchmark skipped: set AGENTMEMORY_EVAL_OLLAMA=1 with a running Ollama to measure model quality.');
      return;
    }
    const dir = mkdtempSync(join(tmpdir(), 'am eval ollama '));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, 'eval.db'));
    try {
      const metrics = await evaluate(db, new OllamaProvider(settings), `ollama ${settings.model}`);
      report(`Ollama ${settings.model}`, metrics);
    } finally {
      closeDatabase(db);
    }
  }, 300_000);
});
