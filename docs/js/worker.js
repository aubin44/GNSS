// worker.js — traitement complet en direct dans le navigateur (Web Worker)
import { processSession } from "./gnss-core.js";
import { parseRTCM } from "./rtcm3.js";
import { buildSeries } from "./series.js";

self.onmessage = async (ev) => {
  const { stations, elMask, ratioMin } = ev.data;
  try {
    const get = async (p, bin) => { const r = await fetch(new URL("../data/" + p, import.meta.url)); if (!r.ok) throw new Error(`${p} : HTTP ${r.status}`); return bin ? r.arrayBuffer() : r.text(); };
    const manifest = JSON.parse(await get("manifest.json"));
    let truth = null;
    try { truth = JSON.parse(await get("truth.json")); } catch (_) { /* pas de vérité pour des données réelles */ }
    const jobs = [];
    for (const s of manifest.sessions) for (const st of manifest.stations) if (stations.includes(st)) jobs.push({ s, st });
    const raw = {};
    const cacheBase = {};
    const t0 = performance.now();
    for (let j = 0; j < jobs.length; j++) {
      const { s, st } = jobs[j];
      const post = (f, msg) => self.postMessage({ type: "progress", done: j + f, total: jobs.length, msg: `${s.date} · ${st} — ${msg}` });
      post(0, "téléchargement des fichiers bruts");
      const rec = { date: s.date, station: st };
      const bFile = s.files[manifest.base.id];
      if (bFile && !cacheBase[s.date]) cacheBase[s.date] = parseRTCM(await get(bFile, true));
      if (!bFile) Object.assign(rec, { ok: false, reason: "Fichier de la base manquant" });
      else if (!s.files[st]) Object.assign(rec, { ok: false, reason: "Fichier de la station manquant (transfert non reçu)" });
      else {
        const buf = await get(s.files[st], true);
        const rover = parseRTCM(buf);
        self.postMessage({ type: "log", text: `${s.date} ${st} : ${rover.epochs.length} époques RTCM3 MSM7, ${rover.frames} trames (${(buf.byteLength / 1024).toFixed(0)} ko)` });
        Object.assign(rec, processSession(cacheBase[s.date], rover, cacheBase[s.date].ephs, manifest.base.xyz,
          { elMask, ratioMin, onProgress: (f, m) => post(f, m) }));
        rec.rtcm = { frames: rover.frames, bad: rover.badFrames, ephs: Object.keys(cacheBase[s.date].ephs).length };
      }
      (raw[st] = raw[st] || []).push(rec);
      self.postMessage({ type: "session", rec: summarize(rec) });
      // laisse respirer l'interface
      await new Promise((r) => setTimeout(r, 0));
    }
    const results = buildSeries(raw, manifest, truth, { elMask, ratioMin });
    results.generated = new Date().toISOString();
    results.runtimeSeconds = (performance.now() - t0) / 1000;
    self.postMessage({ type: "done", results });
  } catch (e) {
    self.postMessage({ type: "error", text: String(e && e.message || e) });
  }
};

function summarize(r) {
  return r.ok
    ? { date: r.date, station: r.station, ok: true, fixed: r.fixed, ratio: r.ratio, e: r.baseline.e, n: r.baseline.n, u: r.baseline.u,
        sigma: r.sigma, nEpochs: r.nEpochs, nSatMean: r.nSatMean, slips: r.slips, rtcm: r.rtcm, refSat: r.refSat, log: r.log }
    : { date: r.date, station: r.station, ok: false, reason: r.reason, log: r.log || [] };
}
