# How to use Ferry

Ferry copies files faster than Windows, and moves files between your phone and your PC over Wi-Fi.

## 1. Install (one time)

You need **Node.js 22.18 or newer**: get it from https://nodejs.org (the "LTS" button).

1. Download Ferry (green **Code** button on GitHub → **Download ZIP**) and unzip it, or use `git clone`.
2. Open the Ferry folder, click the address bar, type `powershell` and press Enter.
3. Run these two lines:

   ```powershell
   npm install
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
   ```

This adds:
- a **Ferry** icon on the Desktop and in the Start menu,
- **Paste with Ferry** to the right-click menu,
- **Send to → Ferry (fast copy)** to the right-click menu.

No admin rights are needed. Nothing else in Windows changes.

> Don't move or delete the Ferry folder after installing. If you move it, run `scripts\install.ps1` again.

## 2. Copy or move files: the quick way

1. Select files or folders in File Explorer and press **Ctrl+C** (copy) or **Ctrl+X** (cut = move).
2. Go to the folder where they should go.
3. **Right-click empty space** → **Show more options** → **Paste with Ferry**.
   (Tip: hold **Shift** while right-clicking to see it straight away.)

Ferry opens in your browser and shows the progress.

- If files with the same names are already there, Ferry asks you once:
  - **Yes**: replace the files that are different (identical ones are skipped)
  - **No**: keep both (new copies get a number, like `photo (2).jpg`)
  - **Cancel**: do nothing
- Normal **Ctrl+V** still works like always. Ferry only runs when you choose *Paste with Ferry*.
- If Ferry can't start for some reason, the normal Windows copy window does the job instead.

## 3. Copy or move files: from the Ferry page

1. Open **Ferry** from the Desktop.
2. **+ Add files or folders…**: tick what you want to copy, then press **OK**.
3. **To**: press **Choose…** and pick the destination folder.
4. Pick **Copy** or **Move**. Optional: tick **Verify** to double-check every file after copying (slower, but safest for backups).
5. Press **Start**.

While it runs you can **Pause**, **Resume** or **Cancel**.
- If some files fail (for example, a file is open in another program), the rest still copy. Press **Retry** later for the failed ones.
- If a copy stops halfway (power cut, cable pulled), start the same copy again. Ferry skips the files that are already done.

**Send to:** you can also right-click files → **Show more options** → **Send to** → **Ferry (fast copy)**. They appear in the "From" list, ready to go.

## 4. Phone ↔ PC over Wi-Fi

1. Put the phone and the PC on the **same Wi-Fi**.
2. Open **Ferry** on the PC.
3. The first time, Windows asks whether to allow **Node.js** on the network. Tick **Private networks** and press **Allow**. (Without this, the phone can't connect.)
4. Scan the **QR code** on the Ferry page with the phone's camera and open the link. No app is needed.

**Phone → PC:** tap **Choose photos, videos or files**, then pick them. They are saved on the PC in `Downloads\From phone`. You can change that folder on the Ferry page with **Change…**.

**PC → phone:** on the PC, press **+ Share files with the phone…** and pick files. On the phone they appear under **Get from the PC**; tap one to download it.

The link in the QR code has a secret code that changes every time Ferry starts. If the phone stops connecting, scan the QR code again.

## 5. Turn Ferry off

Ferry runs in a small minimised window called **"Ferry (close this window to stop)"** on the taskbar. Close it to stop Ferry. It starts again by itself the next time you use *Paste with Ferry* or *Send to*.

## 6. Uninstall

Double-click **`Uninstall Ferry.cmd`** in the Ferry folder. It:
- stops Ferry,
- removes the Desktop and Start menu icons,
- removes *Paste with Ferry* and *Send to → Ferry*.

Your files are not touched. Then you can delete the Ferry folder.

## Problems?

| Problem | Fix |
|---|---|
| I can't see *Paste with Ferry* | On Windows 11 it's under **Show more options**, or hold **Shift** while right-clicking. |
| "There are no files on the clipboard" | Copy (Ctrl+C) or cut (Ctrl+X) the files first, then paste. |
| The phone can't open the link | Same Wi-Fi on both? Allowed Node.js on **Private networks**? Is your Wi-Fi set to *Private* (Windows Settings → Network → Wi-Fi → your network)? Some guest or office networks block devices from talking to each other. |
| A paste went to Windows instead of Ferry | The reason is in `%TEMP%\ferry-paste.log` (paste that into the File Explorer address bar). |
| Copy is not faster | For one big file, the speed of the disk is the limit, so no tool can go much faster. Ferry helps most with many files. |
