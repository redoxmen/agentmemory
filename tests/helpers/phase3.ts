import { createHash } from 'node:crypto';
import {
  ProviderError, type EmbeddingProvider, type EmbeddingSettings, type ProviderInfo,
} from '../../packages/embeddings/src';

export const DIM = 768;

export function unit(index: number, weight = 1): Float32Array {
  const vector = new Float32Array(DIM);
  vector[index] = weight;
  return vector;
}

export function mix(a: [number, number], b: [number, number]): Float32Array {
  const vector = new Float32Array(DIM);
  vector[a[0]] = a[1];
  vector[b[0]] = b[1];
  return vector;
}

/** Deterministic provider. Tests set the vector for each text they care about. */
export class FakeProvider implements EmbeddingProvider {
  infoValue: ProviderInfo = {
    provider: 'fake', runtimeVersion: '1.0', model: 'fake-embed', modelDigest: 'digest-1',
    dimension: DIM, documentPrefix: 'doc: ', queryPrefix: 'ask: ', normalized: true,
  };
  vectors = new Map<string, Float32Array>();
  embedded: string[] = [];
  failInfo = false;
  failEmbed = false;
  failQuery = false;

  async info(): Promise<ProviderInfo> {
    if (this.failInfo) throw new ProviderError('unavailable', 'fake provider is down');
    return this.infoValue;
  }

  async embedDocuments(texts: string[]): Promise<Float32Array[]> {
    if (this.failEmbed) throw new ProviderError('request', 'fake embed failure');
    this.embedded.push(...texts);
    return texts.map((text) => this.lookup(text));
  }

  async embedQuery(text: string): Promise<Float32Array> {
    if (this.failQuery) throw new ProviderError('request', 'fake query failure');
    return this.lookup(text);
  }

  vectorFor(text: string, vector: Float32Array): this {
    this.vectors.set(text, vector);
    return this;
  }

  private lookup(text: string): Float32Array {
    const known = this.vectors.get(text);
    if (known) return known;
    const index = createHash('sha256').update(text).digest().readUInt32BE(0) % DIM;
    return unit(index);
  }
}

export function settings(over: Partial<EmbeddingSettings> = {}): EmbeddingSettings {
  return {
    provider: 'hash', ollamaUrl: 'http://127.0.0.1:9', model: 'fake-embed', dimension: DIM,
    documentPrefix: '', queryPrefix: '', timeoutMs: 2_000, queryTimeoutMs: 1_000,
    batchSize: 8, intervalMs: 20, ...over,
  };
}

export async function waitFor(
  check: () => boolean | Promise<boolean>, label = 'condition', timeoutMs = 5_000,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
