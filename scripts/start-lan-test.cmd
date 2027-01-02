@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
 echo Node.js 24 is required. Install it before disconnecting the Internet.
 pause
 exit /b 1
)
node "%~dp0start-lan-test.mjs" %*
pause
