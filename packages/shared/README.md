# @tsim/shared

Shared TypeScript package for code that can be reused without depending on
legacy browser globals.

## Role

- Keep server/agent/test helpers in one place when they are genuinely shared.
- Avoid importing VellumOS app globals or DOM-only code here.

## Paths

- `src/`: shared TypeScript source.
- `dist/`: generated build output, ignored by Git.

## Commands

```powershell
npm run build --workspace @tsim/shared
npm run lint --workspace @tsim/shared
```
