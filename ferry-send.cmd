@echo off
rem Used by File Explorer's "Send to -> Ferry": passes the selected files and folders to Ferry.
cd /d "%~dp0"
node src\send.ts %*
