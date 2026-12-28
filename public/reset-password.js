'use strict';

/* ============================================================
   Vendor Kitchen — set a new password
   Landing page for the reset link Supabase emails out.
   The Supabase client exchanges ?code= for a recovery session
   automatically (detectSessionInUrl), then we let the user
   choose a new password via auth.updateUser().
   ============================================================ */

const $ = (id) => document.getElementById(id);

const views = { checking: $('viewChecking'), set: $('viewSet'), error: $('viewError') };

function showView(name) {
  Object.entries(views).forEach(([key, el]) => { el.hidden = key !== name; });
}

function setNotice(message, kind = 'error') {
  const el = $('setNotice');
  el.textContent = message;
  el.dataset.kind = kind;
  el.hidden = false;
}

function busy(button, isBusy, label) {
  if (isBusy) {
    button.dataset.label = button.textContent;
    button.textContent = label;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.label || button.textContent;
    button.disabled = false;
  }
}

function friendlyError(err) {
  const msg = String((err && err.message) || err || 'Something went wrong');
  if (/same as the old/i.test(msg)) {
    return 'Choose a password different from your old one.';
  }
  if (/password should be at least/i.test(msg)) {
    return 'Password must be at least 8 characters.';
  }
  if (/rate limit|too many/i.test(msg)) {
    return 'Too many attempts. Please wait a minute and try again.';
  }
  return msg;
}

/** Pull a human reason out of ?error=... params Supabase may append. */
function linkErrorReason() {
  const params = new URLSearchParams(location.search);
  const desc = params.get('error_description') || params.get('error') || '';
  if (!desc) return null;
  const text = decodeURIComponent(desc).replace(/\+/g, ' ');
  if (/otp_expired|expired/i.test(text)) return 'The reset link has expired. Request a new one.';
  if (/access_denied|not found/i.test(text)) return 'The reset link is invalid. Request a new one.';
  return text;
}

(async function start() {
  const auth = await window.VKAuth.ready;

  if (!auth.configured) {
    $('errorReason').textContent =
      'Sign-in is not configured yet on this deployment.';
    showView('error');
    return;
  }

  // The recovery session may land a beat after the client initializes —
  // give it a short window before declaring the link broken.
  let session = auth.session;
  const deadline = Date.now() + 4000;
  while (!session && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    session = await auth.getSession();
  }

  const urlProblem = linkErrorReason();

  if (!session) {
    $('errorReason').textContent = urlProblem ||
      'The reset link is invalid or has expired.';
    showView('error');
    return;
  }

  // Valid recovery session → show the form.
  showView('set');
  setTimeout(() => $('newPassword').focus(), 40);

  $('toggleNew').addEventListener('click', () => {
    const input = $('newPassword');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggleNew').textContent = showing ? '👁' : '🙈';
  });

  $('setForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    $('setNotice').hidden = true;

    const password = $('newPassword').value;
    const confirm = $('confirmPassword').value;

    if (password.length < 8) {
      setNotice('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirm) {
      setNotice('Both passwords must match.');
      return;
    }

    const btn = $('setBtn');
    busy(btn, true, 'Saving…');
    try {
      const { error } = await auth.client.auth.updateUser({ password });
      if (error) throw error;

      // Recovery session over — send them to sign in with the new password.
      try { await auth.client.auth.signOut(); } catch { /* fine */ }
      location.replace('/login?reset=sent');
    } catch (err) {
      setNotice(friendlyError(err));
      busy(btn, false);
    }
  });
})();
