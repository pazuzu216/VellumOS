# Back up and restart

## Keep both kinds of data

| Location | What to preserve |
| --- | --- |
| Server | Configuration, data, users and private hosting settings, including keys |
| Browser | The original browser profile, local app data and exported documents |
| Device | Original files, images and media selected from disk |

A server backup alone cannot restore a browser profile. Before upgrading, save open documents, export important work and keep the working installation intact. Never post configuration or backups in a public issue.

## Stop and start safely

1. Tell connected users to save their work and wait for transfers to finish.
2. In the terminal running this installation press **Ctrl+C**. Wait for it to stop before copying server data. Keep the backup outside the installation.
3. Run **Start.cmd**. Wait for **READY**, sign in again and reopen a sample remote file. Check a local document in the original browser profile too.

## Moving to another version

Follow the [offline upgrade instructions](../windows-hosting.md) for migration. Use a new destination rather than installing over working data. Keep the previous installation and its matching backup together until you have checked accounts and files. If the upgrade fails, stop the new instance before returning to the old one.

---

[Contents](README.md) | [Previous](dice.md) | [Next](help.md)
