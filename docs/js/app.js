// app.js — affichage des résultats et pilotage du traitement en direct
const COL = { moss: "#5b8a72", amber: "#d9822b", slate: "#1f3a44", blue: "#2e6f9e", red: "#b8412f", grey: "#9aa5a9" };
const STC = { STM1: "#5b8a72", STM2: "#2e6f9e", STM3: "#d9822b" };
let published = null, current = null, truth = null, manifest = null, sel = "STM1";
const charts = {};
const $ = (s) => document.querySelector(s);
const f = (v, d = 1) => (v === undefined || v === null || !isFinite(v) ? "–" : v.toFixed(d));
const statusPill = (s) => `<span class="pill ${s === "fixée" ? "fix" : s === "flottante" ? "float" : "fail"}">${s}</span>`;
const fr = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("fr-CH", { day: "2-digit", month: "2-digit" });

async function init() {
  [published, truth, manifest] = await Promise.all([
    fetch("data/results.json").then((r) => r.json()),
    fetch("data/truth.json").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("data/manifest.json").then((r) => r.json()),
  ]);
  current = published;
  setupLive();
  renderStatic();
  renderAll();
}

function along(s, az) { const a = (az * Math.PI) / 180; return { v: s.dE * Math.sin(a) + s.dN * Math.cos(a), t: s.tE !== undefined ? s.tE * Math.sin(a) + s.tN * Math.cos(a) : null }; }

function renderStatic() {
  const tb = $("#stationsTable tbody");
  const b = manifest.base.xyz;
  tb.innerHTML = Object.entries(truth ? truth.stations : {}).map(([k, s]) => {
    const d = Math.hypot(s.xyz_day0[0] - b[0], s.xyz_day0[1] - b[1], s.xyz_day0[2] - b[2]);
    return `<tr><td><b>${k}</b></td><td class="num">${k === "BASE" ? "stable" : s.rate_mm_per_day + " mm/j"}</td><td class="num">${k === "BASE" ? "–" : s.azimuth_deg + "°"}</td><td class="num">${k === "BASE" ? "–" : (d / 1000).toFixed(2) + " km"}</td></tr>`;
  }).join("");
}

function renderAll() {
  const R = current;
  $("#resultsMeta").innerHTML = `Calcul du ${new Date(R.generated).toLocaleString("fr-CH")} · ${R.runtimeSeconds ? R.runtimeSeconds.toFixed(1) + " s de calcul · " : ""}masque ${R.config.elMask}°, ratio minimal ${R.config.ratioMin}` +
    (R !== published ? ` · <b>résultats du traitement en direct</b>` : "");
  $("#footGen").textContent = `Résultats publiés le ${new Date(published.generated).toLocaleString("fr-CH")}`;

  // résumé
  $("#summaryCards").innerHTML = Object.entries(R.stations).map(([st, s]) => {
    const r = s.rate, t = s.truth;
    const err = r && t ? r.h - t.rateH : null;
    return `<div class="card stat"><div class="l"><b style="color:${STC[st]}">${st}</b> · vitesse horizontale estimée</div>
      <div class="v">${r ? r.h.toFixed(2) : "–"} <small>± ${r ? r.sh.toFixed(2) : "–"} mm/j</small></div>
      <div class="t">${t ? `Vérité : ${t.rateH.toFixed(1)} mm/j · écart <span class="${Math.abs(err) < 0.5 ? "ok" : "warn"}">${err >= 0 ? "+" : ""}${err.toFixed(2)} mm/j</span><br>` : ""}
      Sessions : ${s.counts.fixed} fixées, ${s.counts.float} flottante(s), ${s.counts.failed} manquante(s)</div></div>`;
  }).join("");
  const acc = Object.values(R.stations).filter((s) => s.accuracy);
  if (acc.length) {
    const h = acc.reduce((a, s) => a + s.accuracy.rmsH, 0) / acc.length, u = acc.reduce((a, s) => a + s.accuracy.rmsU, 0) / acc.length;
    $("#summaryNote").innerHTML = `Erreur moyenne d'une session fixée : <b>${h.toFixed(1)} mm en horizontal</b> et <b>${u.toFixed(0)} mm en vertical</b> par rapport à la vérité de la simulation.`;
  }

  // onglets
  $("#stationTabs").innerHTML = Object.keys(R.stations).map((st) => `<button data-st="${st}" class="${st === sel ? "on" : ""}">${st}</button>`).join("");
  $("#stationTabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { sel = b.dataset.st; renderAll(); }));
  if (!R.stations[sel]) sel = Object.keys(R.stations)[0];
  renderStation(R.stations[sel], sel);
  renderPrecision(R);
  renderScenarios(R);
  renderProblems(R);
}

function chart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart(document.getElementById(id), cfg); }
const baseOpts = (ylab) => ({
  responsive: true, maintainAspectRatio: false, animation: false,
  scales: { x: { type: "category", ticks: { color: "#5f6b70" }, grid: { display: false } }, y: { title: { display: true, text: ylab, color: "#5f6b70" }, ticks: { color: "#5f6b70" }, grid: { color: "#eef1f0" } } },
  plugins: { legend: { labels: { boxWidth: 12, color: "#1f2a30" } } },
});

function renderStation(s, st) {
  const az = s.truth ? s.truth.az : s.rate ? s.rate.az : 0;
  const labels = s.sessions.map((x) => fr(x.date));
  const okS = (x) => x.dE !== undefined;
  const ptsH = s.sessions.map((x) => (okS(x) ? along(x, az).v : null));
  const trH = s.sessions.map((x) => (x.tE !== undefined ? along(x, az).t : null));
  const colors = s.sessions.map((x) => (x.status === "fixée" ? STC[st] : COL.amber));
  chart("chartH", { type: "line", data: { labels, datasets: [
    { label: "Mesuré", data: ptsH, showLine: false, pointRadius: 5, pointBackgroundColor: colors, pointBorderColor: colors, backgroundColor: STC[st], borderColor: STC[st] },
    { label: "Vérité (simulation)", data: trH, borderColor: COL.slate, borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 },
  ] }, options: baseOpts("mm") });
  chart("chartU", { type: "line", data: { labels, datasets: [
    { label: "Mesuré", data: s.sessions.map((x) => (okS(x) ? x.dU : null)), showLine: false, pointRadius: 5, pointBackgroundColor: colors, pointBorderColor: colors, backgroundColor: STC[st], borderColor: STC[st] },
    { label: "Vérité (simulation)", data: s.sessions.map((x) => (x.tU !== undefined ? x.tU : null)), borderColor: COL.slate, borderDash: [6, 4], pointRadius: 0, borderWidth: 1.5 },
  ] }, options: baseOpts("mm") });
  $("#sessionsTable tbody").innerHTML = s.sessions.map((x) => `<tr><td>${x.date}</td><td>${statusPill(x.status)}</td><td class="num">${f(x.ratio, 1)}</td>
    <td class="num">${f(x.dE)}</td><td class="num">${f(x.dN)}</td><td class="num">${f(x.dU)}</td><td class="num">${x.sE !== undefined ? `${f(x.sE)} / ${f(x.sN)} / ${f(x.sU)}` : "–"}</td>
    <td class="num">${x.nEpochs ?? "–"}</td><td class="num">${f(x.nSatMean)}</td><td>${x.reason || (x.slips ? x.slips + " saut(s) de cycle" : "")}</td></tr>`).join("");
}

function renderPrecision(R) {
  $("#precisionTable tbody").innerHTML = Object.entries(R.stations).map(([st, s]) => {
    const r = s.rate, t = s.truth, a = s.accuracy;
    const fx = s.sessions.filter((x) => x.status === "fixée");
    const sH = fx.reduce((q, x) => q + Math.hypot(x.sE, x.sN), 0) / Math.max(fx.length, 1), sU = fx.reduce((q, x) => q + x.sU, 0) / Math.max(fx.length, 1);
    return `<tr><td><b>${st}</b></td><td class="num">${r ? `${r.h.toFixed(2)} ± ${r.sh.toFixed(2)} mm/j` : "–"}</td><td class="num">${t ? t.rateH.toFixed(2) + " mm/j" : "–"}</td>
      <td class="num">${r && t ? (r.h - t.rateH >= 0 ? "+" : "") + (r.h - t.rateH).toFixed(2) : "–"}</td>
      <td class="num">${a ? a.rmsH.toFixed(1) + " mm" : "–"}</td><td class="num">${a ? a.rmsU.toFixed(1) + " mm" : "–"}</td>
      <td class="num">${f(sH)} / ${f(sU)} mm</td><td class="num">${s.counts.fixed} / ${s.counts.total}</td></tr>`;
  }).join("");
  const st0 = Object.keys(R.stations);
  const labels = R.stations[st0[0]].sessions.map((x) => fr(x.date));
  const ds = [];
  st0.forEach((st) => {
    ds.push({ label: `${st} horizontal`, data: R.stations[st].sessions.map((x) => (x.status === "fixée" && x.errE !== undefined ? Math.hypot(x.errE, x.errN) : null)), backgroundColor: STC[st] });
  });
  chart("chartErr", { type: "bar", data: { labels, datasets: ds }, options: baseOpts("mm") });
}

function scenarioOutcome(R, sc) {
  const s = R.stations[sc.station];
  if (!s) return "–";
  const d = s.sessions.find((x) => x.date === datesFromDay(sc.day));
  if (!d) return "–";
  if (d.status === "échec") return `${statusPill(d.status)} ${d.reason}`;
  const extra = d.slips ? `, ${d.slips} saut(s) détecté(s)` : "";
  const err = d.errE !== undefined ? `, erreur ${Math.hypot(d.errE, d.errN).toFixed(1)} mm (H) / ${Math.abs(d.errU).toFixed(1)} mm (V)` : "";
  return `${statusPill(d.status)} ratio ${f(d.ratio, 1)}, ${d.nEpochs} époques, ${f(d.nSatMean)} sat.${extra}${err}`;
}
function datesFromDay(day) { const d = new Date(Date.UTC(2026, 10, 25 + day)); return d.toISOString().slice(0, 10); }

function renderScenarios(R) {
  $("#scenarioTable tbody").innerHTML = (R.scenarios || []).map((sc) => `<tr><td>${datesFromDay(sc.day)}</td><td>${sc.station}</td><td>${sc.desc}</td><td>${scenarioOutcome(R, sc)}</td></tr>`).join("");
}

function renderProblems(R) {
  const fl = Object.entries(R.stations).flatMap(([st, s]) => s.sessions.filter((x) => x.status === "flottante").map((x) => `${st} le ${x.date} (ratio ${f(x.ratio, 1)})`));
  const items = [
    ["Vertical moins précis que l'horizontal", "Le résidu de troposphère humide (non modélisé) ne s'annule pas entre une base et des mobiles d'altitudes différentes (30 à 95 m ici). Il produit environ 2 cm d'erreur verticale par session. Remèdes : sessions plus longues, estimation d'un retard zénithal résiduel, base à une altitude proche des mobiles, lissage sur plusieurs jours."],
    ["Écarts-types formels trop optimistes", "Les σ issus des moindres carrés (≈ 0,5 mm) ignorent les erreurs corrélées dans le temps (troposphère, multitrajets). La précision réelle se lit sur la dispersion jour après jour. Les alertes doivent se baser sur une tendance, pas sur une session isolée."],
    ["Bruit élevé : fausses détections de sauts de cycle", `Avec un bruit multiplié par 4 (neige sur l'antenne), le test géométrie-libre à 5 cm se déclenche à tort, multiplie les ambiguïtés et empêche la fixation. Sessions concernées : ${fl.join(", ") || "aucune"}. La session est conservée mais exclue des vitesses. Remède : seuil adaptatif selon le C/N0, radôme, entretien.`],
    ["Fichier manquant", "Un transfert LoRa raté ne bloque rien : la session est marquée « échec » et la série continue. Le fichier reste sur la SD de la station et peut être renvoyé au cycle suivant."],
    ["Session écourtée et masque élevé", "Avec 25 minutes de données ou un masque à 35°, les ambiguïtés restent fixées sur cette courte ligne de base, mais les écarts-types augmentent nettement (jusqu'à ×5 en vertical)."],
    ["Saut de cycle réel", "La remise à zéro du compteur de verrouillage (locktime) du ZED-F9P et le saut de la combinaison géométrie-libre ouvrent un nouvel arc de phase : la session reste fixée sans biais."],
    ["Référence du mouvement", "Les déplacements sont relatifs à la moyenne des 3 premières sessions fixées. Une erreur sur ces premiers jours décale toute la série. Avec des données réelles, prévoir une période de référence plus longue (7 jours)."],
    ["Limites du banc d'essai", "Les fichiers sont simulés (GPS seul, pas de variation de centre de phase d'antenne, pas de masques réels du terrain, multitrajets simplifiés). Les vraies performances seront un peu moins bonnes : elles devront être confirmées par le test statique sur le terrain prévu au dossier."],
  ];
  $("#problemsGrid").innerHTML = items.map(([h, p]) => `<div class="card"><h4>${h}</h4><p>${p}</p></div>`).join("");
}

// ------------------------------------------------------------------ traitement en direct
function setupLive() {
  const run = $("#liveRun"), reset = $("#liveReset"), bar = $("#liveBar"), bar2 = $("#liveBar2"), status = $("#liveStatus"), logEl = $("#liveLog"), tbody = $("#liveTable tbody");
  const log = (t) => { logEl.textContent += t + "\n"; logEl.scrollTop = logEl.scrollHeight; };
  reset.onclick = () => { current = published; renderAll(); reset.disabled = true; status.textContent = "Résultats publiés réaffichés."; };
  run.onclick = () => {
    run.disabled = true; reset.disabled = true; tbody.innerHTML = ""; logEl.textContent = ""; bar.style.width = "0"; bar2.style.width = "0";
    const stations = $("#liveStations").value.split(",");
    const elMask = +$("#liveMask").value, ratioMin = +$("#liveRatio").value;
    log(`Démarrage : stations ${stations.join(", ")}, masque ${elMask}°, ratio ≥ ${ratioMin}`);
    const t0 = performance.now();
    const w = new Worker("js/worker.js", { type: "module" });
    w.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === "progress") {
        bar.style.width = `${(100 * m.done) / m.total}%`;
        bar2.style.width = `${100 * (m.done % 1 || (m.done >= m.total ? 1 : 0))}%`;
        status.textContent = `${Math.min(100, (100 * m.done) / m.total).toFixed(0)} % — ${m.msg}`;
      } else if (m.type === "log") log(m.text);
      else if (m.type === "session") {
        const r = m.rec;
        (r.log || []).forEach((l) => log("   " + l));
        const st = !r.ok ? "échec" : r.fixed ? "fixée" : "flottante";
        tbody.insertAdjacentHTML("beforeend", `<tr><td>${r.date}</td><td>${r.station}</td><td>${statusPill(st)}</td><td class="num">${r.ok ? f(r.ratio, 1) : "–"}</td>
          <td class="num">${r.ok ? r.e.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.n.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.u.toFixed(4) : "–"}</td><td class="num">${r.ok ? r.nEpochs : r.reason}</td></tr>`);
      } else if (m.type === "done") {
        bar.style.width = "100%"; bar2.style.width = "100%";
        const dt = ((performance.now() - t0) / 1000).toFixed(1);
        status.textContent = `Terminé en ${dt} s. Graphiques et tableaux mis à jour avec ces résultats.`;
        log(`Terminé en ${dt} s.`);
        current = m.results; renderAll(); run.disabled = false; reset.disabled = false; w.terminate();
      } else if (m.type === "error") { status.textContent = "Erreur : " + m.text; log("ERREUR " + m.text); run.disabled = false; w.terminate(); }
    };
    w.postMessage({ stations, elMask, ratioMin });
  };
}

init().catch((e) => { document.querySelector("#resultsMeta").textContent = "Impossible de charger les résultats : " + e.message; });
