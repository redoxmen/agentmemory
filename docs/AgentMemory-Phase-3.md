# AgentMemory: Phase 3 report

Date: 11 December 2026. Status: implemented and checked on the development Windows machine.
The real-model benchmark was **not run**, because Ollama is not installed here.
The clean Windows machine test is still **untested**.

## 1. What was added

| Feature | Where |
|---|---|
| Provider interface with health, model info, embed documents, embed query | `packages/embeddings/src/provider.ts` |
| Ollama provider, default `embeddinggemma-2:270m`, 768 numbers | `provider.ts` |
| Deterministic offline provider (`hash`) for tests and pipeline checks | `provider.ts` |
| Embedding index identity and versioning | `provider.ts`, migration 3 |
| Vector storage in `vec_768` with an `index_id` partition key | migration 3, `packages/database/src/embeddings.ts` |
| Job queue with retry, backoff, dedupe and crash recovery | migration 3, `embeddings.ts`, `EmbeddingRuntime` |
| Semantic search | `EmbeddingRuntime.search` |
| Hybrid search with reciprocal rank fusion | `packages/embeddings/src/rank.ts` |
| Index status, retry and reindex routes | `apps/backend/src/server.ts` |
| Evaluation dataset and benchmark | `tests/eval/dataset.ts`, `tests/evaluation.test.ts` |

No MCP, agent tokens, permissions, bridge, UI, tray, installer, git or folder scanning work was added.

## 2. Database migration 3

`memories.content_version` rises by one in a trigger every time `content` changes. This is how a
stale vector is kept out of results without hashing text in SQL.

New tables:

- `embedding_indexes`: identity, provider, runtime version, model, model digest, dimension,
  document prefix, query prefix, normalized flag, distance metric, status
  (`building`, `active`, `retired`), creation and activation times. The identity is unique.
- `embedding_items`: one row per memory and index. Its `id` is also the vector row id.
  It stores the `content_version` that the vector was built from.
- `embedding_jobs`: one row per memory and index (`UNIQUE (memory_id, index_id)`),
  with status, attempts, last error, next attempt time and start time.
- `vec_768`: sqlite-vec table, `embedding float[768] distance_metric=cosine`,
  `index_id text partition key`.

Old rows and the Phase 2 FTS index are untouched. Versions 1 and 2 upgrade in place.

## 3. Embedding provider

The interface is:

```ts
interface EmbeddingProvider {
  info(): Promise<ProviderInfo>;              // health and model identity
  embedDocuments(texts: string[]): Promise<Float32Array[]>;
  embedQuery(text: string): Promise<Float32Array>;
}
```

`ProviderInfo` carries provider, runtime version, model, digest, dimension, both prefixes and the
normalization flag. Ollama returns its version from `/api/version` and the model digest from
`/api/tags`. Requests go to `/api/embed` with a timeout. Errors are typed as
`unavailable`, `request`, `timeout` or `dimension`.

Every vector is scaled to length 1 before it is stored or compared. That makes the cosine distance
from sqlite-vec meaningful.

### Settings

| Variable | Default |
|---|---|
| `AGENTMEMORY_EMBEDDINGS` | `on`; set `off` to disable the worker and semantic search |
| `AGENTMEMORY_EMBEDDING_PROVIDER` | `ollama` or `hash` |
| `AGENTMEMORY_OLLAMA_URL` | `http://127.0.0.1:11434` |
| `AGENTMEMORY_EMBEDDING_MODEL` | `embeddinggemma-2:270m` |
| `AGENTMEMORY_EMBEDDING_DIMENSION` | `768`; any other value is refused |
| `AGENTMEMORY_EMBEDDING_DOCUMENT_PREFIX` | `title: none \| text: ` |
| `AGENTMEMORY_EMBEDDING_QUERY_PREFIX` | `task: search result \| query: ` |
| `AGENTMEMORY_EMBEDDING_TIMEOUT_MS` | `20000` for documents |
| `AGENTMEMORY_EMBEDDING_QUERY_TIMEOUT_MS` | `5000` for a search query |
| `AGENTMEMORY_EMBEDDING_BATCH` | `8` memories per request |
| `AGENTMEMORY_EMBEDDING_INTERVAL_MS` | `1000` between worker ticks |

The prefixes come from the EmbeddingGemma model card. They are settings, not constants, and they
are part of the index identity. The `hash` provider is a bag of words. It exists so tests and the
pipeline check need no model. Its scores must never be reported as model quality.

### Model setup

    ollama pull embeddinggemma-2:270m
    ollama serve

Then start the backend as usual. `GET /api/v1/embeddings/status` must show
`provider.reachable: true`. If the model is missing, the error names the pull command.

## 4. Index identity

An index is the SHA-256 of this JSON array:

    [provider, runtimeVersion, model, modelDigest, dimension,
     documentPrefix, queryPrefix, normalized]

A change to any field makes a new index row. A memory can have a vector in several indexes.
Search only uses the index that matches the current provider configuration, and only while that
index is `active`. Vectors from another index are never mixed in.

When a new index is complete, it becomes `active` and older active indexes from the same provider,
model and dimension become `retired`. A retired index is reused if its identity comes back.

## 5. Job lifecycle

1. A memory is saved, changed or superseded. The route calls `syncMemory(id)`.
2. The job row is set to `pending`. A unique key stops duplicate jobs.
3. A worker tick also sweeps memories that have no current vector for the index. This covers
   memories saved while the provider was down.
4. The worker claims up to `batchSize` pending jobs for the active index, sets them to `processing`
   and asks the provider for vectors in one request.
5. Each vector is written in one transaction together with its mapping and the job is set to
   `completed`. The vector and mapping are replaced, never duplicated.
6. A failure sets the job back to `pending` with `next_attempt_at` after a backoff of
   15 s, 30 s, 1 min, 2 min. After 5 attempts it becomes `failed`.
7. At startup, jobs left in `processing` go back to `pending`. A crash loses no work.
8. `POST /api/v1/embeddings/retry` clears the backoff for failed and held-back jobs.
9. `POST /api/v1/embeddings/reindex` clears the vectors of the current index, queues every memory
   again and marks the index `building` until it is full.

A memory write never waits for a vector. If the provider is down, memory creation, editing,
deleting and keyword search keep working. Semantic search reports the reason and hybrid search
returns keyword results.

A vector is used only while `embedding_items.content_version` equals
`memories.content_version`. An edit therefore hides the old vector at once, even before the new
one exists.

## 6. Vector storage

- Table `vec_768`, cosine distance, partition key `index_id`.
- `embedding_items.id` is the sqlite-vec row id. The mapping is explicit; no vector row is found by
  guessing.
- Dimension is checked in code before the write and again by sqlite-vec. A wrong length is
  rejected and leaves no mapping.
- Deleted memories: the delete route removes their items, vectors and jobs.
- A memory edit replaces its vector in the same transaction as the new mapping.
- Search joins the vector hit to the mapping, the memory and the project. A vector row without a
  mapping can never be returned.
- All values are bound parameters. Model names are only stored as data, never used in SQL.

## 7. Search modes

`GET /api/v1/projects/:id/search` and `GET /api/v1/search` keep `q`, `category`,
`includeInactive`, `limit` and `offset`, and add `mode`:

- `keyword`: FTS5 only. Same results as Phase 2.
- `semantic`: vector search only.
- `hybrid` (default): keyword plus semantic, fused with RRF.

The response keeps `query`, `count` and `results`, and adds `mode` (the mode actually used),
`requestedMode`, `limit`, `offset` and `semantic` with `available`, `reason`, provider, model,
dimension, metric, index id, index status and candidate count.

Each result carries the memory fields plus:

| Field | Meaning |
|---|---|
| `score` | bm25 in keyword mode (negative), 1 - distance in semantic mode, RRF score in hybrid mode |
| `rank` | 1-based place in the returned list |
| `matchedBy` | `keyword`, `semantic` or both |
| `keywordRank`, `semanticRank` | place in each list |
| `distance` | cosine distance, 0 = same direction, 2 = opposite |
| `similarity` | 1 - distance. **Not a probability.** |

If semantic search cannot run (provider down, index building, no index, bad answer), the call
returns keyword results with `mode: "keyword"` and the reason. It never fails the request because
of the model.

## 8. Hybrid ranking

Reciprocal Rank Fusion with k = 60:

    score(memory) = sum over lists ( 1 / (60 + rank_in_that_list) )

Ties go to the better keyword rank, then to the newer memory, then by id.
RRF uses only ranks, so no score has to be calibrated across two different measures.
It gives no extra weight to either list. That is deliberate: no evaluation data exists yet to
justify a weight.

## 9. Benchmark

Data: `tests/eval/dataset.ts` — 45 developer memories in 2 projects and 22 queries
(exact terms and paraphrases), each with the memory keys that count as correct.
Run: `npm run eval`.

Metrics: Recall@5 = share of expected memories found in the top 5; Precision@5 = hits / 5;
average latency per query.

### Actual result on this machine, offline hash provider

| Mode | Recall@5 | Precision@5 | Avg query |
|---|---|---|---|
| keyword | 0.386 | 0.082 | 0.2 ms |
| semantic | 0.795 | 0.182 | 2.9 ms |
| hybrid | 0.841 | 0.191 | 2.7 ms |

This is a **pipeline check**, not model quality: the hash provider is a bag of words.
The 85% target for real embeddings is **not proven**. Hybrid reached 0.841 here, just below the
target, with 4 of 22 queries missing: `token expiry`, `database locked`, `REST versioning`,
`swapping the embedding runtime`.

Likely causes:

- Keyword search needs every word (AND) and has no stemming, so `expiry` does not match `expire`.
- The hash provider only sees shared words, so paraphrases without shared words cannot work.
- RRF gives equal weight; a wrongly ranked semantic hit can push a good keyword hit down.
- The dataset has one or two expected memories per query, so one miss costs a lot.

Next steps: run the benchmark with the real model (`AGENTMEMORY_EVAL_OLLAMA=1`), then decide
whether to add stemming, OR fallback for long queries, or a tuned RRF weight.

### Run it with Ollama

    ollama pull embeddinggemma-2:270m
    AGENTMEMORY_EVAL_OLLAMA=1 npm run eval

The script prints the same table under `Ollama embeddinggemma-2:270m`.
This was **not run here**; Ollama is not installed on this PC.

## 10. Tests

`npm run check` passes: type check, build, 51 tests in 7 files.

| File | Tests | Covers |
|---|---|---|
| `tests/phase3-provider.test.ts` | 9 | identity fields, vector validation, hash provider, Ollama info/prefixes/normalization, missing model, HTTP error, wrong dimension, timeout, closed port |
| `tests/phase3.test.ts` | 15 | index isolation, dimension rejection, orphan vector safety, delete cleanup, status filters, job dedupe, background build, failure and retry, crash recovery, edit and stale vectors, semantic ranking, filters, RRF maths, keyword compatibility, provider fallback, persistence |
| `tests/phase3-api.test.ts` | 3 | search modes over HTTP, metadata, status/retry/reindex routes, embeddings off, provider down at startup |
| `tests/evaluation.test.ts` | 2 | benchmark (offline now, Ollama when asked) |
| Phase 1 and 2 files | 22 | unchanged behaviour |

Also checked: `npm run check` and `scripts/package-win.ps1` + `scripts/verify-win.ps1`
(16 of 16) on the packaged Node 24.24.0. The package run creates a new data folder, so migration 3
and `vec_768` were built by the bundled runtime. The verifier does not search semantically.

## 11. Known limitations

- Only dimension 768 is supported. A second dimension needs a new reviewed migration.
- One backend process owns the database; there is no cross-process job worker.
- No query cache. Each search embeds the query again.
- Keyword search is AND with prefix matching; no stemming, synonyms or spelling correction.
- Category is not part of the embedded text. Only the content is.
- RRF weights are equal and untested against real data.
- Semantic search over-fetches up to 500 candidates, then filters by project and status in SQL.
  A filter that removes many candidates can return fewer than `limit` rows.
- Reindex marks the index `building`, so semantic search falls back to keyword until it is full.
- A very slow provider can delay shutdown, because the worker waits for its current request.
- No real-model benchmark result yet. The 85% target is unproven.
- The clean Windows machine test is still untested.
- No `.git` folder in this workspace, so there is no commit.

## 12. Decisions that need your approval

1. Default search mode is `hybrid`, with automatic fallback to keyword. Clients that send no
   `mode` now get fused results when a provider works. The keyword-only route behaviour is unchanged
   when you ask for `mode=keyword`.
2. Dimension is fixed at 768 with `vec_768`; a new dimension needs a migration, as the Phase 0 plan
   said.
3. Model prompt prefixes follow the EmbeddingGemma card and are part of the index identity.
4. RRF k = 60 with equal weights, because there is no evaluation data to justify anything else yet.
