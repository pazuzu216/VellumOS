# Sign in and invite others

## The first two logins

Use two separate browser profiles. One will manage the server; the other will show what an ordinary user sees.

| Default local address | Who uses it |
| --- | --- |
| http://127.0.0.1:8082/ | Server administrator (SL) |
| http://127.0.0.1:8081/ | Desktop users, players and game GMs |

1. On the server computer, open the administrator address. Sign in as **SL** with the password you set during installation.
2. Use **Create New User** to make a regular account. For a tabletop test, make a second one so you can invite another player.
3. In the other browser profile, open the player address. Sign in with the regular account. Use the ports printed at startup if they differ from the table.

**Check:** You should see the user desktop or lobby, not server administration. Creating a game gives you control of that game, not of other accounts.

## Another computer

The address 127.0.0.1 always means the computer you are using. Do not send it to a friend. For a trusted test LAN, stop TSim with **Ctrl+C**, run **Configure.cmd**, choose **Network and ports**, select LAN and the appropriate network adapter, then restart. Share only the player address shown by the host.

LAN HTTP is unencrypted. Keep administration local. For HTTPS see [Hosting with Caddy](../windows-hosting.md). Internet deployment is unverified in this preview.

---

[Contents](README.md) | [Previous](setup.md) | [Next](desktop.md)
