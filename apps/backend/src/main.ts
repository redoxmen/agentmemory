import { loadConfig, redact } from './files';
import { AlreadyRunningError, startBackend } from './lifecycle';

// Exit codes: 0 normal stop, 1 failure, 3 already running, 4 port in use.
async function main(): Promise<void> {
  const config = loadConfig();
  const backend = await startBackend(config);
  const onSignal = (signal: string) => {
    backend.stop(signal).catch((error: Error) => {
      backend.log('error', `Shutdown failed: ${error.message}`);
      process.exit(1);
    });
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(signal, () => onSignal(signal));
  process.on('uncaughtException', (error) => {
    backend.log('error', `Crash: ${error.stack ?? error.message}`);
    process.exit(1);
  });
}

main().catch((error: NodeJS.ErrnoException) => {
  if (error instanceof AlreadyRunningError) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 3;
  } else if (error.code === 'EADDRINUSE') {
    process.stderr.write('The port is already used by another program. Set AGENTMEMORY_PORT to change it.\n');
    process.exitCode = 4;
  } else {
    process.stderr.write(`${redact(error.stack ?? error.message)}\n`);
    process.exitCode = 1;
  }
});
