# Windows hosting and offline upgrades

Choose General or VTT separately from the network mode. New installs default to
local (127.0.0.1 on both ports). LAN uses the selected IPv4 address for players
and loopback for administration. Direct HTTP is unencrypted. Use only trusted
test networks. Custom IPv4 bindings expose exactly the selected interfaces;
0.0.0.0 means all IPv4 adapters including virtual ones.

## Roll history

If storage allows creating files but rejects reopening an existing roll log
for append, stop TSim and set `"rollLogSegmentsOnDeniedAppend": true` in
`packages/server/config.json` before restarting. Leave it off (the default)
when ordinary appends work. Only enable it where the server is authorized
to write roll history. It does not change file permissions.

TSim keeps the original and continues in `.roll-checkpoints/segment-*.jsonl`
beside the affected log. Back up the entire logs directory, including hidden
folders. Segments rotate at about 8 MiB and are not automatically deleted.
Monitor free space. Startup reads a limited window of recent segments;
older entries remain on disk. Disabling the option stops creation of new
segments but does not hide existing ones.

## HTTPS with Caddy

Install [Caddy](https://caddyserver.com/download) separately on the server.
Use caddy mode with e.g. https://play.example.org and local administration.
Use a different HTTPS hostname or port only if remote administration is required.
Keep both backends on 127.0.0.1 (defaults 18081 and 18082). Never forward them.
Configure DNS to point at the server. Review [automatic HTTPS](https://caddyserver.com/docs/automatic-https)
and reachability of TCP 80 and 443, plus any selected alternative HTTPS ports.
An alternative port does not replace certificate validation requirements.
No firewall, router, DNS or Windows trust settings are changed by the installer.

External mode writes a proposal only. Review it and include the site blocks in
your existing configuration, validate the complete file with caddy validate
--adapter caddyfile --config Caddyfile and reload it yourself. Managed mode
requires a dedicated executable path, available public ports and no conflicting
Caddy service. It validates and launches a separate instance. Protect and back up
the entire .tsim-private directory including certificates and keys.

Use Start.cmd, or node scripts/windows-run.cjs from the checkout. READY (local)
does not confirm remote access. Check HTTPS separately. External internet access
is not qualified for this preview. Use Ctrl+C before updates. The optional
watchdog waits for three failed server checks. It detects proxy exit separately, retries at most twice per 15 minutes
per service and never restarts external Caddy. Review console errors before
starting again. Managed proxy failure leaves TSim available locally. DNS and certificate errors require operator action.

## Upgrade a legacy installation with an administrator password in config.json

Stop the old server and watchdog. Preserve the entire old installation and
browser profile privately. Build the new source in a separate directory using
the Windows guide, stopping before setup. Copy the old config.json, data and
users into the new packages/server directory. Check dataRoot and usersRoot:
they must refer to the copies, never live storage. Do not run first setup.
From the checkout run node scripts/setup-tsim.cjs --non-interactive --network=local --migrate-to=PATH
with a new private directory outside the installation, or use Upgrade.cmd PATH
from the outer kit with the new checkout under VellumOS. The backup contains
the original password. Protect it and earlier config backups accordingly.
Choose a network explicitly during migration; local is recommended. Use an
existing private parent directory with enough space, including on another drive.
File contents are verified before config replacement. Do not reuse partial backups.
Use Configure.cmd while stopped to change settings. On a port conflict, check the
existing service before selecting another port. Never terminate it by name. Sign in again as SL on the admin listener.
Check accounts, room files, maps and browser-local data on the original origin.
To roll back, stop the new server and resume the untouched former installation
and matching browser profile. Never merge new writes into an old backup blindly.
To uninstall stop the instance, keep private backups and remove only that
installation. Browser storage, external Caddy and custom roots remain separate.
