#!/usr/bin/env python3
"""
Simulateur de fichiers bruts ZED-F9P (UBX-RXM-RAWX) pour tester la chaîne de traitement.

Génère, pour 14 sessions journalières d'une heure (01:00-02:00 GPST, 30 s) :
  - un fichier UBX par station (BASE, STM1, STM2, STM3) au format binaire u-blox réel ;
  - un fichier de navigation RINEX 3.04 (éphémérides diffusées) par jour ;
  - un fichier de vérité terrain (positions exactes, scénarios injectés).

Modèle des observations (GPS L1 C/A + L2C) :
  P = rho + c(dtr - dts) + T + I + mp + bruit
  L = rho + c(dtr - dts) + T - I + lambda*N + mp + bruit   (exprimé en cycles)
avec orbites képlériennes, horloges récepteur/satellite, troposphère de Saastamoinen
+ résidu humide aléatoire, ionosphère à couche mince, multitrajets sinusoïdaux,
bruit dépendant de l'élévation, ambiguïtés entières aléatoires.

Les stations mobiles se déplacent à vitesse constante :
  STM1 5 mm/j, STM2 1 mm/j, STM3 10 mm/j (horizontal, vers l'aval)
  + tassement vertical égal à 30 % du déplacement horizontal.

Usage : python3 sim/generate_dataset.py   (écrit dans docs/data/)
"""
import json
import math
import os
import struct
from datetime import datetime, timedelta

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "data")            # vérité terrain (évaluation uniquement)
CANAL = os.path.join(ROOT, "sim", "canal_telegram")  # canal Telegram simulé : fichiers tels qu'envoyés par la base
CONFIG = os.path.join(ROOT, "config", "reseau.json")

C = 299792458.0
MU = 3.986005e14
OMGE = 7.2921151467e-5
F_REL = -4.442807633e-10
FREQ = {"L1": 1575.42e6, "L2": 1227.60e6}
LAM = {k: C / v for k, v in FREQ.items()}

SEED = 20261125
START = datetime(2026, 11, 25)
NDAYS = 14
SESSION_START = 3600.0          # 01:00:00 GPST
SESSION_LEN = 3600.0
INTERVAL = 30.0

STATIONS = {
    "BASE": {"lat": 46.6800, "lon": 7.2700, "h": 1120.0, "rate": 0.0, "az": 0.0},
    "STM1": {"lat": 46.6712, "lon": 7.2845, "h": 1180.0, "rate": 5.0, "az": 200.0},
    "STM2": {"lat": 46.6695, "lon": 7.2810, "h": 1150.0, "rate": 1.0, "az": 215.0},
    "STM3": {"lat": 46.6728, "lon": 7.2880, "h": 1215.0, "rate": 10.0, "az": 190.0},
}
VERT_RATIO = -0.30

# Scénarios de problèmes injectés (index de jour 0..13)
SCENARIOS = [
    {"day": 2, "station": "STM3", "type": "session_courte",
     "desc": "Coupure d'alimentation : seulement 25 min enregistrées"},
    {"day": 5, "station": "STM3", "type": "masque",
     "desc": "Obstruction (neige / végétation) : satellites sous 35° masqués"},
    {"day": 8, "station": "STM2", "type": "fichier_manquant",
     "desc": "Transfert LoRa échoué : aucun fichier reçu ce jour-là"},
    {"day": 9, "station": "STM1", "type": "saut_de_cycle",
     "desc": "Saut de cycle sur un satellite (perte de verrouillage) en milieu de session"},
    {"day": 11, "station": "STM1", "type": "bruit",
     "desc": "Neige sur l'antenne : bruit de mesure multiplié par 4"},
]


# ------------------------------------------------------------------ géodésie
def geodetic2ecef(lat, lon, h):
    a, f = 6378137.0, 1 / 298.257223563
    e2 = f * (2 - f)
    la, lo = math.radians(lat), math.radians(lon)
    n = a / math.sqrt(1 - e2 * math.sin(la) ** 2)
    return np.array([(n + h) * math.cos(la) * math.cos(lo), (n + h) * math.cos(la) * math.sin(lo),
                     (n * (1 - e2) + h) * math.sin(la)])


def ecef2geodetic(r):
    a, f = 6378137.0, 1 / 298.257223563
    e2 = f * (2 - f)
    x, y, z = r
    p = math.hypot(x, y)
    lat = math.atan2(z, p * (1 - e2))
    for _ in range(8):
        n = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
        h = p / math.cos(lat) - n
        lat = math.atan2(z, p * (1 - e2 * n / (n + h)))
    lon = math.atan2(y, x)
    n = a / math.sqrt(1 - e2 * math.sin(lat) ** 2)
    h = p / math.cos(lat) - n
    return lat, lon, h


def enu_matrix(lat, lon):
    sl, cl, so, co = math.sin(lat), math.cos(lat), math.sin(lon), math.cos(lon)
    return np.array([[-so, co, 0], [-sl * co, -sl * so, cl], [cl * co, cl * so, sl]])


def azel(rr, rs):
    lat, lon, _ = ecef2geodetic(rr)
    e = enu_matrix(lat, lon) @ (rs - rr)
    rng = np.linalg.norm(e)
    return math.atan2(e[0], e[1]), math.asin(e[2] / rng)


def tropo_saast(lat, h, el):
    """Modèle de Saastamoinen identique à RTKLIB (humidité relative 0.7)."""
    if el <= 0:
        return 0.0
    hgt = max(h, 0.0)
    pres = 1013.25 * (1.0 - 2.2557e-5 * hgt) ** 5.2568
    temp = 15.0 - 6.5e-3 * hgt + 273.16
    e = 6.108 * 0.7 * math.exp((17.15 * temp - 4684.0) / (temp - 38.45))
    z = math.pi / 2 - el
    trph = 0.0022768 * pres / (1.0 - 0.00266 * math.cos(2 * lat) - 0.00028 * hgt / 1e3) / math.cos(z)
    trpw = 0.002277 * (1255.0 / temp + 0.05) * e / math.cos(z)
    return trph + trpw


# ------------------------------------------------------------------ orbites
def make_constellation(rng):
    sats = {}
    prn = 1
    for plane in range(6):
        omg0 = math.radians(plane * 60.0 + 17.0)
        for slot in range(5 if plane < 5 else 6):
            if prn > 31:
                break
            sats[prn] = {
                "sqrtA": math.sqrt(26559710.0 + rng.normal(0, 3000)),
                "e": abs(rng.normal(0.008, 0.004)),
                "i0": math.radians(55.0 + rng.normal(0, 0.8)),
                "OMG0": omg0 + rng.normal(0, 0.01),
                "omg": rng.uniform(-math.pi, math.pi),
                "M0": (slot * 2 * math.pi / (5 if plane < 5 else 6) + plane * 0.35 + rng.normal(0, 0.05)) % (2 * math.pi) - math.pi,
                "deln": 4.5e-9 + rng.normal(0, 3e-10),
                "OMGd": -8.0e-9 + rng.normal(0, 3e-10),
                "idot": rng.normal(0, 2e-10),
                "af0": rng.normal(0, 1.5e-4), "af1": rng.normal(0, 3e-12), "af2": 0.0,
            }
            prn += 1
    return sats


def eph_for_day(base, week, toe, day):
    """Éphéméride du jour : les éléments dérivent légèrement d'un jour à l'autre."""
    e = dict(base)
    e["M0"] = (base["M0"] + day * 0.0127) % (2 * math.pi) - math.pi
    e["OMG0"] = base["OMG0"] + day * base["OMGd"] * 86400.0
    e["af0"] = base["af0"] + day * 2e-9
    e.update({"week": week, "toe": toe, "toc": toe, "iode": day % 256, "crs": 0.0, "crc": 0.0, "cus": 0.0,
              "cuc": 0.0, "cis": 0.0, "cic": 0.0, "tgd": 0.0})
    return e


def sat_pos_clk(e, t):
    """Position ECEF et biais d'horloge du satellite (algorithme IS-GPS-200), t = TOW (s)."""
    tk = t - e["toe"]
    if tk > 302400: tk -= 604800
    if tk < -302400: tk += 604800
    A = e["sqrtA"] ** 2
    n = math.sqrt(MU / A ** 3) + e["deln"]
    M = e["M0"] + n * tk
    E = M
    for _ in range(30):
        En = M + e["e"] * math.sin(E)
        if abs(En - E) < 1e-14:
            E = En
            break
        E = En
    sinE, cosE = math.sin(E), math.cos(E)
    nu = math.atan2(math.sqrt(1 - e["e"] ** 2) * sinE, cosE - e["e"])
    phi = nu + e["omg"]
    s2, c2 = math.sin(2 * phi), math.cos(2 * phi)
    u = phi + e["cus"] * s2 + e["cuc"] * c2
    r = A * (1 - e["e"] * cosE) + e["crs"] * s2 + e["crc"] * c2
    i = e["i0"] + e["cis"] * s2 + e["cic"] * c2 + e["idot"] * tk
    xp, yp = r * math.cos(u), r * math.sin(u)
    O = e["OMG0"] + (e["OMGd"] - OMGE) * tk - OMGE * e["toe"]
    x = xp * math.cos(O) - yp * math.cos(i) * math.sin(O)
    y = xp * math.sin(O) + yp * math.cos(i) * math.cos(O)
    z = yp * math.sin(i)
    dt = t - e["toc"]
    if dt > 302400: dt -= 604800
    if dt < -302400: dt += 604800
    dts = e["af0"] + e["af1"] * dt + e["af2"] * dt * dt + F_REL * e["e"] * e["sqrtA"] * sinE - e["tgd"]
    return np.array([x, y, z]), dts


def geom_range(e, t_rx, rr):
    tau = 0.075
    for _ in range(4):
        rs, dts = sat_pos_clk(e, t_rx - tau)
        th = OMGE * tau
        rs = np.array([rs[0] * math.cos(th) + rs[1] * math.sin(th), -rs[0] * math.sin(th) + rs[1] * math.cos(th), rs[2]])
        rho = np.linalg.norm(rs - rr)
        tau = rho / C
    return rho, rs, dts


# ------------------------------------------------------------------ formats
def rinex_nav(ephs, path, date):
    def d(x):
        return f"{x:19.12E}".replace("E", "D")
    lines = [
        f"{'3.04':>9}{'':11}{'N: GNSS NAV DATA':<20}{'G: GPS':<20}RINEX VERSION / TYPE",
        f"{'sim/generate_dataset':<20}{'aubin44/GNSS':<20}{date.strftime('%Y%m%d') + ' 000000 UTC':<20}PGM / RUN BY / DATE",
        f"{'Fichier de navigation SIMULE (orbites synthetiques)':<60}COMMENT",
        f"{18:6d}{'':54}LEAP SECONDS",
        f"{'':60}END OF HEADER",
    ]
    for prn, e in sorted(ephs.items()):
        tt = date + timedelta(seconds=e["toc"] % 86400)
        lines.append(f"G{prn:02d} {tt.year:04d} {tt.month:02d} {tt.day:02d} {tt.hour:02d} {tt.minute:02d} {tt.second:02d}"
                     f"{d(e['af0'])}{d(e['af1'])}{d(e['af2'])}")
        rows = [[e["iode"], e["crs"], e["deln"], e["M0"]], [e["cuc"], e["e"], e["cus"], e["sqrtA"]],
                [e["toe"], e["cic"], e["OMG0"], e["cis"]], [e["i0"], e["crc"], e["omg"], e["OMGd"]],
                [e["idot"], 1.0, e["week"], 0.0], [2.0, 0.0, e["tgd"], e["iode"]], [e["toe"] - 7200.0, 4.0]]
        for row in rows:
            lines.append("    " + "".join(d(v) for v in row))
    with open(path, "w") as f:
        f.write("\n".join(lines) + "\n")


def ubx_frame(cls, mid, payload):
    body = struct.pack("<BBH", cls, mid, len(payload)) + payload
    a = b = 0
    for byte in body:
        a = (a + byte) & 0xFF
        b = (b + a) & 0xFF
    return b"\xb5\x62" + body + bytes([a, b])


def rawx(tow, week, meas):
    payload = struct.pack("<dHbBBB2x", tow, week, 18, len(meas), 0x01, 0x01)
    for m in meas:
        payload += struct.pack("<ddfBBBBHBBBBBx", m["pr"], m["cp"], m["dop"], 0, m["prn"], m["sig"], 0,
                               m["lock"], m["cno"], 5, 2, 3, 0x0F)
    return ubx_frame(0x02, 0x15, payload)


# ------------------------------------------------------------------ simulation
def gps_week_tow(dt):
    d = dt - datetime(1980, 1, 6)
    s = d.days * 86400 + d.seconds
    return s // 604800, s % 604800


def main():
    rng = np.random.default_rng(SEED)
    os.makedirs(CANAL, exist_ok=True)
    os.makedirs(os.path.dirname(CONFIG), exist_ok=True)
    messages = []

    def post(fname, station, date, minute):
        """Message du canal simulé : envoyé par la base après la session du jour."""
        t = date + timedelta(hours=2, minutes=15 + minute)
        messages.append({"id": len(messages) + 1, "date": t.strftime("%Y-%m-%dT%H:%M:00Z"), "file": fname,
                         "caption": f"{station} {date.strftime('%Y-%m-%d')} session 01:00-02:00 GPST"})
    cons = make_constellation(rng)

    ref = {k: geodetic2ecef(v["lat"], v["lon"], v["h"]) for k, v in STATIONS.items()}
    clk = {k: {"off": rng.uniform(-2e-4, 2e-4), "drift": rng.normal(0, 2e-9)} for k in STATIONS}
    iono_v = 0.9  # m, retard vertical L1 de nuit

    truth = {"description": "Vérité terrain de la simulation (ne sert qu'à évaluer la précision)",
             "stations": {}, "sessions": {}, "scenarios": SCENARIOS,
             "model": {"vert_ratio": VERT_RATIO, "reference_day": START.strftime("%Y-%m-%d")}}
    for k, v in STATIONS.items():
        truth["stations"][k] = {"lat": v["lat"], "lon": v["lon"], "h": v["h"], "rate_mm_per_day": v["rate"],
                                "azimuth_deg": v["az"], "xyz_day0": ref[k].tolist()}
    manifest = {"base": {"id": "BASE", "xyz": ref["BASE"].tolist()},
                "stations": ["STM1", "STM2", "STM3"], "interval": INTERVAL, "sessions": []}

    scen = {(s["day"], s["station"]): s for s in SCENARIOS}

    for day in range(NDAYS):
        date = START + timedelta(days=day)
        week, tow0 = gps_week_tow(date)
        toe = tow0 + 7200.0
        ephs = {prn: eph_for_day(b, week, toe, day) for prn, b in cons.items()}
        tag = date.strftime("%Y%m%d")
        nav_name = f"BRDC_{tag}.rnx"
        rinex_nav(ephs, os.path.join(CANAL, nav_name), date)
        post(nav_name, "NAV", date, 0)
        sess = {"date": date.strftime("%Y-%m-%d"), "nav": nav_name, "files": {}}
        truth["sessions"][sess["date"]] = {}

        for st, cfg in STATIONS.items():
            sc = scen.get((day, st))
            # position vraie de la station ce jour-là
            lat, lon = math.radians(cfg["lat"]), math.radians(cfg["lon"])
            Rm = enu_matrix(lat, lon)
            dh = cfg["rate"] * day / 1000.0
            de = dh * math.sin(math.radians(cfg["az"]))
            dn = dh * math.cos(math.radians(cfg["az"]))
            du = VERT_RATIO * dh
            rr = ref[st] + Rm.T @ np.array([de, dn, du])
            truth["sessions"][sess["date"]][st] = {"xyz": rr.tolist(), "dE": de, "dN": dn, "dU": du}
            if sc and sc["type"] == "fichier_manquant":
                continue

            glat, glon, gh = ecef2geodetic(rr)
            mask = math.radians(35.0 if sc and sc["type"] == "masque" else 10.0)
            noise_k = 4.0 if sc and sc["type"] == "bruit" else 1.0
            nep = int(SESSION_LEN / INTERVAL)
            if sc and sc["type"] == "session_courte":
                nep = int(25 * 60 / INTERVAL)
            zwd_res = rng.normal(0, 0.004)                  # résidu humide zénithal (m)
            iono_grad = 1 + 0.002 * (rr[0] - ref["BASE"][0]) / 1000.0
            amb = {}
            lock_start = {}
            mp = {}
            slip_prn = None
            slip_target = None
            if sc and sc["type"] == "saut_de_cycle":
                t70 = tow0 + SESSION_START + 70 * INTERVAL
                els = {p: azel(rr, geom_range(e, t70, rr)[1])[1] for p, e in ephs.items()}
                slip_target = max(els, key=els.get)
            buf = b""
            for ep in range(nep):
                tow = tow0 + SESSION_START + ep * INTERVAL
                t_abs = day * 86400 + SESSION_START + ep * INTERVAL
                dtr = clk[st]["off"] + clk[st]["drift"] * t_abs
                t_true = tow - dtr
                meas = []
                for prn, e in ephs.items():
                    rho, rs, dts = geom_range(e, t_true, rr)
                    az, el = azel(rr, rs)
                    if el < mask:
                        lock_start.pop(prn, None)
                        continue
                    sinel = math.sin(el)
                    trop = tropo_saast(glat, gh, el) + zwd_res / sinel
                    zp = math.asin(6371000.0 / 6721000.0 * math.cos(el))
                    I1 = iono_v * iono_grad / math.cos(zp)
                    rho2, _, _ = geom_range(e, t_true + 0.5, rr)
                    rdot = (rho2 - rho) / 0.5
                    if prn not in lock_start:
                        lock_start[prn] = ep
                        amb[prn] = {"L1": int(rng.integers(-5_000_000, 5_000_000)), "L2": int(rng.integers(-5_000_000, 5_000_000))}
                        mp[prn] = {"ph": rng.uniform(0.001, 0.004), "pr": rng.uniform(0.1, 0.5),
                                   "T": rng.uniform(300, 1200), "phi": rng.uniform(0, 2 * math.pi)}
                    if prn == slip_target and ep == 70 and slip_prn is None:
                        slip_prn = prn
                        amb[prn]["L1"] += 7
                        amb[prn]["L2"] += 5
                        lock_start[prn] = ep
                    m = mp[prn]
                    mpf = math.sin(2 * math.pi * ep * INTERVAL / m["T"] + m["phi"]) / max(sinel, 0.25)
                    fac = noise_k * (0.5 + 0.5 / sinel)
                    lock_ms = min(int((ep - lock_start[prn]) * INTERVAL * 1000), 65535)
                    cno = int(min(50, 32 + 16 * sinel - (6 if noise_k > 1 else 0)))
                    for sig, sigid in (("L1", 0), ("L2", 3)):
                        k = (FREQ["L1"] / FREQ[sig]) ** 2
                        lam = LAM[sig]
                        common = rho + C * (dtr - dts) + trop
                        pr = common + k * I1 + m["pr"] * mpf + rng.normal(0, 0.25 * fac)
                        ph = common - k * I1 + m["ph"] * mpf + rng.normal(0, 0.0015 * fac)
                        cp = ph / lam + amb[prn][sig]
                        meas.append({"prn": prn, "sig": sigid, "pr": pr, "cp": cp, "dop": -rdot / lam,
                                     "lock": lock_ms, "cno": cno - (3 if sig == "L2" else 0)})
                buf += rawx(tow, week, meas)
            fname = f"{st}_{tag}.ubx"
            with open(os.path.join(CANAL, fname), "wb") as f:
                f.write(buf)
            post(fname, st, date, 1 + list(STATIONS).index(st))
            sess["files"][st] = fname
        manifest["sessions"].append(sess)
        print(date.strftime("%Y-%m-%d"), ", ".join(sorted(sess["files"])))

    reseau = {"description": "Configuration du réseau : coordonnées connues de la base (ECEF WGS84, m) et stations",
              "base": manifest["base"], "stations": manifest["stations"], "interval": INTERVAL}
    with open(CONFIG, "w") as f:
        json.dump(reseau, f, indent=1)
    with open(os.path.join(CANAL, "messages.json"), "w") as f:
        json.dump({"description": "Canal Telegram simulé (ordre d'arrivée des messages)", "messages": messages}, f, indent=1)
    with open(os.path.join(OUT, "truth.json"), "w") as f:
        json.dump(truth, f, indent=1)


if __name__ == "__main__":
    main()
