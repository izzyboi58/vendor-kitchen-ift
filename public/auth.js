'use strict';

/* ============================================================
   Vendor Kitchen — auth layer (Supabase Auth)
   ------------------------------------------------------------
   • loads config from GET /api/auth/config
   • creates the shared Supabase client (email/password + Google)
   • GUARDS every page that includes this file: no session →
     redirected to /login before any data loads
   • renders the signed-in chip (email + sign out) in the sidebar

   Pages that must NOT be guarded (login, reset password) set
   window.VK_NO_GUARD = true BEFORE loading this file.
   ============================================================ */

window.VKAuth = (function () {
  const GUARD = !window.VK_NO_GUARD;

  let client = null;
  let config = { configured: false };
  let session = null;

  let resolveReady;
  const ready = new Promise((resolve) => { resolveReady = resolve; });

  /* ---------- page visibility while auth resolves ---------- */
  function showPage() {
    document.documentElement.classList.remove('auth-pending');
  }

  /* ---------- redirects ---------- */
  function loginUrl(reason) {
    const params = new URLSearchParams();
    const next = location.pathname + location.search;
    if (next && next !== '/' && !location.pathname.startsWith('/login')) {
      params.set('next', next);
    }
    if (reason) params.set('reason', reason);
    const qs = params.toString();
    return '/login' + (qs ? '?' + qs : '');
  }

  function goLogin(reason) {
    location.replace(loginUrl(reason));
  }

  /* ---------- Supabase client ---------- */
  async function loadConfig() {
    const res = await fetch('/api/auth/config', { headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error('config request failed (' + res.status + ')');
    return res.json();
  }

  function createClient(cfg) {
    if (!window.supabase || typeof window.supabase.createClient !== 'function') return null;
    return window.supabase.createClient(cfg.supabaseUrl, cfg.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }

  async function fetchSession() {
    if (!client) return null;
    try {
      const { data, error } = await client.auth.getSession();
      if (error) return null;
      session = data.session || null;
      return session;
    } catch {
      return null;
    }
  }

  /* ---------- sidebar chip ---------- */
  function renderChip() {
    const sidebar = document.querySelector('.sidebar');
    const foot = document.querySelector('.sidebar-foot');
    if (!sidebar || !foot || document.getElementById('authChip')) return;

    const email = (session && session.user && session.user.email) || '';
    const chip = document.createElement('div');
    chip.className = 'auth-chip';
    chip.id = 'authChip';

    const avatar = document.createElement('span');
    avatar.className = 'auth-avatar';
    avatar.textContent = (email[0] || '?').toUpperCase();

    const who = document.createElement('span');
    who.className = 'auth-who';
    const name = document.createElement('strong');
    name.textContent = email;
    const role = document.createElement('small');
    role.textContent = 'Signed in';
    who.append(name, role);

    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'icon-btn';
    out.title = 'Sign out';
    out.setAttribute('aria-label', 'Sign out');
    out.textContent = '⏻';
    out.addEventListener('click', () => signOut());

    chip.append(avatar, who, out);
    sidebar.insertBefore(chip, foot);
  }

  /* ---------- public actions ---------- */
  async function signOut() {
    if (client) {
      try { await client.auth.signOut(); } catch { /* already signed out */ }
    }
    location.href = '/login';
  }

  function handleUnauthorized() {
    if (location.pathname.startsWith('/login')) return;
    goLogin('expired');
  }

  /** Current (possibly refreshed) access token, or null. */
  async function accessToken() {
    const s = await fetchSession();
    return s ? s.access_token : null;
  }

  /* ---------- boot ---------- */
  async function init() {
    try {
      config = await loadConfig();
      if (config.configured) {
        client = createClient(config);
        if (client) await fetchSession();
      }
    } catch (err) {
      console.warn('[auth] initialization failed:', err.message);
      config = { configured: false };
      client = null;
      session = null;
    }

    const vendorEmail = String(config.vendorEmail || '').toLowerCase();
    const email = String((session && session.user && session.user.email) || '').toLowerCase();

    if (GUARD) {
      const wrongAccount = Boolean(config.configured && session && vendorEmail && email !== vendorEmail);

      if (config.configured && (!session || wrongAccount)) {
        if (wrongAccount) {
          // Signed in as someone who is not the vendor — sign them straight out.
          try { await client.auth.signOut(); } catch { /* ignore */ }
          goLogin('unauthorized');
          return; // stay hidden until navigation completes
        }
        goLogin(null);
        return;
      }

      showPage();
      if (session) renderChip();
    } else {
      showPage();
    }

    resolveReady({
      configured: config.configured === true,
      client,
      session,
      vendorEmail: config.vendorEmail || '',
      googleEnabled: config.googleEnabled === true,
    });
  }

  // Safety net: never leave the page hidden if auth hangs (max 10s).
  if (GUARD) setTimeout(showPage, 10000);

  init();

  return {
    ready,
    goLogin,
    signOut,
    handleUnauthorized,
    accessToken,
    getSession: fetchSession,
    isConfigured: () => config.configured === true,
    getClient: () => client,
    getConfig: () => config,
  };
})();
