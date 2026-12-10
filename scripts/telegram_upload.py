#!/usr/bin/env python3
"""
Publie les fichiers de test dans le canal Telegram privé, comme le ferait la station de base.
Permet d'essayer toute la chaîne (Telegram -> GitHub Actions -> résultats) avec les données simulées.

Prérequis : un bot créé avec @BotFather, ajouté comme administrateur du canal.
  export TG_BOT_TOKEN="123456:ABC..."     # jeton du bot « station »
  export TG_CHANNEL="-1001234567890"      # identifiant du canal privé
  python3 scripts/telegram_upload.py [--date 20261125]

Utilise uniquement la bibliothèque standard (méthode sendDocument de l'API Bot, 50 Mo max par fichier).
"""
import json
import os
import sys
import time
import uuid
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
TOKEN = os.environ["TG_BOT_TOKEN"]
CHAT = os.environ["TG_CHANNEL"]
only = sys.argv[sys.argv.index("--date") + 1] if "--date" in sys.argv else None


def send(path, caption):
    boundary = uuid.uuid4().hex
    with open(path, "rb") as f:
        content = f.read()
    parts = []
    for k, v in (("chat_id", CHAT), ("caption", caption)):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"document\"; filename=\"{os.path.basename(path)}\"\r\n"
                 f"Content-Type: application/octet-stream\r\n\r\n".encode() + content + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/sendDocument", data=b"".join(parts),
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        res = json.load(r)
    if not res.get("ok"):
        raise RuntimeError(res)


manifest = json.load(open(os.path.join(DATA, "manifest.json")))
for s in manifest["sessions"]:
    tag = s["date"].replace("-", "")
    if only and tag != only:
        continue
    send(os.path.join(DATA, s["nav"]), json.dumps({"type": "nav", "date": s["date"]}))
    for st, rel in s["files"].items():
        send(os.path.join(DATA, rel), json.dumps({"st": st, "date": s["date"], "simulation": True}))
        print(f"envoyé : {rel}")
        time.sleep(1.2)   # limite de débit de l'API Bot
