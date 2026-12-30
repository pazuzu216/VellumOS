# VellumOS On Windows

Read [hosting and offline migration](windows-hosting.md) before
upgrading. Never run an old configuration through a new first installation.
The Windows kit checks tools before extraction. See the
[quick start](../release/windows/READ-ME.txt) for local Node/npm and Python selection.

Use test data and keep a private backup. Sustained multiplayer sessions can
experience delays and health timeouts. See [preview limitations](preview-status.md).

## First Installation

Use a new directory and Node.js 22 with npm 10.8.1. Check `node --version` and
`npm --version` in the terminal used for all installation and startup commands.
Do not mix the developer machine's Node installation with a different version
halfway through setup.

Install these native-build prerequisites before `npm ci`, for both profiles:

- Python 3 (3.12 recommended), available through `py -3` or `python`.
- Visual Studio 2022 Build Tools, with **Desktop development with C++**, the
  MSVC v143 x64/x86 compiler and MSBuild.
- A Windows 10/11 SDK, including headers, Universal CRT and x64 libraries.

The independent Windows installation passed with Python 3.12, Build Tools
17.14 and SDK 10.0.26100. Installing only the compiler without the SDK caused
`npm ci` to fail. `naudiodon` builds PortAudio bindings from source; do not
assume a prebuilt binary will avoid this requirement. These are server build
requirements, not requirements for browser clients.

Use the Visual Studio Installer to add missing components. This project does
not install system tools or replace an existing Node installation automatically.
If `NODE_GYP_FORCE_PYTHON`, `npm_config_python` or `PYTHON` is set, ensure it
points to the intended Python executable. Python 3.12 requires node-gyp 10+
(provided by the declared npm version).

References: [node-gyp Windows requirements](https://github.com/nodejs/node-gyp#on-windows)
and [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/).

Open PowerShell in a clean checkout containing `vellumos-release.json`.
Run these commands individually. Stop if any command fails. Verify the
unmodified checkout before creating local configuration or build output.

```powershell
node --version
npm --version
npm run public:check
node scripts/vellumos-install-check.cjs
npm ci
npm run setup:tsim
npm run build
node scripts/windows-run.cjs
```

Choose `general` for a desktop and media server or `vtt` if you need
maps, dice and game rooms. Setup asks for the profile, two listening ports and a new private
administrator password. The default administrator login is `SL`. For unattended
setup use a private environment variable, never a committed file:

```powershell
npm run setup:tsim -- --profile=general --non-interactive --gm-password-env=VELLUMOS_ADMIN_PASSWORD
```

New setup stores only a password hash in the account store. Setup sets the
initial SL password; it does not reset an existing account. Change an existing
SL password in user management.

The server generates a private signing key in `auth/session-signing.key` under
the data root. Keep it private and back it up with the server data. Existing
session cookies from versions using the administrator password for signing
will no longer work after upgrading. Sign in again if prompted.

Use `--profile=vtt` for the other profile. Both profiles use the same server and
application platform. Choosing a profile does not require copying existing
accounts, campaign data or a developer's configuration.

Default addresses are `http://127.0.0.1:8081/` for login/desktop and
`http://127.0.0.1:8082/` for global administration. Health is available at
`/healthz` and `/healthz/deep`. Complete setup before exposing either port.

If the defaults are occupied, configure unused ports explicitly rather than
stopping another installation. Substitute this command for the setup step
above, before building and starting:

```powershell
npm run setup:tsim -- --profile=general --player-port=9081 --gm-port=9082
```

## Check the first launch

Keep the server terminal open. With the default ports, use a second
PowerShell window to check the player service:

```powershell
(Invoke-RestMethod http://127.0.0.1:8081/healthz/deep).status
```

Expect `ok`. For custom ports, substitute the player port. Sign in as
`SL` on the administrator port and create a test player. In a separate
browser profile, sign in as that player on the player port. Check the
desktop and File Manager in General or the game lobby in VTT. Do not
use the administrator account as a substitute for the game GM.

If verification fails, check that you started with the complete exported
revision. If the native build fails, recheck the compiler, SDK and Python
in the same terminal. If the browser cannot connect, check the configured
ports and the server terminal before changing network settings.

## Installation Failures

The prerequisite check is read-only and fails early with the missing component.
It is not proof of a successful compilation. `npm ci` and `npm run build` must
both complete successfully. Preserve the install
error if either step fails; do not use `--ignore-scripts` or omit dependencies to
claim installation succeeded. The server does not require a microphone or an
external entropy agent for its General desktop profile.

Use `Start.cmd` in the Windows kit, or `node scripts/windows-run.cjs` from the
source root. Wait for READY and check the printed Health address. The launcher
uses the network and watchdog settings selected during setup.

## Private Storage

Setup writes `packages/server/config.json`. Default data and user roots are
`packages/server/data` and `packages/server/users`, resolved relative to that
configuration. No `Z:` drive, existing home directory or private server is needed.
These paths and the configuration are ignored by Git.

If you configure other storage roots, include those in your backup procedure.
Treat configuration, account/session data, signing keys and user files as private.

## Stop, Restart And Update

Press Ctrl+C in this installation's server terminal and wait for that process
to exit. Do not kill all Node, Caddy or watchdog processes. Start it again with
`Start.cmd` or `node scripts/windows-run.cjs` from the source root.

Before updating, stop this server and back up its configuration, data and users
to a private location outside the repository. Record the current source revision.
Close each client browser and separately back up its profile using a method
supported by that browser. Keep these backups private. Local app records in
IndexedDB do not follow a server account into a new browser profile. Use the
same browser profile, protocol, host and port when checking the upgrade.
Then, from a clean source checkout:

```powershell
git pull --ff-only
node scripts/vellumos-install-check.cjs
npm ci
npm run build
node scripts/windows-run.cjs
```

Keep the existing private configuration and storage; do not overwrite them with
the example file. Verify `/healthz/deep`, then let browsers use the normal
VellumOS update prompt. Do not delete browser/user data as an update procedure.

Sign in again, open a known server file and verify a local app record. Save a
new test record and reload to check persistence. A warning about the built-in
web browser profile means its history or bookmarks may not be saved. Keep the
original file and investigate before continuing.

Example: an existing local entry in Received Handouts after an upgrade.
Open the attachment separately to verify its contents.

![Received Handouts with a local test record](handouts.png)

To roll back, close clients, stop the server and preserve the failed state
separately. Rebuild the previous revision in a clean checkout and restore the
matching configuration, storage roots, user data and client profiles from the
same backup point. Repeat the checks above before resuming normal use.

## HTTPS And Other Machines

Follow [Windows hosting](windows-hosting.md) to generate a Caddy configuration.
Use the HTTPS player URL for remote clients. Keep administration local unless
you explicitly configure a separate HTTPS administrator address. The printed
Health address checks the backend, not public reachability.

Port selection, DNS and certificate issuance must be checked on that host.
Caddy supports the WebSocket upgrade through `reverse_proxy` without a separate
WebSocket route. See its [reverse proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy)
and [HTTPS prerequisites](https://caddyserver.com/docs/quick-starts/reverse-proxy).
`caddy adapt` checks conversion of the configuration; it is not an end-to-end
certificate, firewall, authentication or streaming test. Never bypass certificate
errors or disable TLS verification to report a successful remote-client check.

## Remote, Mobile And Pi Check

Keep the tested candidate fixed. Use only this test installation and neutral
files, not production accounts, campaign data or historical unknown-key profiles.
Do not open firewall ports or install a certificate authority without the owner's
approval. A trusted HTTPS connection must work without a browser exception.

1. From another PC, sign in with an ordinary test account through the player URL.
   Confirm the expected build, desktop and live connection. Open File Manager,
   upload/download a small neutral file and compare its SHA-256. Play the known
   test audio after a user click, seek, then reload and reopen the installed app.
2. Repeat sign-in, desktop, touch/window controls and audio on a physical phone.
   Check portrait and landscape, including the keyboard. An autoplay restriction
   before the first tap is not the same as failure to play after a tap.
3. Repeat on a physical Raspberry Pi browser. Record model, RAM, OS, browser and
   selected resource profile; use a short normal file/audio session and record any
   storage/recovery warnings or freezes. Emulation is not a physical Pi result.
4. Check VTT login/lobby separately without creating games or testing RPG rules.
   Record device, profile, build, transport, action, result and time. Distinguish
   confirmed controls from unavailable devices, untested functions and failures.

Only sanitized reports belong on a separate `reports/` branch. Keep raw logs,
addresses, credentials, certificate keys and user data private. A local syntax
check or a passing Windows loopback test does not replace these client checks.

## Removal

Stop only this installation and confirm its process has exited. Keep a private
backup if you need the stored files/accounts. Remove the installation directory
only after checking that any custom storage roots and backups are handled as
intended. Browser data is separate and is not automatically removed.
