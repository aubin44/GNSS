#!/usr/bin/env python3
"""
Récupère les nouveaux fichiers bruts publiés dans le canal Telegram privé (exécuté par GitHub Actions).

Lecture avec un compte Telegram utilisateur DÉDIÉ au projet (bibliothèque Telethon) :
un compte utilisateur peut parcourir tout l'historique du canal, sans la limite de 24 h des bots.

Variables d'environnement (secrets GitHub) :
  TG_API_ID, TG_API_HASH  identifiants d'application (https://my.telegram.org)
  TG_SESSION              session Telethon sérialisée (voir scripts/telegram_session.py)
  TG_CHANNEL              identifiant numérique du canal (ex. -1001234567890)

Fichiers attendus dans le canal (envoyés par la base) :
  <STATION>_AAAAMMJJ.ubx   ex. STM1_20261125.ubx, BASE_20261125.ubx
  BRDC_AAAAMMJJ.rnx        navigation RINEX du jour
Ils sont rangés dans docs/data/raw/AAAAMMJJ/ et docs/data/nav/. Le dernier message traité est
mémorisé dans state.json pour ne télécharger que les nouveautés.
"""
import json
import os
import re

from telethon.sessions import StringSession
from telethon.sync import TelegramClient

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
STATE = os.path.join(ROOT, "state.json")

state = json.load(open(STATE)) if os.path.exists(STATE) else {"last_id": 0}
channel = int(os.environ["TG_CHANNEL"])
new = 0
with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]),
                    os.environ["TG_API_HASH"]) as client:
    for msg in client.iter_messages(channel, min_id=state["last_id"], reverse=True):
        state["last_id"] = max(state["last_id"], msg.id)
        if not msg.document or not msg.file or not msg.file.name:
            continue
        name = msg.file.name
        m_obs = re.fullmatch(r"([A-Za-z0-9]+)_(\d{8})\.ubx", name)
        m_nav = re.fullmatch(r"BRDC_(\d{8})\.rnx", name)
        if m_obs:
            dest = os.path.join(DATA, "raw", m_obs.group(2), name)
        elif m_nav:
            dest = os.path.join(DATA, "nav", name)
        else:
            print(f"ignoré : {name}")
            continue
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        msg.download_media(file=dest)
        new += 1
        print(f"reçu : {name} ({msg.file.size} octets) -> {os.path.relpath(dest, ROOT)}")

with open(STATE, "w") as f:
    json.dump(state, f)
print(f"{new} nouveau(x) fichier(s), dernier message {state['last_id']}")
