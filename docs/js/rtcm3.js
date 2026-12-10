// rtcm3.js — décodage RTCM 3.3 : trames, observations MSM4/5/6/7, éphémérides, position de la base.
// Format de sortie du Quectel LG290P : les observations brutes sortent en RTCM3 (il n'existe pas
// de message brut propriétaire). Ce module remplace le décodage UBX-RXM-RAWX du ZED-F9P.
//
// Références : RTCM 10403.3 ; IS-GPS-200 ; Galileo OS SIS ICD.

const CLIGHT = 299792458.0;
const P2 = (n) => Math.pow(2, n);
const SC2RAD = Math.PI; // semi-cercles → radians

// Fréquences porteuses, en Hz, par système et bande RTCM
export const FREQ = {
  G: { 1: 1575.42e6, 2: 1227.60e6, 5: 1176.45e6 },
  E: { 1: 1575.42e6, 5: 1176.45e6, 6: 1278.75e6, 7: 1207.14e6, 8: 1191.795e6 },
  C: { 2: 1561.098e6, 7: 1207.14e6, 6: 1268.52e6, 1: 1575.42e6, 5: 1176.45e6 },
};

// Signaux MSM : indice du masque (1..32) → code RINEX. Le premier caractère donne la bande.
const SIG = {
  G: { 2: "1C", 3: "1P", 4: "1W", 8: "2C", 9: "2P", 10: "2W", 15: "2S", 16: "2L", 17: "2X", 22: "5I", 23: "5Q", 24: "5X", 30: "1S", 31: "1L", 32: "1X" },
  E: { 2: "1C", 3: "1A", 4: "1B", 5: "1X", 6: "1Z", 8: "6C", 9: "6A", 10: "6B", 11: "6X", 12: "6Z", 14: "7I", 15: "7Q", 16: "7X", 18: "8I", 19: "8Q", 20: "8X", 22: "5I", 23: "5Q", 24: "5X" },
  C: { 2: "2I", 3: "2Q", 4: "2X", 8: "6I", 9: "6Q", 10: "6X", 14: "7I", 15: "7Q", 16: "7X", 22: "5D", 23: "5P", 24: "5X" },
};
// Numéro de message MSM → système et type (4, 5, 6 ou 7)
const MSM = {};
for (const [base, sys] of [[1070, "G"], [1080, "R"], [1090, "E"], [1110, "J"], [1120, "C"]])
  for (let t = 1; t <= 7; t++) MSM[base + t] = { sys, type: t };   // ex. GPS : 1071 = MSM1 … 1077 = MSM7

// ------------------------------------------------------------------ CRC-24Q et lecture de bits
const CRC_TAB = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i << 16;
    for (let j = 0; j < 8; j++) { c <<= 1; if (c & 0x1000000) c ^= 0x1864cfb; }
    t[i] = c & 0xffffff;
  }
  return t;
})();
function crc24q(buf, len) {
  let c = 0;
  for (let i = 0; i < len; i++) c = ((c << 8) & 0xffffff) ^ CRC_TAB[((c >> 16) ^ buf[i]) & 0xff];
  return c;
}

class Bits {
  constructor(u8, start) { this.u = u8; this.p = start * 8; }
  u_(n) { // entier non signé sur n bits (n ≤ 32)
    let v = 0;
    for (let i = 0; i < n; i++, this.p++) v = v * 2 + ((this.u[this.p >> 3] >> (7 - (this.p & 7))) & 1);
    return v;
  }
  i_(n) { const v = this.u_(n); return v >= P2(n - 1) ? v - P2(n) : v; }   // complément à deux
  // entiers de plus de 32 bits (masque satellites) : renvoie un tableau de bits
  mask(n) { const a = []; for (let i = 0; i < n; i++) a.push(this.u_(1)); return a; }
}
// Valeur invalide : tous les bits à 1 avec le bit de signe (RTCM code ainsi « pas de mesure »)
const invalide = (v, n) => v === -P2(n - 1);

// ------------------------------------------------------------------ parcours des trames
/** Découpe un flux RTCM3 en trames valides. Renvoie {frames:[{type, u8, start, len}], bad} */
export function scanFrames(buffer) {
  const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const frames = [];
  let bad = 0, i = 0;
  while (i + 6 <= u8.length) {
    if (u8[i] !== 0xd3) { i++; continue; }
    const len = ((u8[i + 1] & 0x03) << 8) | u8[i + 2];
    if (i + 3 + len + 3 > u8.length) break;
    const recu = (u8[i + 3 + len] << 16) | (u8[i + 4 + len] << 8) | u8[i + 5 + len];
    if (crc24q(u8.subarray(i, i + 3 + len), 3 + len) !== recu) { bad++; i++; continue; }
    const type = (u8[i + 3] << 4) | (u8[i + 4] >> 4);
    frames.push({ type, u8, start: i + 3, len });
    i += 6 + len;
  }
  return { frames, bad };
}

// ------------------------------------------------------------------ observations MSM
function decodeMSM(fr, sys, type) {
  const b = new Bits(fr.u8, fr.start);
  b.u_(12);                                  // numéro de message
  const staId = b.u_(12);
  const tow = b.u_(30) / 1000;               // TOW en s (GPS/Galileo/BeiDou : même échelle)
  b.u_(1); b.u_(3); b.u_(7); b.u_(2); b.u_(2); b.u_(1); b.u_(3);
  const satMask = b.mask(64), sigMask = b.mask(32);
  const sats = [], sigs = [];
  satMask.forEach((v, i) => v && sats.push(i + 1));
  sigMask.forEach((v, i) => v && sigs.push(i + 1));
  const cell = b.mask(sats.length * sigs.length);
  const ncell = cell.reduce((a, v) => a + v, 0);
  const ext = type === 5 || type === 7, hr = type === 6 || type === 7;

  const rngI = sats.map(() => b.u_(8));                       // ms entières
  if (ext) sats.forEach(() => b.u_(4));                       // info supplémentaire (canal GLONASS)
  const rngM = sats.map(() => b.u_(10));                      // reste, 2^-10 ms
  if (ext) sats.forEach(() => b.i_(14));                      // taux approché

  const n = ncell;
  const fPr = [], fPh = [], lock = [], half = [], cnr = [];
  for (let k = 0; k < n; k++) fPr.push(hr ? b.i_(20) : b.i_(15));
  for (let k = 0; k < n; k++) fPh.push(hr ? b.i_(24) : b.i_(22));
  for (let k = 0; k < n; k++) lock.push(hr ? b.u_(10) : b.u_(4));
  for (let k = 0; k < n; k++) half.push(b.u_(1));
  for (let k = 0; k < n; k++) cnr.push(hr ? b.u_(10) / 16 : b.u_(6));
  if (ext) for (let k = 0; k < n; k++) b.i_(15);              // taux fin

  const sPr = hr ? P2(-29) : P2(-24), sPh = hr ? P2(-31) : P2(-29);
  const meas = [];
  let c = 0;
  for (let i = 0; i < sats.length; i++) {
    for (let j = 0; j < sigs.length; j++) {
      if (!cell[i * sigs.length + j]) continue;
      const k = c++;
      const code = SIG[sys] && SIG[sys][sigs[j]];
      if (!code || rngI[i] === 255) continue;
      if (invalide(fPr[k], hr ? 20 : 15) && invalide(fPh[k], hr ? 24 : 22)) continue;
      const rough = (rngI[i] + rngM[i] * P2(-10)) * 0.001;    // s
      const band = +code[0];
      const freq = FREQ[sys] && FREQ[sys][band];
      if (!freq) continue;
      const lam = CLIGHT / freq;
      const pr = invalide(fPr[k], hr ? 20 : 15) ? NaN : CLIGHT * (rough + fPr[k] * sPr * 0.001);
      const ph = invalide(fPh[k], hr ? 24 : 22) ? NaN : CLIGHT * (rough + fPh[k] * sPh * 0.001);
      meas.push({
        sat: sys + String(sats[i]).padStart(2, "0"), sys, prn: sats[i], code, band,
        freq, lam, pr, cp: ph / lam, cno: cnr[k],
        lock: lock[k], half: half[k],
      });
    }
  }
  return { tow, meas };
}

/** Décode un fichier RTCM3 complet : époques d'observation, éphémérides, position de station. */
export function parseRTCM(buffer, opt = {}) {
  const systemes = opt.systemes || ["G", "E"];
  const { frames, bad } = scanFrames(buffer);
  const parEpoque = new Map();
  const ephs = {};
  let staPos = null, types = {};
  for (const fr of frames) {
    types[fr.type] = (types[fr.type] || 0) + 1;
    const m = MSM[fr.type];
    if (m && m.type >= 4 && systemes.includes(m.sys)) {
      const o = decodeMSM(fr, m.sys, m.type);
      if (!o.meas.length) continue;
      const cle = Math.round(o.tow * 1000);
      if (!parEpoque.has(cle)) parEpoque.set(cle, { tow: o.tow, meas: [] });
      parEpoque.get(cle).meas.push(...o.meas);
    } else if (fr.type === 1019 || fr.type === 1046) {
      const e = fr.type === 1019 ? eph1019(fr) : eph1046(fr);
      if (e) { (ephs[e.sat] = ephs[e.sat] || []).push(e); }
    } else if (fr.type === 1005 || fr.type === 1006) {
      staPos = sta1005(fr);
    }
  }
  const epochs = [...parEpoque.values()].sort((a, b) => a.tow - b.tow);
  return { epochs, ephs, staPos, badFrames: bad, frameTypes: types, frames: frames.length };
}

// ------------------------------------------------------------------ éphémérides
function eph1019(fr) {
  const b = new Bits(fr.u8, fr.start);
  b.u_(12);
  const prn = b.u_(6), week = b.u_(10);
  b.u_(4); b.u_(2);
  const idot = b.i_(14) * P2(-43) * SC2RAD, iode = b.u_(8), toc = b.u_(16) * 16;
  const af2 = b.i_(8) * P2(-55), af1 = b.i_(16) * P2(-43), af0 = b.i_(22) * P2(-31);
  b.u_(10);
  const crs = b.i_(16) * P2(-5), deln = b.i_(16) * P2(-43) * SC2RAD, M0 = b.i_(32) * P2(-31) * SC2RAD;
  const cuc = b.i_(16) * P2(-29), e = b.u_(32) * P2(-33), cus = b.i_(16) * P2(-29);
  const sqrtA = b.u_(32) * P2(-19), toe = b.u_(16) * 16;
  const cic = b.i_(16) * P2(-29), OMG0 = b.i_(32) * P2(-31) * SC2RAD;
  const cis = b.i_(16) * P2(-29), i0 = b.i_(32) * P2(-31) * SC2RAD;
  const crc = b.i_(16) * P2(-5), omg = b.i_(32) * P2(-31) * SC2RAD, OMGd = b.i_(24) * P2(-43) * SC2RAD;
  const tgd = b.i_(8) * P2(-31), health = b.u_(6);
  if (!sqrtA) return null;
  return { sat: "G" + String(prn).padStart(2, "0"), sys: "G", prn, week: week + 2048, iode, toc, toe,
    af0, af1, af2, crs, deln, M0, cuc, e, cus, sqrtA, cic, OMG0, cis, i0, crc, omg, OMGd, idot, tgd, health };
}

function eph1046(fr) {
  const b = new Bits(fr.u8, fr.start);
  b.u_(12);
  const prn = b.u_(6), week = b.u_(12), iode = b.u_(10);
  b.u_(8);
  const idot = b.i_(14) * P2(-43) * SC2RAD, toc = b.u_(14) * 60;
  const af2 = b.i_(6) * P2(-59), af1 = b.i_(21) * P2(-46), af0 = b.i_(31) * P2(-34);
  const crs = b.i_(16) * P2(-5), deln = b.i_(16) * P2(-43) * SC2RAD, M0 = b.i_(32) * P2(-31) * SC2RAD;
  const cuc = b.i_(16) * P2(-29), e = b.u_(32) * P2(-33), cus = b.i_(16) * P2(-29);
  const sqrtA = b.u_(32) * P2(-19), toe = b.u_(14) * 60;
  const cic = b.i_(16) * P2(-29), OMG0 = b.i_(32) * P2(-31) * SC2RAD;
  const cis = b.i_(16) * P2(-29), i0 = b.i_(32) * P2(-31) * SC2RAD;
  const crc = b.i_(16) * P2(-5), omg = b.i_(32) * P2(-31) * SC2RAD, OMGd = b.i_(24) * P2(-43) * SC2RAD;
  const bgd = b.i_(10) * P2(-32);
  b.i_(10);
  const health = b.u_(2);
  if (!sqrtA) return null;
  // Semaine GST comptée depuis le 22.08.1999, soit 1024 semaines après l'origine GPS.
  // Le champ fait 12 bits : pas de repli à corriger, contrairement aux 10 bits du GPS.
  return { sat: "E" + String(prn).padStart(2, "0"), sys: "E", prn, week: week + 1024, iode, toc, toe,
    af0, af1, af2, crs, deln, M0, cuc, e, cus, sqrtA, cic, OMG0, cis, i0, crc, omg, OMGd, idot, tgd: bgd, health };
}

function sta1005(fr) {
  const b = new Bits(fr.u8, fr.start);
  b.u_(12); b.u_(12); b.u_(6); b.u_(1); b.u_(1); b.u_(1); b.u_(1); b.u_(1); b.u_(1);
  const lire = () => { const h = b.i_(6), l = b.u_(32); return (h * 4294967296 + l) * 1e-4; };
  const x = lire(); b.u_(1); b.u_(1);
  const y = lire(); b.u_(2);
  const z = lire();
  return [x, y, z];
}
