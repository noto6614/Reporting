@echo off
title Dashboard Report Project
cd /d "%~dp0"
python -c "import flask, pptx, PIL" 2>nul || python -m pip install -r requirements.txt
python app.py
if errorlevel 1 pause
