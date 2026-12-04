@echo off
rem Double-click to remove Ferry's shortcuts and "Paste with Ferry" menu entries, and stop Ferry.
rem Normal Windows copy and paste are not affected. Your files are not touched.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\uninstall.ps1"
pause
