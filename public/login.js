'use strict';

/* ============================================================
   Vendor Kitchen — sign-in page
   email + password · Google · forgot-password link
   ============================================================ */

const $ = (id) => document.getElementById(id);

const views = { signIn: $('viewSignIn'), forgot: $('viewForgot') };
const notice = { signIn: $('authNotice'), forgot: $('forgotNotice') };
let setupNotice = false; // dev-mode message that must survive view switches

function showView(name) {
  views.signIn.hidden = name !== 'signIn';
  views.forgot.hidden = name !== 'forgot';
  clearNotice(name);
  if (name === 'signIn' && setupNotice) setNotice('signIn', SETUP_TEXT, 'info');
  const first = name === 'signIn' ? $('email') : $('resetEmail');
  if (first) setTimeout(() => first.focus(), 30);
}

const SETUP_TEXT =
  'Sign-in is not configured yet. Add SUPABASE_URL and SUPABASE_ANON_KEY to the server environment, then reload.';

function setNotice(where, message, kind = 'error') {
  const el = notice[where];
  if (!el) return;
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
}

function clearNotice(where) {
  const el = notice[where];
  if (!el) return;
  el.hidden = true;
  el.textContent = '';
}

function busy(button, isBusy, label) {
  if (isBusy) {
    // Remember full markup (the Google button contains an SVG icon).
    if (!button.dataset.busyLabel) button.dataset.busyLabel = button.innerHTML;
    button.textContent = label;
    button.disabled = true;
  } else {
    if (button.dataset.busyLabel) button.innerHTML = button.dataset.busyLabel;
    button.disabled = false;
  }
}

/** Turn Supabase error codes into friendly copy. */
function friendlyError(err) {
  const msg = String((err && err.message) || err || 'Something went wrong');
  const code = String((err && err.code) || '');
  if (code === 'invalid_credentials' || /invalid login credentials/i.test(msg)) {
    return 'Incorrect email or password. Please try again.';
  }
  if (code === 'email_not_confirmed') {
    return 'Please confirm your email address first.';
  }
  if (/rate limit|too many requests/i.test(msg)) {
    return 'Too many attempts. Please wait a minute and try again.';
  }
  if (/network|fetch/i.test(msg)) {
    return 'Could not reach the sign-in service. Check your connection.';
  }
  return msg;
}

/* ---------- boot ---------- */
(async function start() {
  const auth = await window.VKAuth.ready;
  const params = new URLSearchParams(location.search);

  // Reason for being bounced here
  const reason = params.get('reason');
  if (reason === 'expired') {
    setNotice('signIn', 'Your session expired. Please sign in again.', 'info');
  } else if (reason === 'unauthorized') {
    setNotice('signIn', "That account isn't authorized for Vendor Kitchen.", 'error');
  } else if (params.get('reset') === 'sent') {
    setNotice('signIn', 'Password updated — sign in with your new password.', 'success');
  }

  // Already signed in → go where they were headed
  if (auth.session) {
    const next = params.get('next');
    location.replace(next && next.startsWith('/') ? next : '/');
    return;
  }

  // Auth not configured yet → explain instead of failing silently.
  // Listeners still get attached below so the page stays navigable.
  const configured = auth.configured === true && Boolean(auth.client);
  if (!configured) {
    setupNotice = true;
    setNotice('signIn', SETUP_TEXT, 'info');
    $('signInBtn').disabled = true;
    $('googleBtn').disabled = true;
    $('forgotSubmit').disabled = true;
  }

  // Google sign-in stays hidden until the provider is enabled in Supabase
  // (email/password works regardless).
  if (auth.googleEnabled !== true) {
    $('googleBtn').hidden = true;
    const divider = document.querySelector('.auth-divider');
    if (divider) divider.hidden = true;
  }

  const next = params.get('next');
  const target = next && next.startsWith('/') ? next : '/';

  /* ---------- email + password ---------- */
  $('signInForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!configured) return;
    clearNotice('signIn');

    const email = $('email').value.trim();
    const password = $('password').value;
    if (!email || !password) {
      setNotice('signIn', 'Enter your email and password.');
      return;
    }

    const btn = $('signInBtn');
    busy(btn, true, 'Signing in…');
    try {
      const { data, error } = await auth.client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (!data.session) throw new Error('No session returned');

      // Single-vendor rule: only the configured vendor email may enter.
      const got = String(data.session.user.email || '').toLowerCase();
      const vendor = String(auth.vendorEmail || '').toLowerCase();
      if (vendor && got !== vendor) {
        await auth.client.auth.signOut();
        setNotice('signIn', "That account isn't authorized for Vendor Kitchen.", 'error');
        busy(btn, false);
        return;
      }
      location.replace(target);
    } catch (err) {
      setNotice('signIn', friendlyError(err));
      busy(btn, false);
    }
  });

  /* ---------- password visibility ---------- */
  $('togglePassword').addEventListener('click', () => {
    const input = $('password');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('togglePassword').textContent = showing ? '👁' : '🙈';
    $('togglePassword').setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
  });

  /* ---------- Google ---------- */
  $('googleBtn').addEventListener('click', async () => {
    clearNotice('signIn');
    if (!configured) return;
    const btn = $('googleBtn');
    busy(btn, true, 'Redirecting…');
    try {
      const { error } = await auth.client.auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: location.origin + '/login' },
      });
      if (error) throw error;
      // Browser is navigating away to Google.
    } catch (err) {
      setNotice('signIn', friendlyError(err));
      busy(btn, false);
    }
  });

  /* ---------- forgot password ---------- */
  $('forgotBtn').addEventListener('click', () => {
    $('resetEmail').value = $('email').value.trim();
    showView('forgot');
  });
  $('backToSignIn').addEventListener('click', () => showView('signIn'));

  $('forgotForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!configured) return;
    clearNotice('forgot');

    const email = $('resetEmail').value.trim();
    if (!email) {
      setNotice('forgot', 'Enter your email address.');
      return;
    }

    const btn = $('forgotSubmit');
    busy(btn, true, 'Sending…');
    try {
      const { error } = await auth.client.auth.resetPasswordForEmail(email, {
        redirectTo: location.origin + '/reset-password',
      });
      if (error) throw error;
      setNotice('forgot',
        'Check your email — we sent a reset link to ' + email + '.',
        'success');
      btn.disabled = true;
    } catch (err) {
      setNotice('forgot', friendlyError(err));
      busy(btn, false);
    }
  });
})();
