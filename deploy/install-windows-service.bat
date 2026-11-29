@echo off
rem Makes the Saba till start whenever this Windows computer starts, before anyone logs in.
rem Right-click this file and choose "Run as administrator". To undo: schtasks /delete /tn SabaTill /f
cd /d "%~dp0.."
schtasks /create /tn SabaTill /sc onstart /ru SYSTEM /rl HIGHEST /f /tr "\"%ProgramFiles%\nodejs\node.exe\" \"%CD%\server\till.js\" --port 8080 --data \"%CD%\data\""
if errorlevel 1 (echo Could not create the task. Run this as administrator.) else (echo Done. The till will start with Windows. Starting it now... & schtasks /run /tn SabaTill)
pause
