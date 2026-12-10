#!/usr/bin/env python3
"""
Reconstruit docs/data/manifest.json (inventaire des sessions) à partir des fichiers reçus :
  docs/data/brut/AAAAMMJJ/<STATION>_AAAAMMJJ.ubx   observations brutes (base et stations)
  docs/data/brut/AAAAMMJJ/BRDC_AAAAMMJJ.rnx        navigation du jour
Coordonnées de la base et liste des stations : config/reseau.json.
Une journée sans fichier de navigation est signalée et ignorée.
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
BRUT = os.path.join(DATA, "brut")
reseau = json.load(open(os.path.join(ROOT, "config", "reseau.json")))

man = {"base": reseau["base"], "stations": list(reseau["stations"]), "interval": reseau["interval"], "sessions": []}
for jour in sorted(os.listdir(BRUT)) if os.path.isdir(BRUT) else []:
    if not re.fullmatch(r"\d{8}", jour):
        continue
    noms = sorted(os.listdir(os.path.join(BRUT, jour)))
    nav = f"BRDC_{jour}.rnx"
    if nav not in noms:
        print(f"{jour} : navigation manquante ({nav}), journée ignorée")
        continue
    files = {}
    for fn in noms:
        m = re.fullmatch(r"([A-Za-z0-9]+)_(\d{8})\.ubx", fn)
        if m and m.group(2) == jour:
            files[m.group(1)] = f"brut/{jour}/{fn}"
            if m.group(1) != man["base"]["id"] and m.group(1) not in man["stations"]:
                man["stations"].append(m.group(1))
    man["sessions"].append({"date": f"{jour[:4]}-{jour[4:6]}-{jour[6:]}", "nav": f"brut/{jour}/{nav}", "files": files})

with open(os.path.join(DATA, "manifest.json"), "w") as f:
    json.dump(man, f, indent=1)
print(f"{len(man['sessions'])} journée(s), stations : {', '.join(man['stations'])}")
