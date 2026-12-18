## Summary

Describe what changed and why.

## Type of Change

- [ ] Bug fix
- [ ] Feature or enhancement
- [ ] Documentation or example update
- [ ] Build, CI, or maintenance

## Verification

- [ ] `bun run typecheck` passes across all workspaces
- [ ] `bun test --max-concurrency=1` passes without skipped tests
- [ ] `bun run build` completes with zero errors
- [ ] `bun run build:sdk && git diff --exit-code packages/sdk/src/assets.ts` passes (if `@datafest/sdk` changed)
- [ ] Added or updated tests covering the change
