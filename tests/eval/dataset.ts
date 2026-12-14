import type { MemoryCategory } from '../../packages/shared/src';

/** Realistic developer memories for the retrieval benchmark. */
export interface SeedMemory {
  key: string;
  project: 0 | 1;
  category: MemoryCategory;
  content: string;
}

export interface SeedQuery {
  q: string;
  /** Keys of the memories that a correct answer must contain. */
  expected: string[];
  kind: 'exact' | 'paraphrase';
}

export const PROJECTS = ['Web App', 'Data Service'] as const;

export const MEMORIES: SeedMemory[] = [
  { key: 'auth-jwt', project: 0, category: 'architecture', content: 'JWT tokens are signed with HS256 and verified in the auth middleware before every protected route.' },
  { key: 'auth-expiry', project: 0, category: 'configuration', content: 'Access tokens expire after 15 minutes; refresh tokens last 7 days.' },
  { key: 'auth-refresh', project: 0, category: 'architecture', content: 'The refresh endpoint rotates the refresh token and revokes the old one.' },
  { key: 'auth-oauth', project: 0, category: 'discovery', content: 'The OAuth callback is at /auth/callback and uses the authorization code flow.' },
  { key: 'dep-jsonwebtoken', project: 0, category: 'dependency', content: 'We use jsonwebtoken 9.0.2 to sign and verify tokens.' },
  { key: 'dep-bcrypt', project: 0, category: 'dependency', content: 'Passwords are hashed with bcrypt 5.1 and a cost of 12.' },
  { key: 'api-rest', project: 0, category: 'architecture', content: 'The public API is REST over JSON, versioned under /api/v1.' },
  { key: 'api-versioning', project: 0, category: 'architecture', content: 'Breaking changes go to a new path version; old versions stay for six months.' },
  { key: 'api-errors', project: 0, category: 'architecture', content: 'Errors use the shape { error, message, details } and a matching HTTP status.' },
  { key: 'api-pagination', project: 0, category: 'architecture', content: 'List routes take limit and offset and return a count field.' },
  { key: 'db-sqlite', project: 1, category: 'technical_decision', content: 'SQLite was chosen because the app is local first and needs one file.' },
  { key: 'db-wal', project: 1, category: 'configuration', content: 'The database runs in WAL mode with foreign keys on and full synchronous.' },
  { key: 'db-locked', project: 1, category: 'bug_fix', content: 'SQLITE_BUSY errors came from two writers; busy_timeout is now 5000 ms.' },
  { key: 'db-migrations', project: 1, category: 'architecture', content: 'Migrations are numbered, checksummed and run inside a transaction.' },
  { key: 'db-fts', project: 1, category: 'architecture', content: 'Keyword search uses an FTS5 table kept in step by triggers.' },
  { key: 'db-vectors', project: 1, category: 'architecture', content: 'Vectors live in a sqlite-vec table called vec_768.' },
  { key: 'ui-tailwind', project: 0, category: 'configuration', content: 'The dashboard uses Tailwind 4 with a small set of design tokens.' },
  { key: 'ui-theme', project: 0, category: 'technical_decision', content: 'Dark mode follows the OS setting, with a manual override in settings.' },
  { key: 'ui-contrast', project: 0, category: 'user_requirement', content: 'Button text must reach a 4.5:1 contrast ratio in both themes.' },
  { key: 'ui-icons', project: 0, category: 'configuration', content: 'Icons come from Lucide and are 16 or 20 pixels.' },
  { key: 'config-port', project: 1, category: 'configuration', content: 'The backend listens on 127.0.0.1:4765; AGENTMEMORY_PORT changes it.' },
  { key: 'config-env', project: 1, category: 'configuration', content: 'Settings come from AGENTMEMORY_* environment variables.' },
  { key: 'config-data', project: 1, category: 'configuration', content: 'Data lives in %LOCALAPPDATA%\\AgentMemory; AGENTMEMORY_DATA_DIR overrides it.' },
  { key: 'bug-timezone', project: 1, category: 'bug_fix', content: 'Reports showed the wrong day because dates were parsed as local time instead of UTC.' },
  { key: 'config-utc', project: 1, category: 'configuration', content: 'All timestamps are stored as UTC ISO strings.' },
  { key: 'bug-race', project: 1, category: 'bug_fix', content: 'A race on startup caused two backends; a named pipe lock now stops the second copy.' },
  { key: 'done-auth', project: 0, category: 'completed_work', content: 'Login, logout and token refresh are finished and reviewed.' },
  { key: 'done-search', project: 0, category: 'completed_work', content: 'Keyword search and memory editing shipped in Phase 2.' },
  { key: 'pending-release', project: 0, category: 'pending_work', content: 'Before release we still need the installer and a clean Windows test.' },
  { key: 'pending-tests', project: 0, category: 'pending_work', content: 'Windows packaging checks are written but the clean machine test is not done.' },
  { key: 'arch-cache', project: 1, category: 'architecture', content: 'Repeated search queries are cached in memory for 30 seconds.' },
  { key: 'arch-layers', project: 1, category: 'architecture', content: 'The backend owns the database; no other process opens the file.' },
  { key: 'arch-provider', project: 1, category: 'technical_decision', content: 'Embeddings sit behind a provider interface so Ollama can be swapped later.' },
  { key: 'arch-index', project: 1, category: 'technical_decision', content: 'An embedding index is identified by provider, model digest, dimension and prefixes.' },
  { key: 'search-hybrid', project: 1, category: 'architecture', content: 'Hybrid search merges keyword and vector results with reciprocal rank fusion.' },
  { key: 'search-fallback', project: 1, category: 'discovery', content: 'When Ollama is down, search falls back to keyword results.' },
  { key: 'perf-startup', project: 1, category: 'discovery', content: 'Backend startup takes about 200 ms on this laptop.' },
  { key: 'perf-search', project: 1, category: 'discovery', content: 'Keyword search over 5000 memories answers in under 10 ms.' },
  { key: 'api-auth', project: 0, category: 'architecture', content: 'Every route except health needs a bearer token.' },
  { key: 'api-host', project: 0, category: 'architecture', content: 'The server checks the Host header and refuses foreign origins.' },
  { key: 'done-packaging', project: 0, category: 'completed_work', content: 'The packaged folder runs with the bundled node.exe on Windows.' },
  { key: 'pending-vector-tests', project: 1, category: 'pending_work', content: 'Vector quality still needs a real model benchmark on Windows.' },
  { key: 'bug-log-leak', project: 1, category: 'bug_fix', content: 'The log wrote the admin token once; tokens are now redacted.' },
  { key: 'config-model', project: 1, category: 'configuration', content: 'The default embedding model is embeddinggemma-2:270m with 768 numbers.' },
  { key: 'ui-empty', project: 0, category: 'technical_decision', content: 'Empty lists show a short message and a primary action.' },
];

export const QUERIES: SeedQuery[] = [
  { q: 'jwt signature', expected: ['auth-jwt'], kind: 'exact' },
  { q: 'token expiry', expected: ['auth-expiry'], kind: 'exact' },
  { q: 'jsonwebtoken version', expected: ['dep-jsonwebtoken'], kind: 'exact' },
  { q: 'database locked', expected: ['db-locked'], kind: 'exact' },
  { q: 'SQLITE_BUSY writers', expected: ['db-locked'], kind: 'exact' },
  { q: 'migrations checksummed', expected: ['db-migrations'], kind: 'exact' },
  { q: 'REST versioning', expected: ['api-rest', 'api-versioning'], kind: 'exact' },
  { q: 'error response shape', expected: ['api-errors'], kind: 'exact' },
  { q: 'tailwind dashboard', expected: ['ui-tailwind'], kind: 'exact' },
  { q: 'dark mode', expected: ['ui-theme'], kind: 'exact' },
  { q: 'contrast ratio', expected: ['ui-contrast'], kind: 'exact' },
  { q: 'listen port', expected: ['config-port'], kind: 'exact' },
  { q: 'environment variables', expected: ['config-env'], kind: 'exact' },
  { q: 'dates stored timezone', expected: ['config-utc', 'bug-timezone'], kind: 'exact' },
  { q: 'why are report days wrong', expected: ['bug-timezone'], kind: 'paraphrase' },
  { q: 'login refresh finished', expected: ['done-auth', 'auth-refresh'], kind: 'exact' },
  { q: 'installer before release', expected: ['pending-release'], kind: 'exact' },
  { q: 'caching repeated lookups', expected: ['arch-cache'], kind: 'paraphrase' },
  { q: 'swapping the embedding runtime', expected: ['arch-provider'], kind: 'paraphrase' },
  { q: 'what happens when the model server is offline', expected: ['search-fallback'], kind: 'paraphrase' },
  { q: 'how does hybrid ranking work', expected: ['search-hybrid'], kind: 'paraphrase' },
  { q: 'why was sqlite picked', expected: ['db-sqlite'], kind: 'paraphrase' },
];
