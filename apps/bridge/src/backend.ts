import { spawn } from 'node:child_process';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log';

export const VERSION = '1.0.0';

export interface RuntimeInfo {
  pid: number;
  port: number;
  mcpPort: number;
  instanceSecret: string;
  version: string;
}

export interface BackendAddress {
  baseUrl: string;
  mcpUrl: string;
  port: number;
  mcpPort: number;
  instanceSecret: string;
}

export class BackendError extends Error {
  constructor(message: string, readonly code: 'unavailable' | 'port_in_use' | 'start_failed') {
    super(message);
    this.name = 'BackendError';
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const startupTimeoutMs = () => {
  const value = Number(process.env.AGENTMEMORY_BRIDGE_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(value) && value >= 1_000 ? value : 20_000;
};

/** Reads and structurally validates runtime.json. A stale file is simply ignored. */
export function readRuntimeInfo(dataDir: string): RuntimeInfo | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dataDir, 'runtime.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const port = value.port;
  const mcpPort = value.mcpPort;
  const pid = value.pid;
  const secret = value.instanceSecret;
  if (
    !Number.isInteger(pid) || (pid as number) <= 0 ||
    !Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535 ||
    !Number.isInteger(mcpPort) || (mcpPort as number) < 1 || (mcpPort as number) > 65535 ||
    typeof secret !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(secret) ||
    typeof value.version !== 'string'
  ) {
    return null;
  }
  return {
    pid: pid as number,
    port: port as number,
    mcpPort: mcpPort as number,
    instanceSecret: secret,
    version: value.version,
  };
}

async function getJson(url: string, timeoutMs: number): Promise<unknown | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error' });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

async function healthy(baseUrl: string): Promise<boolean> {
  const body = (await getJson(`${baseUrl}/api/v1/health`, 1_500)) as { ok?: unknown } | null;
  return body?.ok === true;
}

/** Challenge-response. The agent token is not sent here, and never before this succeeds. */
async function identityMatches(baseUrl: string, instanceSecret: string): Promise<boolean> {
  const nonce = randomBytes(18).toString('base64url');
  const body = (await getJson(`${baseUrl}/api/v1/identity?nonce=${nonce}`, 1_500)) as
    | { signature?: unknown }
    | null;
  if (!body || typeof body.signature !== 'string' || !/^[0-9a-f]{64}$/.test(body.signature)) return false;
  const expected = createHmac('sha256', instanceSecret).update(nonce).digest();
  const actual = Buffer.from(body.signature, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/**
 * Finds the running backend, or starts the sibling backend entry once and waits
 * for a bounded time. The named-pipe lock in the backend makes simultaneous
 * starts safe: losers exit with code 3 and this loop keeps polling.
 */
export async function discoverBackend(dataDir: string): Promise<BackendAddress> {
  const deadline = Date.now() + startupTimeoutMs();
  let launched = false;
  let exitCode: number | null | undefined;
  const backendEntry = join(__dirname, 'backend.cjs');

  const launch = () => {
    if (!existsSync(backendEntry)) {
      throw new BackendError(
        'The AgentMemory backend program is missing next to the bridge. Reinstall AgentMemory.',
        'start_failed',
      );
    }
    log('Starting the AgentMemory backend...');
    const child = spawn(process.execPath, [backendEntry], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: process.env,
    });
    child.once('exit', (code) => {
      exitCode = code;
    });
    child.once('error', () => {
      exitCode = -1;
    });
    child.unref();
  };

  while (Date.now() < deadline) {
    if (exitCode === 4) {
      throw new BackendError(
        'AgentMemory could not start because its ports are in use. Close the program that uses port 4765 or 4766, then retry.',
        'port_in_use',
      );
    }
    if (exitCode === 1 || exitCode === 0 || exitCode === -1) {
      throw new BackendError(
        'The AgentMemory backend stopped while starting. Check %LOCALAPPDATA%\\AgentMemory\\backend.log.',
        'start_failed',
      );
    }

    const runtime = readRuntimeInfo(dataDir);
    if (runtime) {
      const baseUrl = `http://127.0.0.1:${runtime.port}`;
      if (await healthy(baseUrl)) {
        if (await identityMatches(baseUrl, runtime.instanceSecret)) {
          return {
            baseUrl,
            mcpUrl: `http://127.0.0.1:${runtime.mcpPort}/mcp`,
            port: runtime.port,
            mcpPort: runtime.mcpPort,
            instanceSecret: runtime.instanceSecret,
          };
        }
        log('The backend at runtime.json did not answer the identity challenge.');
      }
    }

    if (!launched) {
      launched = true;
      launch();
    }
    await sleep(250);
  }

  throw new BackendError(
    'The AgentMemory backend did not become ready in time. Check %LOCALAPPDATA%\\AgentMemory\\backend.log.',
    'unavailable',
  );
}

export async function backendHealthy(address: BackendAddress): Promise<boolean> {
  return healthy(address.baseUrl);
}
