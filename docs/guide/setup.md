# Run TSim on Windows

**For the host only.** Windows Preview builds from source. Use a regular Windows 10 or 11 x64 account, an internet connection, at least 3 GiB free and disposable test data.

## Prepare the tools

Install Git, Node.js 22 x64, npm 10.8.1, Python 3 (3.12 recommended) and Visual Studio 2022 Build Tools. Select **Desktop development with C++**, MSVC v143 and a Windows 10 or 11 SDK. Open a new PowerShell window and check:

```powershell
node --version
npm.cmd --version
git --version
py -3 --version
```

## Install once

1. From the [Windows Preview release](https://github.com/pazuzu216/VellumOS/releases/tag/v0.1.0-preview.2), download **VellumOS-Windows-Preview.zip**, not the automatic source archive. Compare its PowerShell `Get-FileHash` result with SHA256SUMS.txt before opening it.
2. Extract the kit into a new folder. Leave the inner source ZIP intact. Run **Install.cmd**. If a prerequisite fails, fix it and run the installer again.
3. Choose **1** for VTT or **2** for General. Select **local** and keep the default ports if available. Choose a unique administrator password of at least 12 characters.
4. Run **Start.cmd**. Wait for **READY (local)** and leave the terminal open. Use Start.cmd, not Install.cmd, next time.

**Check:** Open the player address printed in the terminal. A login screen means the browser reached TSim. For build errors or a source installation see [Windows installation](../vellumos-install-windows.md).

---

[Contents](README.md) | [Previous](start.md) | [Next](accounts.md)
