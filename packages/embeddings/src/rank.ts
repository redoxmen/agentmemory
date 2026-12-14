import type { KeywordHit } from '@agentmemory/core';
import type { SemanticHit } from '@agentmemory/database';
import type { Memory } from '@agentmemory/shared';

/** The usual RRF constant. A larger value flattens the weight of the first places. */
export const RRF_K = 60;

export interface FusedHit extends Memory {
  score: number;
  rank: number;
  matchedBy: ('keyword' | 'semantic')[];
  keywordRank: number | null;
  semanticRank: number | null;
  keywordScore: number | null;
  distance: number | null;
  /** 1 - cosine distance. Not a probability. */
  similarity: number | null;
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

const position = (rank: number | null) => (rank === null ? Number.MAX_SAFE_INTEGER : rank);

function compare(a: FusedHit, b: FusedHit): number {
  if (b.score !== a.score) return b.score - a.score;
  if (position(a.keywordRank) !== position(b.keywordRank)) return position(a.keywordRank) - position(b.keywordRank);
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? -1 : 1;
}

export function toSemanticHits(hits: SemanticHit[]): FusedHit[] {
  return hits.map((hit, i) => ({
    ...hit,
    score: 1 - hit.distance,
    rank: i + 1,
    matchedBy: ['semantic'],
    keywordRank: null,
    semanticRank: i + 1,
    keywordScore: null,
    distance: hit.distance,
    similarity: 1 - hit.distance,
  }));
}

/**
 * Reciprocal Rank Fusion over the two ranked lists.
 * Each list adds 1 / (60 + its 1-based rank) to a memory's score.
 */
export function fuse(keyword: KeywordHit[], semantic: SemanticHit[]): FusedHit[] {
  const byId = new Map<string, FusedHit>();
  keyword.forEach((hit, i) => {
    byId.set(hit.id, {
      ...hit,
      score: 1 / (RRF_K + i + 1),
      rank: 0,
      matchedBy: ['keyword'],
      keywordRank: i + 1,
      semanticRank: null,
      keywordScore: hit.score,
      distance: null,
      similarity: null,
    });
  });
  semantic.forEach((hit, i) => {
    const rank = i + 1;
    const existing = byId.get(hit.id);
    if (existing) {
      existing.score += 1 / (RRF_K + rank);
      existing.semanticRank = rank;
      existing.distance = hit.distance;
      existing.similarity = 1 - hit.distance;
      existing.matchedBy.push('semantic');
      return;
    }
    byId.set(hit.id, {
      ...hit,
      score: 1 / (RRF_K + rank),
      rank: 0,
      matchedBy: ['semantic'],
      keywordRank: null,
      semanticRank: rank,
      keywordScore: null,
      distance: hit.distance,
      similarity: 1 - hit.distance,
    });
  });
  return [...byId.values()]
    .sort(compare)
    .map((hit, i) => ({
      ...hit,
      rank: i + 1,
      score: round(hit.score),
      distance: hit.distance === null ? null : round(hit.distance),
      similarity: hit.similarity === null ? null : round(hit.similarity),
    }));
}

export function page<T>(items: T[], offset: number, limit: number): T[] {
  return items.slice(offset, offset + limit);
}
