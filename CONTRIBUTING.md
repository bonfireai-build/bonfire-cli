# Contributing

## Development

Use Node.js 22 or newer:

```bash
npm install
npm run check
npm pack --dry-run
```

Open a pull request against `main`. Keep changes focused, add tests for behavioral changes,
and describe any effect on file selection, authentication, API-origin trust, or uploaded
snapshot contents.

Do not commit credentials, private project files, generated archives, or local Bonfire
configuration. Report security issues privately as described in `SECURITY.md`.
