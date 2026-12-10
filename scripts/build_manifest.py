#!/usr/bin/env python3
"""
Reconstruit docs/data/manifest.json à partir des fichiers présents :
  docs/data/raw/AAAAMMJJ/<STATION>_AAAAMMJJ.ubx
  docs/data/nav/BRDC_AAAAMMJJ.rnx
Les coordonnées de la base et la liste des stations sont conservées depuis le manifeste existant.
Une session n'est listée que si son fichier de navigation existe.
"""
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
MAN = os.path.join(DATA, "manifest.json")

man = json.load(open(MAN)) if os.path.exists(MAN) else {
    "base": {"id": "BASE", "xyz": [0.0, 0.0, 0.0]}, "stations": [], "interval": 30.0, "sessions": []}
stations = set(man.get("stations", []))
sessions = []
raw_dir = os.path.join(DATA, "raw")
for day in sorted(os.listdir(raw_dir)) if os.path.isdir(raw_dir) else []:
    if not re.fullmatch(r"\d{8}", day):
        continue
    nav = f"nav/BRDC_{day}.rnx"
    if not os.path.exists(os.path.join(DATA, nav)):
        print(f"{day} : fichier de navigation manquant ({nav}), session ignorée")
        continue
    files = {}
    for fn in sorted(os.listdir(os.path.join(raw_dir, day))):
        m = re.fullmatch(r"([A-Za-z0-9]+)_(\d{8})\.ubx", fn)
        if m and m.group(2) == day:
            files[m.group(1)] = f"raw/{day}/{fn}"
            if m.group(1) != man["base"]["id"]:
                stations.add(m.group(1))
    sessions.append({"date": f"{day[:4]}-{day[4:6]}-{day[6:]}", "nav": nav, "files": files})

man["stations"] = sorted(stations)
man["sessions"] = sessions
with open(MAN, "w") as f:
    json.dump(man, f, indent=1)
print(f"{len(sessions)} sessions, stations : {', '.join(man['stations'])}")
