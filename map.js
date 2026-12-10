/* =========================================================
   LANTAD – MAP MODULE
   Owner: Jomari
   Everything about the Leaflet map lives here so app.js only
   needs to call a few functions:

     LantadMap.init({ onPinClick, onDeselect })  -> Leaflet map
     LantadMap.render(projects, ctx)             -> (re)draw pins
     LantadMap.select(id, { fly, popup })        -> highlight + zoom
     LantadMap.clearSelection()                  -> remove highlight
     LantadMap.flyToCity("Pasig City" | null)    -> quick-zoom

   ctx = { selectedId, isChecked, evaluate(p), fmt(n), fitBounds }
   Wording for statuses comes from evaluate(p).status in app.js,
   so renaming "Potential Malicious Project" there updates the
   map too.
========================================================= */
const LantadMap = (() => {
  "use strict";

  const BOUNDARY_FILES = {
    "Quezon City": "./public/geojson/quezon-city-barangays.json",
    "Pasig City": "./public/geojson/pasig-city-barangays.json",
  };

  // [[south, west], [north, east]] – taken from the boundary files
  const CITY_BOUNDS = {
    "Quezon City": [[14.5934, 120.9905], [14.7663, 121.1258]],
    "Pasig City": [[14.5467, 121.053], [14.6214, 121.1094]],
  };
  const BOTH_BOUNDS = [[14.5467, 120.9905], [14.7663, 121.1258]];

  const TONE = {
    gray: "#64748b",
    green: "#16a34a",
    red: "#dc2626",
  };
  const NAVY = "#081F5C";
  const ROYAL = "#334EAC";

  const PIN_R = 8;
  const PIN_R_ACTIVE = 12;

  let map = null;
  let cluster = null;
  let boundaryGroup = null;
  let highlightLayer = null;
  let boundariesOn = true;
  let rebuilding = false;
  let activeId = null;
  let opts = {};

  const markers = new Map(); // project id -> circleMarker
  const barangayLayers = {}; // city -> Map(normalizedName -> layer)

  // ---------- small helpers ----------
  function esc(str) {
    return String(str ?? "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[m]));
  }

  function normName(s) {
    return String(s ?? "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\bsta\b\.?/g, "santa")
      .replace(/\bsto\b\.?/g, "santo")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  }

  function drawerEl() {
    const el = document.getElementById("inspection-drawer");
    return el && !el.classList.contains("hidden") ? el : null;
  }

  // How many pixels of the map the open drawer covers (right side on
  // desktop, bottom sheet on narrow screens).
  function drawerInset() {
    const d = drawerEl();
    if (!d || !map) return { x: 0, y: 0 };
    const mapSize = map.getSize();
    return d.offsetWidth >= mapSize.x * 0.9
      ? { x: 0, y: d.offsetHeight }
      : { x: d.offsetWidth, y: 0 };
  }

  // Center the map so `latlng` sits in the middle of the *visible* area
  // (i.e. not hidden behind the drawer).
  function visibleCenter(latlng, zoom) {
    const inset = drawerInset();
    const pt = map.project(latlng, zoom).add([inset.x / 2, inset.y / 2]);
    return map.unproject(pt, zoom);
  }

  function afterMove(cb) {
    let done = false;
    const run = () => { if (!done) { done = true; cb(); } };
    map.once("moveend", run);
    setTimeout(run, 1000); // flyTo to the same spot never fires moveend
  }

  // ---------- content builders ----------
  function ratioText(ev) {
    return Number.isFinite(ev.ratio) ? `${ev.ratio.toFixed(2)}× market value` : "—";
  }

  function tagClass(ctx, ev) {
    if (!ctx.isChecked) return "tag-neutral";
    return ev.isNormal ? "tag-green" : "tag-red";
  }

  function tooltipHtml(p, ev, ctx) {
    return `
      <strong>${esc(p.title)}</strong>
      <span class="lt-line">${esc(p.barangay)}, ${esc(p.city)}</span>
      <span class="lt-line">${esc(ctx.fmt(p.declared))} &middot; ${esc(ratioText(ev))}</span>
      <span class="lt-line lt-status">${esc(ev.status)}</span>`;
  }

  function popupHtml(p, ev, ctx) {
    return `
      <div class="lp">
        <div class="lp-top">
          <span class="lp-id mono">${esc(p.id)}</span>
          <span class="tag ${tagClass(ctx, ev)}">${esc(ev.status)}</span>
        </div>
        <h4 class="lp-title">${esc(p.title)}</h4>
        <div class="lp-loc">${esc(p.barangay)}, ${esc(p.city)}</div>
        <dl class="lp-rows">
          <div><dt>Declared price</dt><dd>${esc(ctx.fmt(p.declared))}</dd></div>
          <div><dt>Declared per sq m</dt><dd>${esc(ctx.fmt(ev.derivedRate))}</dd></div>
          <div><dt>Market rate per sq m</dt><dd>${esc(ctx.fmt(p.marketRate))}</dd></div>
          <div><dt>Compared to market</dt><dd>${esc(ratioText(ev))}</dd></div>
        </dl>
        <p class="lp-note">Typical range: 0.5× – 2.0× of market value.</p>
        <button type="button" class="lp-btn" data-project-id="${esc(p.id)}">View full details</button>
      </div>`;
  }

  // ---------- markers ----------
  function pinStyle(isActive) {
    return isActive
      ? { radius: PIN_R_ACTIVE, weight: 4, color: NAVY }
      : { radius: PIN_R, weight: 2.5, color: "#ffffff" };
  }

  function applyActiveClass(marker) {
    const el = marker.getElement && marker.getElement();
    if (!el) return;
    el.classList.toggle("is-active", marker.options.projectId === activeId);
  }

  function refreshMarkerStyle(id) {
    const m = markers.get(id);
    if (!m) return;
    m.setStyle(pinStyle(id === activeId));
    applyActiveClass(m);
    if (id === activeId && m._map && m.bringToFront) m.bringToFront();
  }

  function buildMarker(p, ctx) {
    const ev = ctx.evaluate(p);
    const tone = !ctx.isChecked ? "gray" : ev.isNormal ? "green" : "red";

    const marker = L.circleMarker([p.lat, p.lng], {
      ...pinStyle(p.id === activeId),
      fillColor: TONE[tone],
      opacity: 1,
      fillOpacity: 0.92,
      className: "lantad-pin",
      projectId: p.id,
      home: L.latLng(p.lat, p.lng), // real position (spiderfy moves the marker)
      flagged: ctx.isChecked && !ev.isNormal,
    });

    // Give the popup room to avoid the drawer. Registered before
    // bindPopup so it runs before the popup opens.
    marker.on("click", () => {
      const popup = marker.getPopup();
      if (popup) {
        const inset = drawerInset();
        popup.options.autoPanPaddingBottomRight = [inset.x + 24, inset.y + 24];
      }
      setActive(p.id);
      if (opts.onPinClick) opts.onPinClick(p.id);
    });

    marker.bindTooltip(tooltipHtml(p, ev, ctx), {
      direction: "top",
      offset: [0, -6],
      className: "lantad-tooltip",
    });
    marker.bindPopup(popupHtml(p, ev, ctx), {
      maxWidth: 290,
      minWidth: 240,
      className: "lantad-popup",
      autoPanPadding: [24, 24],
    });

    marker.on("add", () => applyActiveClass(marker));
    return marker;
  }

  // ---------- selection ----------
  function setActive(id) {
    const prev = activeId;
    activeId = id;
    if (prev && prev !== id) refreshMarkerStyle(prev);
    refreshMarkerStyle(id);
    const m = markers.get(id);
    highlightBarangay(m ? m.options.project : null);
  }

  function clearSelection() {
    const prev = activeId;
    activeId = null;
    if (prev) refreshMarkerStyle(prev);
    highlightBarangay(null);
    if (map) map.closePopup();
  }

  function onPopupClose(e) {
    if (rebuilding) return;
    const src = e.popup && e.popup._source;
    // Only deselect if the popup that closed belongs to the active pin
    // (opening another pin's popup closes the old one – ignore that).
    if (src && src.options.projectId === activeId && opts.onDeselect) {
      opts.onDeselect(activeId);
    }
  }

  function select(id, { fly = true, popup = false } = {}) {
    const m = markers.get(id);
    if (!m) return;
    setActive(id);

    const home = m.options.home;
    const reveal = () => {
      // If the pin is still hidden inside a cluster, open it up.
      const show = () => { if (popup) m.openPopup(); };
      if (cluster.getVisibleParent(m) !== m) cluster.zoomToShowLayer(m, show);
      else show();
    };

    if (!fly) return reveal();

    const zoom = Math.max(map.getZoom(), 16);
    map.flyTo(visibleCenter(home, zoom), zoom, { duration: 0.7 });
    afterMove(reveal);
  }

  // ---------- barangay boundaries ----------
  function highlightBarangay(project) {
    if (highlightLayer) {
      boundaryGroup.removeLayer(highlightLayer);
      highlightLayer = null;
    }
    if (!project || !boundariesOn) return;
    const src = (barangayLayers[project.city] || new Map()).get(normName(project.barangay));
    if (!src) return; // barangay name not found in boundary file

    highlightLayer = L.geoJSON(src.feature, {
      pane: "boundaries",
      interactive: false,
      style: { color: ROYAL, weight: 2.5, fillColor: ROYAL, fillOpacity: 0.14, dashArray: "6 4" },
    }).addTo(boundaryGroup);
    highlightLayer.bindTooltip(esc(project.barangay), {
      permanent: true, direction: "center", className: "lantad-bgy-label",
    }).openTooltip();
  }

  async function loadBoundaries() {
    await Promise.all(Object.entries(BOUNDARY_FILES).map(async ([city, url]) => {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const index = new Map();
        const layer = L.geoJSON(data, {
          pane: "boundaries",
          interactive: false,
          style: { color: ROYAL, weight: 1, opacity: 0.55, fillColor: ROYAL, fillOpacity: 0.04 },
          onEachFeature: (feature, l) => index.set(normName(feature.properties.name), l),
        });
        barangayLayers[city] = index;
        boundaryGroup.addLayer(layer);
      } catch (err) {
        // Not fatal – pins still work without boundaries.
        console.warn(`Boundaries for ${city} unavailable:`, err);
      }
    }));
    if (activeId) {
      const m = markers.get(activeId);
      highlightBarangay(m ? m.options.project : null);
    }
  }

  function setBoundariesVisible(on) {
    boundariesOn = on;
    if (on) {
      map.addLayer(boundaryGroup);
      const m = activeId && markers.get(activeId);
      highlightBarangay(m ? m.options.project : null);
    } else {
      highlightBarangay(null);
      map.removeLayer(boundaryGroup);
    }
  }

  // ---------- quick-zoom control ----------
  function flyToCity(city) {
    const b = city ? CITY_BOUNDS[city] : BOTH_BOUNDS;
    if (!b || !map) return;
    const inset = drawerInset();
    map.flyToBounds(b, {
      paddingTopLeft: [20, 20],
      paddingBottomRight: [inset.x + 20, inset.y + 20],
      duration: 0.8,
    });
  }

  function addQuickZoomControl() {
    const Control = L.Control.extend({
      options: { position: "topleft" },
      onAdd() {
        const box = L.DomUtil.create("div", "lantad-quickzoom leaflet-bar");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", "Quick zoom");
        box.innerHTML = `
          <button type="button" data-city="">Both cities</button>
          <button type="button" data-city="Quezon City">Quezon City</button>
          <button type="button" data-city="Pasig City">Pasig City</button>
          <label class="lq-toggle"><input type="checkbox" checked> Barangay lines</label>`;
        L.DomEvent.disableClickPropagation(box);
        box.querySelectorAll("button").forEach((btn) =>
          btn.addEventListener("click", () => flyToCity(btn.dataset.city || null)));
        box.querySelector("input").addEventListener("change", (e) =>
          setBoundariesVisible(e.target.checked));
        return box;
      },
    });
    new Control().addTo(map);
  }

  // ---------- public API ----------
  function init(options = {}) {
    opts = options;
    if (map) return map;

    map = L.map("map", { center: [14.605, 121.085], zoom: 12 });

    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors | Barangay boundaries: PSA/NAMRIA via faeldon/philippines-json-maps',
    }).addTo(map);

    map.createPane("boundaries").style.zIndex = 350; // under the pins

    boundaryGroup = L.layerGroup().addTo(map);

    cluster = L.markerClusterGroup({
      maxClusterRadius: 28,        // only group pins that truly overlap
      spiderfyOnMaxZoom: true,     // fan out pins that share a spot
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      spiderLegPolylineOptions: { weight: 1.5, color: ROYAL, opacity: 0.6 },
      iconCreateFunction(c) {
        const flagged = c.getAllChildMarkers().some((m) => m.options.flagged);
        return L.divIcon({
          html: `<span>${c.getChildCount()}</span>`,
          className: `lantad-cluster${flagged ? " has-flag" : ""}`,
          iconSize: [34, 34],
        });
      },
    }).addTo(map);

    // "View full details" button inside popups
    map.on("popupopen", (e) => {
      const btn = e.popup.getElement().querySelector(".lp-btn");
      if (btn) btn.addEventListener("click", () => {
        if (opts.onViewDetails) opts.onViewDetails(btn.dataset.projectId);
      });
    });
    map.on("popupclose", onPopupClose);

    addQuickZoomControl();
    loadBoundaries();
    return map;
  }

  function render(projects, ctx) {
    if (!map) return;
    activeId = ctx.selectedId || null;

    rebuilding = true;
    cluster.clearLayers();
    markers.clear();

    const layers = [];
    const points = [];
    projects.forEach((p) => {
      const marker = buildMarker(p, ctx);
      marker.options.project = p;
      markers.set(p.id, marker);
      layers.push(marker);
      points.push([p.lat, p.lng]);
    });
    cluster.addLayers(layers);
    rebuilding = false;

    if (ctx.fitBounds && points.length) {
      map.fitBounds(points, { padding: [50, 50], maxZoom: 14 });
    }

    // selected project was filtered out -> drop the highlight
    if (activeId && !markers.has(activeId)) {
      activeId = null;
      highlightBarangay(null);
    } else if (activeId) {
      layers.forEach(applyActiveClass);
      highlightBarangay(markers.get(activeId).options.project);
    } else {
      highlightBarangay(null);
    }
  }

  return { init, render, select, clearSelection, flyToCity };
})();
