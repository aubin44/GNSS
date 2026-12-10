#!/usr/bin/env node
// Traitement des sessions reçues (exécuté chaque jour par GitHub Actions).
// Lit docs/data/manifest.json, traite chaque couple base–mobile et écrit
// docs/data/results.json et docs/data/resultats.csv.
//
// Traitement incrémental : docs/data/registre_traitement.json garde, pour chaque session
// (station + date), l'empreinte SHA-256 des fichiers utilisés (base, mobile, navigation),
// des paramètres et du moteur de calcul, avec le résultat. Une session dont l'empreinte n'a
// pas changé n'est pas recalculée ; un fichier arrivé en retard ou une modification du
// moteur déclenche automatiquement son recalcul.
//
// Usage : node scripts/process.mjs [--force] [--only STM1] [--date 2026-11-25]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { processSession } from "../docs/js/gnss-core.js";
import { parseRTCM } from "../docs/js/rtcm3.js";
import { buildSeries } from "../docs/js/series.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "docs", "data");
const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const onlyDate = args.includes("--date") ? args[args.indexOf("--date") + 1] : null;

const manifest = JSON.parse(readFileSync(join(DATA, "manifest.json"), "utf8"));
const truth = existsSync(join(DATA, "truth.json")) ? JSON.parse(readFileSync(join(DATA, "truth.json"), "utf8")) : null;
const config = { elMask: 15, ratioMin: 3 };
const force = args.includes("--force");
const REG = join(DATA, "registre_traitement.json");
const registre = existsSync(REG) && !force ? JSON.parse(readFileSync(REG, "utf8")) : { sessions: {} };
const sha = (...bufs) => { const h = createHash("sha256"); for (const b of bufs) h.update(b); return h.digest("hex"); };
const moteur = sha(readFileSync(join(ROOT, "docs", "js", "gnss-core.js")), readFileSync(join(ROOT, "docs", "js", "rtcm3.js")),
  JSON.stringify(config), JSON.stringify(manifest.base.xyz));

const raw = {};
const t0 = Date.now();
let nCalc = 0, nReuse = 0;
for (const sess of manifest.sessions) {
  if (onlyDate && sess.date !== onlyDate) continue;
  const baseFile = sess.files[manifest.base.id];
  const baseBuf = baseFile ? readFileSync(join(DATA, baseFile)) : null;
  let base = null; // décodé seulement si une session du jour doit être calculée
  for (const st of manifest.stations) {
    if (only && st !== only) continue;
    const key = `${st}|${sess.date}`;
    const roverBuf = sess.files[st] ? readFileSync(join(DATA, sess.files[st])) : null;
    const empreinte = sha(moteur, baseBuf || "", roverBuf || "");
    const prev = registre.sessions[key];
    let rec;
    if (prev && prev.empreinte === empreinte) {
      rec = prev.resultat; nReuse++;
    } else {
      rec = { date: sess.date, station: st };
      if (!baseBuf) Object.assign(rec, { ok: false, reason: "Fichier de la base manquant" });
      else if (!roverBuf) Object.assign(rec, { ok: false, reason: "Fichier de la station manquant (transfert non reçu)" });
      else {
        base = base || parseRTCM(baseBuf);     // le flux de la base porte aussi les éphémérides
        if (!Object.keys(base.ephs).length) Object.assign(rec, { ok: false, reason: "Aucune éphéméride dans le fichier de la base" });
        else {
          const rover = parseRTCM(roverBuf);
          Object.assign(rec, processSession(base, rover, base.ephs, manifest.base.xyz, config));
          rec.rtcm = { frames: rover.frames, bad: rover.badFrames, types: Object.keys(rover.frameTypes).map(Number).sort((a, b) => a - b),
            baseFrames: base.frames, baseBad: base.badFrames, ephs: Object.keys(base.ephs).length };
        }
      }
      registre.sessions[key] = { empreinte, traite_le: new Date().toISOString(), resultat: rec };
      nCalc++;
    }
    (raw[st] = raw[st] || []).push(rec);
    const r = rec;
    console.log(`${sess.date} ${st} ${prev && prev.empreinte === empreinte ? "(déjà traité) " : "(calculé)     "}${r.ok ? (r.fixed ? "FIX " : "FLOAT") : "ECHEC"} ` +
      (r.ok ? `ratio=${r.ratio.toFixed(1).padStart(6)} E=${r.baseline.e.toFixed(4)} N=${r.baseline.n.toFixed(4)} U=${r.baseline.u.toFixed(4)} ` +
        `σ=(${(r.sigma.e * 1e3).toFixed(1)},${(r.sigma.n * 1e3).toFixed(1)},${(r.sigma.u * 1e3).toFixed(1)}) mm` : r.reason));
  }
}

writeFileSync(REG, JSON.stringify(registre));
console.log(`${nCalc} session(s) calculée(s), ${nReuse} déjà traitée(s)`);

const results = buildSeries(raw, manifest, truth, config);
results.processing = { computed: nCalc, reused: nReuse };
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
