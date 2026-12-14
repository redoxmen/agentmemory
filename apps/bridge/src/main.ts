#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  CredentialError, dataDirFromEnv, readAgentCredential, saveAgentCredential,
} from '@agentmemory/credentials';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { VERSION, discoverBackend } from './backend';
import { BackendProxy, buildBridgeServer, describeAuthFailure } from './proxy';
import { log, logError } from './log';

const usage = `AgentMemory MCP stdio bridge ${VERSION}

Usage:
  agentmemory-bridge --agent <agent-id>
  agentmemory-bridge register --agent <agent-id>
  agentmemory-bridge config --agent <agent-id> [--client claude-desktop|claude-code|opencode]

The bridge reads and writes MCP on stdin/stdout. Diagnostics go to stderr.
The backend is discovered through %LOCALAPPDATA%\\AgentMemory\\runtime.json and
started when it is not running. Agent tokens stay in the credentials folder;
they are never part of a client configuration.

register reads the token from stdin, for example:
  type token.txt | agentmemory-bridge register --agent <agent-id>
`;

function flag(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

class FatalError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
    this.name = 'FatalError';
  }
}

/** Never call process.exit() while a transport or socket is closing: libuv aborts on Windows. */
function fail(message: string): never {
  throw new FatalError(message, message.startsWith('The agent id') ? 2 : 1);
}

function bridgeInvocation(agentId: string): { command: string; args: string[] } {
  const bridgeEntry = join(__dirname, 'bridge.cjs');
  const packagedNode = join(__dirname, '..', 'runtime', 'node.exe');
  // Use node.exe directly: Windows clients spawn without a shell and cannot run a .cmd file.
  if (existsSync(packagedNode)) return { command: packagedNode, args: [bridgeEntry, '--agent', agentId] };
  return { command: process.execPath, args: [bridgeEntry, '--agent', agentId] };
}

function printConfig(agentId: string, client: string): void {
  const invocation = bridgeInvocation(agentId);
  let config: unknown;
  if (client === 'opencode') {
    config = {
      mcp: {
        servers: {
          agentmemory: { type: 'local', command: [invocation.command, ...invocation.args] },
        },
      },
    };
  } else if (client === 'claude-code') {
    config = {
      mcpServers: { agentmemory: { type: 'stdio', ...invocation } },
    };
  } else if (client === 'claude-desktop') {
    config = { mcpServers: { agentmemory: invocation } };
  } else {
    throw new Error(`Unknown client "${client}". Use claude-desktop, claude-code or opencode.`);
  }
  process.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
}

async function readTokenFromStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    process.stderr.write('Paste the agent token, then press Enter. It is not written to the terminal history.\n');
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/, 1)[0]!.trim();
}

async function runMcp(agentId: string, dataDir: string): Promise<never> {
  let token: string;
  try {
    token = readAgentCredential(dataDir, agentId).token;
  } catch (error) {
    const message = error instanceof CredentialError ? error.message : 'The credential cannot be read.';
    fail(message);
  }

  const address = await discoverBackend(dataDir);
  const proxy = new BackendProxy(address, token);
  try {
    await proxy.start();
  } catch (error) {
    await proxy.close();
    fail(describeAuthFailure(error));
  }
  log(`Connected to AgentMemory at ${address.baseUrl} (MCP ${address.mcpUrl}).`);

  const handle = serveStdio(() => buildBridgeServer(proxy), {
    onerror: (error) => logError('MCP transport error', error),
  });

  let stopping = false;
  const stop = async (reason: string): Promise<never> => {
    if (stopping) return new Promise<never>(() => {});
    stopping = true;
    log(`Closing: ${reason}. The backend keeps running.`);
    await handle.close().catch(() => {});
    await proxy.close().catch(() => {});
    // Let the event loop drain instead of forcing process.exit(), which can abort in libuv.
    process.exitCode = 0;
    return new Promise<never>(() => {});
  };

  process.stdin.once('end', () => void stop('stdin closed'));
  process.once('SIGINT', () => void stop('SIGINT'));
  process.once('SIGTERM', () => void stop('SIGTERM'));
  // The transport and the HTTP client hold the process open. Never resolve.
  return new Promise<never>(() => {});
}

async function main(): Promise<never | void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(usage);
    return;
  }
  let mode: 'serve' | 'register' | 'config' = 'serve';
  if (args[0] === 'register' || args[0] === 'config') mode = args.shift() as 'register' | 'config';

  const agentId = flag(args, '--agent');
  if (!agentId) fail('Missing --agent <agent-id>.');
  const dataDir = dataDirFromEnv();

  if (mode === 'config') {
    try {
      printConfig(agentId, flag(args, '--client') ?? 'claude-desktop');
    } catch (error) {
      fail(error instanceof Error ? error.message : 'The configuration could not be created.');
    }
    return;
  }

  if (mode === 'register') {
    const token = await readTokenFromStdin();
    try {
      const file = saveAgentCredential(dataDir, agentId, token);
      process.stderr.write(`agentmemory-bridge: credential saved for agent ${agentId} at ${file}\n`);
    } catch (error) {
      const message = error instanceof CredentialError ? error.message : 'The credential could not be saved.';
      fail(message);
    }
    return;
  }

  await runMcp(agentId, dataDir);
}

process.on('uncaughtException', (error) => {
  logError('Unexpected error', error);
  process.exitCode = 1;
});
process.on('unhandledRejection', (error) => {
  logError('Unexpected error', error);
  process.exitCode = 1;
});

main().catch((error: unknown) => {
  if (error instanceof FatalError) {
    process.stderr.write(`agentmemory-bridge: ${error.message}\n\n${usage}`);
    process.exitCode = error.code;
    return;
  }
  logError('Unexpected error', error);
  process.exitCode = 1;
});
