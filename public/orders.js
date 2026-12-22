'use strict';

const $ = (id) => document.getElementById(id);
const tbody = $('ordersBody');
const NEXT_STATUS = { Pending: 'Preparing', Preparing: 'Ready' };
const BUTTON_CLASS = { Pending: 'btn-blue', Preparing: 'btn-green' };
let orders = [];
let searchTerm = '';
let activeFilter = 'all';

function updateStats() {
  const count = (status) => orders.filter((o) => o.status === status).length;
  $('countPending').textContent = count('Pending');
  $('countPreparing').textContent = count('Preparing');
  $('countReady').textContent = count('Ready');
  $('countTotal').textContent = orders.length;
}

/** Three explicit status choices; the current one is highlighted. */
function statusOptions(order) {
  const control = document.createElement('div');
  control.className = 'status-control';
  STAGES.forEach((stage) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `status-option ${order.status === stage ? 'active' : ''}`;
    button.textContent = stage;
    button.title = `Set order #${order.id} to ${stage}`;
    button.disabled = order.status === stage;
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      setStatus(order, stage, button);
    });
    control.appendChild(button);
  });
  return control;
}

function actionButton(order) {
  const wrap = document.createElement('div');
  wrap.className = 'row-status-actions';

  const next = NEXT_STATUS[order.status];
  if (next) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `btn btn-small ${BUTTON_CLASS[order.status]}`;
    button.textContent = order.status === 'Pending' ? 'Start preparing' : 'Mark ready';
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      advance(order, button);
    });
    wrap.appendChild(button);
  } else {
    const done = document.createElement('span');
    done.className = 'btn btn-small btn-done';
    done.textContent = '✓ Completed';
    wrap.appendChild(done);
  }

  wrap.appendChild(statusOptions(order));
  return wrap;
}

function rowFor(order) {
  const tr = document.createElement('tr');
  tr.className = 'clickable';
  tr.title = 'Click for order details';
  tr.addEventListener('click', () => openDetail(order));
  tr.appendChild(cell(`#${order.id}`, 'num muted'));
  tr.appendChild(cell(order.customer_name));
  tr.appendChild(cell(order.item_name));
  tr.appendChild(cell(order.quantity, 'num'));
  tr.appendChild(cell(formatMoney(order.total_price), 'num price'));
  tr.appendChild(statusCell(order));
  tr.appendChild(cell(formatTime(order.created_at), 'muted nowrap'));

  const actionTd = document.createElement('td');
  actionTd.style.textAlign = 'right';
  actionTd.appendChild(actionButton(order));
  tr.appendChild(actionTd);
  return tr;
}

function renderOrders() {
  updateStats();
  const visible = orders.filter((order) => {
    const haystack = `${order.id} ${order.customer_name} ${order.item_name}`.toLowerCase();
    const matchesText = haystack.includes(searchTerm);
    const matchesFilter = activeFilter === 'all' || order.status === activeFilter;
    return matchesText && matchesFilter;
  });

  tbody.replaceChildren();
  if (visible.length === 0) {
    const message = orders.length === 0
      ? 'No orders yet. New orders from the customer app will land here.'
      : 'No orders match your search or filter.';
    tbody.appendChild(emptyRow(8, '🔔', message));
    return;
  }
  for (const order of visible) tbody.appendChild(rowFor(order));
}

async function loadOrders() {
  try {
    orders = await api('/api/orders');
    showError('');
    renderOrders();
    if (!$('detailModal').hidden) {
      const current = orders.find((o) => o.id === Number($('detailAdvance').dataset.id));
      if (current) fillDetail(current);
    }
  } catch (err) {
    tbody.replaceChildren(emptyRow(8, '⚠️', 'Could not load orders. Is the API running?'));
    showError(`Could not load orders: ${err.message}`);
  }
}

/** Set an order to any status — the core vendor action. */
async function setStatus(order, status, button) {
  if (order.status === status) return;
  if (button) button.disabled = true;
  try {
    await api(`/api/orders/${order.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    showToast(`Order #${order.id} → ${status}`);
    await loadOrders();
  } catch (err) {
    if (button) button.disabled = false;
    showToast(err.message, 'error');
  }
}

async function advance(order, button) {
  const next = NEXT_STATUS[order.status];
  if (next) await setStatus(order, next, button);
}

function fillDetail(order) {
  $('detailTitle').textContent = `Order #${order.id}`;
  $('detailSubtitle').textContent = `Placed ${formatTime(order.created_at)}`;
  $('detailCustomer').textContent = order.customer_name;
  $('detailItem').textContent = order.item_name;
  $('detailQty').textContent = String(order.quantity);
  $('detailTotal').textContent = formatMoney(order.total_price);
  $('detailPlaced').textContent = formatTime(order.created_at);
  $('detailStatus').replaceChildren(statusBadge(order.status));

  const timeline = $('detailTimeline');
  timeline.replaceChildren();
  const index = STAGES.indexOf(order.status);
  STAGES.forEach((stage, i) => {
    const step = document.createElement('div');
    step.className = `timeline-step ${i < index ? 'done' : i === index ? 'current' : 'future'}`;
    const dot = document.createElement('div');
    dot.className = 'dot';
    dot.textContent = i < index ? '✓' : String(i + 1);
    const body = document.createElement('div');
    const label = document.createElement('div');
    label.className = 'step-label';
    label.textContent = stage;
    const time = document.createElement('div');
    time.className = 'step-time';
    time.textContent = i < index ? 'Completed' : i === index ? 'In progress' : 'Upcoming';
    body.append(label, time);
    step.append(dot, body);
    timeline.appendChild(step);
  });

  // Explicit Pending / Preparing / Ready buttons inside the detail view.
  $('detailStatusControl').replaceChildren(statusOptions(order));

  const advanceButton = $('detailAdvance');
  advanceButton.dataset.id = order.id;
  const next = NEXT_STATUS[order.status];
  advanceButton.disabled = !next;
  advanceButton.textContent = next ? `Move to ${next} →` : '✓ Order complete';
}

function openDetail(order) {
  fillDetail(order);
  openModal('detailModal');
}

function exportCsv() {
  if (orders.length === 0) {
    showToast('No orders to export', 'error');
    return;
  }
  const rows = [['id', 'customer_name', 'item_id', 'item_name', 'quantity', 'total_price', 'status', 'created_at']];
  for (const o of orders) {
    rows.push([o.id, o.customer_name, o.item_id, o.item_name, o.quantity, o.total_price, o.status, o.created_at]);
  }
  const csv = rows.map((row) => row.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `kitchen-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
  showToast(`Exported ${orders.length} orders`);
}

$('orderSearch').addEventListener('input', (event) => {
  searchTerm = event.target.value.trim().toLowerCase();
  renderOrders();
});

$('orderFilters').addEventListener('click', (event) => {
  const button = event.target.closest('[data-filter]');
  if (!button) return;
  activeFilter = button.dataset.filter;
  $('orderFilters').querySelectorAll('.filter-btn').forEach((b) => b.classList.toggle('active', b === button));
  renderOrders();
});

$('detailAdvance').addEventListener('click', (event) => {
  const id = Number(event.currentTarget.dataset.id);
  const order = orders.find((o) => o.id === id);
  if (order) advance(order, event.currentTarget);
});

$('refreshBtn').addEventListener('click', loadOrders);
$('exportBtn').addEventListener('click', exportCsv);

setInterval(() => {
  if (document.visibilityState === 'visible') loadOrders();
}, 15000);

document.addEventListener('visibilitychange', () => {
  const active = document.visibilityState === 'visible';
  $('liveDot').classList.toggle('paused', !active);
  $('headerDot').classList.toggle('paused', !active);
  $('sidebarStatus').textContent = active ? 'System online' : 'Paused';
  $('liveText').textContent = active ? 'Live · auto-refresh' : 'Paused · tab inactive';
});

loadOrders();
