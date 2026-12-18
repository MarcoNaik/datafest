# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` (`main`) | Yes |

## Reporting a Vulnerability

Do not open public GitHub issues, pull requests, or discussions for security vulnerabilities.

Report vulnerabilities privately through GitHub Security Advisories:

- [Report a vulnerability on MarcoNaik/datafest](https://github.com/MarcoNaik/datafest/security/advisories/new)

Include:

1. A description of the vulnerability and its impact (authentication bypass, tenant isolation failure, SSRF, XSS, SQL injection, webhook forgery, or token leak).
2. Reproduction steps, minimal proof-of-concept request or script, and affected package or endpoint.
3. Affected version or commit SHA and any suggested remediation.

## Response Timeline

- **Acknowledgment**: Within 48 hours of submission.
- **Triage and assessment**: Within 7 days, including severity classification and remediation plan.
- **Patch and advisory**: Coordinated disclosure once a fix lands on `main`.

## Security Boundaries in Scope

DataFest enforces several defense-in-depth boundaries that belong in scope for security reports:

- Outbound SSRF guards (`@datafest/sdk/ssrf` and `@datafest/adapter-convex/node`) for webhook targets and external connectors.
- Fail-closed proxy IP header trust (`DATAFEST_TRUST_PROXY_HEADERS` and `DATAFEST_TRUSTED_PROXIES`).
- `dfst_*` API token scope ceilings, website isolation, and SHA-256 token digest storage.
- OAuth 2.1 S256 PKCE flow, refresh-token replay revocation, and `confirm` plus `idempotencyKey` write gates.
- Payment webhook HMAC/timestamp signature verification across all eight supported providers.
- CSV formula injection neutralization (`sanitizeCsvCell`) and path/metadata PII redaction.
