#!/usr/bin/env bun
import { runCli } from "./commands";

runCli(process.argv.slice(2)).then(
  (code) => {
    if (code !== 0) {
      process.exit(code);
    }
  },
  (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`datafest error: ${msg}\n`);
    process.exit(1);
  },
);
