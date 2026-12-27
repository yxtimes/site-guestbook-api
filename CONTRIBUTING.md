# Contributing

1. Fork the repository and create a feature branch.
2. Run `npm install && npm test && npm run typecheck` before opening a PR.
3. Keep tenant isolation as a hard requirement: every new query must be scoped by `site_id` and covered by tests.
4. Never commit real `ADMIN_TOKEN`, `IP_HASH_SALT`, `database_id`, webhook URLs, or personal deployment data.
5. Describe behavior changes and update the relevant docs under `docs/`.

Please report security issues privately via SECURITY.md rather than a public issue.
