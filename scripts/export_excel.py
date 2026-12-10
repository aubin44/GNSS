#!/usr/bin/env python3
"""
Export des résultats dans resultats/resultats_GNSS.xlsx (téléchargeable depuis le dépôt).
Feuilles : Synthèse · Sessions · une feuille par station · Validation réelle · Lisez-moi
Source : docs/data/results.json (écrit par scripts/process.mjs) et docs/data/validation_reelle.json.
"""
import json
import os
from datetime import datetime

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "docs", "data")
OUT = os.path.join(ROOT, "resultats", "resultats_GNSS.xlsx")
res = json.load(open(os.path.join(DATA, "results.json")))
val_path = os.path.join(DATA, "validation_reelle.json")
val = json.load(open(val_path)) if os.path.exists(val_path) else None

F = "Arial"
H_FILL = PatternFill("solid", fgColor="1F3A4D")
H_FONT = Font(name=F, bold=True, color="FFFFFF")
BODY = Font(name=F)
BOLD = Font(name=F, bold=True)
TITLE = Font(name=F, bold=True, size=14, color="1F3A4D")
NOTE = Font(name=F, italic=True, color="666666", size=9)
THIN = Border(bottom=Side(style="thin", color="DDDDDD"))
STATUT_FILL = {"fixée": "E3F2E1", "flottante": "FFF4D6", "échec": "F9DEDC"}


def entete(ws, row, cols, widths=None):
    for j, c in enumerate(cols, 1):
        cell = ws.cell(row=row, column=j, value=c)
        cell.fill, cell.font = H_FILL, H_FONT
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[row].height = 32
    for j, w in enumerate(widths or [], 1):
        ws.column_dimensions[get_column_letter(j)].width = w


def val_(v, nd=None):
    if v is None or (isinstance(v, float) and v != v):
        return None
    return round(v, nd) if nd is not None and isinstance(v, (int, float)) else v


wb = Workbook()
stations = list(res["stations"].keys())
cfg = res.get("config", {})

# ---------------------------------------------------------------- Sessions (une ligne par station et par jour)
ws = wb.active
ws.title = "Sessions"
cols = ["Date", "Station", "Statut", "Ratio", "E (m)", "N (m)", "U (m)", "Longueur (m)", "σE (mm)", "σN (mm)", "σU (mm)",
        "dE (mm)", "dN (mm)", "dU (mm)", "Époques", "Sat. moy.", "Références", "Trames RTCM", "CRC rejetés", "Sauts de cycle", "Remarque"]
entete(ws, 1, cols, [11, 9, 10, 8, 12, 12, 10, 12, 8, 8, 8, 9, 9, 9, 8, 8, 11, 9, 9, 8, 40])
fmt = [None, None, None, "0.0", "0.0000", "0.0000", "0.0000", "0.000", "0.0", "0.0", "0.0", "0.0", "0.0", "0.0", "0", "0.0",
       None, "0", "0", "0", None]
r = 2
for st in stations:
    for s in res["stations"][st]["sessions"]:
        row = [datetime.strptime(s["date"], "%Y-%m-%d").date(), st, s["status"], val_(s.get("ratio")), val_(s.get("e")), val_(s.get("n")),
               val_(s.get("u")), val_(s.get("length")), val_(s.get("sE")), val_(s.get("sN")), val_(s.get("sU")),
               val_(s.get("dE")), val_(s.get("dN")), val_(s.get("dU")), s.get("nEpochs"), val_(s.get("nSatMean")),
               s.get("refSat"), (s.get("rtcm") or {}).get("frames"), (s.get("rtcm") or {}).get("bad"),
               s.get("slips"), s.get("reason") or None]
        for j, v in enumerate(row, 1):
            c = ws.cell(row=r, column=j, value=v)
            c.font, c.border = BODY, THIN
            if j == 1:
                c.number_format = "dd.mm.yyyy"
            elif fmt[j - 1]:
                c.number_format = fmt[j - 1]
        ws.cell(row=r, column=3).fill = PatternFill("solid", fgColor=STATUT_FILL.get(s["status"], "FFFFFF"))
        r += 1
last = r - 1
ws.freeze_panes = "C2"
ws.auto_filter.ref = f"A1:{get_column_letter(len(cols))}{last}"
ws.cell(row=last + 2, column=1, value="E, N, U : ligne de base base → station (m). dE, dN, dU : déplacement par rapport à la "
        "référence (moyenne des 3 premières sessions fixées), en mm. σ : écart-type formel.").font = NOTE

# ---------------------------------------------------------------- Synthèse
sy = wb.create_sheet("Synthèse", 0)
sy["A1"] = "Surveillance GNSS du glissement — synthèse"
sy["A1"].font = TITLE
sy["A2"] = (f"Calcul du {res['generated'][:16].replace('T', ' ')} UTC · RTCM3 MSM7 (Quectel LG290P) · GPS + Galileo · "
            f"masque {cfg.get('elMask')}° · ratio ≥ {cfg.get('ratioMin')}"
            + (" · DONNÉES SIMULÉES" if res.get("simulated") else ""))
sy["A2"].font = NOTE
cols = ["Station", "Sessions", "Fixées", "Flottantes", "Échecs", "Vitesse H (mm/j)", "± (mm/j)", "Azimut (°)",
        "Vitesse U (mm/j)", "Déplacement H cumulé (mm)", "RMS H (mm)", "RMS U (mm)", "Vitesse simulée (mm/j)"]
entete(sy, 4, cols, [10, 10, 9, 11, 9, 14, 9, 11, 13, 15, 11, 11, 14])
for i, st in enumerate(stations):
    rr = 5 + i
    S = res["stations"][st]
    rate, acc, tr = S.get("rate") or {}, S.get("accuracy") or {}, S.get("truth") or {}
    fixed = [x for x in S["sessions"] if x["status"] == "fixée" and x.get("dE") is not None]
    cum = (fixed[-1]["dE"] ** 2 + fixed[-1]["dN"] ** 2) ** 0.5 if fixed else None
    rng = f"Sessions!$B$2:$B${last}"
    rows = [st, f'=COUNTIF({rng},A{rr})', f'=COUNTIFS({rng},A{rr},Sessions!$C$2:$C${last},"fixée")',
            f'=COUNTIFS({rng},A{rr},Sessions!$C$2:$C${last},"flottante")', f'=COUNTIFS({rng},A{rr},Sessions!$C$2:$C${last},"échec")',
            val_(rate.get("h"), 2), val_(rate.get("sh"), 2), val_(rate.get("az"), 0), val_(rate.get("u"), 2), val_(cum, 1),
            val_(acc.get("rmsH"), 1), val_(acc.get("rmsU"), 1), val_(tr.get("rateH"), 2)]
    for j, v in enumerate(rows, 1):
        c = sy.cell(row=rr, column=j, value=v)
        c.font, c.border = (BOLD if j == 1 else BODY), THIN
        c.alignment = Alignment(horizontal="center")
        c.number_format = {6: "0.00", 7: "0.00", 8: "0", 9: "0.00", 10: "0.0", 11: "0.0", 12: "0.0", 13: "0.00"}.get(j, "General")
n0 = 5 + len(stations) + 1
notes = ["Vitesse : régression linéaire pondérée des déplacements des sessions fixées (calcul scripts/process.mjs).",
         "Azimut : direction du déplacement horizontal, en degrés depuis le nord, sens horaire.",
         "RMS H / U : écart à la position vraie (simulation uniquement) — c'est la précision réelle d'une session.",
         "Les comptages (colonnes B à E) sont des formules sur la feuille Sessions."]
for k, t in enumerate(notes):
    sy.cell(row=n0 + k, column=1, value=t).font = NOTE
sy.freeze_panes = "A5"

# ---------------------------------------------------------------- une feuille par station (série temporelle)
for st in stations:
    w = wb.create_sheet(st)
    w["A1"] = f"{st} — série temporelle des déplacements (mm)"
    w["A1"].font = TITLE
    entete(w, 3, ["Date", "Jour", "Statut", "dE", "dN", "dU", "dH", "σE", "σN", "σU"], [12, 7, 11, 9, 9, 9, 9, 8, 8, 8])
    rr = 4
    for s in res["stations"][st]["sessions"]:
        if s.get("dE") is None:
            continue
        row = [datetime.strptime(s["date"], "%Y-%m-%d").date(), s.get("t"), s["status"], val_(s["dE"], 2), val_(s["dN"], 2),
               val_(s["dU"], 2), f"=SQRT(D{rr}^2+E{rr}^2)", val_(s.get("sE"), 2), val_(s.get("sN"), 2), val_(s.get("sU"), 2)]
        for j, v in enumerate(row, 1):
            c = w.cell(row=rr, column=j, value=v)
            c.font, c.border = BODY, THIN
            c.number_format = "dd.mm.yyyy" if j == 1 else ("0" if j == 2 else "0.00")
        rr += 1
    w.cell(row=rr + 1, column=1, value="dH = √(dE² + dN²). Référence : moyenne des 3 premières sessions fixées.").font = NOTE
    w.freeze_panes = "A4"

# ---------------------------------------------------------------- Validation sur fichiers réels
if val:
    v = wb.create_sheet("Validation réelle")
    v["A1"] = "Validation du moteur sur de vraies données GNSS"
    v["A1"].font = TITLE
    v["A2"] = (f"Source : {val['source']}. Enregistrements ZED-F9P : vérifient les orbites, horloges et la troposphère "
               "(positionnement par code comparé à la solution du récepteur). Le décodage RTCM3 est vérifié par aller-retour écriture/lecture.")
    v["A2"].font = NOTE
    entete(v, 4, ["Fichier", "Époques", "Erreurs checksum", "Sat. GPS", "Éph. décodées", "Sat. exclus",
                  "Époques calculées", "RMS H tous sat. (m)", "RMS H après exclusion (m)", "RMS U après exclusion (m)"],
           [26, 9, 10, 9, 10, 10, 10, 13, 14, 14])
    for i, f in enumerate(val["files"]):
        row = [f["file"], f["epochs"], f["badChecksums"], f["gpsSatellites"], f["ephemeridesInFile"],
               ", ".join(f"G{p:02d}" for p in f["excluded"]) or "–", f["sppClean"]["n"],
               f["sppAll"]["rmsH"] if f["sppAll"]["n"] else None, f["sppClean"]["rmsH"] if f["sppClean"]["n"] else None,
               f["sppClean"]["rmsU"] if f["sppClean"]["n"] else None]
        for j, x in enumerate(row, 1):
            c = v.cell(row=5 + i, column=j, value=x)
            c.font, c.border = BODY, THIN
            if j >= 8:
                c.number_format = "0.0"

# ---------------------------------------------------------------- Lisez-moi
lm = wb.create_sheet("Lisez-moi")
lignes = ["Fichier généré automatiquement par GitHub Actions (scripts/export_excel.py) après chaque traitement.",
          "Ne pas modifier : il est réécrit à chaque calcul. Copier les feuilles utiles dans un autre classeur.",
          "Chaîne : fichiers RTCM3 reçus sur Telegram → docs/data/brut/ → doubles différences bi-fréquence + LAMBDA → ce classeur.",
          "Récepteurs : Quectel LG290P. Observations MSM7 (1077 GPS, 1097 Galileo) ; éphémérides 1019/1046 et position 1005 dans le flux de la base.",
          "Références : un satellite de référence par constellation (les biais inter-systèmes ne s'éliminent qu'à l'intérieur d'un système).",
          "Statut : fixée = ambiguïtés entières validées (ratio ≥ 3) ; flottante = non validées (précision décimétrique) ; échec = pas de calcul.",
          "Coordonnées : repère local Est / Nord / Haut centré sur la base."]
lm.column_dimensions["A"].width = 120
for k, t in enumerate(lignes, 1):
    lm.cell(row=k, column=1, value=t).font = BODY

wb.calculation.fullCalcOnLoad = True
os.makedirs(os.path.dirname(OUT), exist_ok=True)
wb.save(OUT)
print(f"Excel écrit : {os.path.relpath(OUT, ROOT)}")
