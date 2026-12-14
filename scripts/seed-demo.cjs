// Seeds a temporary demo instance for documentation screenshots.
const base = 'http://127.0.0.1:' + (process.env.DEMO_PORT ?? '4865');
const token = require('node:fs').readFileSync(process.env.DEMO_TOKEN_FILE, 'utf8').trim();

async function api(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
}

(async () => {
  const project = await api('POST', '/api/v1/projects', {
    name: 'Atlas Web',
    description: 'Customer portal rebuild. React frontend, Fastify API, SQLite storage.',
    folderPath: 'E:/work/atlas-web',
    techStack: ['TypeScript', 'React', 'Fastify', 'SQLite'],
  });
  const p = project.id;

  const memories = [
    ['project_overview', 'Atlas Web is the customer portal rebuild. It replaces the legacy PHP portal and keeps the same public URLs.', 5],
    ['architecture', 'The frontend is React 19 with Vite. The API is Fastify 5 and talks to SQLite through better-sqlite3. All routes live under /api/v1.', 4],
    ['technical_decision', 'Search uses SQLite FTS5 for keywords and sqlite-vec for embeddings. Hybrid search merges both ranks and falls back to keyword when the model is offline.', 4],
    ['user_requirement', 'The portal must work offline on the internal network. No page may load a remote script or font.', 5],
    ['bug_fix', 'The session cookie was dropped on the login redirect because the SameSite value was Lax. Set it to Strict and the redirect now keeps the session.', 3],
    ['configuration', 'The API listens on 127.0.0.1:8080 in development. Set ATLAS_PORT to change it.', 2],
  ];
  for (const [category, content, importance] of memories) {
    await api('POST', `/api/v1/projects/${p}/memories`, { category, content, importance });
  }

  await api('POST', `/api/v1/projects/${p}/tasks`, {
    title: 'Add invoice export', description: 'CSV export for the billing page.', status: 'in_progress', priority: 4,
  });
  await api('POST', `/api/v1/projects/${p}/tasks`, {
    title: 'Write accessibility audit', description: 'Check keyboard navigation and contrast on every page.', status: 'todo', priority: 3,
  });
  await api('POST', `/api/v1/projects/${p}/tasks`, {
    title: 'Remove legacy PHP templates', description: 'Delete templates after the last route is migrated.', status: 'todo', priority: 2,
  });
  await api('POST', `/api/v1/projects/${p}/tasks`, {
    title: 'Set up staging deploy', description: 'Nightly deploy to the staging host.', status: 'done', priority: 3,
  });

  await api('POST', `/api/v1/projects/${p}/decisions`, {
    title: 'Keep SQLite instead of Postgres',
    decision: 'Continue with SQLite in WAL mode for the portal database.',
    reason: 'The portal serves one team and stays under 2 GB. SQLite removes a service and a network hop.',
  });
  await api('POST', `/api/v1/projects/${p}/decisions`, {
    title: 'Use the platform session cookie',
    decision: 'Use the signed HttpOnly session cookie from the platform gateway.',
    reason: 'It keeps one login for every internal tool and avoids a second user table.',
  });

  await api('POST', `/api/v1/projects/${p}/checkpoints`, {
    title: 'Portal shell and login complete',
    summary: 'The application shell, routing and login flow are complete. Invoice export is next.',
    objective: 'Ship the customer portal with the existing login.',
    completedWork: ['Built the React shell and routing', 'Connected the platform session cookie', 'Passed the login redirect bug fix'],
    pendingWork: ['Add invoice export', 'Write accessibility audit'],
    blockers: ['Staging host needs a TLS certificate'],
    nextAction: 'Implement the invoice CSV export on the billing page.',
    changedFiles: [{ path: 'src/app/App.tsx', change: 'added routes' }, { path: 'src/api/session.ts', change: 'cookie fix' }],
    tests: [{ name: 'npm test', result: 'passed' }],
  });

  const agent = await api('POST', '/api/v1/agents', {
    name: 'claude-code',
    description: 'Claude Code session on the portal repository.',
    permissions: [{ projectId: p, permission: 'write' }],
  });
  await api('POST', `/api/v1/projects/${p}/handovers`, {});
  console.log(JSON.stringify({ projectId: p, agentId: agent.agent.id }));
})().catch((error) => { console.error(error); process.exit(1); });
