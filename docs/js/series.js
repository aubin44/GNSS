// series.js — séries temporelles de déplacement, vitesses, comparaison à la vérité terrain
import { linearRate } from "./gnss-core.js";

const DAY = 86400000;

/**
 * raw: {station: [résultat processSession + {date, station}]}
 * Référence de chaque station : moyenne des 3 premières sessions fixées.
 */
export function buildSeries(raw, manifest, truth, config) {
  const out = { config, stations: {}, scenarios: truth ? truth.scenarios : [], simulated: !!truth };
  for (const st of Object.keys(raw)) {
    const recs = raw[st].slice().sort((a, b) => a.date.localeCompare(b.date));
    const fixedRecs = recs.filter((r) => r.ok && r.fixed);
    const refs = fixedRecs.slice(0, 3);
    const ref = refs.length ? ["e", "n", "u"].map((k) => refs.reduce((s, r) => s + r.baseline[k], 0) / refs.length) : null;
    const d0 = new Date(recs[0].date).getTime();
    const refT = refs.length ? refs.reduce((s, r) => s + (new Date(r.date).getTime() - d0) / DAY, 0) / refs.length : 0;

    // vérité : déplacement relatif à la même référence
    let tRef = null;
    if (truth && refs.length) {
      tRef = ["dE", "dN", "dU"].map((k) => refs.reduce((s, r) => s + truth.sessions[r.date][st][k], 0) / refs.length);
    }
    const sessions = recs.map((r) => {
      const t = (new Date(r.date).getTime() - d0) / DAY;
      const o = { date: r.date, t, status: !r.ok ? "échec" : r.fixed ? "fixée" : "flottante", reason: r.ok ? "" : r.reason };
      if (r.ok) {
        Object.assign(o, {
          ratio: r.ratio, e: r.baseline.e, n: r.baseline.n, u: r.baseline.u, length: r.baseline.length,
          sE: r.sigma.e * 1e3, sN: r.sigma.n * 1e3, sU: r.sigma.u * 1e3, nEpochs: r.nEpochs, nSatMean: r.nSatMean, rtcm: r.rtcm, refSat: r.refSat,
          nAmb: r.nAmb, slips: r.slips, refSat: r.refSat, log: r.log,
        });
        if (ref) { o.dE = (r.baseline.e - ref[0]) * 1e3; o.dN = (r.baseline.n - ref[1]) * 1e3; o.dU = (r.baseline.u - ref[2]) * 1e3; }
      } else o.log = r.log || [];
      if (truth && tRef && truth.sessions[r.date] && truth.sessions[r.date][st]) {
        const tr = truth.sessions[r.date][st];
        o.tE = (tr.dE - tRef[0]) * 1e3; o.tN = (tr.dN - tRef[1]) * 1e3; o.tU = (tr.dU - tRef[2]) * 1e3;
        if (o.dE !== undefined) { o.errE = o.dE - o.tE; o.errN = o.dN - o.tN; o.errU = o.dU - o.tU; }
      }
      return o;
    });
    const fit = (k, sk) => linearRate(sessions.filter((s) => s.status === "fixée" && s[k] !== undefined).map((s) => ({ t: s.t, v: s[k], s: s[sk] })));
    const vE = fit("dE", "sE"), vN = fit("dN", "sN"), vU = fit("dU", "sU");
    let rate = null;
    if (vE && vN && vU) {
      const h = Math.hypot(vE.slope, vN.slope);
      const sh = Math.sqrt((vE.slope * vE.sigma) ** 2 + (vN.slope * vN.sigma) ** 2) / Math.max(h, 1e-9);
      let az = (Math.atan2(vE.slope, vN.slope) * 180) / Math.PI; if (az < 0) az += 360;
      rate = { e: vE.slope, n: vN.slope, u: vU.slope, se: vE.sigma, sn: vN.sigma, su: vU.sigma, h, sh, az, rmsE: vE.rms, rmsN: vN.rms, rmsU: vU.rms };
    }
    const errs = sessions.filter((s) => s.status === "fixée" && s.errE !== undefined);
    const rms = (k) => Math.sqrt(errs.reduce((a, s) => a + s[k] ** 2, 0) / Math.max(errs.length, 1));
    out.stations[st] = {
      sessions, rate, reference: ref, referenceDates: refs.map((r) => r.date), referenceT: refT,
      counts: { total: recs.length, fixed: fixedRecs.length, float: recs.filter((r) => r.ok && !r.fixed).length, failed: recs.filter((r) => !r.ok).length },
      accuracy: errs.length ? { rmsE: rms("errE"), rmsN: rms("errN"), rmsU: rms("errU"), rmsH: Math.sqrt(rms("errE") ** 2 + rms("errN") ** 2), n: errs.length } : null,
    };
    if (truth && truth.stations[st]) {
      const ts = truth.stations[st];
      out.stations[st].truth = { rateH: ts.rate_mm_per_day, az: ts.azimuth_deg, rateU: ts.rate_mm_per_day * truth.model.vert_ratio };
    }
  }
  return out;
}
