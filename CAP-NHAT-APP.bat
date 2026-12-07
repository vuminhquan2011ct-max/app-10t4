@echo off
chcp 65001 >nul
title Cap nhat nhanh App Lop 10T4
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\update-all.ps1" -PauseOnExit %*
