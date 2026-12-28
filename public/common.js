'use strict';

/* ============================================================
   Shared helpers for every Vendor Kitchen screen
   ============================================================ */

const STAGES = ['Pending', 'Preparing', 'Ready'];

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };

  // Attach the Supabase session token when the auth layer is present.
  const auth = window.VKAuth;
  if (auth) {
    await auth.ready;
    const token = await auth.accessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    ...options,
    headers,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty response */ }

  if (res.status === 401) {
    if (auth) auth.handleUnauthorized();
    throw new Error('Please sign in to continue');
  }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

function formatMoney(value) {
  return '₦' + Number(value || 0).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function formatTime(value) {
  if (!value) return '—';
  const date = new Date(String(value).replace(' ', 'T') + 'Z');
  return Number.isNaN(date.getTime())
    ? String(value)
    : date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text == null ? '' : String(text);
  if (className) td.className = className;
  return td;
}

function emptyRow(colspan, icon, message) {
  const tr = document.createElement('tr');
  const td = document.createElement('td');
  td.colSpan = colspan;
  td.className = 'empty';
  const badge = document.createElement('span');
  badge.className = 'icon';
  badge.textContent = icon;
  td.append(badge, document.createTextNode(message));
  tr.appendChild(td);
  return tr;
}

function statusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `status-badge ${String(status).toLowerCase()}`;
  badge.textContent = status;
  return badge;
}

function progressDots(status) {
  const dots = document.createElement('div');
  dots.className = 'progress-dots';
  const index = STAGES.indexOf(status);
  STAGES.forEach((stage, i) => {
    const dot = document.createElement('i');
    dot.className = i < index ? 'done' : i === index ? 'current' : '';
    dot.title = stage;
    dots.appendChild(dot);
  });
  return dots;
}

function statusCell(order) {
  const td = document.createElement('td');
  td.append(statusBadge(order.status), progressDots(order.status));
  return td;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toasts');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3400);
}

function showError(message) {
  const banner = document.getElementById('errorBanner');
  if (!banner) return;
  if (message) {
    banner.textContent = `⚠️ ${message}`;
    banner.style.display = 'block';
  } else {
    banner.style.display = 'none';
    banner.textContent = '';
  }
}

/* ---------- Modals ---------- */
function openModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = false;
  document.body.classList.add('modal-open');
  const focusable = modal.querySelector('input, select, textarea, button');
  if (focusable) setTimeout(() => focusable.focus(), 30);
}

function closeModal(id) {
  const modal = document.getElementById(id);
  if (!modal) return;
  modal.hidden = true;
  if (!document.querySelector('.modal-backdrop:not([hidden])')) {
    document.body.classList.remove('modal-open');
  }
}

document.addEventListener('click', (event) => {
  if (event.target.classList.contains('modal-backdrop')) {
    closeModal(event.target.id);
    return;
  }
  const closer = event.target.closest('[data-close]');
  if (closer) closeModal(closer.closest('.modal-backdrop')?.id);
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.querySelectorAll('.modal-backdrop:not([hidden])').forEach((m) => closeModal(m.id));
  }
});

/* ---------- Preferences (theme, branding) ---------- */
(function initPreferences() {
  const theme = localStorage.getItem('vk.theme') === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = theme;

  const name = localStorage.getItem('vk.brand') || 'Vendor Kitchen';
  const tagline = localStorage.getItem('vk.tagline') || 'Control center';
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = name; });
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = tagline; });
  document.querySelectorAll('[data-api-host]').forEach((el) => { el.textContent = `API · ${location.host}`; });
})();

/* ---------- Mobile navigation ---------- */
(function initNavigation() {
  const toggle = document.getElementById('navToggle');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  if (!toggle || !sidebar || !backdrop) return;

  const setOpen = (open) => {
    sidebar.classList.toggle('open', open);
    backdrop.classList.toggle('show', open);
  };
  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('open')));
  backdrop.addEventListener('click', () => setOpen(false));
  sidebar.querySelectorAll('.nav a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
})();

/* ---------- Sidebar clock ---------- */
(function startClock() {
  const el = document.getElementById('clock');
  if (!el) return;
  const tick = () => {
    el.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };
  tick();
  setInterval(tick, 30000);
})();
