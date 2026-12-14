@echo off
cd /d "%~dp0"
node scripts\play.js
if errorlevel 1 pause
