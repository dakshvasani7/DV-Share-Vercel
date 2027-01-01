#!/usr/bin/env python3
"""Lantern Share: a local-network file and text sharing server."""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs, unquote, quote
import argparse, json, os, secrets, socket, threading, time, mimetypes
import subprocess, sys
import webbrowser
from pathlib import Path
try:
    import qrcode
    from qrcode.image.svg import SvgPathImage
except ImportError:
    qrcode = None

ROOT = Path(__file__).resolve().parent
STORE = ROOT / "received"
STORE.mkdir(exist_ok=True)
LOCK = threading.RLock()
HOST_PIN = ""
APPROVAL = True
DEVICES = {}
CLIP = {"text": "", "by": "", "at": 0}
FILE_SHARES = {}
SETTINGS = {"allowFiles": True, "allowText": True, "allowClipboard": True}

def local_ip():
    try:
        s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(("192.0.2.1",80)); ip=s.getsockname()[0]; s.close(); return ip
    except Exception: return "127.0.0.1"

def json_bytes(obj): return json.dumps(obj, ensure_ascii=False).encode()

class Handler(BaseHTTPRequestHandler):
    server_version = "LanternShare/1.0"
    def log_message(self, *args): pass
    def send_json(self, data, status=200):
        b=json_bytes(data); self.send_response(status); self.send_header("Content-Type","application/json; charset=utf-8"); self.send_header("Content-Length",str(len(b))); self.send_header("Cache-Control","no-store"); self.end_headers(); self.wfile.write(b)
    def body_json(self):
        n=int(self.headers.get("Content-Length",0)); return json.loads(self.rfile.read(min(n,2_000_000)) or b"{}")
    def who(self):
        token=self.headers.get("X-Lantern-Token","") or parse_qs(urlparse(self.path).query).get("token",[""])[0]
        with LOCK:
            d=DEVICES.get(token)
            if d and d.get("status")=="approved": d["seen"]=time.time(); return token,d
        return None,None
    def do_GET(self):
        path=urlparse(self.path).path
        if path=="/api/info":
            self.send_json({"name":"Lantern Share","pinRequired":bool(HOST_PIN),"approval":APPROVAL,"devices":sum(1 for d in DEVICES.values() if d.get('status')=='approved')}); return
        if path=="/api/join-status":
            token=parse_qs(urlparse(self.path).query).get('token',[''])[0]; d=DEVICES.get(token)
            self.send_json({"status":d.get('status','missing') if d else 'missing'}); return
        if path=="/api/state":
            token,d=self.who()
            if not d: self.send_json({"error":"Join this room first"},401); return
            with LOCK:
                devices=[{"id":k,"name":v["name"],"status":v["status"],"seen":int(time.time()-v["seen"])} for k,v in DEVICES.items() if v.get("status")=="approved"]
                pending=[{"id":k,"name":v["name"],"time":int(time.time()-v["created"])} for k,v in DEVICES.items() if v.get("status")=="pending"]
                clip=dict(CLIP) if CLIP.get('by')!=token and CLIP.get('to','*') in ('*',token) else None
            files=[]
            for f in STORE.rglob('*'):
                if f.is_file() and not f.name.endswith('.part'):
                    rel=str(f.relative_to(STORE)); share=FILE_SHARES.get(rel)
                    if d.get('host') or (share and (share['from']==token or share['to'] in ('*',token))): files.append({"name":rel,"size":f.stat().st_size,"modified":int(f.stat().st_mtime),"from":share.get('fromName','') if share else '',"to":share.get('toName','Everyone') if share else ''})
            self.send_json({"devices":devices,"pending":pending if d.get("host") else [],"files":sorted(files,key=lambda x:x['modified'],reverse=True),"clipboard":clip if clip.get('by')!=token else None,"settings":SETTINGS,"host":bool(d.get('host'))}); return
        if path=='/api/qr.svg':
            if qrcode is None: self.send_error(503,'Install requirements.txt to enable QR codes'); return
            qr=qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M,box_size=8,border=3); qr.add_data('http://%s:%s/'%(local_ip(),self.server.server_port)); qr.make(fit=True); image=qr.make_image(image_factory=SvgPathImage); import io; out=io.BytesIO(); image.save(out); b=out.getvalue(); self.send_response(200); self.send_header('Content-Type','image/svg+xml'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return
        if path.startswith('/api/download/'):
            token,d=self.who()
            if not d: self.send_json({"error":"Join this room first"},401); return
            rel=unquote(path[len('/api/download/'):]); f=(STORE/rel).resolve()
            if not f.is_relative_to(STORE.resolve()) or not f.is_file(): self.send_error(404); return
            share=FILE_SHARES.get(str(f.relative_to(STORE)))
            if not d.get('host') and (not share or (share['from']!=token and share['to'] not in ('*',token))): self.send_error(403,'This file was shared with another device'); return
            size=f.stat().st_size; mime=mimetypes.guess_type(f.name)[0] or 'application/octet-stream'; self.send_response(200); self.send_header('Content-Type',mime); self.send_header('Content-Length',str(size)); self.send_header('Content-Disposition',"attachment; filename*=UTF-8''"+quote(f.name)); self.end_headers()
            with f.open('rb') as src:
                while chunk:=src.read(1024*1024): self.wfile.write(chunk)
            return
        if path=='/':
            self.send_response(200); self.send_header('Content-Type','text/html; charset=utf-8'); self.end_headers(); self.wfile.write((ROOT/'index.html').read_bytes()); return
        if path=='/style.css':
            b=(ROOT/'style.css').read_bytes(); self.send_response(200); self.send_header('Content-Type','text/css; charset=utf-8'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return
        self.send_error(404)
    def do_POST(self):
        global CLIP, SETTINGS, HOST_PIN, APPROVAL
        path=urlparse(self.path).path
        if path=='/api/join':
            data=self.body_json(); name=str(data.get('name','Device'))[:48].strip() or 'Device'; pin=str(data.get('pin',''))
            if HOST_PIN and not secrets.compare_digest(pin,HOST_PIN): self.send_json({"error":"That room PIN doesn’t match."},403); return
            token=secrets.token_urlsafe(24)
            with LOCK:
                peer=self.client_address[0]
                is_local=peer in ('127.0.0.1','::1',local_ip())
                host=is_local and not any(v.get('host') for v in DEVICES.values()); status='approved' if host or not APPROVAL else 'pending'; DEVICES[token]={"name":name,"status":status,"host":host,"created":time.time(),"seen":time.time()}
            self.send_json({"token":token,"status":status,"host":host}); return
        token,d=self.who()
        if not d: self.send_json({"error":"Join this room first"},401); return
        if path=='/api/decision' and d.get('host'):
            data=self.body_json(); target=DEVICES.get(data.get('id'))
            if target and target.get('status')=='pending': target['status']='approved' if data.get('allow') else 'denied'
            self.send_json({"ok":True}); return
        if path=='/api/reveal' and d.get('host'):
            try:
                if sys.platform=='win32': os.startfile(str(STORE))
                elif sys.platform=='darwin': subprocess.Popen(['open',str(STORE)])
                else: subprocess.Popen(['xdg-open',str(STORE)])
                self.send_json({"ok":True})
            except Exception as e: self.send_json({"error":str(e)},500)
            return
        if path=='/api/settings' and d.get('host'):
            data=self.body_json()
            with LOCK:
                for key in SETTINGS:
                    if key in data: SETTINGS[key]=bool(data[key])
                if 'pin' in data: HOST_PIN=str(data['pin'])[:32]
                if 'approval' in data: APPROVAL=bool(data['approval'])
            self.send_json({"ok":True}); return
        if path=='/api/clipboard':
            if not SETTINGS['allowClipboard']: self.send_json({"error":"Clipboard sharing is disabled by host."},403); return
            data=self.body_json(); text=str(data.get('text',''))[:500000]
            target=str(data.get('to','*')); target_device=DEVICES.get(target) if target!='*' else None
            if target!='*' and (not target_device or target_device.get('status')!='approved'): self.send_json({"error":"Choose a connected device."},400); return
            with LOCK: CLIP={"text":text,"by":token,"byName":d['name'],"to":target,"at":int(time.time())}
            self.send_json({"ok":True}); return
        if path=='/api/upload':
            if not SETTINGS['allowFiles']: self.send_json({"error":"File sharing is disabled by host."},403); return
            rel=unquote(self.headers.get('X-File-Path','file')); rel=rel.replace('\\','/').strip('/')
            recipient=self.headers.get('X-Recipient-Token','*')
            recipient_device=DEVICES.get(recipient) if recipient!='*' else None
            if recipient!='*' and (not recipient_device or recipient_device.get('status')!='approved'): self.send_json({"error":"Choose a connected device."},400); return
            safe=Path(*[p for p in rel.split('/') if p not in ('','.','..')]); dest=(STORE/safe).resolve()
            if not dest.is_relative_to(STORE.resolve()): self.send_json({"error":"Invalid path"},400); return
            dest.parent.mkdir(parents=True,exist_ok=True); n=int(self.headers.get('Content-Length',0))
            if n>20*1024*1024*1024: self.send_json({"error":"File is larger than the 20 GB per-file limit."},413); return
            tmp=dest.with_name(dest.name+'.'+secrets.token_hex(3)+'.part')
            try:
                remaining=n
                with tmp.open('wb') as out:
                    while remaining:
                        chunk=self.rfile.read(min(1024*1024,remaining))
                        if not chunk: raise ConnectionError('upload interrupted')
                        out.write(chunk); remaining-=len(chunk)
                if dest.exists(): dest=dest.with_name(dest.stem+'-'+secrets.token_hex(2)+dest.suffix)
                tmp.rename(dest)
            except Exception:
                tmp.unlink(missing_ok=True); self.send_json({"error":"Upload interrupted"},400); return
            relname=str(dest.relative_to(STORE)); FILE_SHARES[relname]={"from":token,"fromName":d['name'],"to":recipient,"toName":recipient_device['name'] if recipient_device else 'Everyone'}
            self.send_json({"ok":True,"name":relname}); return
        self.send_error(404)

def main():
    global HOST_PIN, APPROVAL
    ap=argparse.ArgumentParser(description='Share files and text over your local Wi-Fi'); ap.add_argument('--port',type=int,default=8765); ap.add_argument('--pin',default='',help='Optional room PIN'); ap.add_argument('--no-approval',action='store_true',help='Let devices join without host approval'); args=ap.parse_args(); HOST_PIN=args.pin; APPROVAL=not args.no_approval
    httpd=ThreadingHTTPServer(('0.0.0.0',args.port),Handler); ip=local_ip()
    print('\n  Lantern Share is ready\n  Open on this computer: http://localhost:%d\n  Open on Wi-Fi devices: http://%s:%d\n  Files are saved in: %s\n  Press Ctrl+C to stop.\n'%(args.port,ip,args.port,STORE))
    threading.Timer(0.7, lambda: webbrowser.open('http://localhost:%d'%args.port)).start()
    try: httpd.serve_forever()
    except KeyboardInterrupt: print('\nLantern Share stopped.')
if __name__=='__main__': main()
