import { Client, ProtocolError, SdkHttpError, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Server } from '@modelcontextprotocol/server';
import type { BackendAddress } from './backend';
import { logError, log } from './log';
import { VERSION } from './backend';

const AUTH_MESSAGE =
  'AgentMemory rejected the agent credential. The agent may be revoked or the stored token may be stale. ' +
  'Run agentmemory-bridge register --agent <agent-id> with a current token.';
const UNAVAILABLE_MESSAGE =
  'The AgentMemory backend is not available. It may have stopped. Start AgentMemory and retry.';
const INVALID_MESSAGE = 'AgentMemory could not accept the request parameters.';
const FAILED_MESSAGE = 'AgentMemory could not complete the request.';

/** Proxies MCP requests to the local HTTP MCP endpoint with the agent's token. */
export class BackendProxy {
  private client: Client | null = null;
  private connecting: Promise<Client> | null = null;
  private closed = false;

  constructor(private readonly address: BackendAddress, private readonly token: string) {}

  async start(): Promise<void> {
    await this.connect();
  }

  async close(): Promise<void> {
    this.closed = true;
    const client = this.client;
    this.client = null;
    if (client) await client.close().catch(() => {});
  }

  async forward<T>(call: (client: Client) => Promise<T>): Promise<T> {
    if (this.closed) throw new Error(UNAVAILABLE_MESSAGE);
    try {
      return await call(await this.ensure());
    } catch (error) {
      if (isAuthError(error)) {
        logError('The backend rejected the credential', error);
        throw new Error(AUTH_MESSAGE);
      }
      if (error instanceof ProtocolError) {
        // Safe, already-shaped protocol errors (for example unknown resource).
        throw new Error(error.message);
      }
      if (error instanceof SyntaxError || (error as { name?: string })?.name === 'ZodError') {
        throw new Error(INVALID_MESSAGE);
      }
      logError('The backend request failed', error);
      this.drop();
      throw new Error(UNAVAILABLE_MESSAGE);
    }
  }

  private async ensure(): Promise<Client> {
    if (this.client) return this.client;
    this.connecting ??= this.connect().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private async connect(): Promise<Client> {
    if (this.closed) throw new Error(UNAVAILABLE_MESSAGE);
    const transport = new StreamableHTTPClientTransport(new URL(this.address.mcpUrl), {
      requestInit: { headers: { authorization: `Bearer ${this.token}` } },
    });
    const client = new Client(
      { name: 'agentmemory-bridge', version: VERSION },
      { versionNegotiation: { mode: 'auto' } },
    );
    client.onclose = () => {
      if (this.client === client) this.client = null;
    };
    try {
      await client.connect(transport);
    } catch (error) {
      await client.close().catch(() => {});
      throw error;
    }
    if (this.closed) {
      await client.close().catch(() => {});
      throw new Error(UNAVAILABLE_MESSAGE);
    }
    this.client = client;
    return client;
  }

  private drop(): void {
    const client = this.client;
    this.client = null;
    if (client) void client.close().catch(() => {});
  }
}

function isAuthError(error: unknown): boolean {
  if (error instanceof SdkHttpError) {
    const status = (error as unknown as { status?: number; statusCode?: number }).status ??
      (error as unknown as { statusCode?: number }).statusCode;
    if (status === 401 || status === 403) return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /\b(401|403)\b|unauthorized|invalid[_-]?token/i.test(message);
}

const instructions =
  'AgentMemory provides persistent project memory shared by coding agents. ' +
  'Call list_projects first to find the project id, then use resume_project to load the current state. ' +
  'Save durable discoveries, decisions and bug fixes with save_memory, and create a checkpoint before you hand work over.';

/** A low-level server that exposes only the MCP primitives, never admin routes. */
export function buildBridgeServer(proxy: BackendProxy): Server {
  const server = new Server(
    { name: 'agentmemory', version: VERSION },
    { capabilities: { tools: {}, resources: {}, prompts: {} }, instructions },
  );

  server.setRequestHandler('tools/list', (request) =>
    proxy.forward((client) => client.listTools(request.params)));
  server.setRequestHandler('tools/call', (request) =>
    proxy.forward((client) => client.callTool(request.params)));
  server.setRequestHandler('resources/list', (request) =>
    proxy.forward((client) => client.listResources(request.params)));
  server.setRequestHandler('resources/templates/list', (request) =>
    proxy.forward((client) => client.listResourceTemplates(request.params)));
  server.setRequestHandler('resources/read', (request) =>
    proxy.forward((client) => client.readResource(request.params)));
  server.setRequestHandler('prompts/list', (request) =>
    proxy.forward((client) => client.listPrompts(request.params)));
  server.setRequestHandler('prompts/get', (request) =>
    proxy.forward((client) => client.getPrompt(request.params)));

  return server;
}

export function describeAuthFailure(error: unknown): string {
  if (isAuthError(error)) return AUTH_MESSAGE;
  log(`Could not connect to the MCP endpoint: ${error instanceof Error ? error.message : String(error)}`);
  return UNAVAILABLE_MESSAGE;
}
