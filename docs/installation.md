# Installation

## Requirements

- Windows 10 version 1809 or newer, or Windows 11, 64-bit.
- About 105 MB of disk for the program.
- Microsoft Edge WebView2. Windows 11 and current Windows 10 usually have it.
- Optional: Ollama for semantic search.

You do not need Node.js, Rust, Visual Studio or administrator rights.

## Install

1. Open the [latest release](https://github.com/redoxmen/agentmemory/releases/latest).
2. Download `AgentMemory-Setup.exe` and `SHA256SUMS.txt`.
3. Check the download:

   ```powershell
   Get-FileHash .\AgentMemory-Setup.exe -Algorithm SHA256
   ```

   Compare the value with the line in `SHA256SUMS.txt`. If the values differ, delete
   the file and download again.

4. Run the installer. Windows SmartScreen may warn because the installer is not
   code signed. Check the checksum before you choose "More info → Run anyway".
5. The installer writes to `%LOCALAPPDATA%\AgentMemory Desktop` and adds a Start
   Menu shortcut. It does not create a desktop shortcut.
6. Start **AgentMemory** from the Start Menu.

The desktop app starts the backend. The first window can take a second while the
backend becomes healthy.

## Silent install

The NSIS installer supports a silent install and a custom folder. The `/D` value
must be last and must not use quotes.

```powershell
.\AgentMemory-Setup.exe /S /D=C:\Users\me\AgentMemoryDesktop
```

## Where files go

| Item | Location |
|---|---|
| Program files | `%LOCALAPPDATA%\AgentMemory Desktop` |
| Data | `%LOCALAPPDATA%\AgentMemory` |
| Start Menu shortcut | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\AgentMemory` |

Program files and data are separate on purpose. Uninstall and upgrade do not touch
your memories or credentials.

## Upgrade

1. Stop the app window. The backend can keep running.
2. Run the new `AgentMemory-Setup.exe` over the existing installation.
3. Start the app again.

The database schema migrates on the next backend start. Back up first if the release
notes mention a schema change: see [Backup and restore](backup-and-restore.md).

## Repair

There is no separate repair mode. Run the installer again over the same folder. A
broken installation is replaced, and user data stays.

## Uninstall

Use Windows Settings → Apps → AgentMemory, or run `uninstall.exe` in the install
folder.

Uninstall removes program files and the Start Menu shortcut. It **keeps** the data
folder. To remove all data, delete `%LOCALAPPDATA%\AgentMemory` by hand. This is
deliberate: the uninstaller never deletes memories silently.

## WebView2

The installer uses the Tauri WebView2 bootstrapper. If WebView2 is missing, the
installer needs internet to download it. On a fully offline machine, install the
WebView2 Evergreen Runtime first.

## SmartScreen and antivirus

The v1.0.0 installer is unsigned. SmartScreen reputation is not available for a new
binary, so a warning is expected. Check the SHA-256 checksum and the release page
before you run it. Some antivirus products may scan or delay the first launch.

## After install

Continue with the [Quick start](quick-start.md).
