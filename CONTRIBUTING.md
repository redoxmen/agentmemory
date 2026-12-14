# Contributing to AgentMemory

Thanks for your interest. This project is a local-first tool, so correctness and
data safety matter more than feature count.

## Before you start

- Open an issue for a large change or a new feature.
- Do not include secrets, personal data, databases or logs in an issue or a pull request.
- For security problems, follow [SECURITY.md](SECURITY.md).

## Setup

```bash
npm ci
npm run check
```

See [docs/development.md](docs/development.md) for the full setup, including Rust,
MSVC and the installer build.

## Pull requests

1. Branch from `main`.
2. Keep the change focused.
3. Add or update tests for backend behaviour.
4. Run `npm run check`.
5. Describe what changed, why, and what you verified.
6. Do not bump the version; the maintainer does that at release time.

## Code rules

- TypeScript strict mode.
- Validate every external input with Zod.
- Keep secrets out of logs, URLs, config examples and process arguments.
- Never render untrusted text as HTML.
- Do not add a dependency without a reason.
- Preserve existing user data. An upgrade must never delete memories, checkpoints
  or credentials.
- Do not add a remote service without a design discussion.

## Commit messages

Write one short sentence that says why the change exists. Use the imperative mood.

## Tests

| Change area | Test to run |
|---|---|
| Backend or core | `npm test` |
| Dashboard | `npm run test:dashboard` |
| Packaging | PowerShell `.\scripts\verify-win.ps1` |
| MCP | `npm run verify:stdio` |

## Documentation

Update `README.md` and the matching file in `docs/` when behaviour changes. If a
feature is not verified, say so.

## Code of conduct

All participation is covered by [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
