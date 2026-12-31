# Windows Preview

## 0.1.0-preview.5

- Send multiple handouts to selected game accounts, review skipped transfers and retry unsuccessful ones.
- Switch campaigns, adventures and chapters without clearing the previous selection by hand.
- Avoid marking a restored browser page as a new edit when synchronizing bookmarks and history.

## 0.1.0-preview.4

- Write a roll only once when the SL recipient and the master log share a file.
- Restore distinct recipients and ignore identical duplicate history lines.
- Check that a compacted log can reopen for appending before replacing the active log.
- Add optional [session logs for restricted storage](docs/windows-hosting.md#roll-history).

## 0.1.0-preview.3

- Restrict server diagnostics and event log export to the SL account. Neither account GMs nor game GMs can export server diagnostics.
- Update development dependencies used to build and test the preview.

## Earlier preview features

- Run the General desktop or host a virtual tabletop with TSim.
- Resume an interrupted installation and change settings with `Configure.cmd`.
- Choose local access, a LAN address or HTTPS through Caddy.
- Use the optional watchdog to supervise TSim and a dedicated Caddy instance.
- Verify backups before migrating legacy account settings.

See [known limitations](docs/preview-status.md) before using the preview.
