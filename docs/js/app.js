// app.js — affichage des résultats, cibles de précision, validation réelle, recalcul en direct
const STC = { STM1: "#5b8a72", STM2: "#2e6f9e", STM3: "#d9822b" };
const SLATE = "#1f3a44", AMBER = "#d9822b", MUTED = "#5f6b70";
let published = null, current = null, manifest = null, etat = null, reel = null, sel = "STM1", tgtMode = "truth";
const charts = {};
const $ = (s) => document.querySelector(s);
const f = (v, d = 1) => (v === undefined || v === null || !isFinite(v) ? "–" : v.toFixed(d));
const pill = (s) => `<span class="pill ${s === "fixée" ? "fix" : s === "flottante" ? "float" : "fail"}">${s}</span>`;
const fr = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit" });
const dt = (s) => new Date(s).toLocaleString("fr-CH", { dateStyle: "short", timeStyle: "short" });
const getJSON = (p) => fetch(p).then((r) => (r.ok ? r.json() : null)).catch(() => null);

async function init() {
  [published, manifest, etat, reel] = await Promise.all([getJSON("data/results.json"), getJSON("data/manifest.json"),
    getJSON("data/telegram_etat.json"), getJSON("data/validation_reelle.json")]);
  current = published;
  if (!published.simulated) tgtMode = "trend";
  document.querySelectorAll("#tgtMode button").forEach((b) => (b.onclick = () => { tgtMode = b.dataset.m; renderAll(); }));
  setupLive();
  renderChain();
  renderReel();
  renderAll();
}

// ------------------------------------------------------------------ chaîne / réception
function renderChain() {
  const R = published, n = Object.values(R.stations).reduce((a, s) => a + s.counts.total, 0);
  const fx = Object.values(R.stations).reduce((a, s) => a + s.counts.fixed, 0);
  const days = manifest.sessions.map((s) => s.date);
  const last = etat && etat.recus.length ? etat.recus[etat.recus.length - 1] : null;
  $("#kpis").innerHTML = [
    [dt(R.generated), "dernier calcul"],
    [`${days.length} j`, `${fr(days[0])} → ${fr(days[days.length - 1])}`],
    [`${fx} / ${n}`, "sessions fixées"],
    [R.processing ? `${R.processing.computed} / ${R.processing.reused}` : "–", "calculées / déjà traitées (dernier passage)"],
  ].map(([b, s]) => `<div class="kpi"><b>${b}</b><span>${s}</span></div>`).join("");
  const rt = Object.values(R.stations).flatMap((s) => s.sessions).map((x) => x.rtcm).filter(Boolean);
  const trames = rt.reduce((a, r) => a + r.frames + (r.baseFrames || 0), 0), mauvaises = rt.reduce((a, r) => a + r.bad + (r.baseBad || 0), 0);
  $("#rtcmMeta").innerHTML = rt.length
    ? `Décodage RTCM3 : <b>${trames.toLocaleString("fr-CH")} trames</b> lues, <b>${mauvaises}</b> rejetée(s) au CRC-24Q, ` +
      `${rt[rt.length - 1].ephs} éphémérides dans le flux de la base · types rencontrés : ${(rt[rt.length - 1].types || []).join(", ")}.` : "";
  $("#runMeta").innerHTML = `${etat ? etat.recus.length : 0} fichiers reçus` + (last ? ` · dernier : <code>${last.fichier.split("/").pop()}</code> (message ${last.message}, source ${last.source})` : "") +
    (etat && etat.derniere_recuperation ? ` · dernière lecture du canal : ${dt(etat.derniere_recuperation)}` : "") + ` · prochain calcul : chaque jour à 05:00.`;
  $("#recusTable tbody").innerHTML = (etat ? etat.recus.slice(-15).reverse() : []).map((r) =>
    `<tr><td>${r.message}</td><td>${dt(r.date)}</td><td>${r.station}</td><td><code>${r.fichier}</code></td><td class="num">${(r.octets / 1024).toFixed(0)} ko</td><td>${r.source}</td></tr>`).join("");
  $("#footGen").textContent = `Résultats publiés le ${dt(published.generated)}`;
}

// ------------------------------------------------------------------ résultats
function chart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart(document.getElementById(id), cfg); }
const lineOpts = (ylab) => ({
  responsive: true, maintainAspectRatio: false, animation: false,
  scales: { x: { ticks: { color: MUTED }, grid: { display: false } }, y: { title: { display: true, text: ylab, color: MUTED }, ticks: { color: MUTED }, grid: { color: "#eef1f0" } } },
  plugins: { legend: { labels: { boxWidth: 12 } } },
});
const along = (x, az) => { const a = (az * Math.PI) / 180; return [x.dE * Math.sin(a) + x.dN * Math.cos(a), x.tE !== undefined ? x.tE * Math.sin(a) + x.tN * Math.cos(a) : null]; };

function renderAll() {
  const R = current;
  document.querySelectorAll("#tgtMode button").forEach((b) => b.classList.toggle("on", b.dataset.m === tgtMode));
  $("#rateTable tbody").innerHTML = Object.entries(R.stations).map(([st, s]) => {
    const r = s.rate, fx = s.sessions.filter((x) => x.status === "fixée" && x.dE !== undefined), lastx = fx[fx.length - 1];
    return `<tr><td><b style="color:${STC[st]}">${st}</b></td><td class="num"><b>${r ? `${f(r.h, 2)} ± ${f(r.sh, 2)}` : "–"}</b> mm/j</td><td class="num">${r ? f(r.az, 0) + "°" : "–"}</td>
      <td class="num">${r ? f(r.u, 2) : "–"} mm/j</td><td class="num">${lastx ? f(Math.hypot(lastx.dE, lastx.dN)) + " mm" : "–"}</td>
      <td class="num">${s.counts.fixed} / ${s.counts.total}</td><td class="num">${s.truth ? f(s.truth.rateH, 1) + " mm/j" : "–"}</td></tr>`;
  }).join("") + (R !== published ? `<tr><td colspan="7"><b>Résultats du recalcul en direct</b></td></tr>` : "");
  if (!R.stations[sel]) sel = Object.keys(R.stations)[0];
  $("#stationTabs").innerHTML = Object.keys(R.stations).map((st) => `<button data-st="${st}" class="${st === sel ? "on" : ""}">${st}</button>`).join("");
  $("#stationTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { sel = b.dataset.st; renderAll(); }));
  renderStation(R.stations[sel], sel);
  renderTargets(R);
}

function renderStation(s, st) {
  const az = s.truth ? s.truth.az : s.rate ? s.rate.az : 0;
  const labels = s.sessions.map((x) => fr(x.date));
  const ok = (x) => x.dE !== undefined;
  const col = s.sessions.map((x) => (x.status === "fixée" ? STC[st] : AMBER));
  const pts = (fn) => ({ label: "Mesuré", data: s.sessions.map((x) => (ok(x) ? fn(x) : null)), showLine: false, pointRadius: 5, pointBackgroundColor: col, pointBorderColor: col, backgroundColor: STC[st] });
  const tru = (fn) => ({ label: "Vérité (simulation)", data: s.sessions.map((x) => (x.tE !== undefined ? fn(x) : null)), borderColor: SLATE, borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 });
  chart("chartH", { type: "line", data: { labels, datasets: [pts((x) => along(x, az)[0]), ...(s.truth ? [tru((x) => along(x, az)[1])] : [])] }, options: lineOpts("mm") });
  chart("chartU", { type: "line", data: { labels, datasets: [pts((x) => x.dU), ...(s.truth ? [tru((x) => x.tU)] : [])] }, options: lineOpts("mm") });
  $("#sessionsTable tbody").innerHTML = s.sessions.map((x) => `<tr><td>${x.date}</td><td>${pill(x.status)}</td><td class="num">${f(x.ratio, 1)}</td>
    <td class="num">${f(x.dE)}</td><td class="num">${f(x.dN)}</td><td class="num">${f(x.dU)}</td><td class="num">${x.sE !== undefined ? `${f(x.sE)} / ${f(x.sN)} / ${f(x.sU)}` : "–"}</td>
    <td class="num">${f(x.nSatMean)}</td><td class="num">${x.refSat || "–"}</td><td>${x.reason || (x.slips ? x.slips + " saut(s) de cycle" : "")}</td></tr>`).join("");
}

// ------------------------------------------------------------------ cibles
// Cercles concentriques dessinés en unités de données, repère orthonormé
const rings = {
  id: "rings",
  beforeDatasetsDraw(c, _a, o) {
    if (!o || !o.radii) return;
    const { ctx, scales: { x, y } } = c, cx = x.getPixelForValue(0), cy = y.getPixelForValue(0), k = Math.abs(x.getPixelForValue(1) - cx);
    ctx.save();
    ctx.strokeStyle = "#c7d2cf"; ctx.lineWidth = 1; ctx.fillStyle = MUTED; ctx.font = "11px system-ui";
    for (const r of o.radii) { ctx.beginPath(); ctx.arc(cx, cy, r * k, 0, 2 * Math.PI); ctx.stroke(); ctx.fillText(`${r} ${o.unit}`, cx + r * k * 0.71 + 3, cy - r * k * 0.71 - 3); }
    ctx.beginPath(); ctx.moveTo(x.left, cy); ctx.lineTo(x.right, cy); ctx.moveTo(cx, y.top); ctx.lineTo(cx, y.bottom); ctx.stroke();
    if (o.r95) { ctx.strokeStyle = AMBER; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(cx, cy, o.r95 * k, 0, 2 * Math.PI); ctx.stroke(); }
    ctx.restore();
  },
};
const pct = (a, p) => { const s = [...a].sort((u, v) => u - v); return s.length ? s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)] : NaN; };
function targetCfg(datasets, lim, radii, unit, r95) {
  return {
    type: "scatter", data: { datasets }, plugins: [rings],
    options: { responsive: true, maintainAspectRatio: true, aspectRatio: 1, animation: false,
      scales: { x: { min: -lim, max: lim, title: { display: true, text: `Est (${unit})`, color: MUTED }, grid: { display: false }, ticks: { color: MUTED } },
                y: { min: -lim, max: lim, title: { display: true, text: `Nord (${unit})`, color: MUTED }, grid: { display: false }, ticks: { color: MUTED } } },
      plugins: { legend: { display: datasets.length > 1, labels: { boxWidth: 10 } }, rings: { radii, unit, r95 },
        tooltip: { callbacks: { label: (c) => `${c.raw.d || ""} E ${c.raw.x.toFixed(1)}, N ${c.raw.y.toFixed(1)} ${unit}` } } } },
  };
}
function trendResiduals(s) {
  const fx = s.sessions.filter((x) => x.status === "fixée" && x.dE !== undefined);
  const fit = (k) => { const n = fx.length, mt = fx.reduce((a, x) => a + x.t, 0) / n, mv = fx.reduce((a, x) => a + x[k], 0) / n;
    const b = fx.reduce((a, x) => a + (x.t - mt) * (x[k] - mv), 0) / Math.max(fx.reduce((a, x) => a + (x.t - mt) ** 2, 0), 1e-9);
    return (x) => x[k] - (mv + b * (x.t - mt)); };
  const rE = fit("dE"), rN = fit("dN"), rU = fit("dU");
  return fx.map((x) => ({ x: rE(x), y: rN(x), u: rU(x), d: x.date }));
}
function stationErrors(s, mode) {
  if (mode === "truth" && s.truth) return s.sessions.filter((x) => x.status === "fixée" && x.errE !== undefined).map((x) => ({ x: x.errE, y: x.errN, u: x.errU, d: x.date }));
  return trendResiduals(s);
}
function renderTargets(R) {
  const mode = Object.values(R.stations).some((s) => s.truth) ? tgtMode : "trend";
  const all = Object.entries(R.stations).map(([st, s]) => [st, s, stationErrors(s, mode)]);
  const maxR = Math.max(10, ...all.flatMap(([, , p]) => p.map((q) => Math.hypot(q.x, q.y))));
  const lim = Math.ceil((maxR * 1.1) / 5) * 5;
  $("#targets").innerHTML = all.map(([st]) => `<div class="card target"><h4 style="color:${STC[st]}">${st}</h4><div class="chartbox"><canvas id="tgt_${st}"></canvas></div><div class="cap" id="cap_${st}"></div></div>`).join("");
  $("#precisionTable tbody").innerHTML = all.map(([st, s, p]) => {
    const h = p.map((q) => Math.hypot(q.x, q.y)), rmsH = Math.sqrt(h.reduce((a, v) => a + v * v, 0) / Math.max(h.length, 1));
    const rmsU = Math.sqrt(p.reduce((a, q) => a + q.u * q.u, 0) / Math.max(p.length, 1)), r95 = pct(h, 0.95);
    const fx = s.sessions.filter((x) => x.status === "fixée");
    const sH = fx.reduce((a, x) => a + Math.hypot(x.sE, x.sN), 0) / Math.max(fx.length, 1), sU = fx.reduce((a, x) => a + x.sU, 0) / Math.max(fx.length, 1);
    chart(`tgt_${st}`, targetCfg([{ label: st, data: p, backgroundColor: STC[st] + "cc", pointRadius: 5 }], lim, [2.5, 5, 10].filter((r) => r < lim), "mm", r95));
    $(`#cap_${st}`).textContent = `${p.length} sessions · RMS ${f(rmsH)} mm · 95 % < ${f(r95)} mm`;
    const ev = s.rate && s.truth ? s.rate.h - s.truth.rateH : null;
    return `<tr><td><b>${st}</b></td><td class="num">${f(rmsH)} mm</td><td class="num">${f(r95)} mm</td><td class="num">${f(rmsU)} mm</td>
      <td class="num">${f(sH)} / ${f(sU)} mm</td><td class="num">${ev === null ? "–" : (ev >= 0 ? "+" : "") + f(ev, 2) + " mm/j"}</td></tr>`;
  }).join("");

  const h = all.map(([, , p]) => Math.sqrt(p.reduce((a, q) => a + q.x ** 2 + q.y ** 2, 0) / Math.max(p.length, 1)));
  const u = all.map(([, , p]) => Math.sqrt(p.reduce((a, q) => a + q.u ** 2, 0) / Math.max(p.length, 1)));
  const sf = Object.values(R.stations).flatMap((s) => s.sessions.filter((x) => x.status === "fixée"));
  const sForm = sf.reduce((a, x) => a + Math.hypot(x.sE, x.sN), 0) / Math.max(sf.length, 1);
  const nonFix = Object.values(R.stations).reduce((a, s) => a + s.counts.float + s.counts.failed, 0);
  $("#precNotes").innerHTML = [
    `<b>Horizontal : ${f(Math.min(...h))} à ${f(Math.max(...h))} mm</b> par session fixée. <b>Vertical : ${f(Math.min(...u), 0)} à ${f(Math.max(...u), 0)} mm</b> — la troposphère résiduelle entre base et mobiles d'altitudes différentes domine, et elle ne se corrige pas en doublant les constellations.`,
    `Les σ formels (≈ ${f(sForm)} mm) sont trop optimistes : la précision réelle se lit sur la dispersion jour après jour, pas sur une session isolée.`,
    `GPS + Galileo : ${f(sf.reduce((a, x) => a + x.nSatMean, 0) / Math.max(sf.length, 1), 0)} satellites par époque en moyenne, ce qui resserre nettement l'horizontal par rapport au GPS seul.`,
    `${nonFix} session(s) non fixée(s) (bruit élevé, fichier manquant) : signalées, exclues du calcul des vitesses.`,
  ].map((t) => `<li>${t}</li>`).join("");
}

// ------------------------------------------------------------------ validation sur fichiers réels
function renderReel() {
  if (!reel) { $("#reel").style.display = "none"; return; }
  const files = reel.files.filter((x) => x.sppClean.n);
  const main = files.reduce((a, b) => (b.sppClean.n > a.sppClean.n ? b : a), files[0]);
  const ex = [...new Set(reel.files.flatMap((x) => x.excluded))].map((p) => "G" + String(p).padStart(2, "0"));
  $("#reelLead").innerHTML = `Aucun jeu public de fichiers LG290P base + mobile simultanés n'étant disponible, la <b>physique</b> du moteur
    (orbites, horloges satellites, troposphère, positionnement) est vérifiée sur de vrais enregistrements GNSS, ici d'un ZED-F9P
    (source : <a href="https://github.com/nekosaif/mtrtk">nekosaif/mtrtk</a>, licence MIT) : le lecteur UBX est conservé pour cela.
    Le positionnement par code est comparé à la position calculée par le récepteur lui-même.
    Le décodage RTCM3, lui, est vérifié par aller-retour écriture/lecture (<code>sim/rtcm3_writer.py</code> ↔ <code>docs/js/rtcm3.js</code>)
    et sera confirmé sur les premiers fichiers du LG290P.` +
    (ex.length ? ` Satellite écarté par le contrôle des résidus : <b>${ex.join(", ")}</b>.` : "");
  const ds = files.map((x, i) => ({ label: x.file.replace("f9p_hpg113_", "").replace(".ubx", ""), data: x.sppClean.points.map((q) => ({ x: q.e, y: q.n })), backgroundColor: ["#2e6f9ecc", "#5b8a72cc", "#d9822bcc"][i % 3], pointRadius: 4 }));
  const h = files.flatMap((x) => x.sppClean.points.map((q) => Math.hypot(q.e, q.n)));
  const lim = Math.ceil((Math.max(5, ...h) * 1.1) / 5) * 5;
  chart("chartReel", targetCfg(ds, lim, [1, 2, 5, 10, 20].filter((r) => r < lim), "m", pct(h, 0.95)));
  $("#reelTable tbody").innerHTML = reel.files.map((x) => `<tr><td><code>${x.file.replace("f9p_hpg113_", "")}</code></td><td class="num">${x.epochs}</td><td class="num">${x.badChecksums}</td>
    <td class="num">${x.gpsSatellites}</td><td class="num">${x.ephemeridesInFile}</td>
    <td class="num">${x.sppClean.n ? f(x.sppClean.rmsH) + " m" : "–"}</td><td class="num">${x.sppClean.n ? f(x.sppClean.rmsU) + " m" : "–"}</td></tr>`).join("");
  $("#satTable tbody").innerHTML = main.satellites.map((s) => `<tr><td>G${String(s.prn).padStart(2, "0")}${main.excluded.includes(s.prn) ? " <span class=\"pill fail\">écarté</span>" : ""}</td>
    <td class="num">${s.elev}°</td><td class="num">${s.resid >= 0 ? "+" : ""}${f(s.resid)} m</td></tr>`).join("") +
    `<tr><td colspan="3" style="color:var(--muted);font-size:.85rem">${main.file} : résidu médian par satellite à la position du récepteur, horloge commune retirée. Sans exclusion : RMS H ${f(main.sppAll.rmsH)} m. Biais moyen restant E ${f(main.sppClean.meanE)} / N ${f(main.sppClean.meanN)} m : ionosphère non corrigée (L1 seule) et géométrie GPS seule (6 satellites).</td></tr>`;
}

// ------------------------------------------------------------------ recalcul en direct
function setupLive() {
  const run = $("#liveRun"), reset = $("#liveReset"), bar = $("#liveBar"), bar2 = $("#liveBar2"), status = $("#liveStatus"), logEl = $("#liveLog"), tbody = $("#liveTable tbody");
  const log = (t) => { logEl.textContent += t + "\n"; logEl.scrollTop = logEl.scrollHeight; };
  reset.onclick = () => { current = published; renderAll(); reset.disabled = true; status.textContent = "Résultats publiés réaffichés."; };
  run.onclick = () => {
    run.disabled = true; reset.disabled = true; tbody.innerHTML = ""; logEl.textContent = ""; bar.style.width = "0"; bar2.style.width = "0";
    const stations = $("#liveStations").value.split(","), elMask = +$("#liveMask").value, ratioMin = +$("#liveRatio").value;
    log(`Stations ${stations.join(", ")}, masque ${elMask}°, ratio ≥ ${ratioMin}`);
    const t0 = performance.now(), w = new Worker("js/worker.js", { type: "module" });
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === "progress") {
        bar.style.width = `${(100 * m.done) / m.total}%`; bar2.style.width = `${100 * (m.done % 1 || (m.done >= m.total ? 1 : 0))}%`;
        status.textContent = `${Math.min(100, (100 * m.done) / m.total).toFixed(0)} % — ${m.msg}`;
      } else if (m.type === "log") log(m.text);
      else if (m.type === "session") {
        const r = m.rec; (r.log || []).forEach((l) => log("   " + l));
        const st = !r.ok ? "échec" : r.fixed ? "fixée" : "flottante";
        tbody.insertAdjacentHTML("afterbegin", `<tr><td>${r.date}</td><td>${r.station}</td><td>${pill(st)}</td><td class="num">${r.ok ? f(r.ratio, 1) : "–"}</td>
          <td class="num">${r.ok ? r.e.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.n.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.u.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.nEpochs : r.reason}</td></tr>`);
      } else if (m.type === "done") {
        bar.style.width = bar2.style.width = "100%";
        status.textContent = `Terminé en ${((performance.now() - t0) / 1000).toFixed(1)} s — tableaux et cibles mis à jour.`;
        current = m.results; renderAll(); run.disabled = false; reset.disabled = false; w.terminate();
      } else if (m.type === "error") { status.textContent = "Erreur : " + m.text; run.disabled = false; w.terminate(); }
    };
    w.postMessage({ stations, elMask, ratioMin });
  };
}

init().catch((e) => { $("#runMeta").textContent = "Impossible de charger les résultats : " + e.message; console.error(e); });
