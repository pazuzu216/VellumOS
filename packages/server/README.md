# @tsim/server

TSim/VellumOS Node server.

## Role

- Serves the player and GM/SL web entry points.
- Hosts legacy VellumOS static assets and apps.
- Owns dice routes, WebSocket relay, chat, maps, rooms, VFS/public_html,
  entropy proof APIs and local runtime storage.

## Main Paths

- `src/`: TypeScript server source.
- `legacy/`: legacy browser runtime, sheets and VellumOS app packages.
- `legacy/apps/`: app store packages served under `/apps/<app-id>/`.
- `public/`: small public server assets.
- `config.example.json`: safe starter config.
- `config.json`: local-only config, ignored by Git.

## Commands

```powershell
npm run dev --workspace @tsim/server
npm run build --workspace @tsim/server
npm run serve --workspace @tsim/server
```

Runtime data belongs in configured `dataRoot`, `usersRoot` and logs paths, not
in tracked source.
