@echo off
cd /d "%~dp0"
py -c "import qrcode" >nul 2>&1
if errorlevel 1 py -m pip install -r requirements.txt
if errorlevel 1 python -c "import qrcode" >nul 2>&1
if errorlevel 1 python -m pip install -r requirements.txt
py lantern.py
if errorlevel 1 python lantern.py
pause
