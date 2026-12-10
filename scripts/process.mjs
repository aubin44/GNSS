#!/usr/bin/env node
// Traitement de toutes les sessions disponibles (exécuté par GitHub Actions).
// Lit docs/data/manifest.json, traite chaque couple base–mobile et écrit
// docs/data/results.json et docs/data/resultats.csv.
//
// Usage : node scripts/process.mjs [--only STM1] [--date 2026-11-25]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUBX, parseRinexNav, processSession } from "../docs/js/gnss-core.js";
import { buildSeries } from "../docs/js/series.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "docs", "data");
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const onlyDate = args.includes("--date") ? args[args.indexOf("--date") + 1] : null;

const manifest = JSON.parse(readFileSync(join(DATA, "manifest.json"), "utf8"));
const truth = existsSync(join(DATA, "truth.json")) ? JSON.parse(readFileSync(join(DATA, "truth.json"), "utf8")) : null;
const config = { elMask: 15, ratioMin: 3 };

const raw = {};
const t0 = Date.now();
for (const sess of manifest.sessions) {
  if (onlyDate && sess.date !== onlyDate) continue;
  const ephs = parseRinexNav(readFileSync(join(DATA, sess.nav), "utf8"));
  const baseFile = sess.files[manifest.base.id];
  const base = baseFile ? parseUBX(readFileSync(join(DATA, baseFile))) : null;
  for (const st of manifest.stations) {
    if (only && st !== only) continue;
    const rec = { date: sess.date, station: st };
    if (!base) Object.assign(rec, { ok: false, reason: "Fichier de la base manquant" });
    else if (!sess.files[st]) Object.assign(rec, { ok: false, reason: "Fichier de la station manquant (transfert non reçu)" });
    else {
      const rover = parseUBX(readFileSync(join(DATA, sess.files[st])));
      Object.assign(rec, processSession(base, rover, ephs, manifest.base.xyz, config));
    }
    (raw[st] = raw[st] || []).push(rec);
    const r = rec;
    console.log(`${sess.date} ${st} ${r.ok ? (r.fixed ? "FIX " : "FLOAT") : "ECHEC"} ` +
      (r.ok ? `ratio=${r.ratio.toFixed(1).padStart(6)} E=${r.baseline.e.toFixed(4)} N=${r.baseline.n.toFixed(4)} U=${r.baseline.u.toFixed(4)} ` +
        `σ=(${(r.sigma.e * 1e3).toFixed(1)},${(r.sigma.n * 1e3).toFixed(1)},${(r.sigma.u * 1e3).toFixed(1)}) mm` : r.reason));
  }
}

const results = buildSeries(raw, manifest, truth, config);
results.generated = new Date().toISOString();
results.runtimeSeconds = (Date.now() - t0) / 1000;
writeFileSync(join(DATA, "results.json"), JSON.stringify(results, null, 1));

const lines = ["date;station;statut;ratio;E_m;N_m;U_m;sE_mm;sN_mm;sU_mm;dE_mm;dN_mm;dU_mm;nb_epoques;nb_sat_moy;sauts_de_cycle;remarque"];
for (const [st, s] of Object.entries(results.stations)) for (const r of s.sessions) {
  const f = (v, d = 4) => (v === null || v === undefined || !isFinite(v) ? "" : v.toFixed(d));
  lines.push([r.date, st, r.status, f(r.ratio, 1), f(r.e), f(r.n), f(r.u), f(r.sE, 1), f(r.sN, 1), f(r.sU, 1),
    f(r.dE, 1), f(r.dN, 1), f(r.dU, 1), r.nEpochs ?? "", f(r.nSatMean, 1), r.slips ?? "", r.reason || ""].join(";"));
}
writeFileSync(join(DATA, "resultats.csv"), lines.join("\n") + "\n");
for (const [st, s] of Object.entries(results.stations)) {
  const v = s.rate;
  console.log(`${st}: vitesse horizontale ${v ? v.h.toFixed(2) + " ± " + v.sh.toFixed(2) : "?"} mm/j` +
    (s.truth ? ` (vérité ${s.truth.rateH.toFixed(2)})` : ""));
}
console.log(`Terminé en ${results.runtimeSeconds.toFixed(1)} s`);
