// gnss-core.js — moteur de traitement GNSS (navigateur et Node.js)
//
// Chaîne : UBX-RXM-RAWX (fichiers bruts ZED-F9P) + navigation RINEX 3
//   → positionnement par code (SPP) de chaque époque (horloge récepteur)
//   → doubles différences base–mobile code + phase L1/L2
//   → moindres carrés statiques sur toute la session (solution flottante)
//   → résolution des ambiguïtés entières (LAMBDA, test du ratio)
//   → position fixée de la station mobile, déplacements ENU.
//
// Aucune dépendance externe. Module ES utilisé par scripts/process.mjs
// (GitHub Actions) et par docs/js/worker.js (traitement en direct sur le site).

export const CLIGHT = 299792458.0;
const MU = 3.986005e14;          // GPS (IS-GPS-200)
const MU_SYS = { G: 3.986005e14, E: 3.986004418e14, C: 3.986004418e14 };
const FREL_SYS = { G: -4.442807633e-10, E: -4.442807309e-10, C: -4.442807309e-10 };
// Bandes utilisées pour les doubles différences, par système (2 par système).
export const BANDES = { G: [1, 2], E: [1, 5] };
const OMGE = 7.2921151467e-5;
const F_REL = -4.442807633e-10;
export const FREQ = { L1: 1575.42e6, L2: 1227.60e6 };
export const LAMBDA = { L1: CLIGHT / FREQ.L1, L2: CLIGHT / FREQ.L2 };

// ------------------------------------------------------------------ UBX (u-blox)
// Conservé pour la validation du moteur sur de vrais fichiers ZED-F9P (docs/data/reel/).
// La chaîne de production lit du RTCM3 (docs/js/rtcm3.js), format de sortie du LG290P.
export function parseUBX(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const epochs = [];
  let i = 0, bad = 0;
  while (i + 8 <= u8.length) {
    if (u8[i] !== 0xb5 || u8[i + 1] !== 0x62) { i++; continue; }
    const cls = u8[i + 2], id = u8[i + 3], len = dv.getUint16(i + 4, true);
    if (i + 8 + len > u8.length) break;
    let a = 0, b = 0;
    for (let k = i + 2; k < i + 6 + len; k++) { a = (a + u8[k]) & 0xff; b = (b + a) & 0xff; }
    if (a !== u8[i + 6 + len] || b !== u8[i + 7 + len]) { bad++; i += 2; continue; }
    if (cls === 0x02 && id === 0x15) {
      const p = i + 6;
      const tow = dv.getFloat64(p, true), week = dv.getUint16(p + 8, true), n = u8[p + 11];
      const meas = [];
      for (let k = 0; k < n; k++) {
        const q = p + 16 + 32 * k;
        const gnss = u8[q + 20], sv = u8[q + 21], sig = u8[q + 22], trk = u8[q + 30];
        if (gnss !== 0) continue; // GPS uniquement dans cette version
        const band = sig === 0 ? 1 : (sig === 3 || sig === 4) ? 2 : null;
        if (!band) continue;
        const freq = band === 1 ? FREQ.L1 : FREQ.L2;
        meas.push({
          sat: "G" + String(sv).padStart(2, "0"), sys: "G", prn: sv, band,
          code: band === 1 ? "1C" : "2L", freq, lam: CLIGHT / freq,
          pr: (trk & 1) ? dv.getFloat64(q, true) : NaN,
          cp: (trk & 2) ? dv.getFloat64(q + 8, true) : NaN,
          dop: dv.getFloat32(q + 16, true),
          lock: dv.getUint16(q + 24, true),
          cno: u8[q + 26],
        });
      }
      epochs.push({ week, tow: Math.round(tow * 1000) / 1000, meas });
    }
    i += 8 + len;
  }
  return { epochs, badChecksums: bad };
}

// ------------------------------------------------------------------ UBX : navigation (SFRBX) et solution du récepteur (NAV-PVT)
// Décode les sous-trames GPS LNAV 1-3 (IS-GPS-200) transmises dans UBX-RXM-SFRBX → éphémérides,
// au même format que parseRinexNav. Permet de se passer du fichier RINEX de navigation.
export function parseUBXNav(buffer) {
  const u8 = new Uint8Array(buffer);
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const sub = {}; // prn -> {1:[words],2:[...],3:[...]}
  const ephs = {}, pvt = [];
  let week = null;
  const PI = 3.1415926535898;
  const s = (v, n) => (v & (1 << (n - 1)) ? v - 2 ** n : v); // complément à deux
  const bits = (w, from, len) => (w >>> (24 - from - len + 1)) & ((1 << len) - 1); // bits numérotés 1..24 (MSB = 1)
  let i = 0;
  while (i + 8 <= u8.length) {
    if (u8[i] !== 0xb5 || u8[i + 1] !== 0x62) { i++; continue; }
    const cls = u8[i + 2], id = u8[i + 3], len = dv.getUint16(i + 4, true);
    if (i + 8 + len > u8.length) break;
    let a = 0, b = 0;
    for (let k = i + 2; k < i + 6 + len; k++) { a = (a + u8[k]) & 0xff; b = (b + a) & 0xff; }
    if (a !== u8[i + 6 + len] || b !== u8[i + 7 + len]) { i += 2; continue; }
    const p = i + 6;
    if (cls === 0x02 && id === 0x15 && week === null) week = dv.getUint16(p + 8, true);
    if (cls === 0x01 && id === 0x07) {
      const flags = u8[p + 21];
      if (flags & 1) pvt.push({ tow: dv.getUint32(p, true) / 1000, lon: dv.getInt32(p + 24, true) * 1e-7, lat: dv.getInt32(p + 28, true) * 1e-7,
        h: dv.getInt32(p + 32, true) / 1000, fixType: u8[p + 20], numSV: u8[p + 23], hAcc: dv.getUint32(p + 40, true) / 1000 });
    }
    if (cls === 0x02 && id === 0x13 && u8[p] === 0 && u8[p + 4] === 10) {
      const prn = u8[p + 1];
      const w = []; for (let k = 0; k < 10; k++) w.push((dv.getUint32(p + 8 + 4 * k, true) >>> 6) & 0xffffff);
      const sfid = (w[1] >>> 2) & 7;
      if (sfid >= 1 && sfid <= 3) {
        const st = (sub[prn] = sub[prn] || {});
        st[sfid] = w;
        if (st[1] && st[2] && st[3]) {
          const [w1, w2, w3] = [st[1], st[2], st[3]];
          const iode2 = bits(w2[2], 1, 8), iode3 = bits(w3[9], 1, 8), iodc8 = bits(w1[7], 1, 8);
          if (iode2 === iode3 && iode2 === iodc8) {
            const wn10 = bits(w1[2], 1, 10);
            const e = {
              prn, health: bits(w1[2], 17, 6), tgd: s(bits(w1[6], 17, 8), 8) * 2 ** -31,
              toc: bits(w1[7], 9, 16) * 16, af2: s(bits(w1[8], 1, 8), 8) * 2 ** -55, af1: s(bits(w1[8], 9, 16), 16) * 2 ** -43,
              af0: s(bits(w1[9], 1, 22), 22) * 2 ** -31,
              iode: iode2, crs: s(bits(w2[2], 9, 16), 16) * 2 ** -5, deln: s(bits(w2[3], 1, 16), 16) * 2 ** -43 * PI,
              M0: s(bits(w2[3], 17, 8) * 2 ** 24 + w2[4], 32) * 2 ** -31 * PI,
              cuc: s(bits(w2[5], 1, 16), 16) * 2 ** -29, e: (bits(w2[5], 17, 8) * 2 ** 24 + w2[6]) * 2 ** -33,
              cus: s(bits(w2[7], 1, 16), 16) * 2 ** -29, sqrtA: (bits(w2[7], 17, 8) * 2 ** 24 + w2[8]) * 2 ** -19,
              toe: bits(w2[9], 1, 16) * 16,
              cic: s(bits(w3[2], 1, 16), 16) * 2 ** -29, OMG0: s(bits(w3[2], 17, 8) * 2 ** 24 + w3[3], 32) * 2 ** -31 * PI,
              cis: s(bits(w3[4], 1, 16), 16) * 2 ** -29, i0: s(bits(w3[4], 17, 8) * 2 ** 24 + w3[5], 32) * 2 ** -31 * PI,
              crc: s(bits(w3[6], 1, 16), 16) * 2 ** -5, omg: s(bits(w3[6], 17, 8) * 2 ** 24 + w3[7], 32) * 2 ** -31 * PI,
              OMGd: s(w3[8], 24) * 2 ** -43 * PI, idot: s(bits(w3[9], 9, 14), 14) * 2 ** -43 * PI,
              week: week !== null ? week - ((week - wn10) % 1024) : wn10,
            };
            const sat = "G" + String(prn).padStart(2, "0");
            e.sat = sat; e.sys = "G";
            const list = (ephs[sat] = ephs[sat] || []);
            if (!list.some((x) => x.iode === e.iode && x.toe === e.toe)) list.push(e);
          }
        }
      }
    }
    i += 8 + len;
  }
  return { ephs, pvt };
}

// ------------------------------------------------------------------ RINEX nav
export function parseRinexNav(text) {
  const lines = text.split(/\r?\n/);
  let i = 0;
  while (i < lines.length && !lines[i].includes("END OF HEADER")) i++;
  i++;
  const num = (s) => parseFloat(s.replace(/[dD]/, "E"));
  const field = (l, k) => num(l.substring(4 + 19 * k, 4 + 19 * (k + 1)));
  const ephs = {};
  while (i < lines.length) {
    const l0 = lines[i];
    if (!l0 || l0[0] !== "G") { i++; continue; }
    const prn = parseInt(l0.substring(1, 3), 10);
    const r = [l0, ...lines.slice(i + 1, i + 8)];
    const e = {
      prn,
      af0: num(l0.substring(23, 42)), af1: num(l0.substring(42, 61)), af2: num(l0.substring(61, 80)),
      iode: field(r[1], 0), crs: field(r[1], 1), deln: field(r[1], 2), M0: field(r[1], 3),
      cuc: field(r[2], 0), e: field(r[2], 1), cus: field(r[2], 2), sqrtA: field(r[2], 3),
      toe: field(r[3], 0), cic: field(r[3], 1), OMG0: field(r[3], 2), cis: field(r[3], 3),
      i0: field(r[4], 0), crc: field(r[4], 1), omg: field(r[4], 2), OMGd: field(r[4], 3),
      idot: field(r[5], 0), week: field(r[5], 2), health: field(r[6], 1), tgd: field(r[6], 2),
    };
    const hh = parseInt(l0.substring(15, 17), 10), mm = parseInt(l0.substring(18, 20), 10), ss = parseInt(l0.substring(21, 23), 10);
    e.tocSod = hh * 3600 + mm * 60 + ss;
    e.toc = e.toe - ((e.toe % 86400) - e.tocSod); // toc dans la même journée que toe
    (ephs[prn] = ephs[prn] || []).push(e);
    i += 8;
  }
  return ephs;
}

function wrapWeek(t) { if (t > 302400) return t - 604800; if (t < -302400) return t + 604800; return t; }

export function selectEph(ephs, sat, tow) {
  const list = ephs[sat];
  if (!list) return null;
  let best = null, bd = Infinity;
  for (const e of list) {
    const d = Math.abs(wrapWeek(tow - e.toe));
    if (d < bd && d <= 7200 && !(e.health > 0)) { bd = d; best = e; }
  }
  return best;
}

// Position ECEF et biais d'horloge du satellite (IS-GPS-200)
export function satPosClk(e, t) {
  const tk = wrapWeek(t - e.toe);
  const A = e.sqrtA * e.sqrtA;
  const mu = MU_SYS[e.sys] || MU;
  const n = Math.sqrt(mu / (A * A * A)) + e.deln;
  const M = e.M0 + n * tk;
  let E = M;
  for (let k = 0; k < 30; k++) { const En = M + e.e * Math.sin(E); if (Math.abs(En - E) < 1e-14) { E = En; break; } E = En; }
  const sinE = Math.sin(E), cosE = Math.cos(E);
  const nu = Math.atan2(Math.sqrt(1 - e.e * e.e) * sinE, cosE - e.e);
  const phi = nu + e.omg;
  const s2 = Math.sin(2 * phi), c2 = Math.cos(2 * phi);
  const u = phi + e.cus * s2 + e.cuc * c2;
  const r = A * (1 - e.e * cosE) + e.crs * s2 + e.crc * c2;
  const inc = e.i0 + e.cis * s2 + e.cic * c2 + e.idot * tk;
  const xp = r * Math.cos(u), yp = r * Math.sin(u);
  const O = e.OMG0 + (e.OMGd - OMGE) * tk - OMGE * e.toe;
  const pos = [xp * Math.cos(O) - yp * Math.cos(inc) * Math.sin(O), xp * Math.sin(O) + yp * Math.cos(inc) * Math.cos(O), yp * Math.sin(inc)];
  const dt = wrapWeek(t - e.toc);
  const frel = FREL_SYS[e.sys] || F_REL;
  const dts = e.af0 + e.af1 * dt + e.af2 * dt * dt + frel * e.e * e.sqrtA * sinE - e.tgd;
  return { pos, dts };
}

// Distance géométrique avec temps de propagation et rotation terrestre
export function geomRange(e, tRx, rr) {
  let tau = 0.075, rs, dts, rho = 0;
  for (let k = 0; k < 4; k++) {
    const s = satPosClk(e, tRx - tau);
    const th = OMGE * tau, c = Math.cos(th), sn = Math.sin(th);
    rs = [s.pos[0] * c + s.pos[1] * sn, -s.pos[0] * sn + s.pos[1] * c, s.pos[2]];
    dts = s.dts;
    rho = Math.hypot(rs[0] - rr[0], rs[1] - rr[1], rs[2] - rr[2]);
    tau = rho / CLIGHT;
  }
  return { rho, rs, dts, los: [(rs[0] - rr[0]) / rho, (rs[1] - rr[1]) / rho, (rs[2] - rr[2]) / rho] };
}

// ------------------------------------------------------------------ géodésie
const WGS_A = 6378137.0, WGS_F = 1 / 298.257223563, WGS_E2 = WGS_F * (2 - WGS_F);
export function ecef2geo(r) {
  const [x, y, z] = r, p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - WGS_E2)), h = 0;
  for (let k = 0; k < 8; k++) {
    const N = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(lat) ** 2);
    h = p / Math.cos(lat) - N;
    lat = Math.atan2(z, p * (1 - WGS_E2 * N / (N + h)));
  }
  const N = WGS_A / Math.sqrt(1 - WGS_E2 * Math.sin(lat) ** 2);
  return [lat, Math.atan2(y, x), p / Math.cos(lat) - N];
}
export function enuMatrix(lat, lon) {
  const sl = Math.sin(lat), cl = Math.cos(lat), so = Math.sin(lon), co = Math.cos(lon);
  return [[-so, co, 0], [-sl * co, -sl * so, cl], [cl * co, cl * so, sl]];
}
export function ecef2enu(dx, lat, lon) {
  const R = enuMatrix(lat, lon);
  return R.map((row) => row[0] * dx[0] + row[1] * dx[1] + row[2] * dx[2]);
}
function elevation(rr, los) {
  const [lat, lon] = ecef2geo(rr);
  const enu = ecef2enu(los, lat, lon);
  return Math.asin(Math.max(-1, Math.min(1, enu[2])));
}

// Modèle troposphérique de Saastamoinen (identique à RTKLIB, humidité 0.7)
export function tropo(lat, h, el) {
  if (el <= 0 || h < -100 || h > 1e4) return 0;
  const hgt = Math.max(h, 0);
  const pres = 1013.25 * Math.pow(1 - 2.2557e-5 * hgt, 5.2568);
  const temp = 15 - 6.5e-3 * hgt + 273.16;
  const e = 6.108 * 0.7 * Math.exp((17.15 * temp - 4684) / (temp - 38.45));
  const z = Math.PI / 2 - el;
  const trph = 0.0022768 * pres / (1 - 0.00266 * Math.cos(2 * lat) - 0.00028 * hgt / 1e3) / Math.cos(z);
  const trpw = 0.002277 * (1255 / temp + 0.05) * e / Math.cos(z);
  return trph + trpw;
}

// ------------------------------------------------------------------ algèbre
function zeros(n, m) { return Array.from({ length: n }, () => new Float64Array(m)); }
// Inversion d'une matrice symétrique définie positive (Cholesky) ; renvoie null si singulière
export function invSPD(Ain) {
  const n = Ain.length, L = zeros(n, n);
  for (let j = 0; j < n; j++) {
    let s = Ain[j][j];
    for (let k = 0; k < j; k++) s -= L[j][k] * L[j][k];
    if (!(s > 1e-30)) return null;
    L[j][j] = Math.sqrt(s);
    for (let i = j + 1; i < n; i++) {
      let t = Ain[i][j];
      for (let k = 0; k < j; k++) t -= L[i][k] * L[j][k];
      L[i][j] = t / L[j][j];
    }
  }
  const Li = zeros(n, n);
  for (let j = 0; j < n; j++) {
    Li[j][j] = 1 / L[j][j];
    for (let i = j + 1; i < n; i++) {
      let s = 0;
      for (let k = j; k < i; k++) s -= L[i][k] * Li[k][j];
      Li[i][j] = s / L[i][i];
    }
  }
  const inv = zeros(n, n);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = 0;
    for (let k = i; k < n; k++) s += Li[k][i] * Li[k][j];
    inv[i][j] = s; inv[j][i] = s;
  }
  return inv;
}

// ------------------------------------------------------------------ LAMBDA (portage de RTKLIB lambda.c, Takasu)
const ROUND = (x) => Math.floor(x + 0.5);
const SGN = (x) => (x <= 0 ? -1 : 1);
function LD(n, Q, L, D) {
  const A = Float64Array.from(Q);
  for (let i = n - 1; i >= 0; i--) {
    if ((D[i] = A[i + i * n]) <= 0) return -1;
    const a = Math.sqrt(D[i]);
    for (let j = 0; j <= i; j++) L[i + j * n] = A[i + j * n] / a;
    for (let j = 0; j <= i - 1; j++) for (let k = 0; k <= j; k++) A[j + k * n] -= L[i + k * n] * L[i + j * n];
    for (let j = 0; j <= i; j++) L[i + j * n] /= L[i + i * n];
  }
  return 0;
}
function gauss(n, L, Z, i, j) {
  const mu = ROUND(L[i + j * n]);
  if (mu !== 0) {
    for (let k = i; k < n; k++) L[k + n * j] -= mu * L[k + i * n];
    for (let k = 0; k < n; k++) Z[k + n * j] -= mu * Z[k + i * n];
  }
}
function perm(n, L, D, j, del, Z) {
  const eta = D[j] / del, lam = D[j + 1] * L[j + 1 + j * n] / del;
  D[j] = eta * D[j + 1]; D[j + 1] = del;
  for (let k = 0; k <= j - 1; k++) {
    const a0 = L[j + k * n], a1 = L[j + 1 + k * n];
    L[j + k * n] = -L[j + 1 + j * n] * a0 + a1;
    L[j + 1 + k * n] = eta * a0 + lam * a1;
  }
  L[j + 1 + j * n] = lam;
  for (let k = j + 2; k < n; k++) { const t = L[k + j * n]; L[k + j * n] = L[k + (j + 1) * n]; L[k + (j + 1) * n] = t; }
  for (let k = 0; k < n; k++) { const t = Z[k + j * n]; Z[k + j * n] = Z[k + (j + 1) * n]; Z[k + (j + 1) * n] = t; }
}
function reduction(n, L, D, Z) {
  let j = n - 2, k = n - 2;
  while (j >= 0) {
    if (j <= k) for (let i = j + 1; i < n; i++) gauss(n, L, Z, i, j);
    const del = D[j] + L[j + 1 + j * n] * L[j + 1 + j * n] * D[j + 1];
    if (del + 1e-6 < D[j + 1]) { perm(n, L, D, j, del, Z); k = j; j = n - 2; } else j--;
  }
}
function search(n, m, L, D, zs, zn, s) {
  const S = new Float64Array(n * n), dist = new Float64Array(n), zb = new Float64Array(n), z = new Float64Array(n), step = new Float64Array(n);
  let k = n - 1, nn = 0, imax = 0, maxdist = 1e99, y;
  dist[k] = 0; zb[k] = zs[k]; z[k] = ROUND(zb[k]); y = zb[k] - z[k]; step[k] = SGN(y);
  let c;
  for (c = 0; c < 100000; c++) {
    const newdist = dist[k] + y * y / D[k];
    if (newdist < maxdist) {
      if (k !== 0) {
        dist[--k] = newdist;
        for (let i = 0; i <= k; i++) S[k + i * n] = S[k + 1 + i * n] + (z[k + 1] - zb[k + 1]) * L[k + 1 + i * n];
        zb[k] = zs[k] + S[k + k * n];
        z[k] = ROUND(zb[k]); y = zb[k] - z[k]; step[k] = SGN(y);
      } else {
        if (nn < m) {
          if (nn === 0 || newdist > s[imax]) imax = nn;
          for (let i = 0; i < n; i++) zn[i + nn * n] = z[i];
          s[nn++] = newdist;
        } else {
          if (newdist < s[imax]) {
            for (let i = 0; i < n; i++) zn[i + imax * n] = z[i];
            s[imax] = newdist;
            imax = 0;
            for (let i = 0; i < m; i++) if (s[imax] < s[i]) imax = i;
          }
          maxdist = s[imax];
        }
        z[0] += step[0]; y = zb[0] - z[0]; step[0] = -step[0] - SGN(step[0]);
      }
    } else {
      if (k === n - 1) break;
      k++;
      z[k] += step[k]; y = zb[k] - z[k]; step[k] = -step[k] - SGN(step[k]);
    }
  }
  for (let i = 0; i < m - 1; i++) for (let j = i + 1; j < m; j++) {
    if (s[i] < s[j]) continue;
    const t = s[i]; s[i] = s[j]; s[j] = t;
    for (let q = 0; q < n; q++) { const u = zn[q + i * n]; zn[q + i * n] = zn[q + j * n]; zn[q + j * n] = u; }
  }
  return c >= 100000 ? -1 : 0;
}
// Résout Z' F = E (Z entière unimodulaire)
function solveT(n, m, Z, E) {
  const A = zeros(n, n + m);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) A[i][j] = Z[j + i * n];
    for (let j = 0; j < m; j++) A[i][n + j] = E[i + j * n];
  }
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < n; r++) if (r !== c) {
      const f = A[r][c] / A[c][c];
      if (f !== 0) for (let k = c; k < n + m; k++) A[r][k] -= f * A[c][k];
    }
  }
  const F = new Float64Array(n * m);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) F[i + j * n] = Math.round(A[i][n + j] / A[i][i]);
  return F;
}
export function lambda(a, Qrows, m = 2) {
  const n = a.length;
  const Q = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) Q[i + j * n] = Qrows[i][j];
  const L = new Float64Array(n * n), D = new Float64Array(n), Z = new Float64Array(n * n);
  for (let i = 0; i < n; i++) Z[i + i * n] = 1;
  if (LD(n, Q, L, D)) return null;
  reduction(n, L, D, Z);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < n; k++) s += Z[k + i * n] * a[k]; z[i] = s; }
  const E = new Float64Array(n * m), s = new Float64Array(m);
  if (search(n, m, L, D, z, E, s)) return null;
  const F = solveT(n, m, Z, E);
  return { fixed: Array.from(F.subarray(0, n)), second: Array.from(F.subarray(n, 2 * n)), s: Array.from(s), ratio: s[0] > 0 ? s[1] / s[0] : 0 };
}

// ------------------------------------------------------------------ SPP (horloge récepteur, position approchée)
function spp(epoch, ephs, x0, fixedPos, maskDeg = 10, exclude = null) {
  const dispo = new Set(epoch.meas.map((m) => m.sys));
  const sysSpp = dispo.has("G") ? "G" : [...dispo][0];
  const obs = epoch.meas.filter((m) => m.sys === sysSpp && m.band === BANDES[m.sys][0] &&
    isFinite(m.pr) && !(exclude && exclude.has(m.sat)));
  let x = [...x0, 0], nsat = 0, lastRes = [], lastPrn = [];
  const nIt = fixedPos || Math.hypot(...x0) > 1e6 ? 8 : 15;
  for (let it = 0; it < nIt; it++) {
    const rows = [], res = [], prns = [];
    const coarse = !fixedPos && Math.hypot(...x0) < 1e6 && it < 4; // départ au centre de la Terre : pas de masque tant que la position n'a pas convergé
    for (const m of obs) {
      const e = selectEph(ephs, m.sat, epoch.tow);
      if (!e) continue;
      const g = geomRange(e, epoch.tow - x[3] / CLIGHT, x);
      const el = Math.hypot(x[0], x[1]) > 1e6 ? elevation(x, g.los) : Math.PI / 2;
      if (!coarse && el < (maskDeg * Math.PI) / 180) continue;
      const [lat, , h] = ecef2geo(x);
      const T = !coarse && Math.hypot(x[0], x[1]) > 1e6 ? tropo(lat, h, el) : 0;
      res.push(m.pr - (g.rho + x[3] - CLIGHT * g.dts + T));
      rows.push([-g.los[0], -g.los[1], -g.los[2], 1]);
      prns.push(m.sat);
    }
    const np = fixedPos ? 1 : 4;
    if (rows.length < np + 1) return null;
    const N = zeros(np, np), b = new Float64Array(np);
    for (let k = 0; k < rows.length; k++) {
      const r = fixedPos ? [1] : rows[k];
      for (let i = 0; i < np; i++) { b[i] += r[i] * res[k]; for (let j = 0; j < np; j++) N[i][j] += r[i] * r[j]; }
    }
    const Ni = invSPD(N);
    if (!Ni) return null;
    const dx = Array.from({ length: np }, (_, i) => Ni[i].reduce((s, v, j) => s + v * b[j], 0));
    if (fixedPos) x[3] += dx[0]; else for (let i = 0; i < 4; i++) x[i] += dx[i];
    nsat = rows.length;
    lastRes = res.map((v, k) => v - rows[k].reduce((a, r, i) => a + (fixedPos ? 0 : r * dx[i]), fixedPos ? dx[0] : 0));
    lastPrn = prns;
    if (Math.hypot(...dx) < 1e-4) break;
  }
  return { pos: x.slice(0, 3), clk: x[3] / CLIGHT, nsat, res: lastRes, prns: lastPrn };
}
// Positionnement par code d'une époque (GPS L1), sans position a priori ; exclude = Set de PRN écartés
export function sppPosition(epoch, ephs, maskDeg = 5, exclude = null) { return spp(epoch, ephs, [0, 0, 0], false, maskDeg, exclude); }

// ------------------------------------------------------------------ traitement statique d'une session
/**
 * @param {object} base   {epochs} (parseUBX) de la base
 * @param {object} rover  {epochs} de la station mobile
 * @param {object} ephs   parseRinexNav
 * @param {number[]} baseXYZ coordonnées ECEF connues de la base
 * @param {object} opt    {elMask (deg), ratioMin, onProgress(fraction, message)}
 */
export function processSession(base, rover, ephs, baseXYZ, opt = {}) {
  const elMask = ((opt.elMask ?? 15) * Math.PI) / 180;
  const ratioMin = opt.ratioMin ?? 3;
  const prog = opt.onProgress || (() => {});
  const log = [];
  const bmap = new Map(base.epochs.map((e) => [e.tow, e]));
  const pairs = rover.epochs.filter((e) => bmap.has(e.tow)).map((e) => ({ r: e, b: bmap.get(e.tow) }));
  if (pairs.length < 20) return { ok: false, reason: `Trop peu d'époques communes (${pairs.length})`, log };
  log.push(`${pairs.length} époques communes base/mobile`);

  // 1. SPP : horloges et position approchée du mobile
  prog(0.02, "Positionnement par code (SPP)");
  let xr = null;
  for (const p of pairs) {
    const sb = spp(p.b, ephs, baseXYZ, true);
    const sr = spp(p.r, ephs, xr || [0, 0, 0], false);
    if (!sb || !sr) { p.skip = true; continue; }
    p.cb = sb.clk; p.cr = sr.clk;
    if (!xr) xr = sr.pos;
  }
  const good = pairs.filter((p) => !p.skip);
  if (!xr || good.length < 20) return { ok: false, reason: "Positionnement par code impossible", log };
  // moyenne des SPP pour la position approchée
  const acc = [0, 0, 0]; let na = 0;
  for (const p of good.filter((_, k) => k % 10 === 0)) { const s = spp(p.r, ephs, xr, false); if (s) { s.pos.forEach((v, i) => (acc[i] += v)); na++; } }
  if (na) xr = acc.map((v) => v / na);
  const [blat, blon, bh] = ecef2geo(baseXYZ);
  log.push(`Position approchée du mobile (SPP) à ${Math.hypot(xr[0] - baseXYZ[0], xr[1] - baseXYZ[1], xr[2] - baseXYZ[2]).toFixed(1)} m de la base`);

  // 2. Arcs de phase (saut de cycle : remise à zéro du compteur de verrouillage
  //    ou saut de la combinaison géométrie-libre entre les deux bandes)
  const arc = {};                     // "récepteur:satellite:bande" -> {id, lastLock, lastGF}
  let arcSeq = 0, slips = 0;
  const arcId = (rcv, sat, m, gf) => {
    const k = `${rcv}:${sat}:${m.band}`;
    const a = arc[k];
    const neuf = !a || m.lock < a.lastLock || (a.lastGF !== undefined && gf !== undefined && Math.abs(gf - a.lastGF) > 0.05);
    if (a && neuf) slips++;
    if (neuf) arc[k] = { id: ++arcSeq, lastLock: m.lock, lastGF: gf };
    else { a.lastLock = m.lock; a.lastGF = gf; }
    return arc[k].id;
  };

  // 3. Simples différences base → mobile, par époque et par satellite
  //    Chaque satellite doit fournir ses deux bandes (BANDES[système]) sur les deux récepteurs.
  const choisir = (ep) => {                     // satellite -> bande -> meilleure mesure (C/N0 le plus fort)
    const o = {};
    for (const m of ep.meas) {
      if (!BANDES[m.sys] || !BANDES[m.sys].includes(m.band)) continue;
      const s = (o[m.sat] = o[m.sat] || {});
      if (!s[m.band] || m.cno > s[m.band].cno) s[m.band] = m;
    }
    return o;
  };
  const epochsSD = [];
  for (const p of good) {
    const ob = choisir(p.b), orv = choisir(p.r);
    const sats = [];
    for (const sat of Object.keys(orv)) {
      const r = orv[sat], bb = ob[sat];
      if (!bb) continue;
      const sys = sat[0], bandes = BANDES[sys];
      if (!bandes.every((k) => r[k] && bb[k] && isFinite(r[k].cp) && isFinite(bb[k].cp) && isFinite(r[k].pr) && isFinite(bb[k].pr))) continue;
      const e = selectEph(ephs, sat, p.r.tow);
      if (!e) continue;
      const gb = geomRange(e, p.b.tow - p.cb, baseXYZ);
      const gr = geomRange(e, p.r.tow - p.cr, xr);
      const elr = elevation(xr, gr.los), elb = elevation(baseXYZ, gb.los);
      if (elr < elMask || elb < elMask) continue;
      const [b1, b2] = bandes;
      const gfR = r[b1].cp * r[b1].lam - r[b2].cp * r[b2].lam;
      const gfB = bb[b1].cp * bb[b1].lam - bb[b2].cp * bb[b2].lam;
      const L = {}, P = {}, lam = {}, arcs = {};
      for (const k of bandes) {
        L[k] = r[k].cp * r[k].lam - bb[k].cp * bb[k].lam;
        P[k] = r[k].pr - bb[k].pr;
        lam[k] = r[k].lam;
        arcs[k] = `${arcId("r", sat, r[k], gfR)}-${arcId("b", sat, bb[k], gfB)}`;
      }
      sats.push({ sat, sys, el: Math.min(elr, elb), e, tb: p.b.tow - p.cb, tr: p.r.tow - p.cr,
        L, P, lam, arcs, Tb: tropo(blat, bh, elb) });
    }
    if (sats.length >= 5) epochsSD.push({ tow: p.r.tow, sats });
  }
  if (epochsSD.length < 20) return { ok: false, reason: "Trop peu d'époques avec ≥ 5 satellites communs", log };
  if (slips) log.push(`${slips} saut(s) de cycle détecté(s) → nouvelles ambiguïtés`);

  // 4. Un satellite de référence PAR SYSTÈME : le plus souvent présent, puis le plus haut.
  //    Indispensable en multi-constellation : les biais inter-systèmes ne s'éliminent
  //    que dans des doubles différences formées à l'intérieur d'un même système.
  const cnt = {}, elsum = {};
  for (const ep of epochsSD) for (const s of ep.sats) { cnt[s.sat] = (cnt[s.sat] || 0) + 1; elsum[s.sat] = (elsum[s.sat] || 0) + s.el; }
  const refs = {};
  for (const sys of new Set(Object.keys(cnt).map((k) => k[0]))) {
    const cand = Object.keys(cnt).filter((k) => k[0] === sys)
      .sort((a, b2) => cnt[b2] - cnt[a] || elsum[b2] / cnt[b2] - elsum[a] / cnt[a]);
    if (cand.length >= 2) refs[sys] = cand[0];     // il faut au moins une double différence
  }
  const systemes = Object.keys(refs);
  if (!systemes.length) return { ok: false, reason: "Aucun système avec au moins deux satellites communs", log };
  // On ne garde que les époques où chaque système utilisé dispose de son satellite de référence
  const used = epochsSD.filter((ep) => systemes.every((sys) =>
    !ep.sats.some((s) => s.sys === sys) || ep.sats.some((s) => s.sat === refs[sys])));
  if (used.length < 20) return { ok: false, reason: "Trop peu d'époques avec les satellites de référence", log };
  log.push(`Références : ${systemes.map((sy) => refs[sy]).join(", ")} ; ${used.length} époques retenues`);
  const nsatMean = used.reduce((s, ep) => s + ep.sats.length, 0) / used.length;
  const parSysteme = {};
  for (const ep of used) for (const s of ep.sats) parSysteme[s.sys] = (parSysteme[s.sys] || 0) + 1;

  // 5. Index des ambiguïtés DD : satellite, bande, arc du satellite et arc de la référence
  const ambIndex = new Map();
  const ambKey = (s, ref, band) => `${s.sat}|${band}|${s.arcs[band]}|${ref.arcs[band]}`;
  for (const ep of used) {
    for (const s of ep.sats) {
      const ref = ep.sats.find((q) => q.sat === refs[s.sys]);
      if (!ref || s.sat === ref.sat) continue;
      for (const band of BANDES[s.sys]) {
        const k = ambKey(s, ref, band);
        if (!ambIndex.has(k)) ambIndex.set(k, ambIndex.size);
      }
    }
  }
  const na2 = ambIndex.size, nx = 3 + na2;
  const sigPh = 0.003, sigCode = 0.3;

  // 6. Moindres carrés itératifs sur les doubles différences
  let x = [...xr];
  let ambF = new Float64Array(na2), Qfull = null, vtpv = 0, nobs = 0;
  const totalIt = 4;
  for (let it = 0; it < totalIt; it++) {
    const N = zeros(nx, nx), b = new Float64Array(nx);
    vtpv = 0; nobs = 0;
    const [rlat, , rh] = ecef2geo(x);
    used.forEach((ep, ei) => {
      if (ei % 10 === 0) prog(0.05 + 0.75 * (it + ei / used.length) / totalIt, `Moindres carrés, itération ${it + 1}/${totalIt}`);
      const geo = (s) => {
        const gr = geomRange(s.e, s.tr, x), gb = geomRange(s.e, s.tb, baseXYZ);
        return { sd: gr.rho - gb.rho + tropo(rlat, rh, elevation(x, gr.los)) - s.Tb, los: gr.los };
      };
      const cache = new Map();
      const geoC = (s) => { if (!cache.has(s.sat)) cache.set(s.sat, geo(s)); return cache.get(s.sat); };
      const w = (s) => { const f = 1 / Math.sin(s.el); return 2 * (0.5 + 0.5 * f) ** 2; };

      for (const sys of systemes) {
        const ref = ep.sats.find((q) => q.sat === refs[sys]);
        if (!ref) continue;
        const others = ep.sats.filter((s) => s.sys === sys && s.sat !== ref.sat);
        const n = others.length;
        if (!n) continue;
        const gref = geoC(ref), wref = w(ref);
        for (const band of BANDES[sys]) for (const type of ["L", "P"]) {
          const sig2 = type === "L" ? sigPh * sigPh : sigCode * sigCode;
          const Cm = zeros(n, n);
          for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) Cm[i][j] = sig2 * wref; Cm[i][i] += sig2 * w(others[i]); }
          const W = invSPD(Cm);
          const A = [], l = [];
          others.forEach((s) => {
            const g = geoC(s);
            const row = new Float64Array(nx);
            for (let c = 0; c < 3; c++) row[c] = -(g.los[c] - gref.los[c]);
            let obs = (type === "L" ? s.L[band] - ref.L[band] : s.P[band] - ref.P[band]);
            let model = g.sd - gref.sd;
            if (type === "L") {
              const k = ambIndex.get(ambKey(s, ref, band));
              row[3 + k] = s.lam[band];
              model += s.lam[band] * ambF[k];
            }
            A.push(row); l.push(obs - model);
          });
          for (let i = 0; i < n; i++) {
            const WA = new Float64Array(nx);
            let Wl = 0;
            for (let j = 0; j < n; j++) { const wij = W[i][j]; if (!wij) continue; Wl += wij * l[j]; for (let c = 0; c < nx; c++) if (A[j][c]) WA[c] += wij * A[j][c]; }
            vtpv += l[i] * Wl;
            for (let c = 0; c < nx; c++) { if (!A[i][c]) continue; b[c] += A[i][c] * Wl; for (let d = 0; d < nx; d++) N[c][d] += A[i][c] * WA[d]; }
          }
          nobs += n;
        }
      }
    });
    Qfull = invSPD(N);
    if (!Qfull) return { ok: false, reason: "Système singulier", log };
    const dx = Array.from({ length: nx }, (_, i) => Qfull[i].reduce((s, v, j) => s + v * b[j], 0));
    for (let c = 0; c < 3; c++) x[c] += dx[c];
    for (let k = 0; k < na2; k++) ambF[k] += dx[3 + k];
    if (it > 0 && Math.hypot(dx[0], dx[1], dx[2]) < 1e-5) break;
  }
  const dof = Math.max(1, nobs - nx);
  const s0 = Math.sqrt(Math.max(vtpv / dof, 1e-6));
  const floatX = [...x];

  // 7. Résolution des ambiguïtés (LAMBDA)
  prog(0.85, "Résolution des ambiguïtés entières (LAMBDA)");
  const Qa = Array.from({ length: na2 }, (_, i) => Array.from({ length: na2 }, (_, j) => Qfull[3 + i][3 + j]));
  const res = lambda(Array.from(ambF), Qa, 2);
  let fixed = false, ratio = 0, finalX = floatX, Qx = [0, 1, 2].map((i) => [0, 1, 2].map((j) => Qfull[i][j]));
  if (res) {
    ratio = res.ratio;
    if (ratio >= ratioMin) {
      fixed = true;
      const Qai = invSPD(Qa);
      const da = Array.from(ambF).map((v, k) => v - res.fixed[k]);
      const t = Qai.map((row) => row.reduce((s, v, j) => s + v * da[j], 0));
      finalX = [0, 1, 2].map((c) => floatX[c] - Qfull[c].slice(3).reduce((s, v, j) => s + v * t[j], 0));
      Qx = [0, 1, 2].map((i) => [0, 1, 2].map((j) => {
        let s = Qfull[i][j];
        for (let p = 0; p < na2; p++) { let q = 0; for (let r = 0; r < na2; r++) q += Qai[p][r] * Qfull[3 + r][j]; s -= Qfull[i][3 + p] * q; }
        return s;
      }));
    }
  }
  prog(0.97, fixed ? `Ambiguïtés fixées (ratio ${ratio.toFixed(1)})` : `Solution flottante (ratio ${ratio.toFixed(1)} < ${ratioMin})`);
  log.push(fixed ? `Ambiguïtés fixées : ${na2}, ratio ${ratio.toFixed(1)}` : `Ambiguïtés NON fixées (ratio ${ratio.toFixed(2)}), solution flottante`);

  // 8. Résultats : base → mobile en ENU, écarts-types
  const d = [0, 1, 2].map((c) => finalX[c] - baseXYZ[c]);
  const enu = ecef2enu(d, blat, blon);
  const R = enuMatrix(blat, blon);
  const sig = [0, 1, 2].map((i) => {
    let s = 0;
    for (let a = 0; a < 3; a++) for (let b2 = 0; b2 < 3; b2++) s += R[i][a] * Qx[a][b2] * R[i][b2];
    return Math.sqrt(Math.max(s, 0)) * Math.max(s0, 1);
  });
  prog(1, "Terminé");
  return {
    ok: true, fixed, ratio, xyz: finalX, floatXyz: floatX,
    baseline: { e: enu[0], n: enu[1], u: enu[2], length: Math.hypot(...d) },
    sigma: { e: sig[0], n: sig[1], u: sig[2] }, s0,
    nEpochs: used.length, nSatMean: nsatMean, nAmb: na2, refSat: systemes.map((sy) => refs[sy]).join(" "),
    refs, systemes, satParSysteme: Object.fromEntries(Object.entries(parSysteme).map(([k, v]) => [k, v / used.length])),
    slips, log,
  };
}

// ------------------------------------------------------------------ série temporelle et vitesse
export function linearRate(points) {
  // points: [{t (jours), v (mm), s (mm)}] → pente pondérée (mm/j) et écart-type
  const pts = points.filter((p) => isFinite(p.v));
  if (pts.length < 3) return null;
  let sw = 0, st = 0, sv = 0, stt = 0, stv = 0;
  for (const p of pts) { const w = 1 / Math.max(p.s, 0.5) ** 2; sw += w; st += w * p.t; sv += w * p.v; stt += w * p.t * p.t; stv += w * p.t * p.v; }
  const den = sw * stt - st * st;
  const slope = (sw * stv - st * sv) / den, icpt = (sv - slope * st) / sw;
  let r2 = 0; for (const p of pts) r2 += (p.v - (icpt + slope * p.t)) ** 2;
  const s0 = Math.sqrt(r2 / Math.max(pts.length - 2, 1));
  let stt0 = 0; const tm = pts.reduce((s, p) => s + p.t, 0) / pts.length; for (const p of pts) stt0 += (p.t - tm) ** 2;
  return { slope, intercept: icpt, sigma: s0 / Math.sqrt(stt0), rms: s0 };
}
