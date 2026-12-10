#!/usr/bin/env node
// Validation du moteur sur de VRAIS enregistrements ZED-F9P (docs/data/reel/*.ubx), source :
// github.com/nekosaif/mtrtk (tests/fixtures, licence MIT, © Mollah Md Saif).
//  1. décodage UBX-RXM-RAWX (mesures) et UBX-RXM-SFRBX (éphémérides GPS LNAV) ;
//  2. contrôle satellite par satellite : résidu de pseudo-distance à la position donnée par le récepteur
//     (UBX-NAV-PVT), horloge commune retirée → détection des satellites aberrants ;
//  3. positionnement par code (SPP) époque par époque, comparé à NAV-PVT.
// Un fichier mono-récepteur ne permet pas de RTK (il faut base + mobile simultanés) : on valide ici la
// lecture des fichiers réels et la modélisation (orbites, horloges, troposphère).
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUBX, parseUBXNav, sppPosition, selectEph, geomRange, tropo, ecef2geo, ecef2enu } from "../docs/js/gnss-core.js";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "docs", "data", "reel");
const C = 299792458, D2R = Math.PI / 180;
function geo2ecef(latd, lond, h) {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), la = latd * D2R, lo = lond * D2R;
  const N = a / Math.sqrt(1 - e2 * Math.sin(la) ** 2);
  return [(N + h) * Math.cos(la) * Math.cos(lo), (N + h) * Math.cos(la) * Math.sin(lo), (N * (1 - e2) + h) * Math.sin(la)];
}
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN; };

// Les éphémérides diffusées sont valables ±2 h : on met en commun celles des différents fichiers
const files = readdirSync(DIR).filter((f) => f.endsWith(".ubx")).sort();
const pool = {};
for (const fn of files) for (const [sat, l] of Object.entries(parseUBXNav(readFileSync(join(DIR, fn))).ephs))
  for (const e of l) { pool[sat] = pool[sat] || []; if (!pool[sat].some((x) => x.iode === e.iode && x.toe === e.toe)) pool[sat].push(e); }

const out = { generated: new Date().toISOString(), source: "github.com/nekosaif/mtrtk — tests/fixtures (licence MIT, © Mollah Md Saif)",
  ephemerisPool: Object.keys(pool).map(Number).sort((a, b) => a - b), files: [] };

for (const fn of files) {
  const buf = readFileSync(join(DIR, fn));
  const obs = parseUBX(buf), nav = parseUBXNav(buf);
  const pvt = new Map(nav.pvt.map((p) => [Math.round(p.tow), p]));
  const gps = new Set(); obs.epochs.forEach((e) => e.meas.forEach((m) => gps.add(m.sat)));
  const rec = { file: fn, bytes: buf.length, week: obs.epochs[0]?.week, tow0: obs.epochs[0]?.tow, epochs: obs.epochs.length,
    badChecksums: obs.badChecksums ?? 0, gpsSatellites: gps.size, ephemeridesInFile: Object.keys(nav.ephs).length, pvt: nav.pvt.length };

  // 2. résidus par satellite à la position du récepteur
  const perSat = {};
  for (const ep of obs.epochs) {
    const p = pvt.get(Math.round(ep.tow)); if (!p) continue;
    const r = geo2ecef(p.lat, p.lon, p.h); const [la, lo] = ecef2geo(r);
    const row = [];
    for (const m of ep.meas.filter((m) => m.band === 1)) {
      const e = selectEph(pool, m.sat, ep.tow); if (!e) continue;
      const g = geomRange(e, ep.tow, r); const el = Math.asin(ecef2enu(g.los, la, lo)[2]);
      if (el < 5 * D2R) continue;
      row.push({ prn: m.prn, sat: m.sat, el, v: m.pr - (g.rho - C * g.dts + tropo(la, p.h, el)) });
    }
    const clk = median(row.map((x) => x.v));
    for (const x of row) { (perSat[x.prn] = perSat[x.prn] || { el: [], r: [] }); perSat[x.prn].el.push(x.el / D2R); perSat[x.prn].r.push(x.v - clk); }
  }
  rec.satellites = Object.entries(perSat).map(([prn, s]) => ({ prn: +prn, elev: +median(s.el).toFixed(0), resid: +median(s.r).toFixed(1) }))
    .sort((a, b) => b.elev - a.elev);
  const excluded = new Set(rec.satellites.filter((s) => Math.abs(s.resid) > 10).map((s) => "G" + String(s.prn).padStart(2, "0")));
  rec.excluded = [...excluded].map((s) => +s.slice(1));

  // 3. SPP, avec et sans les satellites aberrants
  const run = (excl) => {
    const pts = [];
    for (const ep of obs.epochs) {
      const p = pvt.get(Math.round(ep.tow)); if (!p) continue;
      const s = sppPosition(ep, pool, 5, excl); if (!s) continue;
      const r = geo2ecef(p.lat, p.lon, p.h); const [la, lo] = ecef2geo(r);
      const d = ecef2enu([s.pos[0] - r[0], s.pos[1] - r[1], s.pos[2] - r[2]], la, lo);
      pts.push({ e: +d[0].toFixed(2), n: +d[1].toFixed(2), u: +d[2].toFixed(2), ns: s.nsat });
    }
    const m = (k) => pts.reduce((a, p) => a + p[k], 0) / Math.max(pts.length, 1);
    const rms = (k) => Math.sqrt(pts.reduce((a, p) => a + p[k] ** 2, 0) / Math.max(pts.length, 1));
    return { n: pts.length, nsat: +m("ns").toFixed(1), meanE: +m("e").toFixed(2), meanN: +m("n").toFixed(2), meanU: +m("u").toFixed(2),
      rmsH: +Math.hypot(rms("e"), rms("n")).toFixed(2), rmsU: +rms("u").toFixed(2), points: pts.map(({ e, n, u }) => ({ e, n, u })) };
  };
  rec.sppAll = run(null);
  rec.sppClean = excluded.size ? run(excluded) : rec.sppAll;
  out.files.push(rec);
  console.log(`${fn}: ${rec.epochs} ép., ${rec.badChecksums} erreurs de checksum, ${rec.gpsSatellites} sat. GPS, ` +
    `${rec.ephemeridesInFile} éph. décodées ; exclus [${rec.excluded}] ; SPP : ${rec.sppAll.n} ép. RMS H ${rec.sppAll.rmsH} m → ` +
    `${rec.sppClean.n} ép. RMS H ${rec.sppClean.rmsH} m / U ${rec.sppClean.rmsU} m`);
}
writeFileSync(join(DIR, "..", "validation_reelle.json"), JSON.stringify(out));
