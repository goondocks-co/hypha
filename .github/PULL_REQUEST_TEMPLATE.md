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

## Validation

```bash
bun run check          # types in every package; the scripts are linted
bun run test           # every package's tests
bun run format:check
```

## Checklist

- [ ] The three commands above pass locally
- [ ] A changed rule (who may see or do what, what a task can reach, what a lease allows) has a test that fails without it
- [ ] The sentence in `docs/` that describes changed behaviour is changed in this pull request
- [ ] No key, token, account id or private Slack content is in the change
