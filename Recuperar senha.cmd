@echo off
setlocal
cd /d "%~dp0"
echo Recuperacao de acesso da Academia
echo.
node scripts/gym-password.mjs
echo.
pause
