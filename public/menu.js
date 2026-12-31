'use strict';

const $ = (id) => document.getElementById(id);
const tbody = $('menuBody');
const form = $('mealForm');
let menuItems = [];
let activeFilter = 'all';
let searchTerm = '';

function setAvailabilityLabel(checkbox) {
  const pill = checkbox._pill;
  if (!pill) return;
  const available = checkbox.checked;
  pill.textContent = available ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${available ? 'on' : 'off'}`;
}

function rowFor(item) {
  const tr = document.createElement('tr');

  // Meal identity
  const mealTd = document.createElement('td');
  const meal = document.createElement('div');
  meal.className = 'meal';
  const avatar = document.createElement('div');
  avatar.className = 'meal-avatar';
  avatar.textContent = item.name.charAt(0).toUpperCase();
  if (item.image_url) {
    const img = document.createElement('img');
    img.className = 'meal-img';
    img.src = item.image_url;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('error', () => img.remove(), { once: true });
    avatar.appendChild(img);
  }
  const info = document.createElement('div');
  const name = document.createElement('div');
  name.className = 'meal-name';
  name.textContent = item.name;
  const id = document.createElement('div');
  id.className = 'id-text';
  id.textContent = `#${item.id}`;
  info.append(name, id);
  meal.append(avatar, info);
  mealTd.appendChild(meal);
  tr.appendChild(mealTd);

  tr.appendChild(cell(formatMoney(item.price), 'num price'));

  // Availability switch
  const td = document.createElement('td');
  const wrap = document.createElement('div');
  wrap.className = 'availability';
  const label = document.createElement('label');
  label.className = 'switch';
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = item.is_available;
  checkbox.setAttribute('aria-label', `Available: ${item.name}`);
  checkbox.addEventListener('change', () => toggleAvailability(item, checkbox));
  const slider = document.createElement('span');
  slider.className = 'slider';
  label.append(checkbox, slider);
  const pill = document.createElement('span');
  checkbox._pill = pill;
  setAvailabilityLabel(checkbox);
  wrap.append(label, pill);
  td.appendChild(wrap);
  tr.appendChild(td);

  // Actions
  const actions = document.createElement('td');
  actions.style.textAlign = 'right';
  const group = document.createElement('div');
  group.className = 'row-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'icon-btn';
  edit.title = 'Edit meal';
  edit.textContent = '✎';
  edit.addEventListener('click', () => openEdit(item));
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'icon-btn danger';
  remove.title = 'Remove meal';
  remove.textContent = '🗑';
  remove.addEventListener('click', () => openDelete(item));
  group.append(edit, remove);
  actions.appendChild(group);
  tr.appendChild(actions);
  return tr;
}

function renderMenu() {
  const available = menuItems.filter((item) => item.is_available).length;
  $('menuChip').textContent = `${menuItems.length} ${menuItems.length === 1 ? 'meal' : 'meals'}`;
  $('menuTotals').textContent = `${available} available · ${menuItems.length - available} hidden · click ✎ to edit`;

  const visible = menuItems.filter((item) => {
    const matchesText = item.name.toLowerCase().includes(searchTerm);
    const matchesFilter = activeFilter === 'all'
      || (activeFilter === 'available' && item.is_available)
      || (activeFilter === 'hidden' && !item.is_available);
    return matchesText && matchesFilter;
  });

  tbody.replaceChildren();
  if (visible.length === 0) {
    const message = menuItems.length === 0
      ? 'No meals yet — add your first one above.'
      : 'No meals match your search or filter.';
    tbody.appendChild(emptyRow(4, '🍽️', message));
    return;
  }
  for (const item of visible) tbody.appendChild(rowFor(item));
}

async function loadMenu() {
  try {
    menuItems = await api('/api/menu/all');
    showError('');
    renderMenu();
  } catch (err) {
    tbody.replaceChildren(emptyRow(4, '⚠️', 'Could not load the menu. Is the API running?'));
    showError(`Could not load the menu: ${err.message}`);
  }
}

async function toggleAvailability(item, checkbox) {
  const next = checkbox.checked;
  checkbox.disabled = true;
  try {
    const updated = await api(`/api/menu/${item.id}/available`, {
      method: 'PATCH',
      body: JSON.stringify({ is_available: next }),
    });
    item.is_available = updated.is_available;
    showToast(`${item.name} is now ${next ? 'available' : 'hidden'}`);
    showError('');
    renderMenu();
  } catch (err) {
    checkbox.checked = !next;
    setAvailabilityLabel(checkbox);
    showToast(err.message, 'error');
  } finally {
    checkbox.disabled = false;
  }
}

function openEdit(item) {
  $('editId').value = item.id;
  $('editName').value = item.name;
  $('editPrice').value = item.price;
  $('editImage').value = item.image_url || '';
  $('editAvailable').checked = item.is_available;
  const pill = $('editAvailLabel');
  pill.textContent = item.is_available ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${item.is_available ? 'on' : 'off'}`;
  openModal('editModal');
}

function openDelete(item) {
  $('deleteName').textContent = item.name;
  $('deleteConfirmBtn').dataset.id = item.id;
  openModal('deleteModal');
}

$('editAvailable').addEventListener('change', (event) => {
  const pill = $('editAvailLabel');
  pill.textContent = event.target.checked ? 'Available' : 'Hidden';
  pill.className = `avail-pill ${event.target.checked ? 'on' : 'off'}`;
});

$('editForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = $('editId').value;
  const name = $('editName').value.trim();
  const price = Number($('editPrice').value);
  if (!name || !Number.isFinite(price) || price < 0) {
    showToast('Enter a name and a valid price', 'error');
    return;
  }
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api(`/api/menu/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        name,
        price,
        is_available: $('editAvailable').checked,
        image_url: $('editImage').value.trim(),
      }),
    });
    closeModal('editModal');
    showToast(`${name} updated`);
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('deleteConfirmBtn').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const id = button.dataset.id;
  button.disabled = true;
  try {
    await api(`/api/menu/${id}`, { method: 'DELETE' });
    closeModal('deleteModal');
    showToast('Meal removed from the menu');
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  const name = form.name.value.trim();
  const price = Number(form.price.value);
  if (!name || !Number.isFinite(price) || price < 0) {
    showToast('Enter a name and a valid price', 'error');
    return;
  }
  button.disabled = true;
  try {
    await api('/api/menu', {
      method: 'POST',
      body: JSON.stringify({
        name,
        price,
        is_available: true,
        image_url: form.image.value.trim(),
      }),
    });
    form.reset();
    $('name').focus();
    showToast(`${name} added to the menu`);
    await loadMenu();
  } catch (err) {
    showToast(err.message, 'error');
  } finally {
    button.disabled = false;
  }
});

$('menuSearch').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim().toLowerCase();
  renderMenu();
});

$('menuFilters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  activeFilter = button.dataset.filter;
  $('menuFilters').querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === button));
  renderMenu();
});

$('refreshBtn').addEventListener('click', loadMenu);
loadMenu();
