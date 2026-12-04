@echo off
rem Starts Ferry in a minimised window and opens http://localhost:8730
rem (close that window, or press Ctrl+C in it, to stop Ferry)
cd /d "%~dp0"
start "Ferry (close this window to stop)" /min node src\server.ts
