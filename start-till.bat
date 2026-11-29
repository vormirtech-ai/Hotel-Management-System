@echo off
rem The restaurant till: every screen in the building connects to this computer.
cd /d "%~dp0"
node server\till.js --port 8080
pause
