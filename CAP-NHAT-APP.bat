@echo off
chcp 65001 >nul
title Cap nhat nhanh App Lop 10T4 (GitHub + Supabase + Cloudflare)
node "%~dp0scripts\ship.mjs" --pause %*
exit /b %ERRORLEVEL%
