import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { EmbeddingProvider, EmbeddingSettings } from '@agentmemory/embeddings';
import { redact } from '@agentmemory/shared';
import { restrictPathToUser } from '@agentmemory/credentials';

export { redact };

export interface Config {
  dataDir: string;
  port: number;
  /** Default 4766, or an ephemeral port when the main port is 0. */
  mcpPort?: number;
  /** Default on. Set AGENTMEMORY_EMBEDDINGS=off or pass false. */
  embeddings?: boolean;
  /** Test seam: use this provider instead of the one from the settings. */
  embeddingProvider?: EmbeddingProvider;
  embeddingSettings?: Partial<EmbeddingSettings>;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const base = env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  const port = Number(env.AGENTMEMORY_PORT ?? 4765);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('AGENTMEMORY_PORT is not a valid port');
  const mcpPort = Number(env.AGENTMEMORY_MCP_PORT ?? 4766);
  if (!Number.isInteger(mcpPort) || mcpPort < 0 || mcpPort > 65535) {
    throw new Error('AGENTMEMORY_MCP_PORT is not a valid port');
  }
  return {
    dataDir: resolve(env.AGENTMEMORY_DATA_DIR ?? join(base, 'AgentMemory')), port, mcpPort,
    embeddings: env.AGENTMEMORY_EMBEDDINGS !== 'off',
  };
}

export function ensureDataDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/** Reads the admin token, creating it on first run. */
export function loadAdminToken(dataDir: string): string {
  const file = join(dataDir, 'admin-token');
  try {
    const token = readFileSync(file, 'utf8').trim();
    if (!/^am_admin_[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new Error(`${file} is damaged. Delete it to create a new token.`);
    }
    restrictPathToUser(file, false);
    return token;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const token = `am_admin_${randomBytes(32).toString('base64url')}`;
  writeFileSync(file, token, { mode: 0o600, flag: 'wx' });
  restrictPathToUser(file, false);
  return token;
}

export function writeAtomic(file: string, text: string): void {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, file);
  restrictPathToUser(file, false);
}

export type Log = (level: 'info' | 'error', message: string) => void;

export function createLog(dataDir: string): Log {
  const file = join(dataDir, 'backend.log');
  return (level, message) => {
    const line = `${new Date().toISOString()} ${level} ${redact(message)}\n`;
    process.stderr.write(line);
    try {
      if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > 5_000_000) renameSync(file, `${file}.1`);
      appendFileSync(file, line, { mode: 0o600 });
    } catch (error) {
      process.stderr.write(`Could not write log file: ${(error as Error).message}\n`);
    }
  };
}
