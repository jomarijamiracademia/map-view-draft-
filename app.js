const STORAGE_KEY = "lantad_projects_v1";
const AUTH_KEY = "lantad_auth_v1";

const STATE = {
  projects: [],
  isChecked: false,
  cityFilter: "All",
  statusFilter: "All",
  selectedId: null,
  isLoggedIn: localStorage.getItem(AUTH_KEY) === "true",
  map: null,
  markersLayer: null,
};

// Formatters
const phpFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  maximumFractionDigits: 0,
});

const numFormatter = new Intl.NumberFormat("en-PH", {
  maximumFractionDigits: 2,
});

function formatPHP(val) {
  return Number.isFinite(val) ? phpFormatter.format(val) : "—";
}

function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (m) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[m]));
}

function showToast(message) {
  const toast = document.getElementById("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add("hidden"), 2600);
}

// Normalize records from data/land_projects.json or Admin edits
function normalizeProject(raw, index) {
  const area = Number(raw.area_sqm ?? raw.landAreaSqm ?? raw.area ?? raw.lot_area ?? 1000) || 1000;
  const marketRate = Number(raw.market_rate_per_sqm ?? raw.marketRatePerSqm ?? raw.market_rate ?? raw.benchmark_rate ?? 15000) || 15000;
  const declared = Number(raw.declared_price ?? raw.declaredPrice ?? raw.price ?? raw.amount ?? area * marketRate) || 0;
  const lat = Number(raw.lat ?? raw.latitude ?? raw.coordinates?.lat ?? 14.5764);
  const lng = Number(raw.lng ?? raw.lon ?? raw.longitude ?? raw.coordinates?.lng ?? 121.0851);

  let sources = [];
  if (Array.isArray(raw.sources)) {
    sources = raw.sources;
  } else if (raw.source) {
    sources = [raw.source];
  }

  return {
    id: String(raw.id ?? `LNT-${String(index + 1).padStart(3, "0")}`),
    title: raw.title ?? raw.name ?? raw.project_name ?? `Land Project ${index + 1}`,
    city: raw.city ?? raw.municipality ?? "Pasig City",
    barangay: raw.barangay ?? raw.location ?? "Unspecified Barangay",
    lat: Number.isFinite(lat) ? lat : 14.5764,
    lng: Number.isFinite(lng) ? lng : 121.0851,
    area,
    marketRate,
    declared,
    sources,
  };
}

function evaluateProject(p) {
  const marketValue = p.area * p.marketRate;
  const minAcceptable = marketValue * 0.5;
  const maxAcceptable = marketValue * 2.0;
  const ratio = marketValue > 0 ? p.declared / marketValue : 1;
  const derivedRate = p.area > 0 ? p.declared / p.area : 0;
  const isNormal = p.declared >= minAcceptable && p.declared <= maxAcceptable;

  return {
    marketValue,
    minAcceptable,
    maxAcceptable,
    ratio,
    derivedRate,
    isNormal,
    status: !STATE.isChecked
      ? "Not Yet Checked"
      : isNormal
      ? "Within Market Range"
      : "Potential Malicious Project",
  };
}

function saveToStorage() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(STATE.projects));
}

// =========================================================
// NAVIGATION & AUTH
// =========================================================
function showView(viewName) {
  if (viewName === "admin" && !STATE.isLoggedIn) {
    viewName = "login";
  }

  document.querySelectorAll(".view").forEach((el) => el.classList.remove("active"));
  const target = document.getElementById(`view-${viewName}`);
  if (target) target.classList.add("active");

  updateAuthButtons();

  if (viewName === "welcome") {
    updateWelcomeKPIs();
  } else if (viewName === "explorer") {
    initMap();
    setTimeout(() => {
      STATE.map.invalidateSize();
      renderExplorer(true);
    }, 60);
  } else if (viewName === "admin") {
    renderAdminTable();
  }
}

function openExplorerWithCity(city) {
  STATE.cityFilter = city;
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.city === city);
  });
  showView("explorer");
}

function updateAuthButtons() {
  const navBtn = document.getElementById("nav-auth-btn");
  if (navBtn) {
    navBtn.textContent = STATE.isLoggedIn ? "Admin Repository" : "Staff Login";
  }
}

function handleAuthNav() {
  showView(STATE.isLoggedIn ? "admin" : "login");
}

function handleLogin(event) {
  event.preventDefault();
  const email = document.getElementById("login-email").value.trim().toLowerCase();
  const password = document.getElementById("login-password").value;
  const errBox = document.getElementById("login-error");

  if (email === "admin@lantad.ph" && password === "lantad2026") {
    STATE.isLoggedIn = true;
    localStorage.setItem(AUTH_KEY, "true");
    errBox.classList.add("hidden");
    showToast("Signed in as Lantad Staff");
    showView("admin");
  } else {
    errBox.classList.remove("hidden");
  }
}

function logout() {
  STATE.isLoggedIn = false;
  localStorage.removeItem(AUTH_KEY);
  showToast("Logged out");
  showView("welcome");
}

// =========================================================
// WELCOME KPIS & PRICE CHECK
// =========================================================
function updateWelcomeKPIs() {
  const total = STATE.projects.length;
  let normalCount = 0;
  let flaggedCount = 0;
  let totalDeclared = 0;

  STATE.projects.forEach((p) => {
    const evalRes = evaluateProject(p);
    totalDeclared += p.declared;
    if (evalRes.isNormal) normalCount++;
    else flaggedCount++;
  });

  document.getElementById("kpi-total").textContent = total;
  document.getElementById("kpi-normal").textContent = normalCount;
  document.getElementById("kpi-flagged").textContent = flaggedCount;
  document.getElementById("kpi-value").textContent = formatPHP(totalDeclared);
}

function runPriceCheck(notify = false) {
  STATE.isChecked = true;
  const pill = document.getElementById("check-status-pill");
  if (pill) {
    pill.textContent = "Checked (0.5× – 2.0×)";
    pill.classList.add("checked");
  }

  updateWelcomeKPIs();
  renderExplorer(false);
  renderAdminTable();

  if (STATE.selectedId) {
    const current = STATE.projects.find((p) => p.id === STATE.selectedId);
    if (current) openDrawer(current);
  }

  if (notify) {
    const flagged = STATE.projects.filter((p) => !evaluateProject(p).isNormal).length;
    showToast(`Price check complete: ${flagged} potential malicious project(s) flagged.`);
  }
}

// =========================================================
// MAP EXPLORER & DRAWER
// =========================================================
function initMap() {
  if (STATE.map) return;
  // All Leaflet setup lives in js/map.js
  STATE.map = LantadMap.init({
    // Pin clicked: popup opens by itself. Keep sidebar in sync, and if the
    // drawer is already open, make it follow the newly clicked pin.
    onPinClick: (id) => {
      const p = STATE.projects.find((x) => x.id === id);
      if (!p) return;
      if (isDrawerOpen()) openDrawer(p);
      else {
        STATE.selectedId = id;
        updateCardHighlight(true);
      }
    },
    // Popup "View full details" button
    onViewDetails: (id) => {
      const p = STATE.projects.find((x) => x.id === id);
      if (p) openDrawer(p);
    },
    // Popup closed / map clicked while no drawer is open
    onDeselect: () => {
      if (isDrawerOpen()) return;
      STATE.selectedId = null;
      updateCardHighlight(false);
    },
  });
}

function isDrawerOpen() {
  const d = document.getElementById("inspection-drawer");
  return !!d && !d.classList.contains("hidden");
}

// Toggle the .active card in the sidebar without rebuilding the list/map
function updateCardHighlight(scroll = false) {
  document.querySelectorAll("#project-list .project-card").forEach((card) => {
    const on = card.dataset.id === STATE.selectedId;
    card.classList.toggle("active", on);
    if (on && scroll) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

function setCityFilter(city) {
  STATE.cityFilter = city;
  document.querySelectorAll(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.city === city);
  });
  renderExplorer(true);
}

function setStatusFilter(status) {
  STATE.statusFilter = status;
  if (status !== "All" && !STATE.isChecked) {
    STATE.isChecked = true;
    const pill = document.getElementById("check-status-pill");
    if (pill) pill.textContent = "Checked (0.5× – 2.0×)";
  }
  document.querySelectorAll(".status-pills .pill").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.status === status);
  });
  renderExplorer(false);
}

function getFilteredProjects() {
  const query = (document.getElementById("search-input")?.value || "").trim().toLowerCase();

  return STATE.projects.filter((p) => {
    if (STATE.cityFilter !== "All" && p.city !== STATE.cityFilter) return false;

    const evalRes = evaluateProject(p);
    if (STATE.statusFilter !== "All" && evalRes.status !== STATE.statusFilter) return false;

    if (query) {
      const hay = `${p.id} ${p.title} ${p.city} ${p.barangay}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });
}

function renderExplorer(fitBounds = false) {
  const listEl = document.getElementById("project-list");
  const countEl = document.getElementById("sidebar-count");
  if (!listEl || !countEl) return;

  const filtered = getFilteredProjects();
  countEl.textContent = `SHOWING ${filtered.length} LAND PROJECT${filtered.length === 1 ? "" : "S"}`;

  listEl.innerHTML = "";
  if (!filtered.length) {
    drawMap(filtered, false);
    listEl.innerHTML = `<div style="padding:16px;color:#64748b;font-size:13px;">No matching land projects found.</div>`;
    return;
  }

  filtered.forEach((p) => {
    const evalRes = evaluateProject(p);
    const badgeClass = !STATE.isChecked
      ? "tag-neutral"
      : evalRes.isNormal
      ? "tag-green"
      : "tag-red";

    const card = document.createElement("div");
    card.className = `project-card ${STATE.selectedId === p.id ? "active" : ""}`;
    card.innerHTML = `
      <div class="card-top">
        <span class="mono" style="font-size:11px;opacity:0.7;">${escapeHtml(p.id)}</span>
        <span class="tag ${badgeClass}">${escapeHtml(evalRes.status)}</span>
      </div>
      <h3 style="font-size:14px;margin:4px 0;">${escapeHtml(p.title)}</h3>
      <div style="font-size:12px;opacity:0.8;">${escapeHtml(p.barangay)}, ${escapeHtml(p.city)}</div>
      <div class="mono" style="font-size:13px;font-weight:600;margin-top:6px;">${formatPHP(p.declared)}</div>
    `;
    card.dataset.id = p.id;
    card.addEventListener("click", () => openDrawer(p));
    listEl.appendChild(card);
  });

  drawMap(filtered, fitBounds);
}

function drawMap(list, fitBounds) {
  if (!STATE.map) return;
  LantadMap.render(list, {
    selectedId: STATE.selectedId,
    isChecked: STATE.isChecked,
    evaluate: evaluateProject,
    fmt: formatPHP,
    fitBounds,
  });
}

function openDrawer(project) {
  STATE.selectedId = project.id;
  const evalRes = evaluateProject(project);

  document.getElementById("drawer-city").textContent = project.city;
  document.getElementById("drawer-title").textContent = project.title;

  const alertEl = document.getElementById("drawer-alert");
  if (!STATE.isChecked) {
    alertEl.className = "alert-box";
    alertEl.innerHTML = `<strong>Pending Check:</strong> Click <em>Run Price Check</em> to compare against local benchmarks.`;
  } else if (evalRes.isNormal) {
    alertEl.className = "alert-box alert-green";
    alertEl.innerHTML = `<strong>Within Market Range:</strong> Declared price is ${evalRes.ratio.toFixed(2)}× of estimated market value (inside 0.5× – 2.0×).`;
  } else {
    alertEl.className = "alert-box alert-red";
    alertEl.innerHTML = `<strong>Potential Malicious Project:</strong> Declared price is ${evalRes.ratio.toFixed(2)}× of estimated market value (outside 0.5× – 2.0× range).`;
  }

  document.getElementById("drawer-variance").textContent = `${evalRes.ratio.toFixed(2)}× benchmark`;
  document.getElementById("drawer-range-text").textContent = `${formatPHP(evalRes.minAcceptable)} – ${formatPHP(evalRes.maxAcceptable)}`;
  document.getElementById("drawer-declared-text").textContent = formatPHP(project.declared);

  const maxScale = Math.max(evalRes.maxAcceptable, project.declared, 1);
  document.getElementById("bar-market").style.width = `${Math.min(100, (evalRes.maxAcceptable / maxScale) * 100)}%`;

  const barDeclared = document.getElementById("bar-declared");
  barDeclared.style.width = `${Math.min(100, (project.declared / maxScale) * 100)}%`;
  barDeclared.className = `bar-fill ${evalRes.isNormal ? "bar-green" : "bar-red"}`;

  document.getElementById("detail-barangay").textContent = project.barangay;
  document.getElementById("detail-area").textContent = `${numFormatter.format(project.area)} sq m`;
  document.getElementById("detail-market-rate").textContent = `${formatPHP(project.marketRate)} / sq m`;
  document.getElementById("detail-market-val").textContent = formatPHP(evalRes.marketValue);
  document.getElementById("detail-range").textContent = `${formatPHP(evalRes.minAcceptable)} – ${formatPHP(evalRes.maxAcceptable)}`;
  document.getElementById("detail-declared").textContent = formatPHP(project.declared);
  document.getElementById("detail-derived-rate").textContent = `${formatPHP(evalRes.derivedRate)} / sq m`;
  document.getElementById("detail-coords").textContent = `${project.lat.toFixed(5)}, ${project.lng.toFixed(5)}`;

  const sourcesEl = document.getElementById("detail-sources");
  if (project.sources.length) {
    sourcesEl.innerHTML = project.sources
      .map((url) => `<li><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a></li>`)
      .join("");
  } else {
    sourcesEl.innerHTML = `<li>Public Procurement / Land Registry Record (${escapeHtml(project.id)})</li>`;
  }

  document.getElementById("inspection-drawer").classList.remove("hidden");

  // Highlight pin + zoom (no popup: the drawer already shows the details)
  updateCardHighlight(true);
  if (STATE.map) LantadMap.select(project.id, { fly: true, popup: false });
}

function closeDrawer() {
  STATE.selectedId = null;
  document.getElementById("inspection-drawer").classList.add("hidden");
  updateCardHighlight(false);
  if (STATE.map) LantadMap.clearSelection();
}

// =========================================================
// ADMIN JSON REPOSITORY & MODAL
// =========================================================
function renderAdminTable() {
  const tbody = document.getElementById("admin-table-body");
  if (!tbody) return;

  tbody.innerHTML = STATE.projects
    .map((p) => {
      const evalRes = evaluateProject(p);
      const flagClass = evalRes.isNormal ? "tag-green" : "tag-red";
      const flagLabel = evalRes.isNormal ? "Within Market Range" : "Potential Malicious";

      return `
        <tr>
          <td class="mono">${escapeHtml(p.id)}</td>
          <td><strong>${escapeHtml(p.title)}</strong><br><small style="color:#64748b;">${escapeHtml(p.barangay)}</small></td>
          <td>${escapeHtml(p.city)}</td>
          <td class="num mono">${numFormatter.format(p.area)}</td>
          <td class="num mono">${formatPHP(evalRes.marketValue)}</td>
          <td class="num mono">${formatPHP(p.declared)}</td>
          <td><span class="tag ${flagClass}">${flagLabel} (${evalRes.ratio.toFixed(2)}×)</span></td>
          <td>
            <button class="btn btn-outline" style="padding:4px 8px;font-size:12px;" onclick="openProjectModal('${escapeHtml(p.id)}')">Edit</button>
            <button class="btn btn-outline" style="padding:4px 8px;font-size:12px;color:#dc2626;" onclick="deleteProject('${escapeHtml(p.id)}')">Delete</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function openProjectModal(id = null) {
  const modal = document.getElementById("project-modal");
  const titleEl = document.getElementById("modal-title");
  document.getElementById("project-form").reset();

  if (id) {
    const p = STATE.projects.find((item) => item.id === id);
    if (!p) return;
    titleEl.textContent = "Edit Land Project";
    document.getElementById("form-id").value = p.id;
    document.getElementById("form-title").value = p.title;
    document.getElementById("form-city").value = p.city;
    document.getElementById("form-barangay").value = p.barangay;
    document.getElementById("form-lat").value = p.lat;
    document.getElementById("form-lng").value = p.lng;
    document.getElementById("form-area").value = p.area;
    document.getElementById("form-market-rate").value = p.marketRate;
    document.getElementById("form-declared").value = p.declared;
    document.getElementById("form-source").value = p.sources[0] || "";
    updateLiveFlagPreview();
  } else {
    titleEl.textContent = "Add Land Project";
    document.getElementById("form-id").value = "";
    document.getElementById("live-flag-preview").textContent =
      "Enter area, market rate, and declared price to preview the automated flag.";
  }

  modal.classList.remove("hidden");
}

function closeProjectModal() {
  document.getElementById("project-modal").classList.add("hidden");
}

function updateLiveFlagPreview() {
  const area = Number(document.getElementById("form-area").value);
  const rate = Number(document.getElementById("form-market-rate").value);
  const declared = Number(document.getElementById("form-declared").value);
  const preview = document.getElementById("live-flag-preview");

  if (area > 0 && rate > 0 && declared > 0) {
    const marketVal = area * rate;
    const ratio = declared / marketVal;
    const ok = declared >= marketVal * 0.5 && declared <= marketVal * 2.0;
    preview.innerHTML = `Market Value: <strong>${formatPHP(marketVal)}</strong> (${ratio.toFixed(2)}×) &rarr; <strong>${
      ok ? "Within Market Range" : "Potential Malicious Project"
    }</strong>`;
  }
}

function saveProjectForm(event) {
  event.preventDefault();
  const existingId = document.getElementById("form-id").value;
  const sourceVal = document.getElementById("form-source").value.trim();

  const record = {
    id: existingId || `LNT-${String(STATE.projects.length + 1).padStart(3, "0")}`,
    title: document.getElementById("form-title").value.trim(),
    city: document.getElementById("form-city").value,
    barangay: document.getElementById("form-barangay").value.trim(),
    lat: Number(document.getElementById("form-lat").value),
    lng: Number(document.getElementById("form-lng").value),
    area: Number(document.getElementById("form-area").value),
    marketRate: Number(document.getElementById("form-market-rate").value),
    declared: Number(document.getElementById("form-declared").value),
    sources: sourceVal ? [sourceVal] : [],
  };

  if (existingId) {
    const idx = STATE.projects.findIndex((p) => p.id === existingId);
    if (idx !== -1) STATE.projects[idx] = record;
    showToast("Record updated");
  } else {
    STATE.projects.push(record);
    showToast("New land project added");
  }

  saveToStorage();
  closeProjectModal();
  updateWelcomeKPIs();
  renderAdminTable();
  renderExplorer(false);
}

function deleteProject(id) {
  STATE.projects = STATE.projects.filter((p) => p.id !== id);
  saveToStorage();
  updateWelcomeKPIs();
  renderAdminTable();
  renderExplorer(false);
  showToast("Record deleted");
}

function exportJSON() {
  const blob = new Blob([JSON.stringify(STATE.projects, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "land_projects.json";
  a.click();
  URL.revokeObjectURL(url);
  showToast("Exported land_projects.json");
}

function importJSON(event) {
  const file = event.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(e.target.result);
      const list = Array.isArray(parsed) ? parsed : parsed.projects || parsed.data || [];
      if (!list.length) throw new Error("No records found");
      STATE.projects = list.map(normalizeProject);
      saveToStorage();
      updateWelcomeKPIs();
      renderAdminTable();
      renderExplorer(true);
      showToast(`Imported ${STATE.projects.length} record(s)`);
    } catch {
      showToast("Invalid JSON file");
    }
  };
  reader.readAsText(file);
  event.target.value = "";
}

async function resetToBaseData() {
  localStorage.removeItem(STORAGE_KEY);
  await loadBaseData();
  updateWelcomeKPIs();
  renderAdminTable();
  renderExplorer(true);
  showToast("Reset to base data/land_projects.json");
}

// =========================================================
// INITIALIZATION
// =========================================================
async function loadBaseData() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length) {
        STATE.projects = parsed.map(normalizeProject);
        return;
      }
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }

  try {
    const res = await fetch("./data/land_projects.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : raw.projects || raw.data || [];
    STATE.projects = list.map(normalizeProject);
  } catch (err) {
    console.error("Could not load data/land_projects.json:", err);
    STATE.projects = [];
    showToast("Could not load data/land_projects.json");
  }
}

async function init() {
  await loadBaseData();
  updateAuthButtons();
  updateWelcomeKPIs();
}

init();
