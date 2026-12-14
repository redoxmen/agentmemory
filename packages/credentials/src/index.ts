import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';

/** Agent ids are not secret. They are restricted to keep them safe as file names. */
export const AGENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,100}$/;
/** Same shape that AgentService issues: am_agent_<12>_<43>. */
export const AGENT_TOKEN_PATTERN = /^am_agent_[A-Za-z0-9_-]{12}_[A-Za-z0-9_-]{43}$/;

export type CredentialErrorCode = 'invalid_agent_id' | 'missing' | 'damaged';

export class CredentialError extends Error {
  constructor(message: string, readonly code: CredentialErrorCode) {
    super(message);
    this.name = 'CredentialError';
  }
}

export interface AgentCredential {
  agentId: string;
  token: string;
  createdAt: string;
}

/** Mirrors loadConfig: AGENTMEMORY_DATA_DIR, then %LOCALAPPDATA%\AgentMemory. */
export function dataDirFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.LOCALAPPDATA ?? join(homedir(), '.local', 'share');
  return resolve(env.AGENTMEMORY_DATA_DIR ?? join(base, 'AgentMemory'));
}

export function credentialsDir(dataDir: string): string {
  return join(dataDir, 'credentials');
}

export function credentialFile(dataDir: string, agentId: string): string {
  if (!AGENT_ID_PATTERN.test(agentId)) {
    throw new CredentialError('The agent id is not valid.', 'invalid_agent_id');
  }
  return join(credentialsDir(dataDir), `${agentId}.json`);
}

/**
 * Saves one credential file per agent. The token is never written anywhere
 * else. On Windows the folder and file are restricted to the current user on a
 * best-effort basis; failure is not fatal because the data folder already
 * inherits the user's profile permissions.
 */
export function saveAgentCredential(dataDir: string, agentId: string, token: string): string {
  if (!AGENT_TOKEN_PATTERN.test(token)) {
    throw new CredentialError('The agent token is not valid.', 'damaged');
  }
  const dir = credentialsDir(dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  restrictPathToUser(dir, true);
  const file = credentialFile(dataDir, agentId);
  const temp = `${file}.${process.pid}.tmp`;
  const credential: AgentCredential = { agentId, token, createdAt: new Date().toISOString() };
  try {
    writeFileSync(temp, `${JSON.stringify(credential, null, 2)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
  restrictPathToUser(file, false);
  return file;
}

export function readAgentCredential(dataDir: string, agentId: string): AgentCredential {
  const file = credentialFile(dataDir, agentId);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CredentialError(
        `No credential is stored for agent "${agentId}". Create the agent in AgentMemory, or run register with its token.`,
        'missing',
      );
    }
    throw new CredentialError(
      `The credential for agent "${agentId}" cannot be read: ${(error as NodeJS.ErrnoException).code ?? 'unknown error'}.`,
      'damaged',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CredentialError(`The credential for agent "${agentId}" is damaged. Register the agent again.`, 'damaged');
  }
  const value = parsed as Partial<AgentCredential> | null;
  if (
    !value || typeof value !== 'object' ||
    value.agentId !== agentId ||
    typeof value.token !== 'string' ||
    !AGENT_TOKEN_PATTERN.test(value.token)
  ) {
    throw new CredentialError(`The credential for agent "${agentId}" is damaged. Register the agent again.`, 'damaged');
  }
  return {
    agentId,
    token: value.token,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  };
}

/** Windows ACL: remove inheritance and grant only the current user. Best effort. */
export function restrictPathToUser(path: string, directory: boolean): void {
  if (process.platform !== 'win32') return;
  try {
    const user = userInfo().username;
    if (!user) return;
    // /inheritance:r removes inherited entries so only this user is granted access.
    execFileSync('icacls', [path, '/inheritance:r', '/grant:r', `${user}:F`], {
      windowsHide: true,
      stdio: 'ignore',
    });
    // A file or folder is now owned only by this user. Nothing else to do.
  } catch {
    // Best effort only. The data folder is already inside the user's profile.
  }
}
