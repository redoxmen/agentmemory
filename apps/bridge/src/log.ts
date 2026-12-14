import { redact } from '@agentmemory/shared';

const debug = process.env.AGENTMEMORY_BRIDGE_DEBUG === '1';

/** Diagnostics go to stderr only. stdout carries the MCP protocol. */
export function log(message: string): void {
  process.stderr.write(`agentmemory-bridge: ${redact(message)}\n`);
}

export function logError(context: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  log(`${context}: ${redact(message)}`);
  if (debug && error instanceof Error && error.stack) {
    process.stderr.write(`${redact(error.stack)}\n`);
  }
}
