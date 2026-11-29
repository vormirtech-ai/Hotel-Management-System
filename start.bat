@echo off
rem Runs Saba in this browser only. For the restaurant till, use start-till.bat.
cd /d "%~dp0"
start "" http://localhost:8000/
node serve.js 8000
