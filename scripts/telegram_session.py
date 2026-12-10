#!/usr/bin/env python3
"""
Crée la session Telethon du compte Telegram dédié (à exécuter UNE fois, sur votre ordinateur).

  pip install telethon
  python3 scripts/telegram_session.py

Le script demande API_ID / API_HASH (https://my.telegram.org), le numéro de téléphone du compte dédié
et le code reçu. Il affiche une chaîne de session à copier dans le secret GitHub TG_SESSION.
Cette chaîne donne un accès complet au compte : ne la publiez jamais, utilisez un compte dédié au projet
avec la double authentification activée, et révoquez la session (Paramètres > Appareils) en cas de doute.
Le script affiche aussi l'identifiant numérique des canaux visibles, à copier dans TG_CHANNEL.
"""
from telethon.sessions import StringSession
from telethon.sync import TelegramClient

api_id = int(input("API_ID : "))
api_hash = input("API_HASH : ").strip()
with TelegramClient(StringSession(), api_id, api_hash) as client:
    print("\nTG_SESSION =\n" + client.session.save() + "\n")
    for d in client.iter_dialogs():
        if d.is_channel:
            print(f"canal « {d.name} » : TG_CHANNEL = {d.id}")
