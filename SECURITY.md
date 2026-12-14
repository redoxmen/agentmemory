# Security policy

## Supported versions

| Version | Supported |
|---|---|
| 1.0.x | Yes |
| 0.x | No |

## Report a vulnerability

Do not open a public issue.

Use GitHub private vulnerability reporting on
`https://github.com/redoxmen/agentmemory/security/advisories/new`, or contact the
maintainer through the GitHub profile `@redoxmen`.

Include:

- the version and the installer or source build
- the steps to reproduce
- the impact you expect
- any suggested fix

You will get a reply as soon as possible. Please allow time for a fix before public
disclosure.

## Scope

In scope:

- Admin or agent authentication bypass.
- Cross-project data access.
- Token disclosure in UI, logs, configuration or process arguments.
- Host or origin check bypass.
- Arbitrary file write or path escape.
- Remote code execution through MCP input.
- Installer or update tampering.

Out of scope:

- An attacker who already runs code as the same Windows user. That attacker can read
  the data folder by design.
- Missing encryption at rest on a disk without full-disk encryption.
- SmartScreen warnings for an unsigned installer.
- Denial of service by taking the local ports.

## Design limits

The trust boundary is the Windows user account. The local servers bind to
`127.0.0.1` and reject browser origins. The database and backups are not encrypted.
See [docs/security.md](docs/security.md).
