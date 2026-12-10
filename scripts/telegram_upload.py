#!/usr/bin/env python3
"""
Publie les fichiers de test dans le canal Telegram privé, comme le ferait la station de base.
Permet d'essayer toute la chaîne (Telegram -> GitHub Actions -> résultats) avec les données simulées.

Prérequis : un bot créé avec @BotFather, ajouté comme administrateur du canal.
  TG_BOT_TOKEN   jeton du bot « émetteur » (celui de la base)
  TG_CHANNEL     identifiant numérique du canal privé (ex. -1001234567890)
Ces valeurs sont des secrets GitHub ; le workflow « Envoi test vers Telegram » lance ce script.
  python3 scripts/telegram_upload.py [--date 2026-11-25] [--gz]
  --gz : envoie les fichiers compressés (.ubx.gz), comme le fera la station pour alléger la LoRa.

Utilise uniquement la bibliothèque standard (méthode sendDocument de l'API Bot, 50 Mo max par fichier).
"""
import gzip
import json
import os
import sys
import time
import uuid
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CANAL = os.path.join(ROOT, "sim", "canal_telegram")
TOKEN = os.environ["TG_BOT_TOKEN"]
CHAT = os.environ["TG_CHANNEL"]
only = sys.argv[sys.argv.index("--date") + 1] if "--date" in sys.argv else None
compresser = "--gz" in sys.argv   # comme le ferait la station pour alléger la liaison LoRa


def appel(methode, data=None, headers=None, essais=4):
    """Appelle l'API Bot et renvoie le résultat, en affichant le message d'erreur de Telegram.
    Les coupures réseau et les limitations de débit sont réessayées (attente croissante)."""
    for n in range(essais):
        req = urllib.request.Request(f"https://api.telegram.org/bot{TOKEN}/{methode}", data=data, headers=headers or {})
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                rep = json.load(r)
            break
        except urllib.error.HTTPError as e:
            rep = json.load(e)
            if rep.get("error_code") == 429 and n < essais - 1:
                attente = rep.get("parameters", {}).get("retry_after", 5 * (n + 1))
                print(f"  limitation Telegram, nouvelle tentative dans {attente} s")
                time.sleep(attente)
                continue
            break
        except Exception as e:                       # coupure réseau, délai dépassé
            if n == essais - 1:
                sys.exit(f"ERREUR réseau après {essais} tentatives ({methode}) : {e}")
            print(f"  réseau : {e} — nouvelle tentative dans {5 * (n + 1)} s")
            time.sleep(5 * (n + 1))
    if not rep.get("ok"):
        desc = rep.get("description", "")
        sys.exit(f"ERREUR Telegram ({methode}) : {desc}\n" + diagnostic(desc))
    return rep["result"]


def diagnostic(desc):
    d = desc.lower()
    if "chat not found" in d:
        return (f"Le bot ne voit pas le chat « {CHAT} ».\n"
                "  - Vérifier le secret TG_CHANNEL : identifiant NUMÉRIQUE du canal, commençant par -100\n"
                "    (un nombre positif est une conversation privée, pas un canal).\n"
                "  - Vérifier que ce bot est bien administrateur du canal, avec le droit « Publier des messages ».")
    if "not enough rights" in d or "need administrator" in d:
        return "Le bot est dans le canal mais n'a pas le droit de publier : le passer administrateur avec « Publier des messages »."
    if "unauthorized" in d:
        return "Le secret TG_BOT_TOKEN n'est pas un jeton valide : le récupérer avec /mybots dans @BotFather."
    if "too many requests" in d:
        return "Trop de messages d'affilée : relancer le workflow dans une minute."
    return "Voir https://core.telegram.org/bots/api pour la signification du message ci-dessus."


def send(path, caption):
    boundary = uuid.uuid4().hex
    nom = os.path.basename(path)
    with open(path, "rb") as f:
        content = f.read()
    if compresser:
        content, nom = gzip.compress(content, 9), nom + ".gz"
    parts = []
    for k, v in (("chat_id", CHAT), ("caption", caption)):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode())
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"document\"; filename=\"{nom}\"\r\n"
                 f"Content-Type: application/octet-stream\r\n\r\n".encode() + content + b"\r\n")
    parts.append(f"--{boundary}--\r\n".encode())
    appel("sendDocument", b"".join(parts), {"Content-Type": f"multipart/form-data; boundary={boundary}"})
    return nom, len(content)


# Contrôle préalable : jeton valide, canal accessible, droit de publier
moi = appel("getMe")
chat = appel("getChat", json.dumps({"chat_id": CHAT}).encode(), {"Content-Type": "application/json"})
print(f"Bot @{moi['username']} → {chat.get('type')} « {chat.get('title', CHAT)} » (id {chat['id']})")
if chat.get("type") not in ("channel", "group", "supergroup"):
    sys.exit(f"ERREUR : TG_CHANNEL désigne un chat de type « {chat.get('type')} », pas un canal.\n"
             "  Un bot lecteur ne peut pas lire une conversation privée : créer un canal privé,\n"
             "  y ajouter les deux bots comme administrateurs, et utiliser son identifiant -100…")

# Messages du canal simulé (même nom de fichier, même légende « STATION AAAA-MM-JJ ... » que la base)
msgs = json.load(open(os.path.join(CANAL, "messages.json")))["messages"]
envoyes = 0
for m in msgs:
    if only and m["caption"].split()[1] != only:
        continue
    nom, taille = send(os.path.join(CANAL, m["file"]), m["caption"])
    envoyes += 1
    print(f"envoyé : {nom} ({taille} o)  « {m['caption']} »")
    time.sleep(3)    # limite Telegram : ~20 messages/min dans un canal
print(f"{envoyes} fichier(s) envoyé(s)")
