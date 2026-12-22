'use strict';

const $ = (id) => document.getElementById(id);
const KEYS = {
  theme: 'vk.theme', name: 'vk.brand', tagline: 'vk.tagline',
  open: 'vk.open', close: 'vk.close',
};

function syncThemeButtons() {
  document.querySelectorAll('#themeSwitch button').forEach((button) => {
    button.classList.toggle('active', button.dataset.theme === document.documentElement.dataset.theme);
  });
}

function loadPreferences() {
  $('brandInput').value = localStorage.getItem(KEYS.name) || 'Vendor Kitchen';
  $('taglineInput').value = localStorage.getItem(KEYS.tagline) || 'Control center';
  $('openTime').value = localStorage.getItem(KEYS.open) || '11:00';
  $('closeTime').value = localStorage.getItem(KEYS.close) || '22:00';
  syncThemeButtons();
}

$('themeSwitch').addEventListener('click', (event) => {
  const button = event.target.closest('[data-theme]');
  if (!button) return;
  const theme = button.dataset.theme;
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(KEYS.theme, theme);
  syncThemeButtons();
  showToast(`${theme === 'dark' ? 'Dark' : 'Light'} theme applied`);
});

$('brandSave').addEventListener('click', () => {
  const name = $('brandInput').value.trim() || 'Vendor Kitchen';
  localStorage.setItem(KEYS.name, name);
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = name; });
  showToast(`Kitchen renamed to ${name}`);
});

$('taglineSave').addEventListener('click', () => {
  const tagline = $('taglineInput').value.trim() || 'Control center';
  localStorage.setItem(KEYS.tagline, tagline);
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = tagline; });
  showToast('Tagline updated');
});

$('hoursSave').addEventListener('click', () => {
  localStorage.setItem(KEYS.open, $('openTime').value.trim() || '11:00');
  localStorage.setItem(KEYS.close, $('closeTime').value.trim() || '22:00');
  showToast('Service hours saved');
});

$('testBtn').addEventListener('click', async () => {
  const button = $('testBtn');
  button.disabled = true;
  $('healthStatus').textContent = 'Testing…';
  try {
    await api('/api/health');
    $('healthStatus').textContent = `Connected · API responding on ${location.host}`;
    showToast('API connection healthy');
  } catch (err) {
    $('healthStatus').textContent = `Offline (${err.message})`;
    showToast('Could not reach the API', 'error');
  } finally {
    button.disabled = false;
  }
});

$('resetPrefs').addEventListener('click', () => {
  Object.values(KEYS).forEach((key) => localStorage.removeItem(key));
  document.documentElement.dataset.theme = 'light';
  document.querySelectorAll('[data-brand-name]').forEach((el) => { el.textContent = 'Vendor Kitchen'; });
  document.querySelectorAll('[data-brand-tagline]').forEach((el) => { el.textContent = 'Control center'; });
  loadPreferences();
  showToast('Preferences reset to defaults');
});

loadPreferences();
$('testBtn').click();

// Show which database is backing this deployment.
api('/api').then((docs) => {
  $('dbChip').textContent = docs.database === 'hosted Postgres' ? 'Postgres' : 'SQLite';
}).catch(() => {});
