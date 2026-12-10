#!/usr/bin/env python3
"""
Publie les fichiers de test dans le canal Telegram privé, comme le ferait la station de base.
Permet d'essayer toute la chaîne (Telegram -> GitHub Actions -> résultats) avec les données simulées.

Prérequis : un bot créé avec @BotFather, ajouté comme administrateur du canal.
  TG_BOT_TOKEN   jeton du bot « émetteur » (celui de la base)
  TG_CHANNEL     identifiant numérique du canal privé (ex. -1001234567890)
Ces valeurs sont des secrets GitHub ; le workflow « Envoi test vers Telegram » lance ce script.
  python3 scripts/telegram_upload.py [--date 2026-11-25]

Utilise uniquement la bibliothèque standard (méthode sendDocument de l'API Bot, 50 Mo max par fichier).
"""
import json
import os
import sys
import time
import uuid
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANAL = os.path.join(ROOT, "sim", "canal_telegram")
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


# Messages du canal simulé (même nom de fichier, même légende « STATION AAAA-MM-JJ ... » que la base)
msgs = json.load(open(os.path.join(CANAL, "messages.json")))["messages"]
envoyes = 0
for m in msgs:
    if only and m["caption"].split()[1] != only:
        continue
    send(os.path.join(CANAL, m["file"]), m["caption"])
    envoyes += 1
    print(f"envoyé : {m['file']}  « {m['caption']} »")
    time.sleep(1.5)  # limite Telegram ~20 messages/min dans un canal
print(f"{envoyes} fichier(s) envoyé(s)")
