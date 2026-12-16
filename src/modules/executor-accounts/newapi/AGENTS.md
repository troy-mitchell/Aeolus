# New API account reader

Query status and the two user endpoints on the configured site. Never
follow redirects, authenticate the public status request or use a model
API key in place of a system access token. Reject partial observations.

Keep wallet and subscription IDs distinct. Use the site's scale, preserve
each reset and expiry, and leave charging to the platform. Use a loopback
server in `tests/executor-newapi.test.ts` for authentication, units,
deadlines, partial replies and admission. See [account rules](../AGENTS.md).
