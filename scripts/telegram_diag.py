#!/usr/bin/env python3
"""
Diagnostic Telegram : affiche les bots configurés et les identifiants des chats qu'ils voient.
Sert à trouver la valeur à mettre dans le secret TG_CHANNEL.

Les jetons ne sont jamais affichés. Lancé par le workflow « Diagnostic Telegram ».
"""
import json
import os
import sys
import urllib.error
import urllib.request


def api(token, methode, **params):
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/{methode}",
                                 data=json.dumps(params).encode(), headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return json.load(e)


attendu = os.environ.get("TG_CHANNEL", "").strip()
trouves = {}
for nom in ("TG_BOT_TOKEN", "TG_READER_TOKEN"):
    token = os.environ.get(nom, "").strip()
    print(f"\n=== {nom} ===")
    if not token:
        print("secret absent")
        continue
    if ":" not in token:
        print("ERREUR : ce n'est pas un jeton complet (il doit contenir « : », ex. 7945148265:AAH...)")
        continue
    moi = api(token, "getMe")
    if not moi.get("ok"):
        print(f"ERREUR : {moi.get('description')} — jeton invalide ou révoqué (/mybots dans @BotFather)")
        continue
    print(f"bot @{moi['result']['username']}")

    if attendu:
        c = api(token, "getChat", chat_id=attendu)
        if c.get("ok"):
            r = c["result"]
            print(f"  TG_CHANNEL OK : type « {r.get('type')} », titre « {r.get('title', '')} »")
            if r.get("type") not in ("channel", "group", "supergroup"):
                print("  ATTENTION : ce n'est pas un canal. Un bot lecteur ne peut pas lire une conversation privée.")
        else:
            print(f"  TG_CHANNEL refusé : {c.get('description')}")

    maj = api(token, "getUpdates", timeout=0)
    if not maj.get("ok"):
        print(f"  getUpdates : {maj.get('description')}")
        continue
    for u in maj["result"]:
        for cle in ("channel_post", "message", "my_chat_member", "edited_channel_post"):
            if cle in u:
                ch = u[cle]["chat"]
                trouves[ch["id"]] = (ch.get("type"), ch.get("title") or ch.get("username") or ch.get("first_name") or "")
    print(f"  {len(maj['result'])} mise(s) à jour en attente")

print("\n=== Chats vus par les bots ===")
if not trouves:
    print("Aucun. Publier un message dans le canal (depuis TON compte, pas le bot),")
    print("vérifier que les bots y sont administrateurs, puis relancer ce diagnostic.")
    print("Remarque : un bot ne voit pas les messages qu'il a lui-même envoyés.")
else:
    for cid, (typ, titre) in trouves.items():
        marque = "  <-- à mettre dans TG_CHANNEL" if typ in ("channel", "supergroup", "group") else "  (conversation privée, inutilisable ici)"
        print(f"  id {cid}   type {typ}   « {titre} »{marque}")
sys.exit(0)
