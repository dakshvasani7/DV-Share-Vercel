#!/usr/bin/env sh
cd "$(dirname "$0")"
python3 -c 'import qrcode' >/dev/null 2>&1 || python3 -m pip install -r requirements.txt
exec python3 lantern.py
