#!/usr/bin/env python3
"""
Réception des fichiers bruts publiés dans le canal Telegram → docs/data/brut/AAAAMMJJ/

Chaque message du canal porte UN fichier RTCM3 et une légende qui commence par le nom de la station :
    fichier  STM1_20261125.rtcm     légende  "STM1 2026-11-25 ..."
    fichier  BASE_20261125.rtcm     légende  "BASE 2026-11-25 ..."  (contient aussi les éphémérides)
La station est lue dans la légende et contrôlée avec le nom du fichier.

Sources (choisie automatiquement dans cet ordre, ou forcée avec --source) :
  bot         un bot « lecteur », administrateur du canal (secret TG_READER_TOKEN). Il lit les nouveaux
              messages avec getUpdates. Telegram ne garde ces messages que 24 h : la récupération
              quotidienne suffit, à condition qu'elle tourne chaque jour.
              (Le bot qui ENVOIE ne peut pas servir de lecteur : un bot ne reçoit pas ses propres messages.)
  telethon    un compte Telegram utilisateur dédié (TG_API_ID, TG_API_HASH, TG_SESSION) : lit tout l'historique.
  simulation  canal simulé sim/canal_telegram/ (messages.json + fichiers), pour tester sans Telegram.
              --par-jour N : ne « reçoit » que N nouvelles journées par exécution (arrivée progressive).

Seuls les messages postérieurs au dernier message reçu (docs/data/telegram_etat.json) sont téléchargés.
Un fichier déjà présent avec le même contenu (empreinte SHA-256) n'est pas réécrit.
"""
import argparse
import gzip
import hashlib
import json
import os
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BRUT = os.path.join(ROOT, "docs", "data", "brut")
ETAT = os.path.join(ROOT, "docs", "data", "telegram_etat.json")
CANAL_SIM = os.path.join(ROOT, "sim", "canal_telegram")
# Le fichier est le flux RTCM3 brut du LG290P, éventuellement compressé (.gz) par la station.
# Extensions acceptées : .rtcm, .rtcm3, .bin, .log, avec ou sans .gz.
RE_OBS = re.compile(r"([A-Za-z0-9]+)_(\d{8})\.(?:rtcm3?|bin|log)(\.gz)?", re.I)


def charger_etat():
    if os.path.exists(ETAT):
        return json.load(open(ETAT))
    return {"sources": {}, "recus": []}


def classer(nom, legende):
    """Retourne (jour, station, nom_normalisé) ou None si le fichier n'est pas attendu."""
    m = RE_OBS.fullmatch(nom)
    if not m:
        return None
    jour, station = m.group(2), m.group(1).upper()
    normal = f"{station}_{jour}.rtcm"
    tete = (legende or "").split()[:1]
    if tete and tete[0].upper() != station:
        print(f"  ⚠ légende « {tete[0]} » ≠ nom de fichier « {station} » : le nom de fichier fait foi")
    return jour, station, normal


def ranger(etat, nom, legende, contenu, msg_id, date, source):
    c = classer(nom, legende)
    if not c:
        print(f"  ignoré : {nom}")
        return False
    jour, station, normal = c
    if nom.lower().endswith(".gz"):          # la station peut compresser pour alléger la liaison LoRa
        avant = len(contenu)
        contenu = gzip.decompress(contenu)
        print(f"  décompressé : {nom} {avant} o → {len(contenu)} o")
    dest = os.path.join(BRUT, jour, normal)
    sha = hashlib.sha256(contenu).hexdigest()
    if os.path.exists(dest) and hashlib.sha256(open(dest, "rb").read()).hexdigest() == sha:
        print(f"  déjà présent : {normal}")
        return False
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as f:
        f.write(contenu)
    etat["recus"].append({"message": msg_id, "date": date, "source": source, "station": station,
                          "fichier": os.path.relpath(dest, os.path.join(ROOT, "docs", "data")),
                          "octets": len(contenu), "sha256": sha})
    print(f"  reçu : {normal} ({len(contenu)} o) → docs/data/brut/{jour}/")
    return True


# ---------------------------------------------------------------- sources
def source_simulation(etat, par_jour):
    st = etat["sources"].setdefault("simulation", {"dernier_message": 0})
    msgs = json.load(open(os.path.join(CANAL_SIM, "messages.json")))["messages"]
    nouveaux = [m for m in msgs if m["id"] > st["dernier_message"]]
    if par_jour:
        jours = []
        for m in nouveaux:
            j = m["caption"].split()[1]
            if j not in jours:
                jours.append(j)
        garder = set(jours[:par_jour])
        nouveaux = [m for m in nouveaux if m["caption"].split()[1] in garder]
    n = 0
    for m in nouveaux:
        contenu = open(os.path.join(CANAL_SIM, m["file"]), "rb").read()
        n += ranger(etat, m["file"], m["caption"], contenu, m["id"], m["date"], "simulation")
        st["dernier_message"] = m["id"]
    return n


def reessayer(fn, quoi, essais=4):
    """Rejoue un appel réseau : Telegram coupe parfois la connexion en cours de transfert."""
    for n in range(essais):
        try:
            return fn()
        except Exception as e:
            if n == essais - 1:
                raise
            print(f"  réseau ({quoi}) : {e} — nouvelle tentative dans {5 * (n + 1)} s")
            time.sleep(5 * (n + 1))


def api(token, methode, **params):
    url = f"https://api.telegram.org/bot{token}/{methode}"
    data = json.dumps(params).encode()

    def appel():
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)

    rep = reessayer(appel, methode)
    if not rep.get("ok"):
        raise RuntimeError(f"{methode} : {rep}")
    return rep["result"]


def source_bot(etat):
    token, canal = os.environ["TG_READER_TOKEN"], int(os.environ["TG_CHANNEL"])
    st = etat["sources"].setdefault("bot", {"offset": 0})
    n = 0
    while True:
        maj = api(token, "getUpdates", offset=st["offset"], timeout=0, allowed_updates=["channel_post"])
        if not maj:
            break
        for u in maj:
            st["offset"] = u["update_id"] + 1
            p = u.get("channel_post")
            if not p or p["chat"]["id"] != canal or "document" not in p:
                continue
            doc = p["document"]
            if doc.get("file_size", 0) > 20 * 1024 * 1024:
                print(f"  ⚠ {doc.get('file_name')} > 20 Mo : non téléchargeable par un bot")
                continue
            chemin = api(token, "getFile", file_id=doc["file_id"])["file_path"]

            def telecharger():
                with urllib.request.urlopen(f"https://api.telegram.org/file/bot{token}/{chemin}", timeout=180) as r:
                    return r.read()

            contenu = reessayer(telecharger, doc.get("file_name", ""))
            date = datetime.fromtimestamp(p["date"], timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            n += ranger(etat, doc.get("file_name", ""), p.get("caption", ""), contenu, p["message_id"], date, "bot")
    return n


def source_telethon(etat):
    from telethon.sessions import StringSession
    from telethon.sync import TelegramClient
    st = etat["sources"].setdefault("telethon", {"dernier_message": 0})
    canal = int(os.environ["TG_CHANNEL"])
    n = 0
    with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]),
                        os.environ["TG_API_HASH"]) as client:
        for msg in client.iter_messages(canal, min_id=st["dernier_message"], reverse=True):
            st["dernier_message"] = max(st["dernier_message"], msg.id)
            if not msg.document or not msg.file or not msg.file.name:
                continue
            contenu = msg.download_media(file=bytes)
            n += ranger(etat, msg.file.name, msg.message, contenu, msg.id,
                        msg.date.strftime("%Y-%m-%dT%H:%M:%SZ"), "telethon")
    return n


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", choices=["auto", "bot", "telethon", "simulation"], default="auto")
    ap.add_argument("--par-jour", type=int, default=0, help="simulation : nombre de journées reçues par exécution (0 = tout)")
    a = ap.parse_args()
    src = a.source
    if src == "auto":
        src = ("bot" if os.environ.get("TG_READER_TOKEN") else
               "telethon" if os.environ.get("TG_SESSION") else "simulation")
    print(f"Source : {src}")
    etat = charger_etat()
    n = {"bot": source_bot, "telethon": source_telethon}.get(src, None)
    n = n(etat) if n else source_simulation(etat, a.par_jour)
    etat["derniere_recuperation"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with open(ETAT, "w") as f:
        json.dump(etat, f, indent=1, ensure_ascii=False)
    print(f"{n} nouveau(x) fichier(s)")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a") as f:
            f.write(f"nouveaux={n}\n")


if __name__ == "__main__":
    sys.exit(main())
