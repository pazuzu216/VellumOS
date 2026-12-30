# @tsim/tests

Jest regression test workspace.

## Role

- Server/API regression tests.
- Dice/system tests.
- Static invariants for large legacy apps.
- Focused app helper tests for Maps and entropy.

## Paths

- `src/`: test files.
- `data/`, `users/`, `legacy/`: test fixtures only. Do not use these for real
  runtime user data.

## Commands

```powershell
npm test --workspace @tsim/tests -- --runInBand
```

Prefer adding focused regression tests here when a bug has repeated or is hard
to verify manually.
