import { createHash } from 'node:crypto';
import { EMBEDDING_DIMENSION } from '@agentmemory/shared';

export type ProviderErrorKind = 'unavailable' | 'request' | 'timeout' | 'dimension';

export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind, message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface ProviderInfo {
  provider: string;
  runtimeVersion: string;
  model: string;
  modelDigest: string;
  dimension: number;
  documentPrefix: string;
  queryPrefix: string;
  /** True when every vector is scaled to length 1, so cosine distance is meaningful. */
  normalized: boolean;
}

export interface EmbeddingProvider {
  info(): Promise<ProviderInfo>;
  embedDocuments(texts: string[]): Promise<Float32Array[]>;
  embedQuery(text: string): Promise<Float32Array>;
}

export interface EmbeddingSettings {
  provider: 'ollama' | 'hash';
  ollamaUrl: string;
  model: string;
  dimension: number;
  documentPrefix: string;
  queryPrefix: string;
  timeoutMs: number;
  queryTimeoutMs: number;
  batchSize: number;
  intervalMs: number;
}

export function loadEmbeddingSettings(env: NodeJS.ProcessEnv = process.env): EmbeddingSettings {
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const raw = env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} is not a valid number`);
    return value;
  };
  const provider = env.AGENTMEMORY_EMBEDDING_PROVIDER ?? 'ollama';
  if (provider !== 'ollama' && provider !== 'hash') {
    throw new Error('AGENTMEMORY_EMBEDDING_PROVIDER must be ollama or hash');
  }
  const dimension = int('AGENTMEMORY_EMBEDDING_DIMENSION', EMBEDDING_DIMENSION, 1, 4096);
  if (dimension !== EMBEDDING_DIMENSION) {
    throw new Error(`Dimension ${dimension} is not supported. Only ${EMBEDDING_DIMENSION} is. A new dimension needs a migration.`);
  }
  return {
    provider,
    ollamaUrl: (env.AGENTMEMORY_OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    model: env.AGENTMEMORY_EMBEDDING_MODEL ?? 'embeddinggemma-2:270m',
    dimension,
    documentPrefix: env.AGENTMEMORY_EMBEDDING_DOCUMENT_PREFIX ?? 'title: none | text: ',
    queryPrefix: env.AGENTMEMORY_EMBEDDING_QUERY_PREFIX ?? 'task: search result | query: ',
    timeoutMs: int('AGENTMEMORY_EMBEDDING_TIMEOUT_MS', 60_000, 100, 120_000),
    queryTimeoutMs: int('AGENTMEMORY_EMBEDDING_QUERY_TIMEOUT_MS', 30_000, 100, 60_000),
    batchSize: int('AGENTMEMORY_EMBEDDING_BATCH', 8, 1, 64),
    intervalMs: int('AGENTMEMORY_EMBEDDING_INTERVAL_MS', 1_000, 100, 300_000),
  };
}

/** Every field that can change a vector belongs in the identity. */
export function indexIdentity(info: ProviderInfo): string {
  const canonical = JSON.stringify([
    info.provider, info.runtimeVersion, info.model, info.modelDigest, info.dimension,
    info.documentPrefix, info.queryPrefix, info.normalized,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

export function validateVector(vector: unknown, dimension: number): Float32Array {
  if (!(vector instanceof Float32Array)) throw new ProviderError('dimension', 'Embedding is not a Float32Array');
  if (vector.length !== dimension) {
    throw new ProviderError('dimension', `Embedding has ${vector.length} numbers. Expected ${dimension}.`);
  }
  if (vector.some((n) => !Number.isFinite(n))) throw new ProviderError('request', 'Embedding has a value that is not a number');
  return vector;
}

export function normalizeVector(vector: Float32Array): Float32Array {
  let sum = 0;
  for (const n of vector) sum += n * n;
  const length = Math.sqrt(sum);
  if (length === 0) return vector;
  const out = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) out[i] = (vector[i] ?? 0) / length;
  return out;
}

export async function fetchJson(
  url: string, init: { method?: string; body?: unknown; timeoutMs: number },
): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? 'GET',
      ...(init.body === undefined ? {} : {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(init.body),
      }),
      signal: AbortSignal.timeout(init.timeoutMs),
    });
  } catch (error) {
    const name = (error as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new ProviderError('timeout', `No answer from ${url} within ${init.timeoutMs} ms`);
    }
    throw new ProviderError('unavailable', `Cannot reach ${url}: ${(error as Error).message}`);
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => '')).slice(0, 300);
    throw new ProviderError('request', `${url} answered ${response.status}${text ? `: ${text}` : ''}`);
  }
  try {
    return await response.json();
  } catch {
    throw new ProviderError('request', `${url} did not send JSON`);
  }
}

/** Chat-free embedding through a local Ollama server. */
export class OllamaProvider implements EmbeddingProvider {
  constructor(private readonly settings: EmbeddingSettings) {}

  async info(): Promise<ProviderInfo> {
    const [version, tags] = await Promise.all([
      fetchJson(`${this.settings.ollamaUrl}/api/version`, { timeoutMs: 2_000 }),
      fetchJson(`${this.settings.ollamaUrl}/api/tags`, { timeoutMs: 2_000 }),
    ]);
    const models = Array.isArray(tags?.models) ? tags.models as { name?: string; model?: string; digest?: string }[] : [];
    const found = models.find((m) => m.name === this.settings.model || m.model === this.settings.model);
    if (!found) {
      throw new ProviderError('unavailable',
        `Model ${this.settings.model} is not installed in Ollama. Run: ollama pull ${this.settings.model}`);
    }
    return {
      provider: 'ollama',
      runtimeVersion: String(version?.version ?? 'unknown'),
      model: this.settings.model,
      modelDigest: String(found.digest ?? 'unknown'),
      dimension: this.settings.dimension,
      documentPrefix: this.settings.documentPrefix,
      queryPrefix: this.settings.queryPrefix,
      normalized: true,
    };
  }

  embedDocuments(texts: string[]): Promise<Float32Array[]> {
    return this.embed(texts.map((text) => this.settings.documentPrefix + text), this.settings.timeoutMs);
  }

  async embedQuery(text: string): Promise<Float32Array> {
    const [vector] = await this.embed([this.settings.queryPrefix + text], this.settings.queryTimeoutMs);
    if (!vector) throw new ProviderError('request', 'Ollama returned no embedding');
    return vector;
  }

  private async embed(inputs: string[], timeoutMs: number): Promise<Float32Array[]> {
    if (inputs.length === 0) return [];
    const body = await fetchJson(`${this.settings.ollamaUrl}/api/embed`, {
      method: 'POST', timeoutMs,
      body: { model: this.settings.model, input: inputs, truncate: true },
    });
    const rows = Array.isArray(body?.embeddings) ? body.embeddings as unknown[] : [];
    if (rows.length !== inputs.length) {
      throw new ProviderError('request', `Ollama returned ${rows.length} embeddings for ${inputs.length} texts`);
    }
    return rows.map((row) => {
      if (!Array.isArray(row)) throw new ProviderError('request', 'Ollama returned a malformed embedding');
      return normalizeVector(validateVector(new Float32Array(row as number[]), this.settings.dimension));
    });
  }
}

/**
 * Deterministic offline provider for tests and pipeline checks.
 * It is a bag of words, not a model. Never report its scores as model quality.
 */
export class HashProvider implements EmbeddingProvider {
  constructor(private readonly dimension = EMBEDDING_DIMENSION) {}

  async info(): Promise<ProviderInfo> {
    return {
      provider: 'hash',
      runtimeVersion: '1',
      model: `hash-bow-${this.dimension}`,
      modelDigest: 'builtin-v1',
      dimension: this.dimension,
      documentPrefix: '',
      queryPrefix: '',
      normalized: true,
    };
  }

  async embedDocuments(texts: string[]): Promise<Float32Array[]> {
    return texts.map((text) => this.embed(text));
  }

  async embedQuery(text: string): Promise<Float32Array> {
    return this.embed(text);
  }

  private embed(text: string): Float32Array {
    const vector = new Float32Array(this.dimension);
    const words = text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    for (const word of words) {
      const hash = createHash('sha256').update(word).digest();
      const index = hash.readUInt32BE(0) % this.dimension;
      const sign = (hash[4] ?? 0) % 2 === 0 ? 1 : -1;
      vector[index] = (vector[index] ?? 0) + sign;
    }
    return normalizeVector(vector);
  }
}

export function createProvider(settings: EmbeddingSettings): EmbeddingProvider {
  return settings.provider === 'hash' ? new HashProvider(settings.dimension) : new OllamaProvider(settings);
}
