# Independent client acceptance

Use a separate test installation and a trusted HTTPS player address. Never send
credentials, logs or the address with the report. See [Windows setup](vellumos-install-windows.md).
Use a separate browser profile with no personal data.

On the isolated server, run the following from the tested checkout. Do this
again after switching to VTT. Both installations must give the same digest:

    node scripts/vellumos-remote-check.cjs --server

On a second Windows PC with Node 22 and Edge, use the same clean checkout,
run npm ci with the Windows prerequisites, then:

    node scripts/vellumos-remote-check.cjs

Enter the server manifestSha256 and the player origin when prompted. Use the
new Edge window and sign in there only, never in the terminal. In General,
verify the desktop and live connection, then upload the generated file via File
Manager and download it again. Supply the download path when prompted. Test
playback and seeking with neutral audio, reload and reopen the installed app.
At the VTT prompt use a separate VTT player origin or switch the isolated
server profile before continuing. Repeat login and verify the lobby.
Report only the generated JSON. A failed or unavailable check is not a pass.

On a physical phone check both orientations, keyboard, touch controls and
playback after tapping. On a physical Pi record model, RAM, OS, browser and
resource profile, plus playback, file operations and any freezes. Record build,
device type, profile and time privately. Neither is certified by desktop tests.
