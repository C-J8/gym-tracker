@echo off
cd /d "%~dp0"
call npm.cmd run app:open
if errorlevel 1 pause
