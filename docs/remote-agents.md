# Remote agents

## Status: not implemented

AgentMemory v1.0.0 has **no remote access**. The repository contains no remote
gateway, connector, relay, tunnel or hosted MCP endpoint. All connections are local
to the Windows computer.

This page exists so the absence is explicit. Do not configure a cloud agent to reach
a local database; it cannot work.

## What a remote feature would need

A future remote gateway is a separate service with its own design. It would need at
least:

1. **A public MCP endpoint** that a cloud agent can reach over TLS.
2. **Separate authentication** for remote clients, not the local admin token.
3. **A connector** on the desktop that makes an outbound connection to the gateway.
4. **Project scoping and rate limits** at the edge.
5. **A clear data-flow policy** because project text would leave the computer.
6. **Key management** for gateway signing keys, kept out of the repository.

None of these components exist today.

## What is true today

- Both HTTP servers bind to `127.0.0.1`.
- Host and Origin checks reject non-local requests.
- The bridge only talks to a local backend.
- There is no account, cloud sync or telemetry.

## If you need access from another machine

These are not supported release features. They are listed so you know the limits:

- Run the agent on the same computer as AgentMemory.
- Use a remote desktop session to that computer.
- A self-managed SSH tunnel is possible in principle, but it is untested, unsupported
  and not secured by AgentMemory. The host check will reject a tunnel that changes
  the `Host` header.

## Roadmap

Remote connectivity is on the roadmap as a separate, opt-in feature. It is not part
of v1.0.0 and no date is promised. Any future remote mode must keep local-only
working with no account.
