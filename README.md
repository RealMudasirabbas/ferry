# Ferry

Fast file copying for Windows, plus phone ↔ PC transfer over Wi-Fi. No cables and no cloud.

**New here? Read [HOW-TO-USE.md](HOW-TO-USE.md)**: a step-by-step guide to installing and using Ferry.

- **Copy or move** files and folders with many copies running at once. You can pause, resume, cancel and retry what failed. If a copy is interrupted, running it again picks up where it stopped. Optionally, Ferry checks every file with SHA-256 after copying.
- **Phone to PC and PC to phone:** scan a QR code, and the phone's browser can send photos and videos to the PC or download files you shared. No app is needed on the phone.
- Works from File Explorer: **Paste with Ferry** after Copy or Cut, or **right-click → Send to → Ferry (fast copy)**.

## Paste with Ferry (Windows stays the fallback)

Copy or cut files as usual (Ctrl+C / Ctrl+X). Then right-click a folder, or empty space inside one, and choose **Paste with Ferry**. In Windows 11 it is under *Show more options*, or hold Shift while right-clicking.

- Copy → Ferry copies; Cut → Ferry moves and empties the clipboard, as Windows does.
- If names already exist there, Ferry asks once: replace changed files, keep both, or cancel. It never replaces anything silently.
- Ferry starts itself if it isn't running, and opens its page unless a Ferry tab is already open.
- **Windows is the fallback.** Normal Ctrl+V is not changed. Ferry also hands the job to the Windows copier (same window, questions and Undo) whenever it can't do it itself: when Ferry can't start, or when you paste into the same folder (Windows makes "name - Copy"). The reason is noted in `%TEMP%\ferry-paste.log`.

Why not replace Ctrl+V itself? That needs a native DLL loaded into Explorer. A bug there crashes the taskbar and every folder window, so Ferry stays a separate, clearly named option.

## Why it is faster

Windows Explorer copies one file at a time. With thousands of small files (photos, projects, `node_modules`), most of the time goes to per-file overhead, not to moving data. Ferry:

- copies up to 16 small files at once, each with one native `CopyFileW` call, which also keeps file dates;
- reads each destination folder once, instead of checking every file separately;
- streams big files (64 MB or more) one at a time in 4 MB chunks, so they don't fight each other for the disk;
- writes big files to a `.ferrypart` file and renames it at the end, so a half-copied file never looks finished.

### Benchmark (this machine, NVMe SSD)

| Test | Copy-Item (one at a time) | Ferry |
|---|---|---|
| 2,000 small files | 2.87 s | **1.5 s** |
| one 512 MB file (cached) | 0.32 s | 0.53 s |

Ferry is about 2× faster with many small files. With big files, both are limited by the disk, so expect no difference there. Run `scripts\bench.ps1` to measure on your own machine.

## Use it

Requires Node.js 22.18 or newer (TypeScript runs directly, with no build step).

```powershell
npm install
powershell -ExecutionPolicy Bypass -File scripts\install.ps1   # shortcuts, Send to, "Paste with Ferry"
```

Everything is installed for your user only; no admin rights are needed. **To remove it**, double-click `Uninstall Ferry.cmd` or run `scripts\uninstall.ps1`. This removes the shortcuts and menu entries and stops Ferry. It doesn't touch your files, and it is safe to run twice.

Then open **Ferry** from the Desktop. It opens http://localhost:8730.

**Phone:** the phone and the PC must be on the same Wi-Fi. The first time, Windows Firewall asks about Node.js: allow **Private networks** only. Scan the QR code on the Ferry page with the phone's camera. Files from the phone are saved in `Downloads\From phone` (you can change this on the page).

**Command line:**

```powershell
npm run copy -- "D:\Photos" "E:\Backup" [--move] [--verify] [--conflict=skip-identical|overwrite|rename|skip] [--threads=16]
```

## Security

- The PC page and its API answer only to this computer (loopback). The `Host` header is checked to block DNS rebinding. Each request must carry an `X-Ferry` header and a same-origin `Origin`, so other websites can't send commands to Ferry.
- The phone pages answer only to private-LAN addresses, and only with the random token in the QR code (compared in constant time). The token changes every time Ferry starts.
- Uploaded file names are cleaned (no `..`, slashes or reserved Windows names), and a name clash never overwrites an existing file. The phone only sees files you shared, never PC paths.

## Tests

```powershell
npm run check    # tsc + 18 tests (copy engine and server security)
```
