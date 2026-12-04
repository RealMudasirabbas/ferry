# Ferry

Fast file copying for Windows, plus phone ↔ PC transfer over Wi-Fi. No cables and no cloud.

- **Copy or move** files and folders with many copies running at once. You can pause, resume, cancel and retry what failed. If a copy is interrupted, running it again picks up where it stopped. Optionally, Ferry checks every file with SHA-256 after copying.
- **Phone to PC and PC to phone:** scan a QR code, and the phone's browser can send photos and videos to the PC or download files you shared. No app is needed on the phone.
- Works from File Explorer: **right-click → Send to → Ferry (fast copy)**.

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
powershell -ExecutionPolicy Bypass -File scripts\install-shortcuts.ps1   # Desktop, Start menu, Send to
```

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
