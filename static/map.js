// Shared SVG map of Luxembourg City's 24 districts (City of Luxembourg open data, CC BY 4.0).
// Used by the customer app and the ops view. Map units are kilometres.
const NS = "http://www.w3.org/2000/svg";

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

export async function createMap(svg, opts = {}) {
  const data = await (await fetch("/data/districts.json")).json();
  const lat0 = 49.61, KM = 111.32, cos = Math.cos((lat0 * Math.PI) / 180);
  const P = ([lon, lat]) => [(lon - 6.13) * cos * KM, (lat0 - lat) * KM];
  const BASE_W = opts.baseWidth || 9; // pins are drawn for a 9 km wide view and rescaled

  const all = data.districts.flatMap((d) => d.ring.map(P));
  const full = bbox(all, 0.03);
  let view = full.slice();
  svg.setAttribute("viewBox", view.join(" "));
  svg.setAttribute("preserveAspectRatio", opts.aspect || "xMidYMid meet");

  const defs = el("defs", {}, svg);
  // hatching density shows how badly a district needs cars: €1.50, €3, €5 (rescaled with the zoom)
  const pats = [[1.5, 0.16], [3, 0.1], [5, 0.06]].map(([credit, gap]) => {
    const p = el("pattern", { id: `need-${credit}`, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" }, defs);
    const rect = el("rect", { fill: "#000" }, p);
    const line = el("line", { x1: 0, y1: 0, x2: 0, stroke: "#fff", "stroke-opacity": 0.7 }, p);
    return { p, rect, line, gap };
  });

  const gD = el("g", { class: "districts" }, svg);
  const gLabels = el("g", { class: "labels" }, svg);
  const gPath = el("g", { class: "navpath" }, svg);
  const gOverlay = el("g", { class: "overlay" }, svg);
  const gPins = el("g", { class: "pins" }, svg);

  const paths = {};
  const labels = [];
  for (const d of data.districts) {
    const pts = d.ring.map(P);
    const path = el("path", { d: "M" + pts.map((p) => p.map((v) => v.toFixed(3)).join(",")).join("L") + "Z", class: "district", "vector-effect": "non-scaling-stroke" }, gD);
    el("title", {}, path).textContent = d.name;
    paths[d.id] = path;
    if (opts.labels) {
      const [x, y] = P(d.centroid);
      const t = el("text", { class: "dlabel", "text-anchor": "middle" }, gLabels);
      t.textContent = d.name.split(" /")[0];
      labels.push({ t, x, y, id: d.id });
    }
  }

  function bbox(points, pad = 0.15) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
    const w = Math.max(x1 - x0, 1.4), h = Math.max(y1 - y0, 1.4);
    if (x1 - x0 < 1.4) { const c = (x0 + x1) / 2; x0 = c - w / 2; }
    if (y1 - y0 < 1.4) { const c = (y0 + y1) / 2; y0 = c - h / 2; }
    const p = Math.max(w, h) * pad + 0.3;
    return [x0 - p, y0 - p, w + 2 * p, h + 2 * p];
  }

  let pinItems = [];
  function scale() {
    // keep pins and labels the same size on screen whatever the zoom
    const r = svg.getBoundingClientRect();
    const fitW = Math.max(view[2], view[3] * (r.width / Math.max(r.height, 1)));
    return fitW / BASE_W;
  }
  function placePins() {
    const s = scale();
    for (const { g, x, y } of pinItems) g.setAttribute("transform", `translate(${x.toFixed(3)},${y.toFixed(3)}) scale(${s.toFixed(4)})`);
    for (const l of labels) {
      l.t.setAttribute("transform", `translate(${l.x.toFixed(3)},${l.y.toFixed(3)}) scale(${s.toFixed(4)})`);
    }
    for (const { p, rect, line, gap } of pats) {
      const g = (gap * s).toFixed(4);
      p.setAttribute("width", g); p.setAttribute("height", g);
      rect.setAttribute("width", g); rect.setAttribute("height", g);
      line.setAttribute("y2", g); line.setAttribute("stroke-width", (gap * s * 0.22).toFixed(4));
    }
  }

  let anim;
  function setView(target, ms = 650) {
    cancelAnimationFrame(anim);
    const from = view.slice(), t0 = performance.now();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const step = (now) => {
      const u = reduce ? 1 : Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - u, 3);
      view = from.map((v, i) => v + (target[i] - v) * e);
      svg.setAttribute("viewBox", view.map((v) => v.toFixed(4)).join(" "));
      placePins();
      if (u < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }

  function shade(forecast) {
    for (const [id, path] of Object.entries(paths)) {
      const f = forecast[id];
      path.classList.toggle("needs", !!(f && f.credit));
      path.style.fill = f && f.credit ? `url(#need-${f.credit})` : "";
    }
  }

  function clearShade() {
    for (const p of Object.values(paths)) { p.style.fill = ""; p.classList.remove("needs"); }
  }

  function highlight(id) {
    for (const [k, p] of Object.entries(paths)) p.classList.toggle("hl", k === id);
  }

  function pins(items) {
    gPins.replaceChildren();
    gOverlay.replaceChildren();
    pinItems = [];
    for (const it of items) {
      const [x, y] = P([it.lon, it.lat]);
      if (it.type === "route") {
        const [x2, y2] = P([it.lon2, it.lat2]);
        el("line", { x1: x, y1: y, x2, y2, class: "route", "vector-effect": "non-scaling-stroke" }, gOverlay);
        continue;
      }
      const g = el("g", { class: `pin pin-${it.type} ${it.cls || ""}` }, gPins);
      if (it.type === "car") {
        el("rect", { x: -0.17, y: -0.11, width: 0.34, height: 0.22, rx: 0.07, class: "car-body" }, g);
        el("rect", { x: -0.05, y: -0.075, width: 0.11, height: 0.15, rx: 0.03, class: "car-glass" }, g);
      } else if (it.type === "me") {
        el("circle", { r: 0.24, class: "me-ring" }, g);
        el("circle", { r: 0.08, class: "me-dot" }, g);
      } else if (it.type === "dot") {
        el("circle", { r: 0.04, class: "oa-dot" }, g);
      } else if (it.type === "park") {
        el("rect", { x: -0.065, y: -0.065, width: 0.13, height: 0.13, rx: 0.02, class: "park" }, g);
      } else if (it.type === "spot") {
        el("rect", { x: -0.12, y: -0.12, width: 0.24, height: 0.24, rx: 0.05, class: "spot" }, g);
        el("text", { x: 0, y: 0.065, class: "spot-p", "text-anchor": "middle" }, g).textContent = "P";
      } else if (it.type === "dest") {
        el("path", { d: "M0,0 L-0.11,-0.24 A0.12,0.12 0 1 1 0.11,-0.24 Z", class: "dest" }, g);
      }
      if (it.label) {
        const t = el("text", { x: it.lx ?? 0.26, y: it.ly ?? 0.07, class: "pin-label", "text-anchor": it.anchor || "start" }, g);
        t.textContent = it.label;
      }
      if (it.onClick) { g.style.cursor = "pointer"; g.addEventListener("click", it.onClick); }
      pinItems.push({ g, x, y });
    }
    placePins();
  }

  // a driving route as a line on the roads (coords are [lon, lat])
  function path(coords, done = 0) {
    gPath.replaceChildren();
    if (!coords || coords.length < 2) return;
    const d = "M" + coords.map((c) => P(c).map((v) => v.toFixed(4)).join(",")).join("L");
    el("path", { d, class: "nav-casing", "vector-effect": "non-scaling-stroke" }, gPath);
    el("path", { d, class: "nav-line", "vector-effect": "non-scaling-stroke" }, gPath);
    if (done > 1) {
      const dd = "M" + coords.slice(0, done).map((c) => P(c).map((v) => v.toFixed(4)).join(",")).join("L");
      el("path", { d: dd, class: "nav-done", "vector-effect": "non-scaling-stroke" }, gPath);
    }
  }

  function fit(lonlats, pad = 0.25) {
    setView(bbox(lonlats.map(P), pad));
  }

  addEventListener("resize", placePins);
  placePins();
  return { setView, fit, full: () => setView(full), shade, clearShade, highlight, pins, path, relayout: placePins };
}
