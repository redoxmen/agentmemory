import { AppError, redact } from '@agentmemory/shared';
import type {
  CheckpointService, DecisionService, HandoverService, MemoryService, ProjectService,
  ResumeService, TaskService,
} from '@agentmemory/core';
import type { ResumeContext, SearchRequest } from '@agentmemory/shared';

export interface McpAgentContext {
  agent: { id: string; name: string };
  canRead(projectId: string): boolean;
  canWrite(projectId: string): boolean;
  projects: ProjectService;
  memories: MemoryService;
  tasks: TaskService;
  decisions: DecisionService;
  checkpoints: CheckpointService;
  handovers: HandoverService;
  resume: (projectId: string, input: unknown) => Promise<ResumeContext>;
  search(projectId: string, input: SearchRequest): Promise<unknown>;
  /** Queues a vector for a memory this agent wrote. Optional: the worker also sweeps. */
  syncMemory?(memoryId: string): void;
  event(event: {
    projectId: string | null; kind: 'tool' | 'resource' | 'prompt'; name: string;
    durationMs: number; requestBytes: number; responseBytes: number;
    success: boolean; error: string | null;
  }): void;
  log(level: 'info' | 'error', message: string): void;
}

export interface McpTextResult {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

/** A failure the caller caused. Its message is safe to show to the agent. */
export class McpToolError extends Error {}

const bytes = (value: unknown): number => {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '');
  } catch {
    return 0;
  }
};

const messageOf = (error: unknown): string => {
  if (error instanceof McpToolError) return error.message;
  if (error instanceof AppError) return `${error.code}: ${error.message}`;
  if ((error as { name?: string }).name === 'ZodError') {
    const issue = (error as { issues?: { message: string }[] }).issues?.[0];
    return `invalid: ${issue?.message ?? 'input does not match the schema'}`;
  }
  return 'internal_error';
};

export function requireRead(ctx: McpAgentContext, projectId: string): void {
  if (!ctx.canRead(projectId)) {
    throw new McpToolError('permission_denied: this agent cannot read this project');
  }
}

export function requireWrite(ctx: McpAgentContext, projectId: string): void {
  if (!ctx.canWrite(projectId)) {
    throw new McpToolError('permission_denied: this agent cannot write to this project');
  }
}

export const text = (value: unknown): McpTextResult => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

/**
 * Runs one tool, resource or prompt body. Every exit path records one event:
 * name, duration, sizes, success and a cleaned error. Arguments and results
 * are never stored.
 */
export async function guarded(
  ctx: McpAgentContext,
  kind: 'tool' | 'resource' | 'prompt',
  name: string,
  projectId: string | null,
  input: unknown,
  body: () => Promise<McpTextResult> | McpTextResult,
): Promise<McpTextResult> {
  const started = Date.now();
  let result: McpTextResult;
  try {
    result = await body();
  } catch (error) {
    const message = messageOf(error);
    const detail = error instanceof Error ? redact(error.message).slice(0, 500) : null;
    if (message === 'internal_error') {
      ctx.log('error', `${name} failed: ${redact(error instanceof Error ? error.stack ?? error.message : String(error))}`);
    }
    result = { content: [{ type: 'text', text: message }], isError: true };
    ctx.event({
      projectId, kind, name, durationMs: Date.now() - started,
      requestBytes: bytes(input), responseBytes: 0, success: false,
      error: detail ?? message,
    });
    return result;
  }
  ctx.event({
    projectId, kind, name, durationMs: Date.now() - started,
    requestBytes: bytes(input), responseBytes: bytes(result.content.map((part) => part.text).join('')),
    success: result.isError !== true, error: result.isError ? result.content[0]?.text.slice(0, 500) ?? null : null,
  });
  return result;
}
