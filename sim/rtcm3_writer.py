#!/usr/bin/env python3
"""
Écriture de trames RTCM 3.3 : observations MSM7, éphémérides GPS (1019) et Galileo (1046),
position de station (1005). Sert à produire des fichiers au format de sortie du Quectel LG290P.
"""
import math

C = 299792458.0
SC2RAD = math.pi

# Signaux : code RINEX → indice du masque MSM (RTCM 10403.3)
SIG_ID = {
    "G": {"1C": 2, "1W": 4, "2L": 16, "2W": 10, "2X": 17, "5Q": 23, "5X": 24},
    "E": {"1C": 2, "1B": 4, "1X": 5, "5Q": 23, "5X": 24, "7Q": 15, "7X": 16},
}
MSM7 = {"G": 1077, "E": 1097, "C": 1127}
FREQ = {
    "G": {1: 1575.42e6, 2: 1227.60e6, 5: 1176.45e6},
    "E": {1: 1575.42e6, 5: 1176.45e6, 7: 1207.14e6, 6: 1278.75e6},
}

_CRC = []
for _i in range(256):
    _c = _i << 16
    for _ in range(8):
        _c <<= 1
        if _c & 0x1000000:
            _c ^= 0x1864CFB
    _CRC.append(_c & 0xFFFFFF)


def crc24q(data):
    c = 0
    for byte in data:
        c = ((c << 8) & 0xFFFFFF) ^ _CRC[((c >> 16) ^ byte) & 0xFF]
    return c


class Bits:
    """Accumulateur de bits, poids forts en premier."""

    def __init__(self):
        self.v, self.n = 0, 0

    def u(self, val, n):
        val = int(val) & ((1 << n) - 1)
        self.v = (self.v << n) | val
        self.n += n
        return self

    def i(self, val, n):
        val = int(round(val))
        if val < 0:
            val += 1 << n
        return self.u(val, n)

    def bytes(self):
        pad = (-self.n) % 8
        v = self.v << pad
        return v.to_bytes((self.n + pad) // 8, "big")


def frame(bits):
    """Encadre une charge utile : 0xD3, longueur sur 10 bits, données, CRC-24Q."""
    payload = bits.bytes()
    head = bytes([0xD3, (len(payload) >> 8) & 0x03, len(payload) & 0xFF])
    crc = crc24q(head + payload)
    return head + payload + bytes([(crc >> 16) & 0xFF, (crc >> 8) & 0xFF, crc & 0xFF])


# ------------------------------------------------------------------ observations
def msm7(sys, tow, sats, sta_id=0):
    """
    sats : {prn: {code_rinex: {"pr": m, "cp": cycles, "cno": dBHz, "lock": ms}}}
    Les mesures de phase doivent rester à moins de ~1 km de la pseudo-distance
    (contrainte du champ « fine phase range » du MSM7).
    """
    prns = sorted(sats)
    codes = sorted({c for s in sats.values() for c in s}, key=lambda c: SIG_ID[sys][c])
    b = Bits()
    b.u(MSM7[sys], 12).u(sta_id, 12).u(round(tow * 1000), 30)
    b.u(0, 1).u(0, 3).u(0, 7).u(0, 2).u(0, 2).u(0, 1).u(0, 3)
    masque = 0
    for p in prns:
        masque |= 1 << (64 - p)
    b.u(masque, 64)
    msig = 0
    for c in codes:
        msig |= 1 << (32 - SIG_ID[sys][c])
    b.u(msig, 32)
    cellules = []
    for p in prns:
        for c in codes:
            cellules.append(1 if c in sats[p] else 0)
    for x in cellules:
        b.u(x, 1)

    # bloc satellite : distance approchée, en millisecondes
    rough = {}
    for p in prns:
        pr0 = next(iter(sats[p].values()))["pr"]
        q = round(pr0 / C * 1000 * 1024)          # unités de 2^-10 ms
        rough[p] = q
        b.u(q >> 10, 8)
    for p in prns:
        b.u(0, 4)                                  # info supplémentaire (inutilisée hors GLONASS)
    for p in prns:
        b.u(rough[p] & 1023, 10)
    for p in prns:
        b.i(0, 14)                                 # taux approché (non simulé)

    fpr, fph, lock, half, cnr = [], [], [], [], []
    for p in prns:
        for c in codes:
            m = sats[p].get(c)
            if not m:
                continue
            base_ms = rough[p] / 1024.0
            fpr.append(round((m["pr"] / C * 1000 - base_ms) * 2**29))
            lam = C / FREQ[sys][int(c[0])]
            fph.append(round((m["cp"] * lam / C * 1000 - base_ms) * 2**31))
            # indicateur de verrouillage étendu (DF407) : table logarithmique simplifiée
            lock.append(min(1023, int(m["lock"] / 1000)))
            half.append(0)
            cnr.append(min(1023, round(m["cno"] * 16)))
    for v in fpr:
        b.i(v, 20)
    for v in fph:
        b.i(v, 24)
    for v in lock:
        b.u(v, 10)
    for v in half:
        b.u(v, 1)
    for v in cnr:
        b.u(v, 10)
    for _ in fpr:
        b.i(0, 15)                                 # taux fin (non simulé)
    return frame(b)


# ------------------------------------------------------------------ éphémérides
def eph_1019(prn, e):
    b = Bits()
    b.u(1019, 12).u(prn, 6).u(e["week"] % 1024, 10).u(0, 4).u(0, 2)
    b.i(e["idot"] / SC2RAD * 2**43, 14).u(e["iode"], 8).u(round(e["toc"] / 16), 16)
    b.i(e["af2"] * 2**55, 8).i(e["af1"] * 2**43, 16).i(e["af0"] * 2**31, 22).u(e["iode"], 10)
    b.i(e["crs"] * 2**5, 16).i(e["deln"] / SC2RAD * 2**43, 16).i(e["M0"] / SC2RAD * 2**31, 32)
    b.i(e["cuc"] * 2**29, 16).u(e["e"] * 2**33, 32).i(e["cus"] * 2**29, 16).u(e["sqrtA"] * 2**19, 32)
    b.u(round(e["toe"] / 16), 16)
    b.i(e["cic"] * 2**29, 16).i(e["OMG0"] / SC2RAD * 2**31, 32)
    b.i(e["cis"] * 2**29, 16).i(e["i0"] / SC2RAD * 2**31, 32)
    b.i(e["crc"] * 2**5, 16).i(e["omg"] / SC2RAD * 2**31, 32).i(e["OMGd"] / SC2RAD * 2**43, 24)
    b.i(e["tgd"] * 2**31, 8).u(0, 6).u(0, 1).u(0, 1)
    return frame(b)


def eph_1046(prn, e):
    b = Bits()
    # semaine GST = semaine GPS − 1024
    b.u(1046, 12).u(prn, 6).u((e["week"] - 1024) % 4096, 12).u(e["iode"] % 1024, 10).u(0, 8)
    b.i(e["idot"] / SC2RAD * 2**43, 14).u(round(e["toc"] / 60), 14)
    b.i(e["af2"] * 2**59, 6).i(e["af1"] * 2**46, 21).i(e["af0"] * 2**34, 31)
    b.i(e["crs"] * 2**5, 16).i(e["deln"] / SC2RAD * 2**43, 16).i(e["M0"] / SC2RAD * 2**31, 32)
    b.i(e["cuc"] * 2**29, 16).u(e["e"] * 2**33, 32).i(e["cus"] * 2**29, 16).u(e["sqrtA"] * 2**19, 32)
    b.u(round(e["toe"] / 60), 14)
    b.i(e["cic"] * 2**29, 16).i(e["OMG0"] / SC2RAD * 2**31, 32)
    b.i(e["cis"] * 2**29, 16).i(e["i0"] / SC2RAD * 2**31, 32)
    b.i(e["crc"] * 2**5, 16).i(e["omg"] / SC2RAD * 2**31, 32).i(e["OMGd"] / SC2RAD * 2**43, 24)
    b.i(e["tgd"] * 2**32, 10).i(e["tgd"] * 2**32, 10)
    b.u(0, 2).u(0, 1).u(0, 2).u(0, 1).u(0, 2)
    return frame(b)


def sta_1005(xyz, sta_id=0):
    b = Bits()
    b.u(1005, 12).u(sta_id, 12).u(0, 6).u(1, 1).u(1, 1).u(0, 1).u(1, 1).u(0, 1).u(0, 1)
    b.i(xyz[0] * 1e4, 38).u(1, 1).u(0, 1)
    b.i(xyz[1] * 1e4, 38).u(0, 2)
    b.i(xyz[2] * 1e4, 38)
    return frame(b)
