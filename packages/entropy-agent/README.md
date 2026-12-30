# TSim Entropy Agent

Node-basert entropy-klient for TSim verifiable multi-source entropy.

## Pakkerolle

Dette er referanseimplementasjonen for eksterne RND/entropy-kilder. Den er
produksjonsklient, deploy-pakke-kilde og praktisk eksempel for den dokumenterte
commit/reveal-protokollen.

## Utvikling

Bygg agenten:

```powershell
npm run build --workspace @tsim/entropy-agent
```

Start lokal GUI fra repoet:

```powershell
node packages/entropy-agent/dist/packages/entropy-agent/src/index.js web --config entropy-agent.json
```

Start CLI-connect fra repoet:

```powershell
node packages/entropy-agent/dist/packages/entropy-agent/src/index.js connect --config entropy-agent.json
```

## Manuell/recovery-flow

I GUI-en:

1. Bruk `Pair with TSim` med server URL og pairing code, eller bruk `Advanced: manual keypair`.
2. Ved manuell registrering: kopier public key og legg den inn i TSim GM Lobby eller VellumOS `Entropy Admin`.
3. Velg rolle:
   - `node-high` for vanlig Node high-security agent
   - `sl-node-high` for SL-agent som kan brukes i tydelig merket fallback
   - `browser-low` for senere browser/Vellum-kilder
4. Trykk `Connect`.

Vanlig server-URL:

```text
wss://YOUR-TSIM-HOST:8082/api/entropy/agent
```

## Sikkerhet

`entropy-agent.json` inneholder private key. Den skal bli paa agent-PC-en.

Public key kan registreres i TSim. Hvis private key mistes eller mistenkes kompromittert, generer ny agent og registrer ny public key.
