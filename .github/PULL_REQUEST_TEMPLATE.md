## Summary

What changed and why.

## Related Issues

- Closes #
- Related #

## Change Type

- [ ] Bug fix
- [ ] Enhancement / new feature
- [ ] Refactor / code quality
- [ ] Documentation
- [ ] CI / workflow

## Documentation

<!-- Link the affected guide. If the guides still apply, explain why on a separate line
starting with "Docs: " (for example, "Docs: Only the cache implementation changed."). -->

## Validation

```bash
bun run check          # types in every package; the scripts are linted
bun run test           # every package's tests
bun run format:check
```

## Checklist

- [ ] The three commands above pass locally
- [ ] New tests, if any, follow a flow that people depend on, and not a single finding or how the code is built
- [ ] The guides describe the new behaviour or I explained why they still apply
- [ ] No key, token, account id or private Slack content is in the change
