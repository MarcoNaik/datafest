# @datafest/cli

Command-line tool and programmatic helpers to initialize, seed, run, scaffold, import, verify, query, and export DataFest workspaces.

## Exports

- `@datafest/cli`: exports `runCli`, `runInitCommand`, `runSetupCommand`, `runSetupRollback`, `runImportCommand`, and `runVerifyCommand`.
- Binary `datafest`: exposes `init`, `dev`, `start`, `seed`, `setup`, `import`, `verify`, `tokens`, `login`, `logout`, `whoami`, `config`, `sites`, `query`, `export`, `completion`, and `mcp`.

## Usage

```bash
bunx datafest init --mode standalone --db sqlite --domain example.com
bunx datafest seed --days 90 --visitors 1200 --with-demo-accounts
bunx datafest dev --port 3000
bunx datafest setup detect
bunx datafest import --source json ./export-archive
bunx datafest verify --url http://localhost:3000
```
