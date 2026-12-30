# Security Policy

## Supported Scope

During preview, include the ZIP checksum and omit private backups and logs.
Security reports are accepted for the current `main` branch of TSim/VellumOS.

## Reporting a vulnerability

[Report a vulnerability privately on GitHub](https://github.com/pazuzu216/VellumOS/security/advisories/new).
Do not post suspected vulnerabilities in public issues.

Please include:

- affected component, endpoint, app or protocol;
- steps to reproduce;
- expected impact;
- whether authentication, SL/admin access or a specific room/game setup is
  required;
- any logs or proof-of-concept payloads that do not expose private user data.

Expected response target:

- acknowledgement within 7 days;
- triage/update within 14 days;
- coordinated fix or mitigation plan when the issue is confirmed.

## Disclosure

Please allow time for a fix before public disclosure. If a vulnerability affects
private runtime secrets, user files, entropy proofs, dice privacy, WebSocket
relay routing or admin-only controls, coordinated disclosure is especially
important because deployments may be small self-hosted installations.

## Security Boundaries

The standalone security boundaries are summarized below. Deployment and
private-storage precautions are in the
[Windows installation guide](docs/vellumos-install-windows.md).

- browser users authenticate through TSim sessions;
- SL/admin-only actions are guarded server-side;
- WebSocket connections require a valid session cookie;
- entropy agents authenticate with registered Ed25519 keys and receive only
  hash-only roll requests;
- proof APIs return full or redacted proofs based on roll visibility.

## Out Of Scope

The following are normally out of scope unless they lead to a server-side
security issue:

- denial of service from running intentionally huge local builds/tests;
- vulnerabilities in user-supplied ROMs, PDFs, documents or media files;
- local compromise of a user's machine or browser profile;
- issues caused by intentionally publishing private `config.json`, user data,
  keys or runtime folders.
