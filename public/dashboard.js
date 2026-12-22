'use strict';

const $ = (id) => document.getElementById(id);

async function loadDashboard() {
  try {
    const [stats, orders] = await Promise.all([api('/api/stats'), api('/api/orders')]);
    showError('');

    $('heroRevenue').textContent = formatMoney(stats.revenue.today);
    $('heroTodayOrders').textContent = stats.orders.today;
    $('heroAverage').textContent = formatMoney(stats.revenue.average);
    $('heroMenuLive').textContent = `${stats.menu.available} / ${stats.menu.total}`;

    $('dashPending').textContent = stats.orders.pending;
    $('dashPreparing').textContent = stats.orders.preparing;
    $('dashReady').textContent = stats.orders.ready;
    $('dashTotal').textContent = stats.orders.total;

    $('pipePending').textContent = stats.orders.pending;
    $('pipePreparing').textContent = stats.orders.preparing;
    $('pipeReady').textContent = stats.orders.ready;
    const max = Math.max(1, stats.orders.pending, stats.orders.preparing, stats.orders.ready);
    $('barPending').style.width = `${(stats.orders.pending / max) * 100}%`;
    $('barPreparing').style.width = `${(stats.orders.preparing / max) * 100}%`;
    $('barReady').style.width = `${(stats.orders.ready / max) * 100}%`;

    $('todayChip').textContent = '📅 ' + new Date().toLocaleDateString(undefined, {
      weekday: 'short', month: 'short', day: 'numeric',
    });

    // Recent orders
    const tbody = $('recentBody');
    tbody.replaceChildren();
    if (orders.length === 0) {
      tbody.appendChild(emptyRow(5, '🔔', 'No orders yet — they will appear as soon as a customer checks out.'));
    } else {
      for (const order of orders.slice(0, 5)) {
        const tr = document.createElement('tr');
        tr.className = 'clickable';
        tr.addEventListener('click', () => { window.location.href = '/orders'; });
        tr.appendChild(cell(`#${order.id}`, 'num muted'));
        tr.appendChild(cell(order.customer_name));
        tr.appendChild(cell(order.item_name));
        const statusTd = document.createElement('td');
        statusTd.appendChild(statusBadge(order.status));
        tr.appendChild(statusTd);
        tr.appendChild(cell(formatMoney(order.total_price), 'num price'));
        tbody.appendChild(tr);
      }
    }

    // Top items
    const list = $('topItems');
    list.replaceChildren();
    if (stats.topItems.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'hint';
      empty.textContent = 'No sales data yet. Once orders arrive, your best sellers show up here.';
      list.appendChild(empty);
    } else {
      const maxRevenue = Math.max(...stats.topItems.map((item) => item.revenue), 1);
      for (const item of stats.topItems) {
        const row = document.createElement('div');
        row.className = 'bar-item';
        const name = document.createElement('span');
        name.className = 'bar-name';
        name.textContent = item.item_name;
        const value = document.createElement('span');
        value.className = 'bar-value';
        value.textContent = formatMoney(item.revenue);
        const track = document.createElement('div');
        track.className = 'bar-track';
        const fill = document.createElement('div');
        fill.className = 'bar-fill';
        fill.style.width = `${(item.revenue / maxRevenue) * 100}%`;
        track.appendChild(fill);
        row.append(name, value, track);
        list.appendChild(row);
      }
    }
  } catch (err) {
    showError(`Could not load the overview: ${err.message}`);
  }
}

loadDashboard();
setInterval(loadDashboard, 30000);
