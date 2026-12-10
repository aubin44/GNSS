#!/usr/bin/env python3
"""
Reconstruit docs/data/manifest.json (inventaire des sessions) à partir des fichiers reçus :
  docs/data/brut/AAAAMMJJ/<STATION>_AAAAMMJJ.rtcm    flux RTCM3 du LG290P
Le fichier de la base porte aussi sa position (1005) et les éphémérides (1019/1046) :
il n'y a pas de fichier de navigation séparé.
Coordonnées de référence de la base et liste des stations : config/reseau.json.
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
BRUT = os.path.join(DATA, "brut")
reseau = json.load(open(os.path.join(ROOT, "config", "reseau.json")))

man = {"base": reseau["base"], "stations": list(reseau["stations"]), "interval": reseau["interval"],
       "format": "RTCM3 (MSM7) — Quectel LG290P", "sessions": []}
for jour in sorted(os.listdir(BRUT)) if os.path.isdir(BRUT) else []:
    if not re.fullmatch(r"\d{8}", jour):
        continue
    files = {}
    for fn in sorted(os.listdir(os.path.join(BRUT, jour))):
        m = re.fullmatch(r"([A-Za-z0-9]+)_(\d{8})\.rtcm", fn)
        if m and m.group(2) == jour:
            files[m.group(1)] = f"brut/{jour}/{fn}"
            if m.group(1) != man["base"]["id"] and m.group(1) not in man["stations"]:
                man["stations"].append(m.group(1))
    if man["base"]["id"] not in files:
        print(f"{jour} : fichier de la base manquant, journée ignorée")
        continue
    man["sessions"].append({"date": f"{jour[:4]}-{jour[4:6]}-{jour[6:]}", "files": files})

with open(os.path.join(DATA, "manifest.json"), "w") as f:
    json.dump(man, f, indent=1)
print(f"{len(man['sessions'])} journée(s), stations : {', '.join(man['stations'])}")
