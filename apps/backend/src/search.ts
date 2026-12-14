import type { EmbeddingRuntime } from '@agentmemory/embeddings';
import type { MemoryService } from '@agentmemory/core';
import { searchRequestSchema } from '@agentmemory/shared';

export type SearchFn = (projectId: string | null, input: unknown) => Promise<unknown>;

/** One search path for the HTTP routes and the MCP tools. */
export function createSearch(memories: MemoryService, embeddings?: EmbeddingRuntime): SearchFn {
  return async (projectId, input) => {
    if (embeddings) return embeddings.search(projectId, searchRequestSchema.parse(input));
    const q = searchRequestSchema.parse(input);
    return {
      ...memories.keyword(projectId, q), requestedMode: q.mode, mode: 'keyword',
      limit: q.limit, offset: q.offset, semantic: { available: false, reason: 'embeddings_disabled' },
    };
  };
}
