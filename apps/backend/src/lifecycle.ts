import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import { closeDatabase, openDatabase } from '@agentmemory/database';
import { AgentService, ProjectService, MemoryService } from '@agentmemory/core';
import { createProvider, EmbeddingRuntime, loadEmbeddingSettings } from '@agentmemory/embeddings';
import { createLog, ensureDataDir, loadAdminToken, writeAtomic, type Config } from './files';
import { buildMcpApp } from './mcp';
import { createSearch } from './search';
import { buildServer, VERSION } from './server';

export class AlreadyRunningError extends Error {}

/**
 * One backend per data folder. Windows uses a named pipe, which the OS removes
 * when the process dies, so a crash never leaves a stale lock.
 */
export async function acquireInstanceLock(dataDir: string): Promise<Server> {
  const windows = process.platform === 'win32';
  const id = createHash('sha256').update(windows ? dataDir.toLowerCase() : dataDir).digest('hex').slice(0, 24);
  const address = windows ? `\\\\.\\pipe\\agentmemory-${id}` : join(dataDir, 'instance.sock');
  const listen = () =>
    new Promise<Server>((resolve, reject) => {
      const server = createServer((socket) => socket.end());
      server.once('error', reject);
      server.listen(address, () => resolve(server));
    });
  try {
    return await listen();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
    if (windows || (await isAlive(address))) throw new AlreadyRunningError('AgentMemory is already running');
    rmSync(address, { force: true }); // left over from a crash (not Windows)
    return listen();
  }
}

const isAlive = (address: string) =>
  new Promise<boolean>((resolve) => {
    const socket = connect(address, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });

export async function startBackend(config: Config, drainMs = 5000) {
  ensureDataDir(config.dataDir);
  const lock = await acquireInstanceLock(config.dataDir);
  const releaseLock = () => new Promise<void>((resolve) => lock.close(() => resolve()));
  const log = createLog(config.dataDir);
  const runtimeFile = join(config.dataDir, 'runtime.json');
  let db: ReturnType<typeof openDatabase> | undefined;
  let app: Awaited<ReturnType<typeof buildServer>> | undefined;
  let mcpApp: ReturnType<typeof buildMcpApp> | undefined;
  try {
    db = openDatabase(join(config.dataDir, 'agentmemory.db'));
    const adminToken = loadAdminToken(config.dataDir);
    const instanceSecret = randomBytes(32).toString('base64url');
    const agents = new AgentService(db);
    let stopping: Promise<void> | undefined;
    let markStopped: () => void = () => {};
    const stopped = new Promise<void>((resolve) => (markStopped = resolve));

    let embeddings: EmbeddingRuntime | undefined;
    const stop = (reason: string): Promise<void> =>
      (stopping ??= (async () => {
        log('info', `Stopping: ${reason}`);
        const force = setTimeout(() => app?.server.closeAllConnections(), drainMs);
        try {
          await embeddings?.stop();
          await mcpApp?.close();
          await app?.close();
        } finally {
          clearTimeout(force);
          closeDatabase(db!);
          rmSync(runtimeFile, { force: true });
          await releaseLock();
          log('info', 'Stopped');
          markStopped();
        }
      })());

    if (config.embeddings !== false) {
      try {
        const settings = { ...loadEmbeddingSettings(), ...config.embeddingSettings };
        const provider = config.embeddingProvider ?? createProvider(settings);
        embeddings = new EmbeddingRuntime({ db, provider, settings, log: (level, message) => log(level, message) });
      } catch (error) {
        // A bad setting must not stop memories or keyword search from working.
        log('error', `Embeddings are off: ${(error as Error).message}`);
      }
    }
    const projects = new ProjectService(db);
    const memories = new MemoryService(db, projects);
    const search = createSearch(memories, embeddings);
    app = buildServer({
      db, dataDir: config.dataDir, agents, adminToken, instanceSecret, log, embeddings,
      onShutdownRequest: () => {
        stop('shutdown request').catch((error: Error) => {
          log('error', `Shutdown failed: ${error.message}`);
          process.exitCode = 1;
        });
      },
    });
    mcpApp = buildMcpApp({
      db, agents, search, log, syncMemory: (memoryId) => embeddings?.syncMemory(memoryId),
    });
    await app.listen({ host: '127.0.0.1', port: config.port });
    const mcpPortWanted = config.mcpPort ?? (config.port === 0 ? 0 : 4766);
    await mcpApp.listen({ host: '127.0.0.1', port: mcpPortWanted });
    embeddings?.start();
    const address = app.server.address();
    const port = typeof address === 'object' && address ? address.port : config.port;
    const mcpAddress = mcpApp.server.address();
    const mcpPort = typeof mcpAddress === 'object' && mcpAddress ? mcpAddress.port : mcpPortWanted;
    writeAtomic(runtimeFile, JSON.stringify({ pid: process.pid, port, mcpPort, instanceSecret, version: VERSION }));
    log('info', `Listening on 127.0.0.1:${port}; MCP on 127.0.0.1:${mcpPort}`);
    return {
      port, mcpPort, adminToken, stop, stopped, log, embeddings, agents,
      readRuntime: () => JSON.parse(readFileSync(runtimeFile, 'utf8')),
    };
  } catch (error) {
    await mcpApp?.close().catch(() => {});
    await app?.close().catch(() => {});
    if (db) closeDatabase(db);
    await releaseLock();
    throw error;
  }
}
