const STATUSES = [
  'Fresh', 'New', 'Follow Up', 'Call Later', 'Call Back', 'No ANswer', 'Intersted', 'Interested', 'FTD',
  'Will Deposit', 'Not Intersted', 'Not Interested', 'Wrong Info', 'Duplicate', 'Moved',
  'new', 'contacted', 'qualified', 'proposal', 'won', 'lost',
];
const FILTER_KEYS = ['search', 'status', 'ownerId', 'campaign', 'affiliate', 'source', 'country', 'createdFrom', 'createdTo', 'origin'];
const PAGE_SIZES = [10, 20, 30, 50, 100, 200, 500];
const ROLE_LABEL = { super_admin: 'Super Admin', admin: 'Admin', manager: 'Manager', sales: 'Sales' };
// A user must report to exactly one level above their own role.
const PARENT_ROLE = { admin: 'super_admin', manager: 'admin', sales: 'manager' };
const LEAD_FIELDS = [
  ['firstName', 'First name'], ['lastName', 'Last name'], ['email', 'Email', 'email'], ['phone', 'Number'],
  ['whatsapp', 'WhatsApp'], ['fax', 'Fax'], ['company', 'Company'], ['country', 'Country'], ['city', 'City'],
  ['source', 'Source'], ['campaign', 'Campaign'], ['affiliate', 'Affiliate'],
];

const state = {
  token: localStorage.getItem('crm_token'),
  me: null,
  perms: [],
  view: 'dashboard',
  users: [],
  selected: new Set(),
  reminderTimer: null,
  leads: { page: 1, pageSize: 20, total: 0, ids: [], filters: {} },
  // When set, bulk actions target every lead matching this filter snapshot instead of selected IDs.
  matchAll: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const can = (perm) => state.perms.includes(perm);
const fmtDate = (d) => (d ? new Date(d).toLocaleString() : '');
const reload = () => go(state.view);

function toast(msg, kind = 'info') {
  const holder = $('#toasts');
  if (!holder) return alert(msg);
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  holder.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

async function api(path, opts = {}) {
  const headers = {};
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let body = opts.body;
  if (body !== undefined && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const method = opts.method || (body !== undefined ? 'POST' : 'GET');
  const res = await fetch(`${window.CRM_API_BASE || ''}/api${path}`, { method, headers, body });
  if (res.status === 401 && state.token) {
    logout();
    throw new Error('Session expired, please sign in again');
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  if (!res.ok) {
    const data = isJson ? await res.json().catch(() => ({})) : {};
    const msg = Array.isArray(data.message) ? data.message.join(', ') : data.message;
    throw new Error(msg || `Request failed (${res.status})`);
  }
  return isJson ? res.json() : res.blob();
}

/* ---------- auth ---------- */

function renderLogin(error = '') {
  $('#app').innerHTML = `
    <div class="login">
      <form id="loginForm" class="card login-card">
        <h1>Nexora CRM</h1>
        <label>Email<input name="email" type="email" required autocomplete="username"></label>
        <label>Password<input name="password" type="password" required autocomplete="current-password"></label>
        <button class="btn primary" type="submit">Sign in</button>
        <p class="error">${esc(error)}</p>
      </form>
    </div>`;
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    try {
      const r = await api('/auth/login', { body: { email: f.get('email'), password: f.get('password') } });
      state.token = r.accessToken;
      localStorage.setItem('crm_token', r.accessToken);
      await boot();
    } catch (err) {
      renderLogin(err.message);
    }
  };
}

function logout() {
  localStorage.removeItem('crm_token');
  state.token = null;
  state.me = null;
  state.perms = [];
  state.users = [];
  state.selected.clear();
  stopReminders();
  closeModal();
  renderLogin();
}

async function boot() {
  if (!state.token) return renderLogin();
  try {
    const me = await api('/auth/me');
    state.me = me.user;
    state.perms = me.permissions;
  } catch {
    return logout();
  }
  renderShell();
  startReminders();
  go(can('stats.view') ? 'dashboard' : can('leads.view') ? 'leads' : 'calendar');
}

/* ---------- shell & navigation ---------- */

function renderShell() {
  const tabs = [
    ['dashboard', 'Dashboard', 'stats.view'],
    ['leads', 'Leads', 'leads.view'],
    ['calendar', 'Calendar', 'tasks.manage'],
    ['users', 'Users', 'users.view'],
  ].filter(([, , perm]) => can(perm));

  $('#app').innerHTML = `
    <header class="topbar">
      <strong>Nexora CRM</strong>
      <nav>${tabs.map(([id, label]) => `<button class="tab" data-view="${id}">${label}</button>`).join('')}</nav>
      <div class="who">
        <span>${esc(state.me.name)} · ${esc(ROLE_LABEL[state.me.role])}</span>
        <button class="btn" id="logoutBtn">Sign out</button>
      </div>
    </header>
    <main id="main"></main>
    <div id="toasts" class="toasts"></div>`;
  $('#logoutBtn').onclick = logout;
  document.querySelectorAll('.tab').forEach((b) => (b.onclick = () => go(b.dataset.view)));
}

function go(view) {
  state.view = view;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const views = { dashboard: renderDashboard, leads: renderLeads, calendar: renderCalendar, users: renderUsers };
  (views[view] || renderLeads)().catch((e) => toast(e.message, 'error'));
}

async function loadUsers(force = false) {
  if (force || !state.users.length) state.users = await api('/users');
  return state.users;
}

/* ---------- dashboard ---------- */

async function renderDashboard() {
  const s = await api('/leads/stats');
  const table = (rows, label) => (rows.length
    ? `<table class="grid"><thead><tr><th>${label}</th><th>Leads</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${esc(r.name ?? r.status)}</td><td>${r.count}</td></tr>`).join('')}
       </tbody></table>`
    : '<p class="muted">No data yet.</p>');
  $('#main').innerHTML = `
    <h2>Dashboard</h2>
    <div class="cards">
      <div class="card stat"><span>Total leads</span><b>${s.total}</b></div>
      <div class="card stat"><span>New today</span><b>${s.newToday}</b></div>
      <div class="card stat"><span>Team size</span><b>${s.teamSize}</b></div>
    </div>
    <div class="grid-2">
      <section class="card"><h3>By status</h3>${table(s.byStatus, 'Status')}</section>
      <section class="card"><h3>By campaign</h3>${table(s.byCampaign, 'Campaign')}</section>
      <section class="card"><h3>By affiliate</h3>${table(s.byAffiliate, 'Affiliate')}</section>
    </div>`;
}

/* ---------- leads ---------- */

const canBulk = () => can('leads.assign') || can('leads.status') || can('leads.delete');

const rowHtml = (l) => `
  <tr data-id="${l.id}">
    ${canBulk() ? `<td><input type="checkbox" class="sel" value="${l.id}" ${state.selected.has(l.id) || state.matchAll ? 'checked' : ''}></td>` : ''}
    <td>${esc(l.leadNo)}</td>
    <td class="link">${esc(l.name)}</td>
    <td>${esc(l.email || '')}</td>
    <td>${l.phone ? `<a href="tel:${esc(l.phone)}">${esc(l.phone)}</a>` : ''}</td>
    <td><span class="badge s-${esc(l.status)}">${esc(l.status)}</span></td>
    <td>${esc(l.fax || '')}</td>
    <td>${esc([l.campaign, l.affiliate].filter(Boolean).join(' / '))}</td>
    <td>${esc(l.ownerName)}</td>
    <td>${fmtDate(l.createdAt)}</td>
    <td>${fmtDate(l.updatedAt)}</td>
  </tr>`;

/** Filter values currently in effect (non-empty only). */
function activeFilters() {
  const out = {};
  for (const k of FILTER_KEYS) if (state.leads.filters[k]) out[k] = state.leads.filters[k];
  return out;
}

function selectionCount() {
  return state.matchAll ? state.leads.total : state.selected.size;
}

function bulkTarget() {
  return state.matchAll ? { filter: state.matchAll } : { leadIds: [...state.selected] };
}

/** Switching from "all matching" back to explicit rows keeps the visible page selected. */
function leaveMatchAll() {
  if (state.matchAll) {
    state.matchAll = null;
    state.selected = new Set(state.leads.ids);
  }
}

function clearSelection() {
  state.selected.clear();
  state.matchAll = null;
  updateSelectionUi();
}

/** Keeps checkboxes, counters, banner and bulk buttons in sync with state. */
function updateSelectionUi() {
  if (!canBulk()) return;
  const L = state.leads;
  const picked = L.ids.filter((id) => state.selected.has(id)).length;
  document.querySelectorAll('.sel').forEach((cb) => {
    cb.checked = !!state.matchAll || state.selected.has(cb.value);
  });
  const selAll = $('#selAll');
  if (selAll) {
    selAll.checked = L.ids.length > 0 && picked === L.ids.length;
    selAll.indeterminate = picked > 0 && picked < L.ids.length;
  }
  const n = selectionCount();
  $('#selCount').textContent = state.matchAll ? `All ${L.total} matching leads selected` : `${n} selected`;
  ['#bulkAssign', '#bulkStatusBtn', '#bulkDelete', '#clearSel'].forEach((sel) => {
    const el = $(sel);
    if (el) el.disabled = n === 0;
  });
  const banner = $('#selBanner');
  if (state.matchAll) {
    banner.innerHTML = `All ${L.total} matching leads are selected across pages.`;
  } else if (L.ids.length && picked === L.ids.length && L.total > L.pageSize) {
    banner.innerHTML = `All ${L.ids.length} leads on this page are selected. <button class="link-btn" id="selMatching">Select all ${L.total} matching leads</button>`;
  } else {
    banner.innerHTML = '';
  }
}

async function renderLeads() {
  const L = state.leads;
  const F = L.filters;
  const params = new URLSearchParams({ page: L.page, pageSize: L.pageSize, ...activeFilters() });
  const needUsers = can('leads.assign') || can('leads.create');
  const [res, users] = await Promise.all([api(`/leads?${params}`), needUsers ? loadUsers() : []]);
  const pages = Math.max(1, Math.ceil(res.total / L.pageSize));
  L.total = res.total;
  L.ids = res.data.map((l) => l.id);
  const advancedCount = Object.keys(activeFilters()).filter((k) => k !== 'search').length;
  const showBulk = canBulk();
  const colspan = showBulk ? 11 : 10;

  $('#main').innerHTML = `
    <div class="toolbar">
      <h2>Leads <span class="muted">(${res.total})</span></h2>
      <input id="search" placeholder="Search name, email, number, ID" value="${esc(F.search || '')}">
      <select id="statusFilter"><option value="">All statuses</option>
        ${STATUSES.map((s) => `<option value="${esc(s)}" ${F.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
      </select>
      <select id="pageSize" title="Leads per page">
        ${PAGE_SIZES.map((n) => `<option value="${n}" ${L.pageSize === n ? 'selected' : ''}>${n} per page</option>`).join('')}
      </select>
      ${can('leads.create') ? '<button class="btn primary" id="newLead">New lead</button>' : ''}
      ${can('leads.import') ? '<label class="btn">Import<input type="file" id="importFile" accept=".csv,.xlsx,.xls" hidden></label>' : ''}
      ${can('leads.export') ? '<button class="btn" data-export="csv">Export CSV</button><button class="btn" data-export="xlsx">Export Excel</button>' : ''}
    </div>
    <details class="filters" ${advancedCount ? 'open' : ''}>
      <summary>Advanced filters${advancedCount ? ` (${advancedCount} active)` : ''}</summary>
      <div class="filter-grid">
        <label>Status<select id="fStatus"><option value="">Any status</option>
          ${STATUSES.map((s) => `<option value="${esc(s)}" ${F.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}
        </select></label>
        ${can('leads.assign') ? `<label>Owner<select id="fOwner"><option value="">Any owner</option>
          ${users.map((u) => `<option value="${u.id}" ${F.ownerId === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
        </select></label>` : ''}
        <label>Campaign<input id="fCampaign" value="${esc(F.campaign || '')}"></label>
        <label>Affiliate<input id="fAffiliate" value="${esc(F.affiliate || '')}"></label>
        <label>Source<input id="fSource" value="${esc(F.source || '')}"></label>
        <label>Country<input id="fCountry" value="${esc(F.country || '')}"></label>
        <label>Created from<input type="date" id="fFrom" value="${esc(F.createdFrom || '')}"></label>
        <label>Created to<input type="date" id="fTo" value="${esc(F.createdTo || '')}"></label>
        <label>Origin<select id="fOrigin"><option value="">All leads</option>
          <option value="imported" ${F.origin === 'imported' ? 'selected' : ''}>Imported from file</option>
        </select></label>
      </div>
      <div class="filter-actions">
        <button class="btn primary" id="applyFilters">Apply filters</button>
        <button class="btn" id="resetFilters">Reset advanced</button>
      </div>
    </details>
    ${showBulk ? `
      <div class="toolbar bulk">
        <span id="selCount"></span>
        ${can('leads.assign') ? `<select id="bulkOwner"><option value="">Assign to…</option>
          ${users.map((u) => `<option value="${u.id}">${esc(u.name)} (${ROLE_LABEL[u.role]})</option>`).join('')}
        </select>
        <button class="btn" id="bulkAssign">Assign</button>` : ''}
        ${can('leads.status') ? `<select id="bulkStatus"><option value="">Change status…</option>
          ${STATUSES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')}
        </select>
        <button class="btn" id="bulkStatusBtn">Apply status</button>` : ''}
        ${can('leads.delete') ? '<button class="btn danger" id="bulkDelete">Delete</button>' : ''}
        <button class="btn" id="clearSel">Clear selection</button>
      </div>
      <div id="selBanner" class="banner"></div>` : ''}
    <div class="table-wrap">
      <table class="grid">
        <thead><tr>
          ${showBulk ? '<th><input type="checkbox" id="selAll"></th>' : ''}
          <th>Lead ID</th><th>Name</th><th>Email</th><th>Number</th><th>Status</th><th>Fax</th>
          <th>Campaign / Affiliate</th><th>Owner</th><th>Created</th><th>Last modified</th>
        </tr></thead>
        <tbody>${res.data.length ? res.data.map(rowHtml).join('') : `<tr><td colspan="${colspan}" class="muted">No leads found.</td></tr>`}</tbody>
      </table>
    </div>
    <div class="pager">
      <button class="btn" id="prev" ${L.page <= 1 ? 'disabled' : ''}>Prev</button>
      <span>Page ${L.page} of ${pages}</span>
      <button class="btn" id="next" ${L.page >= pages ? 'disabled' : ''}>Next</button>
    </div>`;

  const go_ = (patch) => {
    Object.assign(L.filters, patch);
    L.page = 1;
    state.matchAll = null;
    reload();
  };
  $('#search').onkeydown = (e) => {
    if (e.key === 'Enter') go_({ search: e.target.value.trim() });
  };
  $('#statusFilter').onchange = (e) => go_({ status: e.target.value });
  $('#pageSize').onchange = (e) => { L.pageSize = Number(e.target.value); L.page = 1; state.matchAll = null; reload(); };
  $('#prev').onclick = () => { L.page -= 1; state.matchAll = null; reload(); };
  $('#next').onclick = () => { L.page += 1; state.matchAll = null; reload(); };
  $('#newLead')?.addEventListener('click', () => openLeadForm(null));
  $('#importFile')?.addEventListener('change', importFile);
  document.querySelectorAll('[data-export]').forEach((b) => (b.onclick = () => exportLeads(b.dataset.export)));

  const pick = { fStatus: 'status', fOwner: 'ownerId', fCampaign: 'campaign', fAffiliate: 'affiliate', fSource: 'source', fCountry: 'country', fFrom: 'createdFrom', fTo: 'createdTo', fOrigin: 'origin' };
  $('#applyFilters').onclick = () => {
    const patch = {};
    for (const [id, key] of Object.entries(pick)) if ($(`#${id}`)) patch[key] = $(`#${id}`).value.trim();
    go_(patch);
  };
  $('#resetFilters').onclick = () => {
    const patch = {};
    for (const key of Object.values(pick)) patch[key] = '';
    go_(patch);
  };

  $('tbody').onclick = (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr || e.target.closest('input, a, button')) return;
    openLead(tr.dataset.id).catch((err) => toast(err.message, 'error'));
  };

  if (showBulk) {
    $('#bulkAssign')?.addEventListener('click', bulkAssign);
    $('#bulkStatusBtn')?.addEventListener('click', bulkStatus);
    $('#bulkDelete')?.addEventListener('click', bulkDelete);
    $('#clearSel').onclick = clearSelection;
    $('#selAll').onchange = (e) => {
      leaveMatchAll();
      L.ids.forEach((id) => (e.target.checked ? state.selected.add(id) : state.selected.delete(id)));
      updateSelectionUi();
    };
    $('#selBanner').onclick = (e) => {
      if (e.target.id !== 'selMatching') return;
      state.matchAll = activeFilters();
      updateSelectionUi();
    };
    $('tbody').onchange = (e) => {
      if (!e.target.classList.contains('sel')) return;
      leaveMatchAll();
      e.target.checked ? state.selected.add(e.target.value) : state.selected.delete(e.target.value);
      updateSelectionUi();
    };
    updateSelectionUi();
  }
}

async function importFile(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const fd = new FormData();
  fd.append('file', file);
  try {
    const r = await api('/leads/import', { method: 'POST', body: fd });
    toast(`Imported ${r.created} lead(s), skipped ${r.skipped.length}.`, 'success');
    if (r.warnings.length) toast(r.warnings[0], 'warn');
    reload();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function exportLeads(format) {
  try {
    const blob = await api(`/leads/export?format=${format}`);
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: `leads.${format}` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function bulkAssign() {
  const ownerId = $('#bulkOwner').value;
  if (!ownerId) return toast('Choose an owner first', 'warn');
  if (!selectionCount()) return toast('Select at least one lead', 'warn');
  try {
    const r = await api('/leads/assign', { body: { ...bulkTarget(), ownerId } });
    toast(`Assigned ${r.updated} lead(s)${r.skipped ? `, ${r.skipped} outside your scope` : ''}.`, 'success');
    afterBulk();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function bulkStatus() {
  const status = $('#bulkStatus').value;
  if (!status) return toast('Choose a status first', 'warn');
  if (!selectionCount()) return toast('Select at least one lead', 'warn');
  try {
    const r = await api('/leads/bulk/status', { body: { ...bulkTarget(), status } });
    toast(`Status set to "${status}" on ${r.updated} lead(s).`, 'success');
    afterBulk();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function bulkDelete() {
  const n = selectionCount();
  if (!n) return toast('Select at least one lead', 'warn');
  if (!confirm(`Delete ${n} lead(s)? Their notes, tasks, comments and history are removed too. This cannot be undone.`)) return;
  try {
    const r = await api('/leads/bulk/delete', { body: bulkTarget() });
    toast(`Deleted ${r.deleted} lead(s).`, 'success');
    afterBulk();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function afterBulk() {
  state.selected.clear();
  state.matchAll = null;
  reload();
}

/* ---------- modal ---------- */

function openModal(title, html, onMount) {
  closeModal();
  const m = document.createElement('div');
  m.className = 'modal-backdrop';
  m.id = 'modal';
  m.innerHTML = `<div class="modal"><header><h3>${esc(title)}</h3><button class="btn" data-close>Close</button></header><div class="modal-body">${html}</div></div>`;
  m.addEventListener('click', (e) => {
    if (e.target === m || e.target.dataset.close !== undefined) closeModal();
  });
  document.body.appendChild(m);
  onMount?.(m.querySelector('.modal-body'));
}

function closeModal() {
  document.getElementById('modal')?.remove();
}

const formBody = (form) => {
  const body = {};
  for (const [k, v] of new FormData(form)) {
    if (k === 'ownerId' && v === '') continue;
    body[k] = v === '' ? null : v;
  }
  return body;
};

/* ---------- lead form ---------- */

function openLeadForm(lead) {
  const isNew = !lead;
  const owners = state.users.filter((u) => u.status === 'active');
  const ownerField = isNew && can('leads.create')
    ? `<label>Owner<select name="ownerId"><option value="">Me</option>
        ${owners.map((u) => `<option value="${u.id}">${esc(u.name)} (${ROLE_LABEL[u.role]})</option>`).join('')}
       </select></label>` : '';
  const html = `
    <form id="leadForm" class="form-grid">
      ${LEAD_FIELDS.map(([k, label, type]) => `
        <label>${label}<input name="${k}" type="${type || 'text'}" value="${esc(lead?.[k] || '')}" ${k === 'firstName' ? 'required' : ''}></label>`).join('')}
      ${ownerField}
    </form>
    <div class="modal-footer"><button class="btn primary" form="leadForm" type="submit">Save</button></div>`;

  openModal(isNew ? 'New lead' : `Edit ${lead.leadNo}`, html, () => {
    $('#leadForm').onsubmit = async (e) => {
      e.preventDefault();
      const body = formBody(e.target);
      try {
        if (isNew) await api('/leads', { body });
        else await api(`/leads/${lead.id}`, { method: 'PATCH', body });
        toast('Saved', 'success');
        if (isNew) { closeModal(); reload(); } else { await openLead(lead.id); reload(); }
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}

/* ---------- lead detail ---------- */

const feedItem = (author, at, text) => `
  <div class="feed-item">
    <div class="meta"><b>${esc(author)}</b><span class="muted">${fmtDate(at)}</span></div>
    <div>${esc(text).replace(/\n/g, '<br>')}</div>
  </div>`;

const composer = (label) => `
  <form class="composer" data-kind="${label}">
    <textarea name="body" required maxlength="5000" placeholder="Write a ${label}…"></textarea>
    <button class="btn primary" type="submit">Add ${label}</button>
  </form>`;

async function openLead(id, startTab = 'Overview') {
  const d = await api(`/leads/${id}`);
  const l = d.lead;
  const digits = (n) => String(n || '').replace(/\D/g, '');
  const tabs = ['Overview', 'Comments', 'Notes', 'Tasks', 'History'];
  const idx = state.view === 'leads' ? state.leads.ids.indexOf(l.id) : -1;
  const navHtml = idx < 0 ? '' : `
    <span class="lead-nav">
      <button class="btn" id="prevLead" ${idx > 0 ? '' : 'disabled'}>&larr; Previous</button>
      <button class="btn" id="nextLead" ${idx < state.leads.ids.length - 1 ? '' : 'disabled'}>Next &rarr;</button>
    </span>`;

  openModal(`${l.leadNo} · ${l.name}`, `
    <div class="lead-head">
      ${navHtml}
      <span class="badge s-${esc(l.status)}">${esc(l.status)}</span>
      ${l.phone ? `<a class="btn" href="tel:${esc(l.phone)}">Call</a>` : ''}
      ${(l.whatsapp || l.phone) ? `<a class="btn" target="_blank" rel="noopener" href="https://wa.me/${digits(l.whatsapp || l.phone)}">WhatsApp</a>` : ''}
    </div>
    <div class="tabs">${tabs.map((t) => `<button class="tabbtn" data-tab="${t}">${t}</button>`).join('')}</div>
    <div id="tabBody"></div>`, (root) => {
    root.querySelectorAll('.tabbtn').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
    $('#prevLead')?.addEventListener('click', () => openLead(state.leads.ids[idx - 1]).catch((e) => toast(e.message, 'error')));
    $('#nextLead')?.addEventListener('click', () => openLead(state.leads.ids[idx + 1]).catch((e) => toast(e.message, 'error')));
    showTab(startTab);
  });

  function showTab(name) {
    const body = $('#tabBody');
    document.querySelectorAll('.tabbtn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));

    if (name === 'Overview') {
      const rows = [
        ['Email', l.email], ['Number', l.phone], ['WhatsApp', l.whatsapp], ['Fax', l.fax],
        ['Company', l.company], ['Country', l.country], ['City', l.city], ['Source', l.source],
        ['Campaign', l.campaign], ['Affiliate', l.affiliate], ['Owner', l.ownerName],
        ['Created by', d.createdByName], ['Created', fmtDate(l.createdAt)], ['Last modified', fmtDate(l.updatedAt)],
      ];
      body.innerHTML = `
        <dl class="details">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v || '-')}</dd>`).join('')}</dl>
        <div class="actions">
          ${can('leads.status') ? `<label>Status<select id="statusSel">${STATUSES.map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select></label>` : ''}
          ${can('leads.edit') ? '<button class="btn" id="editLead">Edit</button>' : ''}
          ${can('leads.delete') ? '<button class="btn danger" id="deleteLead">Delete</button>' : ''}
        </div>`;
      $('#statusSel')?.addEventListener('change', async (e) => {
        try {
          await api(`/leads/${l.id}/status`, { method: 'PATCH', body: { status: e.target.value } });
          toast('Status updated', 'success');
          await openLead(l.id, 'Overview');
          reload();
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#editLead')?.addEventListener('click', () => openLeadForm(l));
      $('#deleteLead')?.addEventListener('click', async () => {
        if (!confirm(`Delete lead ${l.leadNo}?`)) return;
        try {
          await api(`/leads/${l.id}`, { method: 'DELETE' });
          toast('Lead deleted', 'success');
          closeModal();
          reload();
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (name === 'Comments' || name === 'Notes') {
      const isComment = name === 'Comments';
      const allowed = isComment ? can('leads.comment') : can('leads.note');
      const items = isComment ? d.comments : d.notes;
      body.innerHTML = `
        ${allowed ? composer(isComment ? 'comment' : 'note') : ''}
        <div class="feed">${items.map((i) => feedItem(i.authorName, i.createdAt, i.body)).join('') || '<p class="muted">Nothing yet.</p>'}</div>`;
      body.querySelector('.composer')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = e.target.body.value.trim();
        if (!text) return;
        try {
          await api(`/leads/${l.id}/${isComment ? 'comments' : 'notes'}`, { body: { body: text } });
          await openLead(l.id, name);
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (name === 'Tasks') {
      body.innerHTML = `
        ${can('tasks.manage') ? `
          <form class="form-grid" id="taskForm">
            <label>Title<input name="title" required maxlength="255"></label>
            <label>Due<input name="dueAt" type="datetime-local" required></label>
            <label>Remind at<input name="remindAt" type="datetime-local"></label>
            <label class="wide">Description<textarea name="description"></textarea></label>
            <div class="wide"><button class="btn primary" type="submit">Create task</button></div>
          </form>` : ''}
        <div class="feed">${d.tasks.map((t) => `
          <div class="feed-item">
            <div class="meta"><b>${esc(t.title)}</b><span class="badge">${esc(t.status)}</span></div>
            <div class="muted small">Due ${fmtDate(t.dueAt)}${t.remindAt ? ` · Reminder ${fmtDate(t.remindAt)}` : ''}</div>
            ${t.description ? `<div>${esc(t.description)}</div>` : ''}
          </div>`).join('') || '<p class="muted">No tasks.</p>'}
        </div>`;
      $('#taskForm')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        const body = { title: f.get('title'), dueAt: new Date(f.get('dueAt')).toISOString() };
        if (f.get('description')) body.description = f.get('description');
        if (f.get('remindAt')) body.remindAt = new Date(f.get('remindAt')).toISOString();
        try {
          await api(`/leads/${l.id}/tasks`, { body });
          toast('Task created', 'success');
          await openLead(l.id, 'Tasks');
        } catch (err) { toast(err.message, 'error'); }
      });
    }

    if (name === 'History') {
      body.innerHTML = `<div class="feed">${d.history.map((h) =>
        feedItem(h.actorName, h.createdAt, `${h.action.replace(/_/g, ' ')} ${h.details ? JSON.stringify(h.details) : ''}`)).join('') || '<p class="muted">No history.</p>'}</div>`;
    }
  }
}

/* ---------- calendar & tasks ---------- */

async function renderCalendar() {
  const tasks = await api('/tasks');
  const groups = {};
  tasks.forEach((t) => {
    const day = new Date(t.dueAt).toLocaleDateString();
    (groups[day] ??= []).push(t);
  });
  const days = Object.entries(groups);
  $('#main').innerHTML = `
    <h2>Calendar & tasks</h2>
    ${days.length ? days.map(([day, items]) => `
      <section class="card">
        <h3>${day}</h3>
        ${items.map((t) => `
          <div class="task-row ${esc(t.status)}">
            <input type="checkbox" data-task="${t.id}" ${t.status === 'done' ? 'checked' : ''} style="width:auto">
            <div class="grow">
              <b>${esc(t.title)}</b>
              <span class="muted">· ${new Date(t.dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${esc(t.leadNo)} ${esc(t.leadName)}</span>
            </div>
            <button class="btn small" data-open="${t.leadId}">Open lead</button>
          </div>`).join('')}
      </section>`).join('') : '<p class="muted">No tasks yet. Create one from a lead.</p>'}`;

  document.querySelectorAll('[data-task]').forEach((cb) => (cb.onchange = async () => {
    try {
      await api(`/tasks/${cb.dataset.task}`, { method: 'PATCH', body: { status: cb.checked ? 'done' : 'open' } });
      renderCalendar();
    } catch (err) { toast(err.message, 'error'); }
  }));
  document.querySelectorAll('[data-open]').forEach((b) => (b.onclick = () => openLead(b.dataset.open).catch((e) => toast(e.message, 'error'))));
}

function startReminders() {
  stopReminders();
  if (!can('tasks.manage')) return;
  const poll = async () => {
    try {
      const due = await api('/tasks/reminders');
      due.forEach((t) => toast(`Reminder: ${t.title} (${t.leadNo} ${t.leadName})`, 'warn'));
    } catch { /* ignore transient errors */ }
  };
  poll();
  state.reminderTimer = setInterval(poll, 60000);
}

function stopReminders() {
  if (state.reminderTimer) clearInterval(state.reminderTimer);
  state.reminderTimer = null;
}

/* ---------- users ---------- */

const parentCandidates = (role) => state.users.filter((u) => u.role === PARENT_ROLE[role] && u.status === 'active');

async function renderUsers() {
  const users = await loadUsers(true);
  const ids = new Set(users.map((u) => u.id));
  const roots = users.filter((u) => !u.parentId || !ids.has(u.parentId));
  const children = (pid) => users.filter((u) => u.parentId === pid);
  const node = (u) => `
    <li>
      <div class="node">
        <b>${esc(u.name)}</b>
        <span class="badge">${ROLE_LABEL[u.role]}</span>
        <span class="muted">${esc(u.email)}</span>
        ${u.status !== 'active' ? '<span class="badge s-lost">inactive</span>' : ''}
        ${can('users.manage') && u.role !== 'super_admin' ? `<button class="btn small" data-edit="${u.id}">Edit</button>` : ''}
      </div>
      ${children(u.id).length ? `<ul>${children(u.id).map(node).join('')}</ul>` : ''}
    </li>`;

  $('#main').innerHTML = `
    <div class="toolbar">
      <h2>Users</h2>
      ${can('users.manage') ? '<button class="btn primary" id="addUser">Add user</button>' : ''}
    </div>
    <section class="card tree">
      ${roots.length ? `<ul>${roots.map(node).join('')}</ul>` : '<p class="muted">No users in your team.</p>'}
    </section>`;

  $('#addUser')?.addEventListener('click', () => openUserForm(null));
  document.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => {
    openUserForm(users.find((u) => u.id === b.dataset.edit));
  }));
}

function openUserForm(u) {
  const isNew = !u;
  const roleOptions = Object.keys(PARENT_ROLE).filter((r) => parentCandidates(r).length > 0);
  const parentOptions = (role, selected) => parentCandidates(role)
    .map((p) => `<option value="${p.id}" ${p.id === selected ? 'selected' : ''}>${esc(p.name)} (${ROLE_LABEL[p.role]})</option>`)
    .join('');
  const initialRole = u?.role ?? roleOptions[0];
  const showParent = initialRole && initialRole !== 'super_admin';

  const html = `
    <form id="userForm" class="form-grid">
      <label>Name<input name="name" required value="${esc(u?.name || '')}"></label>
      <label>Email<input name="email" type="email" required value="${esc(u?.email || '')}"></label>
      <label>Number<input name="phone" value="${esc(u?.phone || '')}"></label>
      <label>${isNew ? 'Password (min 8)' : 'New password (optional)'}<input name="password" type="password" minlength="8" ${isNew ? 'required' : ''}></label>
      ${isNew ? `
        <label>Role<select name="role">${roleOptions.map((r) => `<option value="${r}">${ROLE_LABEL[r]}</option>`).join('')}</select></label>` : ''}
      ${showParent ? `
        <label>Reports to<select name="parentId">${parentOptions(initialRole, u?.parentId)}</select></label>` : ''}
      ${!isNew ? `
        <label>Status<select name="status">
          <option value="active" ${u.status === 'active' ? 'selected' : ''}>active</option>
          <option value="inactive" ${u.status !== 'active' ? 'selected' : ''}>inactive</option>
        </select></label>` : ''}
    </form>
    <div class="modal-footer">
      ${!isNew ? '<button class="btn danger" id="deleteUser" type="button">Delete</button>' : ''}
      <button class="btn primary" form="userForm" type="submit">Save</button>
    </div>`;

  openModal(isNew ? 'Add user' : `Edit ${u.name}`, html, () => {
    const form = $('#userForm');
    form.role?.addEventListener('change', () => {
      form.parentId.innerHTML = parentOptions(form.role.value);
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const body = formBody(form);
      if (!body.password) delete body.password;
      try {
        if (isNew) await api('/users', { body });
        else {
          delete body.role;
          await api(`/users/${u.id}`, { method: 'PATCH', body });
        }
        toast('Saved', 'success');
        closeModal();
        renderUsers();
      } catch (err) { toast(err.message, 'error'); }
    };
    $('#deleteUser')?.addEventListener('click', async () => {
      if (!confirm(`Delete ${u.name}? Their leads move to their manager.`)) return;
      try {
        await api(`/users/${u.id}`, { method: 'DELETE' });
        toast('User deleted', 'success');
        closeModal();
        renderUsers();
      } catch (err) { toast(err.message, 'error'); }
    });
  });
}

boot();
