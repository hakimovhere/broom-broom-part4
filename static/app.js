// BROOM BROOM customer app (prototype). Talks to server.py; all trip data is simulated.
import { createMap } from "/map.js";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, reduceMotion ? 0 : ms));
const eur = (v) => "€" + Number(v).toFixed(2);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const api = {
  get: async (p) => (await fetch(p, { cache: "no-store" })).json(),
  post: async (p, b = {}) => (await fetch(p, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) })).json(),
};

// ----------------------------------------------------------------- tyre ---
const spokes = [0, 72, 144, 216, 288].map((a) => {
  const r = (a * Math.PI) / 180, s = Math.sin(r), c = -Math.cos(r);
  return `<path d="M${(s * 9).toFixed(2)} ${(c * 9).toFixed(2)}L${(s * 27).toFixed(2)} ${(c * 27).toFixed(2)}"/>`;
}).join("");
const TYRE = `<svg viewBox="-50 -50 100 100" aria-hidden="true"><g class="rot"><circle r="36" fill="none" stroke="#fff" stroke-width="13"/><circle r="42.6" fill="none" stroke="#000" stroke-width="3.4" stroke-dasharray="5.6 6.4"/><circle r="9.5" fill="#fff"/><g stroke="#fff" stroke-width="5.5" stroke-linecap="round">${spokes}</g></g></svg>`;
$$(".tyre").forEach((t) => (t.innerHTML = TYRE));

// --------------------------------------------------------------- splash ---
async function splash() {
  const sp = $("#splash"), logo = $("#logo"), smoke = $("#smoke"), app = $("#app");
  const words = $$(".word", logo);
  try { await Promise.race([document.fonts.ready, sleep(1200)]); } catch {}
  let skipped = false;
  sp.addEventListener("click", () => (skipped = true), { once: true });

  if (reduceMotion) {
    logo.classList.add("lines");
    $(".tagline").classList.add("on");
    await new Promise((r) => setTimeout(r, 1100));
  } else {
    const appRect = app.getBoundingClientRect();
    const cfg = words.map((w, i) => ({
      w, tyres: $$(".tyre", w), rot: $$(".tyre .rot", w),
      start: -(w.getBoundingClientRect().right - appRect.left + 40),
      delay: i * 230, dur: 1050, last: null,
    }));
    words.forEach((w, i) => (w.style.transform = `translateX(${cfg[i].start}px)`));
    const back = (u) => { const c1 = 1.25, c3 = c1 + 1; return 1 + c3 * Math.pow(u - 1, 3) + c1 * Math.pow(u - 1, 2); };
    const puff = (x, y, strong) => {
      const p = document.createElement("div");
      p.className = "puff";
      p.style.left = x + "px";
      p.style.top = y + "px";
      p.style.setProperty("--dx", `${-(25 + Math.random() * (strong ? 70 : 45))}px`);
      p.style.setProperty("--dy", `${-(8 + Math.random() * (strong ? 34 : 20))}px`);
      p.style.setProperty("--s", (strong ? 2.4 : 1.6) + Math.random() * 1.2);
      p.style.animationDuration = `${0.9 + Math.random() * 0.8}s`;
      smoke.appendChild(p);
      setTimeout(() => p.remove(), 1900);
    };
    const t0 = performance.now();
    await new Promise((done) => {
      const frame = (now) => {
        let moving = false;
        for (const c of cfg) {
          const u = Math.max(0, Math.min(1, (now - t0 - c.delay) / c.dur));
          const x = c.start * (1 - back(u));
          if (u < 1) moving = true;
          c.w.style.transform = `translateX(${x.toFixed(2)}px)`;
          const radius = c.tyres[0].getBoundingClientRect().width / 2 || 20;
          const deg = (x / radius) * (180 / Math.PI);
          c.rot.forEach((r) => r.setAttribute("transform", `rotate(${deg.toFixed(1)})`));
          const v = c.last === null ? 0 : Math.abs(x - c.last);
          c.last = x;
          // smoke from behind each tyre: steady while driving, a burst when braking
          const braking = u > 0.55 && u < 0.85;
          if (u > 0 && u < 0.92 && (v > 2 || braking) && Math.random() < (braking ? 0.9 : 0.55)) {
            for (const t of c.tyres) {
              const r = t.getBoundingClientRect();
              puff(r.left - appRect.left + r.width * 0.15, r.bottom - appRect.top - r.height * 0.12, braking);
            }
          }
        }
        if (moving && !skipped) requestAnimationFrame(frame);
        else {
          cfg.forEach((c) => (c.w.style.transform = ""));
          done();
        }
      };
      requestAnimationFrame(frame);
    });
    logo.classList.add("lines");
    await sleep(350);
    $(".tagline").classList.add("on");
    for (let i = 0; i < 16 && !skipped; i++) await sleep(70);
  }
  sp.classList.add("leaving");
  await sleep(450);
  sp.hidden = true;
}

// ----------------------------------------------------------------- state ---
let S = null;            // server state
let map = null;
const ui = { view: "home", plan: null, spot: null, signup: { step: 0 }, error: null, busy: false };

// walking minutes, same rule as the server: straight line × 1.25 at 80 m a minute
function walkMin(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return Math.max(1, Math.ceil((2 * R * Math.asin(Math.sqrt(h)) * 1.25) / 80));
}
const num = (v) => Number(v).toLocaleString("en-GB");
function parkingSource() {
  return S.parking_source === "live"
    ? `<span class="live-dot" aria-hidden="true"></span>Live from the City of Luxembourg, updated ${esc(S.live_time || "just now")}`
    : `Saved City data from 30 Nov, 12:02${S.settings.live_parking ? " (no live connection)" : ""}`;
}

let lastSig = null;
async function refresh() {
  S = await api.get("/api/state");
  // redraw the trip screens when the signal or the payment status changes
  const sig = `${S.settings.signal}|${S.settings.door_open}|${S.trip?.receipt?.status}`;
  if (lastSig !== null && sig !== lastSig && ["booked", "parked", "receipt"].includes(ui.view) && !ui.busy) { lastSig = sig; renderSheet(); }
  lastSig = sig;
  $("#clock").textContent = S.time;
  $("#signalBanner").hidden = S.settings.signal;
  if (!ui.busy) syncViewWithTrip();
  drawMap();
  if (!$("#demo").hidden) renderDemo();
}

function syncViewWithTrip() {
  const t = S.trip;
  const want = !t ? null : { booked: "booked", driving: "driving", parked: "parked", ended: "receipt" }[t.status];
  if (want && ui.view !== want) { ui.view = want; renderSheet(); }
  if (!t && ["booked", "driving", "parked", "receipt"].includes(ui.view)) { ui.view = "home"; renderSheet(); }
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.h);
  toast.h = setTimeout(() => (t.hidden = true), 3200);
}

// ------------------------------------------------------------------- map ---
let lastFitKey = "";
function drawMap() {
  if (!map || !S) return;
  const me = { type: "me", lon: S.me.lon, lat: S.me.lat };
  const t = S.trip;
  const items = [];
  let fitPts = null, shade = false;

  if (ui.view === "plan" && ui.plan && !ui.plan.error) {
    const p = ui.plan, sel = p.options.find((o) => o.id === ui.spot) || p.options[0];
    items.push({ type: "route", lon: p.car.lon, lat: p.car.lat, lon2: sel.lon, lat2: sel.lat });
    for (const o of p.options) items.push({ type: "spot", lon: o.lon, lat: o.lat, cls: o.id === sel.id ? "sel" : "", label: o.credit ? `+${eur(o.credit)}` : "", onClick: () => selectSpot(o.id) });
    items.push({ type: "dest", lon: p.dest.lon, lat: p.dest.lat, label: p.dest.name, lx: -0.2, ly: -0.12, anchor: "end" });
    items.push(me, { type: "car", lon: p.car.lon, lat: p.car.lat, cls: "sel", label: p.car.name });
    fitPts = [[S.me.lon, S.me.lat], [p.car.lon, p.car.lat], [p.dest.lon, p.dest.lat], ...p.options.map((o) => [o.lon, o.lat])];
    shade = true;
  } else if (t && t.status === "driving" && ui.view === "driving" && nav.route) {
    drawNav();
    return;
  } else if (t && t.status !== "ended") {
    const car = S.cars.find((c) => c.id === t.car);
    items.push({ type: "route", lon: car.lon, lat: car.lat, lon2: t.spot.lon, lat2: t.spot.lat });
    items.push({ type: "spot", lon: t.spot.lon, lat: t.spot.lat, cls: "sel", label: t.credit_promised ? `+${eur(t.credit_promised)}` : "" });
    if (t.status === "booked") items.push(me);
    items.push({ type: "car", lon: car.lon, lat: car.lat, cls: "sel", label: car.name });
    fitPts = [[car.lon, car.lat], [t.spot.lon, t.spot.lat], ...(t.status === "booked" ? [[S.me.lon, S.me.lat]] : [])];
    shade = true;
  } else {
    for (const c of S.cars) if (c.state === "available") items.push({ type: "car", lon: c.lon, lat: c.lat, label: ui.view === "home" && c.walk <= 20 ? `${c.walk} min` : "" });
    items.push(me);
  }
  map.pins(items);
  if (shade) map.shade(S.forecast); else map.clearShade();
  const key = ui.view + JSON.stringify(fitPts);
  if (key !== lastFitKey) {
    lastFitKey = key;
    if (fitPts) map.fit(fitPts, 0.3); else map.full();
  }
}

// ------------------------------------------------------------ navigation ---
// Directions come from the server (OpenStreetMap roads), saved at booking so they
// also work underground. "Start navigation" drives the route in about 25 seconds.
const nav = { route: null, running: false, done: false, d: 0, pos: null, idx: -1, voice: true, cum: null, stepAt: null, raf: 0, coordIdx: 0 };

function metres(a, b) {
  const R = 6371000, r = Math.PI / 180;
  const h = Math.sin(((b[1] - a[1]) * r) / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

async function loadRoute() {
  if (nav.route) return nav.route;
  const r = await api.get("/api/route");
  if (r.error) return null;
  nav.route = r;
  // distance along the line to each point, and to each turn
  nav.cum = [0];
  for (let i = 1; i < r.coords.length; i++) nav.cum.push(nav.cum[i - 1] + metres(r.coords[i - 1], r.coords[i]));
  nav.stepAt = r.steps.map((s) => {
    let best = 0, bd = Infinity;
    r.coords.forEach((c, i) => { const d = metres(c, s.location); if (d < bd) { bd = d; best = i; } });
    return nav.cum[best];
  });
  for (let i = 1; i < nav.stepAt.length; i++) nav.stepAt[i] = Math.max(nav.stepAt[i], nav.stepAt[i - 1]);
  nav.pos = r.coords[0];
  return r;
}

function resetNav() {
  cancelAnimationFrame(nav.raf);
  Object.assign(nav, { route: null, running: false, done: false, d: 0, pos: null, idx: -1, cum: null, stepAt: null, coordIdx: 0 });
  $("#navcard").hidden = true;
  if (map) map.path(null);
}

function arrowSVG(step) {
  if (!step) return "";
  if (step.type === "arrive") return `<svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4" fill="currentColor"/><path d="M10 17V8h3a2.5 2.5 0 010 5h-3" fill="none" stroke="#000" stroke-width="2.2" stroke-linejoin="round"/></svg>`;
  if (step.type === "roundabout" || step.type === "rotary") return `<svg viewBox="0 0 24 24"><circle cx="12" cy="10" r="4.5" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M12 22v-7.5M16 7l3-3m0 0h-4m4 0v4" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  if (step.modifier === "uturn") return `<svg viewBox="0 0 24 24"><path d="M16 21V9a5 5 0 00-10 0v4m0 0l-3-3m3 3l3-3" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const angle = { "sharp left": -135, left: -90, "slight left": -40, straight: 0, "": 0, "slight right": 40, right: 90, "sharp right": 135 }[step.modifier] ?? 0;
  return `<svg viewBox="0 0 24 24"><g transform="rotate(${angle} 12 13)"><path d="M12 21V5m0 0l-6 6m6-6l6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`;
}

const fmtDist = (m) => (m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.max(10, Math.round(m / 10) * 10)} m`);

function speak(text) {
  if (!nav.voice || !("speechSynthesis" in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-GB";
  u.rate = 1.05;
  speechSynthesis.speak(u);
}

function upcoming() {
  const r = nav.route;
  let i = 1;
  while (i < r.steps.length - 1 && nav.stepAt[i] <= nav.d + 1) i++;
  return nav.done ? r.steps.length - 1 : i;
}

function renderNavCard() {
  const r = nav.route, card = $("#navcard");
  if (!r || ui.view !== "driving") { card.hidden = true; return; }
  const i = upcoming(), step = r.steps[i];
  const toTurn = Math.max(0, nav.stepAt[i] - nav.d);
  const left = Math.max(0, r.distance - nav.d);
  card.hidden = false;
  card.innerHTML = `
    <span class="nav-ico" aria-hidden="true">${arrowSVG(step)}</span>
    <span class="nav-main"><b>${nav.done ? "You have arrived" : fmtDist(toTurn)}</b><span>${esc(step.text)}</span></span>`;
  const rest = $("#navRest");
  if (rest) {
    const mins = Math.max(1, Math.round(((left / Math.max(r.distance, 1)) * (S.trip.spot.minutes || 1))));
    rest.textContent = nav.done ? "Arrived. Park and end the trip." : `${fmtDist(left)} to go, about ${mins} min`;
  }
  if (i !== nav.idx) {
    nav.idx = i;
    const said = toTurn >= 1000 ? `${(toTurn / 1000).toFixed(1)} kilometres` : `${Math.max(10, Math.round(toTurn / 10) * 10)} metres`;
    if (nav.running) speak(nav.done ? `You have arrived at ${S.trip.spot.name}` : `In ${said}, ${step.text.charAt(0).toLowerCase()}${step.text.slice(1)}`);
    $$("#navList li").forEach((li, k) => li.classList.toggle("now", k === i));
  }
}

function drawNav() {
  if (!nav.route || !map) return;
  const t = S.trip;
  map.path(nav.route.coords, nav.coordIdx + 1);
  map.pins([
    { type: "spot", lon: t.spot.lon, lat: t.spot.lat, cls: "sel", label: t.credit_promised ? `+${eur(t.credit_promised)}` : "" },
    { type: "car", lon: nav.pos[0], lat: nav.pos[1], cls: "sel" },
  ]);
}

function startNav() {
  const r = nav.route;
  if (!r) return;
  nav.running = true;
  nav.done = false;
  const total = nav.cum[nav.cum.length - 1];
  const secs = Math.min(32, Math.max(18, total / 260));
  const t0 = performance.now() - (nav.d / total) * secs * 1000;
  let lastDraw = 0, lastFit = 0;
  nav.idx = -1; // announce the first turn on the first frame
  const frame = (now) => {
    if (!nav.running) return;
    const u = Math.min(1, (now - t0) / (secs * 1000));
    nav.d = u * total;
    let k = nav.coordIdx;
    while (k < nav.cum.length - 2 && nav.cum[k + 1] < nav.d) k++;
    nav.coordIdx = k;
    const a = r.coords[k], b = r.coords[k + 1] || a, seg = (nav.cum[k + 1] || nav.cum[k]) - nav.cum[k];
    const f = seg ? (nav.d - nav.cum[k]) / seg : 0;
    nav.pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    if (u >= 1) { nav.done = true; nav.running = false; }
    if (now - lastDraw > 90 || nav.done) { lastDraw = now; drawNav(); renderNavCard(); }
    if (S.settings.signal && (now - (nav.lastSent || 0) > 2000 || nav.done)) {
      nav.lastSent = now;
      api.post("/api/position", { lon: nav.pos[0], lat: nav.pos[1], progress: +u.toFixed(3) });
    }
    if (now - lastFit > 900 || nav.done) {
      lastFit = now;
      const next = r.steps[upcoming()].location;
      map.fit([nav.pos, next], 0.35);
    }
    if (nav.done) { drivingSheet(); return; }
    nav.raf = requestAnimationFrame(frame);
  };
  nav.raf = requestAnimationFrame(frame);
}

// ----------------------------------------------------------------- sheet ---
// the map fills the space above the sheet, so what it shows is never hidden
function sizeMap() {
  const sh = $("#sheet"), app = $("#app");
  const h = sh.hidden ? app.clientHeight : sh.offsetTop + 28;
  const svg = $("#map");
  if (Math.abs(svg.clientHeight - h) > 2) {
    svg.style.height = h + "px";
    lastFitKey = "";
    drawMap();
  }
}

function setSheet(html, animate = false) {
  const sh = $("#sheet");
  if (ui.view !== "driving" && map) { map.path(null); $("#navcard").hidden = true; }
  sh.hidden = false;
  sh.innerHTML = html;
  sh.scrollTop = 0;
  requestAnimationFrame(sizeMap);
  if (animate && !reduceMotion) {
    sh.classList.add("enter");
    requestAnimationFrame(() => requestAnimationFrame(() => sh.classList.remove("enter")));
  }
}

const carGlyph = `<span class="glyph" aria-hidden="true"></span>`;
const energyLine = (c) => `${esc(c.model)}, ${c.energy === "electric" ? "battery" : "fuel"} ${c.level}%`;
const errBox = () => (ui.error ? `<div class="err" role="alert">${esc(ui.error)}</div>` : "");

function renderSheet(animate = false) {
  if (!S) return;
  const v = ui.view;
  if (v === "home") return homeSheet(animate);
  if (v === "search") return searchSheet(animate);
  if (v === "plan") return planSheet(animate);
  if (v === "booked") return bookedSheet(animate);
  if (v === "driving") return drivingSheet(animate);
  if (v === "parked") return parkedSheet(animate);
  if (v === "receipt") return receiptSheet(animate);
}

function homeSheet(animate) {
  const cars = S.cars.filter((c) => c.state === "available").sort((a, b) => a.walk - b.walk).slice(0, 3);
  const bal = S.wallet.balance;
  const keep = $("#sheet").scrollTop;
  const list = (cars.length
    ? cars.map((c) => `<div class="carline">${carGlyph}<div class="meta"><b>${esc(c.name)}, ${esc(c.plate)}</b><span>${energyLine(c)}</span></div><span class="walk">${c.walk} min walk</span></div>`).join("")
    : `<p class="sub">No car is free right now. Your search is logged, so the next car is sent your way.</p>`);
  setSheet(`
    ${bal > 0 ? `<p class="sub" style="margin-bottom:8px"><span class="credit">${eur(bal)}</span>&nbsp; credit ready. It pays up to half of your next trip.</p>` : ""}
    <button class="search" id="whereTo"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>Where to?<span class="hint">One way, any district</span></button>
    <div class="gap"></div>
    ${list}
  `, animate);
  if (!animate) $("#sheet").scrollTop = keep;
  $("#whereTo").onclick = () => { ui.view = "search"; renderSheet(true); };
}


function placeButton(p) {
  return `<button class="choice${p.in_zone === false ? " out" : ""}" data-dest="${esc(p.id)}"${p.in_zone === false ? ' aria-disabled="true"' : ""}><b>${esc(p.name)}</b><span>${esc(p.sub)}</span></button>`;
}

function wireDest() {
  $$("[data-dest]").forEach((b) => (b.onclick = () => {
    if (b.classList.contains("out")) { toast("Outside our zone. Trips start and end in Luxembourg City."); return; }
    openPlan(b.dataset.dest);
  }));
}

function searchSheet(animate) {
  const popular = S.places.filter((p) => p.id !== "cloche-dor");
  setSheet(`
    <div class="row spread"><h2 class="sheet-title">Where to?</h2><button class="link" id="back">Close</button></div>
    <label class="searchbox"><svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      <input id="q" type="search" placeholder="Street, postcode or place" autocomplete="off" enterkeyhint="search" aria-label="Search any address in Luxembourg"></label>
    <div id="results"><p class="source">Popular places</p>${popular.map(placeButton).join("")}</div>
  `, animate);
  $("#back").onclick = () => { ui.view = "home"; renderSheet(true); };
  wireDest();
  const q = $("#q");
  let timer, seq = 0;
  q.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const text = q.value.trim(), my = ++seq;
      if (!text) { $("#results").innerHTML = `<p class="source">Popular places</p>${popular.map(placeButton).join("")}`; wireDest(); return; }
      const r = await api.get(`/api/search?q=${encodeURIComponent(text)}`);
      if (my !== seq) return;
      $("#results").innerHTML = r.results.length
        ? r.results.map(placeButton).join("") + `<p class="source">Addresses: Luxembourg land register (ACT)</p>`
        : `<p class="source">No address matches "${esc(text)}". Try a street name or a postcode like L-2449.</p>`;
      wireDest();
    }, 140);
  };
  if (!animate) q.focus();
}

async function openPlan(dest) {
  ui.plan = await api.get(`/api/plan/${encodeURIComponent(dest)}`);
  ui.spot = ui.plan.options ? ui.plan.options[0].id : null;
  ui.error = null;
  ui.view = "plan";
  renderSheet(true);
  drawMap();
}

function selectSpot(id) {
  ui.spot = id;
  $$(".opt").forEach((o) => o.setAttribute("aria-checked", String(o.dataset.spot === id)));
  updatePlanNumbers();
  drawMap();
}

function updatePlanNumbers() {
  const p = ui.plan, o = p.options.find((x) => x.id === ui.spot);
  const disc = Math.min(S.wallet.balance, o.price * S.rules.cap);
  $("#d2d").textContent = `${o.door_to_door} min`;
  $("#estPrice").textContent = eur(o.price - disc);
  $("#estDetail").textContent = disc > 0 ? `${eur(o.price)} minus ${eur(disc)} credit. ${p.estimate.pricing}.` : `${p.estimate.pricing}. Parking and fuel included.`;
  $("#bookBtn").textContent = o.credit ? `Book ${p.car.name} and earn ${eur(o.credit)}` : `Book ${p.car.name}`;
  $("#hold").textContent = `Free for 15 minutes. ${eur(o.price + 10)} is reserved on your card and released at the end.`;
}

function planSheet(animate) {
  const p = ui.plan;
  if (p.error) {
    setSheet(`<h2 class="sheet-title">${p.outside ? "Outside our zone" : "No car free"}</h2><p class="sub">${esc(p.error)}</p><button class="btn ghost" id="back">Back</button>`, animate);
    $("#back").onclick = () => { ui.view = "search"; renderSheet(true); };
    return;
  }
  const opts = p.options.map((o) => {
    const why = o.credit
      ? `<div class="why">${esc(o.district_name.split(" /")[0])} needs cars right now. <span>The next person here will find yours.</span></div>`
      : "";
    const detail = `${esc(o.district_name.split(" /")[0])}. ${esc(o.note)}`;
    return `<button class="opt" role="radio" aria-checked="${o.id === ui.spot}" data-spot="${o.id}">
      <span class="dot"></span>
      <span><span class="name">${esc(o.name)}</span><br>${o.credit ? `<span class="credit">+${eur(o.credit)} credit</span>` : ""}</span>
      <span class="walk">${o.walk} min walk</span>
      <span class="detail">${detail}</span>${why}
    </button>`;
  }).join("");
  setSheet(`
    <div class="row spread"><h2 class="sheet-title">${esc(p.dest.name)}</h2><button class="link" id="back">Change</button></div>
    <div class="carline">${carGlyph}<div class="meta"><b>${esc(p.car.name)}, ${esc(p.car.plate)}</b><span>${energyLine(p.car)}</span></div><span class="walk">${p.walk_to_car} min walk</span></div>
    <div class="compare">
      <div><b id="d2d">0 min</b><span>Door to door with us</span></div>
      <div><b>${p.transit.minutes} min</b><span>Bus or tram (estimate)</span></div>
    </div>
    <div class="price"><span id="estDetail"></span><b id="estPrice"></b></div>
    <button class="calc-link" id="howCalc">How is this calculated?</button>
    <h3 class="q">Where will you leave the car?</h3>
    <div role="radiogroup" aria-label="Where to leave the car">${opts}</div>
    ${errBox()}
    <button class="btn" id="bookBtn">Book</button>
    <p class="small" id="hold" style="margin:8px 2px 0"></p>
  `, animate);
  updatePlanNumbers();
  $$(".opt").forEach((o) => (o.onclick = () => selectSpot(o.dataset.spot)));
  $("#howCalc").onclick = () => openCalc({ plan: p, opt: p.options.find((x) => x.id === ui.spot) });
  $("#back").onclick = () => { ui.view = "search"; ui.error = null; renderSheet(true); drawMap(); };
  $("#bookBtn").onclick = async () => {
    ui.busy = true;
    const r = await api.post("/api/book", { dest: p.dest.id, car: p.car.id, spot: ui.spot });
    ui.busy = false;
    if (r.error) { ui.error = r.error; planSheet(); return; }
    ui.error = null;
    resetNav();
    ui.view = "booked";
    await refresh();
    renderSheet(true);
  };
}

function tripCar() { return S.cars.find((c) => c.id === S.trip.car); }

function bookedSheet(animate) {
  const t = S.trip, c = tripCar();
  setSheet(`
    <h2 class="sheet-title">${esc(c.name)} is yours for 15 minutes</h2>
    <p class="sub">Walk to ${esc(c.plate)}, ${energyLine(c)}. Stand next to the car and tap Unlock.</p>
    <div class="bt" id="bt"><div class="core"><svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10-5 5V2l5 5L7 17" fill="none" stroke="#000" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg></div></div>
    ${!S.settings.signal ? `<div class="notice">No signal here. Your phone already holds the one-trip key, so it opens the car over Bluetooth.</div>` : ""}
    ${errBox()}
    <button class="btn" id="unlock">Unlock</button>
    <button class="link" id="cancel">Cancel booking (free)</button>
  `, animate);
  $("#unlock").onclick = async () => {
    ui.busy = true;
    $("#bt").classList.add("go");
    $("#unlock").disabled = true;
    $("#unlock").textContent = "Unlocking over Bluetooth";
    await sleep(1300);
    const r = await api.post("/api/unlock");
    ui.busy = false;
    if (r.error) { ui.error = r.error; bookedSheet(); return; }
    ui.error = null;
    toast("Unlocked. The key is in your phone; the car checked it itself.");
    ui.view = "driving";
    await refresh();
    renderSheet(true);
  };
  $("#cancel").onclick = async () => { await api.post("/api/cancel"); ui.view = "home"; await refresh(); renderSheet(true); };
}

function drivingSheet(animate) {
  const t = S.trip, r = nav.route;
  const arrive = (() => { const [h, m] = S.time.split(":").map(Number), x = h * 60 + m + (t.spot.minutes || 0); return `${String(Math.floor(x / 60) % 24).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`; })();
  setSheet(`
    <p class="sub">Drive to</p>
    <h2 class="sheet-title">${esc(t.spot.name)}</h2>
    <p class="sub" id="navRest">${r ? `${fmtDist(r.distance)}, about ${t.spot.minutes} min. Arrive about ${arrive}.` : `About ${t.spot.minutes} min. Arrive about ${arrive}.`}</p>
    ${t.credit_promised ? `<p style="margin:12px 0 0"><span class="credit">+${eur(t.credit_promised)}</span>&nbsp; when you end the trip here</p>` : ""}
    ${nav.done
      ? `<button class="btn" id="arrive">I have parked</button>`
      : `<button class="btn" id="go">${nav.running ? "Navigating" : nav.d > 0 ? "Resume navigation" : "Start navigation"}</button>
         <button class="btn ghost compact" id="arrive">I have parked</button>`}
    <button class="switch" role="switch" aria-checked="${nav.voice}" id="voice" style="margin-top:12px"><span>Voice guidance</span><i></i></button>
    ${r ? `<details class="dirs"><summary>All directions (${r.steps.length})</summary><ol id="navList">${r.steps.map((s, k) => `<li class="${k === nav.idx ? "now" : ""}"><span class="dir-ico" aria-hidden="true">${arrowSVG(s)}</span><span>${esc(s.text)}</span><small>${s.distance ? fmtDist(s.distance) : ""}</small></li>`).join("")}</ol></details>
      <p class="source">${r.source === "osrm" ? "Route on OpenStreetMap roads (© OpenStreetMap contributors). Saved on your phone for car parks without signal." : "No route service right now: head for the car park on the map."}</p>` : `<p class="source">Loading directions…</p>`}
  `, animate);
  if ($("#go")) $("#go").onclick = () => { if (!nav.running) { startNav(); drivingSheet(); } };
  if ($("#go") && nav.running) $("#go").disabled = true;
  $("#voice").onclick = () => { nav.voice = !nav.voice; if (!nav.voice && "speechSynthesis" in window) speechSynthesis.cancel(); $("#voice").setAttribute("aria-checked", String(nav.voice)); };
  $("#arrive").onclick = async () => {
    ui.busy = true;
    $("#arrive").disabled = true;
    nav.running = false;
    cancelAnimationFrame(nav.raf);
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    const res = await api.post("/api/arrive");
    ui.busy = false;
    if (res.error) { ui.error = res.error; return drivingSheet(); }
    resetNav();
    ui.view = "parked";
    await refresh();
    renderSheet(true);
  };
  if (!r) loadRoute().then((x) => { if (x && ui.view === "driving") { drawNav(); map.fit(x.coords, 0.12); renderNavCard(); drivingSheet(); } });
  else renderNavCard();
}

const tick = `<span class="tick" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
const cross = `<span class="tick no" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></span>`;

function parkedSheet(animate) {
  const t = S.trip, door = S.settings.door_open;
  setSheet(`
    <h2 class="sheet-title">End your trip</h2>
    <p class="sub">The car checks itself before it locks.</p>
    <ul class="checks">
      <li>${tick}Engine off<small>${S.settings.signal ? "Reported by the car" : "Bluetooth, sent later"}</small></li>
      <li>${door ? cross : tick}${door ? "Rear left door is open" : "Doors closed"}</li>
      <li>${tick}Inside Luxembourg City<small>${S.settings.signal ? "GPS" : "Last GPS fix at the entrance"}</small></li>
      <li>${tick}At ${esc(t.spot.name)}${t.credit_promised ? `<small><span class="credit">+${eur(t.credit_promised)}</span></small>` : ""}</li>
    </ul>
    ${errBox()}
    <button class="btn" id="end">End trip</button>
  `, animate);
  $("#end").onclick = async () => {
    ui.busy = true;
    const r = await api.post("/api/end");
    ui.busy = false;
    if (r.error) { ui.error = r.error; await refresh(); return parkedSheet(); }
    ui.error = null;
    ui.view = "receipt";
    await refresh();
    renderSheet(true);
  };
}

function receiptSheet(animate) {
  const r = S.trip.receipt;
  const flat = S.settings.pricing === "flat" || r.pricing.startsWith("€9");
  const rows = flat
    ? `<div><span>Flat fare</span><span>${eur(r.price)}</span></div>`
    : `<div><span>${r.minutes} min × €0.20</span><span>${eur(r.minutes * 0.2)}</span></div><div><span>${r.km} km × €0.35</span><span>${eur(r.price - r.minutes * 0.2)}</span></div>`;
  setSheet(`
    <p class="sub">Trip ended, car locked</p>
    <div class="big">${eur(r.paid)}</div>
    <div class="receipt">
      ${rows}
      ${r.discount ? `<div><span>Credit used</span><span>−${eur(r.discount)}</span></div>` : ""}
      <div class="total"><span>${r.status === "charged" ? "Paid, Visa ending 4242" : "To pay"}</span><span>${eur(r.paid)}</span></div>
    </div>
    ${r.note ? `<div class="notice">${esc(r.note)}</div>` : ""}
    ${r.credit ? `<div class="result" style="margin-top:14px"><span class="credit">+${eur(r.credit)}</span><span>You left the car where the next person needs it. The credit pays up to half of your next trip.</span></div>` : ""}
    <button class="calc-link" id="howCalc">See the calculation</button>
    <button class="btn" id="done">Done</button>
  `, animate);
  $("#howCalc").onclick = () => openCalc({ receipt: r, trip: S.trip });
  $("#done").onclick = async () => { await api.post("/api/cancel"); ui.view = "home"; ui.plan = null; await refresh(); renderSheet(true); };
}

// --------------------------------------------------------- full screens ---
function showScreen(html) {
  const s = $("#screen");
  s.hidden = false;
  s.innerHTML = html;
  s.scrollTop = 0;
  s.style.animation = "none";
  void s.offsetWidth;
  s.style.animation = "";
}
function closeScreen() { $("#screen").hidden = true; requestAnimationFrame(sizeMap); }
const backBtn = `<button class="iconbtn" data-close aria-label="Back"><svg width="20" height="20" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
function wireClose(fn = closeScreen) { $$("[data-close]").forEach((b) => (b.onclick = fn)); }

function menu() {
  showScreen(`
    <div class="screen-top">${backBtn}</div>
    <h1 class="h1">${esc(S.user?.name || "Menu")}</h1>
    <div class="menu">
      <button class="item" id="mWallet">Credits and trips <span>${eur(S.wallet.balance)}</span></button>
      <button class="item" id="mData">Your data <span>What we keep</span></button>
      <button class="item" id="mDemo">Demo controls <span>For the presentation</span></button>
      <a class="item" href="/ops" target="_blank" rel="noopener">Ops and City view <span>Opens a new tab</span></a>
    </div>
  `);
  wireClose();
  $("#mWallet").onclick = wallet;
  $("#mData").onclick = yourData;
  $("#mDemo").onclick = () => { closeScreen(); openDemo(); };
}

function wallet() {
  const w = S.wallet;
  showScreen(`
    <div class="screen-top">${backBtn}</div>
    <p class="sub">Your credit</p>
    <div class="wallet-big">${eur(w.balance)}</div>
    <p class="lead">You earn credit when you leave the car in a district that needs cars. It pays up to half of a trip, expires after 30 days and cannot be cashed out.</p>
    <ul class="list">
      ${w.credits.length ? w.credits.map((c) => `<li><b>+${eur(c.amount)}, ${esc(c.where)}</b><span>Earned at ${esc(c.time)}, expires ${esc(c.expires)}</span></li>`).join("") : `<li><span>No credit yet. Pick a drop-off with a credit next time.</span></li>`}
    </ul>
    <h2 class="q">Trips</h2>
    <ul class="list">
      ${S.receipts.length ? S.receipts.slice().reverse().map((r) => `<li><b>${eur(r.paid)}, ${esc(r.car)} to ${esc(r.to)}</b><span>${r.minutes} min, ${r.km} km, ${r.status === "charged" ? "paid" : "payment pending"}</span></li>`).join("") : `<li><span>No trips yet.</span></li>`}
    </ul>
  `);
  wireClose(menu);
}

function yourData() {
  showScreen(`
    <div class="screen-top">${backBtn}</div>
    <h1 class="h1">Your data</h1>
    <p class="lead">What we collect, why, and when we delete it.</p>
    <ul class="list">
      <li><b>Licence photo and selfie</b><span>Used once to check you may drive, then deleted. We keep the result and your licence expiry date.</span></li>
      <li><b>Where the car is</b><span>Only during your trips, from the car's box. Never your phone's location in the background. The route is deleted after 2 months; start and end points stay with the receipt.</span></li>
      <li><b>Your card</b><span>Held by the payment provider. We keep a token and the last four digits.</span></li>
      <li><b>Driving</b><span>Speed is compared with the limit after each trip. Only breaches are kept, so fines reach the right driver.</span></li>
      <li><b>What the City sees</b><span>The plate and parking zone of a parked car, for parking checks only, kept 24 hours. For planning, counts per district with no personal data.</span></li>
      <li><b>Credits</b><span>Where you ended a trip, to pay the credit. Never sold, never used for advertising.</span></li>
    </ul>
    <button class="btn ghost compact" id="dl">Download my data</button>
    <button class="btn ghost compact" id="del">Delete my account</button>
  `);
  wireClose(menu);
  $("#dl").onclick = () => toast("Your data file is on its way to your email.");
  $("#del").onclick = () => toast("Account deleted. Receipts are kept 10 years, as accounting law requires.");
}

// --------------------------------------------------------------- sign-up ---
const su = ui.signup;
function steps(n) { return `<div class="steps" aria-label="Step ${n} of 4">${[1, 2, 3, 4].map((i) => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</div>`; }

function signup() {
  $("#topbar").hidden = true;
  $("#sheet").hidden = true;
  const st = su.step;
  const back = (to) => wireClose(() => { su.step = to; signup(); });
  if (st === 0) {
    const cars = S.cars.filter((c) => c.state === "available");
    const spaces = S.carparks.filter((p) => p.open && !p.sensor_fault).reduce((n, p) => n + p.free, 0);
    showScreen(`
      <div class="welcome">
        <div class="logo lines w-logo">${$("#logo").innerHTML}</div>
        <div class="w-map">
          <svg id="wmap" aria-label="Cars ready in Luxembourg City"></svg>
          <p class="w-live"><span class="live-dot" aria-hidden="true"></span><b class="num">${cars.length}</b> cars ready&ensp;<b class="num">${num(spaces)}</b> free parking spaces</p>
        </div>
        <h1 class="w-title">Drive one way.<br>Leave it there.</h1>
        <ol class="w-steps" aria-label="Every trip in three taps">
          <li><span class="w-ico"><svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="10" rx="4" fill="currentColor"/><rect x="10" y="9" width="4" height="6" rx="1" fill="#000"/></svg></span>Get a car</li>
          <li><span class="w-ico"><svg viewBox="0 0 24 24"><path d="M7 7l10 10-5 5V2l5 5L7 17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg></span>Unlock</li>
          <li><span class="w-ico"><svg viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="4" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M10 17V8h3a2.5 2.5 0 010 5h-3" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg></span>End trip</li>
        </ol>
        <div class="actions">
          <button class="btn" id="go">Create account</button>
          <button class="link center" id="skip">I already have an account</button>
        </div>
      </div>
    `);
    $$("#screen .tyre .rot").forEach((r) => r.removeAttribute("transform"));
    $("#go").onclick = () => { su.step = 1; signup(); };
    $("#skip").onclick = async () => { await api.post("/api/signup", { licence: "eu", name: "Lina" }); finishSignup(); };
    createMap($("#wmap"), { labels: false, baseWidth: 11 }).then((m) => {
      m.pins([...cars.map((c) => ({ type: "car", lon: c.lon, lat: c.lat })), { type: "me", lon: S.me.lon, lat: S.me.lat }]);
    });
  } else if (st === 1) {
    showScreen(`
      <div class="screen-top">${backBtn}${steps(1)}</div>
      <h1 class="h1">Your phone number</h1>
      <label class="field"><span>Mobile number</span><input id="phone" inputmode="tel" value="+352 691 234 567"></label>
      <label class="field" id="codeF" hidden><span>Code from the text message</span><input id="code" inputmode="numeric" value="482 913"></label>
      <div class="actions"><button class="btn" id="send">Send code</button></div>
    `);
    back(0);
    $("#send").onclick = () => {
      if ($("#codeF").hidden) { $("#codeF").hidden = false; $("#send").textContent = "Continue"; toast("Code filled in from your text message."); }
      else { su.step = 2; signup(); }
    };
  } else if (st === 2) {
    const L = su.licence || "eu", Y = su.years || "under";
    showScreen(`
      <div class="screen-top">${backBtn}${steps(2)}</div>
      <h1 class="h1">Your driving licence</h1>
      <div role="radiogroup" aria-label="Your licence">
        ${[["eu", "EU or EEA", "Valid as it is"], ["non-eu-converted", "Non-EU, converted", "Now a Luxembourg licence"], ["non-eu", "Non-EU, not converted", "Moved here recently"], ["expired", "Expired", "Past its expiry date"]]
          .map(([v, b, t]) => `<button class="choice" role="radio" aria-checked="${L === v}" data-lic="${v}"><b>${b}</b><span>${t}</span></button>`).join("")}
      </div>
      <div id="moved" ${L === "non-eu" ? "" : "hidden"}>
        <p class="q">Moved to Luxembourg</p>
        <div class="seg">
          <button aria-pressed="${Y === "under"}" data-y="under">Under a year ago</button>
          <button aria-pressed="${Y === "over"}" data-y="over">Over a year ago</button>
        </div>
        <p class="small">Non-EU licences must be converted within a year of moving here.</p>
      </div>
      <div class="actions"><button class="btn" id="scan">Scan licence</button></div>
    `);
    back(1);
    $$("[data-lic]").forEach((x) => (x.onclick = () => { su.licence = x.dataset.lic; signup(); }));
    $$("[data-y]").forEach((x) => (x.onclick = () => { su.years = x.dataset.y; signup(); }));
    $("#scan").onclick = () => { su.licence = L; su.years = Y; su.step = 3; signup(); };
  } else if (st === 3) {
    showScreen(`
      <div class="screen-top">${backBtn}${steps(2)}</div>
      <h1 class="h1">Scan your licence</h1>
      <div class="scan big"><div class="card"></div><i class="corner c1"></i><i class="corner c2"></i><i class="corner c3"></i><i class="corner c4"></i><div class="beam"></div></div>
      <p class="status" id="scanMsg">Hold the front side in the frame</p>
    `);
    back(2);
    setTimeout(() => {
      if (su.step !== 3) return;
      $("#scanMsg").textContent = su.licence === "expired" ? "Category B, expired 06/2025" : "Category B, valid until 03/2034";
      setTimeout(() => { if (su.step === 3) { su.step = 4; signup(); } }, 900);
    }, reduceMotion ? 200 : 1700);
  } else if (st === 4) {
    showScreen(`
      <div class="screen-top">${backBtn}${steps(3)}</div>
      <h1 class="h1">Take a selfie</h1>
      <p class="small">Matched with your licence photo, then deleted.</p>
      <div class="selfie big" id="selfie"></div>
      <div class="actions"><button class="btn" id="snap">Take selfie</button></div>
    `);
    back(2);
    $("#snap").onclick = async () => {
      $("#selfie").classList.add("go");
      $("#snap").disabled = true;
      $("#snap").textContent = "Checking";
      await sleep(1400);
      const years = su.licence === "non-eu" ? (su.years === "over" ? 1.5 : 0.4) : 0;
      const r = await api.post("/api/signup", { licence: su.licence, years_in_lux: years, name: "Lina" });
      su.result = r.user;
      su.step = 5;
      signup();
    };
  } else if (st === 5) {
    const ok = su.result.result === "approved";
    showScreen(`
      <div class="screen-top">${steps(3)}</div>
      <div class="verdict ${ok ? "" : "bad"}">
        <span class="v-ico" aria-hidden="true">${ok
          ? `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
          : `<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`}</span>
        <h1 class="h1">${ok ? "Licence accepted" : "Licence not accepted"}</h1>
        <p class="lead">${esc(su.result.message)}</p>
      </div>
      <div class="actions">${ok ? `<button class="btn" id="next">Continue</button>` : `<button class="btn" id="again">Use another licence</button>`}</div>
    `);
    if (ok) $("#next").onclick = () => { su.step = 6; signup(); };
    else $("#again").onclick = () => { su.step = 2; signup(); };
  } else if (st === 6) {
    const pay = su.pay || "card";
    showScreen(`
      <div class="screen-top">${steps(4)}</div>
      <h1 class="h1">How you pay</h1>
      ${[["card", "Visa ending 4242", "Debit or credit card"], ["wero", "Wero", "From your bank app"], ["wallet", "Apple Pay or Google Pay", "From your phone's wallet"]]
        .map(([v, b, t]) => `<button class="choice" role="radio" aria-checked="${pay === v}" data-pay="${v}"><b>${b}</b><span>${t}</span></button>`).join("")}
      <p class="small">Charged when you end a trip. We never see your card number.</p>
      <div class="actions"><button class="btn" id="fin">Finish</button></div>
    `);
    $$("[data-pay]").forEach((x) => (x.onclick = () => { su.pay = x.dataset.pay; signup(); }));
    $("#fin").onclick = finishSignup;
  }
}

async function finishSignup() {
  su.step = 0;
  closeScreen();
  $("#topbar").hidden = false;
  ui.view = "home";
  await refresh();
  renderSheet(true);
  toast("You are ready to drive.");
}

// ----------------------------------------------------------- calculation ---
function openCalc(ctx) {
  const box = $("#calc");
  const cfg = S.pricing.per_minute_km;
  let minutes, km, price, discount, spot, walkCar, walkEnd, transit, fee = null, credit;
  if (ctx.plan) {
    const o = ctx.opt;
    ({ minutes, km, price } = o);
    discount = Math.min(S.wallet.balance, price * S.rules.cap);
    spot = o; walkCar = ctx.plan.walk_to_car; walkEnd = o.walk; transit = ctx.plan.transit; credit = o.credit;
  } else {
    const r = ctx.receipt, t = ctx.trip;
    ({ minutes, km, price, discount, fee, credit } = r);
    spot = t.spot; walkEnd = t.spot.walk; walkCar = null; transit = null;
  }
  const flat = S.settings.pricing === "flat" || (ctx.receipt && ctx.receipt.pricing.startsWith("€9"));
  const minCost = minutes * cfg.per_min, kmCost = price - minCost;
  const f = spot.fc || S.forecast[spot.district];
  const R = f.r, bands = [[0, 1.2, 0], [1.2, 1.5, 1.5], [1.5, 2.0, 3], [2.0, Infinity, 5]];
  const row = (l, v, cls = "") => `<div class="eq ${cls}"><span>${l}</span><b class="num">${v}</b></div>`;
  const live = S.parking_source === "live";

  box.innerHTML = `
    <div class="row spread"><h2>How we calculated this</h2><button class="link" id="cClose">Close</button></div>
    <p class="sub">${esc(spot.name)}, ${esc(spot.district_name || "")}</p>

    <section class="calc-block">
      <h3>Price</h3>
      ${flat ? row("Flat fare", eur(price)) : row(`${minutes} min × ${eur(cfg.per_min)}`, eur(minCost)) + row(`${km} km × ${eur(cfg.per_km)}`, eur(kmCost))}
      ${row("Trip price", eur(price), "total")}
      ${discount ? row("Credit used (at most half the trip)", "−" + eur(discount)) + row("You pay", eur(price - discount), "total") : ""}
      <p class="note">Parking and fuel are included. Distance is the straight line × 1.35 for roads; time is that distance at 24 km/h plus 2 minutes to park.${ctx.plan ? ` At booking we reserve ${eur(price)} + €10 = ${eur(price + 10)} on your card and release what is not used.` : ""}</p>
      ${fee !== null ? `<p class="note">Our card fee on this payment: 1.5% × ${eur(ctx.receipt.paid)} + €0.25 = ${eur(fee)}. We pay it, not you.</p>` : ""}
    </section>

    ${walkCar !== null ? `<section class="calc-block">
      <h3>Time, door to door</h3>
      ${row("Walk to the car", walkCar + " min")}${row("Drive", minutes + " min")}${row("Walk from where you park", walkEnd + " min")}
      ${row("With BROOM BROOM", walkCar + minutes + walkEnd + " min", "total")}
      ${row("Bus or tram, door to door", transit.minutes + " min", "total")}
      ${transit.parts.map(([l, m]) => row(l, m + " min")).join("")}
      <p class="note">Both sides count the walking. The bus or tram side adds the wait, a change on longer trips across the city, and longer waits after 20:00.</p>
    </section>` : ""}

    <section class="calc-block">
      <h3>Credit for ${esc(f.name.split(" /")[0])}</h3>
      <p class="formula">R = demand ÷ cars</p>
      ${f.hours.map((h, i) => row(`Expected trips, ${h} slot`, f.slots[i])).join("")}
      ${row("Missed searches in the last hour", f.missed)}
      ${row("Demand", `${f.slots.join(" + ")}${f.missed ? " + " + f.missed : ""} = ${f.demand}`, "total")}
      ${row("Cars there now or on their way", f.supply === 0 ? "0, counted as 1" : f.supply)}
      ${row("R", `${f.demand} ÷ ${Math.max(f.supply, 1)} = ${R}`, "total")}
      <div class="bands" role="table" aria-label="Credit levels">
        ${bands.map(([lo, hi, c]) => {
          const on = R >= lo && R < hi;
          const label = hi === Infinity ? `R 2.0 or more` : lo === 0 ? "R below 1.2" : `R ${lo.toFixed(1)} to ${hi.toFixed(1)}`;
          return `<div class="band${on ? " on" : ""}" role="row"><span role="cell">${label}</span><b role="cell">${c ? eur(c) : "No credit"}</b></div>`;
        }).join("")}
      </div>
      <p class="note">A missed search is someone who opened the app and found no car within 500 m. Expected trips come from our trip history.</p>
      <ul class="rules">
        <li>Paid only if the car ends within 150 m of this spot.</li>
        <li>Never more than the price of the trip that earns it${credit ? `: ${eur(Math.min(credit, price))}` : ""}.</li>
        <li>Pays up to half of a later trip, expires after 30 days, cannot be cashed out.</li>
      </ul>
    </section>

    <section class="calc-block">
      <h3>Free spaces</h3>
      ${spot.kind === "carpark"
        ? `<p class="note" style="margin-top:0">${esc(spot.note)}.</p><p class="source">${parkingSource()}</p><p class="note">Car parks with fewer than 5 free spaces or a broken sensor are never offered.</p>`
        : `<p class="note" style="margin-top:0">${esc(spot.name.replace(" (open-air)", ""))} is one of the City's open-air public parking sites. It has no live count, so if it is full, the app shows the next spot when you arrive.</p>`}
    </section>`;
  box.hidden = false;
  box.scrollTop = 0;
  $("#cClose").onclick = () => (box.hidden = true);
}

// ------------------------------------------------------------------ demo ---
function openDemo() { $("#demo").hidden = false; renderDemo(); }
function renderDemo() {
  const st = S.settings, times = [["Now", "real"], ["08:10", 490], ["12:30", 750], ["17:40", 1060], ["22:15", 1335]];
  const d = $("#demo");
  const keepScroll = d.scrollTop;
  d.innerHTML = `
    <div class="row spread"><h2>Demo controls</h2><button class="link" id="dClose">Close</button></div>
    <p class="sub">Controls for presenting the app.</p>
    <div class="grp"><span>Clock</span><div class="seg">${times.map(([l, m]) => `<button aria-pressed="${m === "real" ? S.clock === "real" : S.clock === "fixed" && S.time === l}" data-time="${m}">${l}</button>`).join("")}</div></div>
    <div class="grp">
      <button class="switch" role="switch" aria-checked="${!st.signal}" id="dSig"><span>No mobile signal (underground car park)</span><i></i></button>
      <button class="switch" role="switch" aria-checked="${st.door_open}" id="dDoor"><span>Rear door left open</span><i></i></button>
    </div>
    <div class="grp"><span>Car-park free spaces</span><div class="seg">
      <button aria-pressed="${st.live_parking}" data-live="1">Live from the City${S.live_fetched ? "" : " (offline)"}</button>
      <button aria-pressed="${!st.live_parking}" data-live="0">Saved 30 Nov 12:02 (as in the report)</button></div></div>
    <div class="grp"><span>Pricing (Part 3 decides)</span><div class="seg">
      <button aria-pressed="${st.pricing === "per_minute_km"}" data-price="per_minute_km">€0.20/min + €0.35/km</button>
      <button aria-pressed="${st.pricing === "flat"}" data-price="flat">€9 flat</button></div></div>
    <div class="grp"><span>Someone opens the app and finds no car within 500 m in</span>
      <div class="row"><select id="dMiss">${Object.values(S.forecast).map((f) => `<option value="${f.district}" ${f.district === "limpertsberg" ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select>
      <button class="btn compact" style="width:auto;margin:0" id="dMissBtn">Add</button></div></div>
    <div class="grp">
      <button class="btn compact" id="dReset">Reset to the worked example (17:40)</button>
      <button class="btn ghost compact" id="dSignup">Restart from sign-up</button>
      <a class="btn ghost compact" href="/ops" target="_blank" rel="noopener">Open the ops and City view</a>
    </div>`;
  d.scrollTop = keepScroll;
  const post = async (b, msg) => { await api.post("/api/demo", b); await refresh(); if (["home", "plan"].includes(ui.view) && ui.plan && ui.view === "plan") { ui.plan = await api.get(`/api/plan/${ui.plan.dest.id}`); if (!ui.plan.options.find((o) => o.id === ui.spot)) ui.spot = ui.plan.options[0].id; } renderSheet(); drawMap(); if (msg) toast(msg); };
  $("#dClose").onclick = () => (d.hidden = true);
  $$("[data-time]", d).forEach((b) => (b.onclick = () => post({ time: b.dataset.time === "real" ? "real" : +b.dataset.time })));
  $("#dSig").onclick = () => post({ signal: !st.signal }, st.signal ? "Signal off: Bluetooth still works." : "Back online: queued data sent.");
  $("#dDoor").onclick = () => post({ door_open: !st.door_open });
  $$("[data-live]", d).forEach((b) => (b.onclick = () => post({ live_parking: b.dataset.live === "1" })));
  $$("[data-price]", d).forEach((b) => (b.onclick = () => post({ pricing: b.dataset.price })));
  $("#dMissBtn").onclick = () => post({ missed: $("#dMiss").value }, "Missed search logged. Demand there goes up by 1.");
  $("#dReset").onclick = async () => { ui.view = "home"; ui.plan = null; ui.error = null; await post({ reset: true, keep_user: true, worked_example: true }, "Worked example: Monday 17:40."); };
  $("#dSignup").onclick = async () => { d.hidden = true; ui.view = "home"; ui.plan = null; await api.post("/api/demo", { reset: true }); await refresh(); su.step = 0; signup(); };
}

// ------------------------------------------------------------------ boot ---
// URL shortcuts for presenting and screenshots: #nosplash, #plan=glacis&spot=carpark-7, #screen=data|wallet|menu|demo
const hash = new URLSearchParams(location.hash.slice(1));

async function boot() {
  if (hash.has("nosplash")) $("#splash").hidden = true;
  const [, m] = await Promise.all([hash.has("nosplash") ? null : splash(), createMap($("#map"), { labels: false }), refresh().catch(() => null)]);
  map = m;
  addEventListener("resize", () => requestAnimationFrame(sizeMap));
  if (!S) { await refresh(); }
  $("#menuBtn").onclick = menu;
  $("#brandBtn").onclick = () => { lastFitKey = ""; map.full(); };
  if (!S.user || S.user.result !== "approved") { signup(); }
  else { $("#topbar").hidden = false; renderSheet(true); }
  drawMap();
  if (hash.get("plan") && S.user) {
    await openPlan(hash.get("plan"));
    if (hash.get("spot")) selectSpot(hash.get("spot"));
  }
  const scr = hash.get("screen");
  if (scr === "data") yourData(); else if (scr === "wallet") wallet(); else if (scr === "menu") menu(); else if (scr === "demo") openDemo();
  setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 2000);
}
boot();
