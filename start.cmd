@echo off
cd /d "%~dp0"
if exist runtime\node.exe (
  runtime\node.exe server.cjs %*
) else (
  node server.cjs %*
)
if errorlevel 1 pause
