@echo off
cd /d "%~dp0"
echo Starting Component Inventory so your phone can reach it (same Wi-Fi).
python server.py 8000 --lan
pause
