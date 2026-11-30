import { createMap } from "/map.js";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const eur = (v) => "€" + Number(v).toFixed(2);

const spokes = [0, 72, 144, 216, 288].map((a) => { const r = (a * Math.PI) / 180, s = Math.sin(r), c = -Math.cos(r); return `<path d="M${(s * 9).toFixed(2)} ${(c * 9).toFixed(2)}L${(s * 27).toFixed(2)} ${(c * 27).toFixed(2)}"/>`; }).join("");
document.querySelectorAll(".tyre").forEach((t) => (t.innerHTML = `<svg viewBox="-50 -50 100 100"><circle r="36" fill="none" stroke="#fff" stroke-width="13"/><circle r="42.6" fill="none" stroke="#000" stroke-width="3.4" stroke-dasharray="5.6 6.4"/><circle r="9.5" fill="#fff"/><g stroke="#fff" stroke-width="5.5" stroke-linecap="round">${spokes}</g></svg>`));

const map = await createMap($("#map"), { labels: true, baseWidth: 13 });
const openAir = (await (await fetch("/data/surface_parking.json")).json()).spots;
let rLabels = null;

async function tick() {
  const S = await (await fetch("/api/state", { cache: "no-store" })).json();
  $("#clock").textContent = `${S.day} ${S.time}`;

  // map: shading by credit, cars, car parks, R per district
  map.shade(S.forecast);
  const items = [];
  for (const p of openAir) items.push({ type: "dot", lon: p.lon, lat: p.lat });
  for (const p of S.carparks) if (p.open && !p.sensor_fault) items.push({ type: "park", lon: p.lon, lat: p.lat });
  const t = S.trip && ["booked", "driving", "parked"].includes(S.trip.status) ? S.trip : null;
  if (t) items.push({ type: "spot", lon: t.spot.lon, lat: t.spot.lat, cls: "sel", label: t.credit_promised ? `+${eur(t.credit_promised)}` : "" });
  for (const c of S.cars) {
    const busy = c.state !== "available";
    items.push({ type: "car", lon: c.lon, lat: c.lat, cls: busy ? "sel" : "", label: c.name.replace("Car ", "") + (busy ? (c.state === "booked" ? ", booked" : ", on a trip") : "") });
  }
  map.pins(items);
  map.path(t && t.route ? t.route.coords : null);
  const trip = $("#trip");
  if (t) {
    const car = S.cars.find((c) => c.id === t.car);
    const state = { booked: "Booked, walking to the car", driving: t.progress ? `Driving, ${Math.round(t.progress * 100)}% of the route` : "Unlocked, about to drive", parked: "Parked, ending the trip" }[t.status];
    trip.hidden = false;
    trip.innerHTML = `<b>${esc(car.name)}, ${esc(car.plate)}</b><span>${state}</span><span>To ${esc(t.spot.name)} (${esc(t.spot.district_name)})${t.route ? `, ${(t.route.distance / 1000).toFixed(1)} km` : ""}</span>${t.credit_promised ? `<span class="credit">+${eur(t.credit_promised)} credit promised</span>` : ""}`;
  } else trip.hidden = true;
  drawR(S);

  const rows = Object.values(S.forecast).sort((a, b) => b.r - a.r);
  $("#fc").innerHTML = `<tr><th>District</th><th>${S.forecast.gare.hours.join(", ")}</th><th>Missed</th><th>Demand</th><th>Cars</th><th>R</th><th>Credit</th></tr>` +
    rows.map((f) => `<tr class="${f.credit ? "hot" : f.demand < 0.5 ? "cold" : ""}"><td>${esc(f.name)}</td><td>${f.slots.join(" + ")}</td><td>${f.missed}</td><td>${f.demand}</td><td>${f.supply}</td><td>${f.r}</td><td>${f.credit ? eur(f.credit) : "none"}</td></tr>`).join("");

  $("#fleet").innerHTML = `<tr><th>Car</th><th>Plate</th><th>Level</th><th>State</th><th>District</th></tr>` +
    S.cars.map((c) => `<tr><td>${esc(c.name)}</td><td>${esc(c.plate)}</td><td>${c.energy === "electric" ? "battery" : "fuel"} ${c.level}%</td><td>${c.state === "in_use" ? "on a trip" : c.state}</td><td>${esc(S.forecast[c.district]?.name || "outside")}</td></tr>`).join("");

  $("#tasks").innerHTML = S.tasks.length ? S.tasks.map((t) => `<li><b>${esc(t.car)}</b><span>${esc(t.text)}</span></li>`).join("") : `<li><span class="sub">Nothing to do.</span></li>`;

  $("#queue").textContent = S.queue ? `${S.queue} message(s) waiting for mobile signal.` : `Box events reach the phone over Bluetooth and our server over 4G.`;
  $("#events").innerHTML = S.events.slice().reverse().map((e) => `<li><time>${e.t}</time><span class="ch"><b>${esc(e.source)}</b>, ${esc(e.channel)}</span><span>${esc(e.text)}</span></li>`).join("");
  $("#city").textContent = JSON.stringify(S.city, null, 2);
}

function drawR(S) {
  const svg = $("#map");
  if (!rLabels) {
    rLabels = document.createElementNS("http://www.w3.org/2000/svg", "g");
    svg.querySelector(".labels").after(rLabels);
  }
  // R values are drawn next to the district labels only where people want cars
  rLabels.replaceChildren();
  svg.querySelectorAll(".dlabel").forEach((t) => {
    const name = t.textContent;
    const f = Object.values(S.forecast).find((x) => x.name.split(" /")[0] === name);
    if (!f || f.demand < 0.5) return;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "text");
    r.setAttribute("class", "rlabel");
    r.setAttribute("text-anchor", "middle");
    r.setAttribute("transform", t.getAttribute("transform") + " translate(0 .26)");
    r.textContent = `R ${f.r}`;
    rLabels.appendChild(r);
  });
}

await tick();
setInterval(tick, 1500);
