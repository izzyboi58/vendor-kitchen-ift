'use strict';

const $ = (id) => document.getElementById(id);

function lastSevenDays() {
  const now = new Date();
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

function renderBars(container, items, labelFor, valueFor, colorClass) {
  container.replaceChildren();
  if (items.length === 0) {
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = 'No data yet — this fills up as orders come in.';
    container.appendChild(p);
    return;
  }
  const max = Math.max(...items.map(valueFor), 1);
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'bar-item';
    const name = document.createElement('span');
    name.className = 'bar-name';
    name.textContent = labelFor(item);
    const value = document.createElement('span');
    value.className = 'bar-value';
    value.textContent = valueFor(item).toLocaleString();
    const track = document.createElement('div');
    track.className = 'bar-track';
    const fill = document.createElement('div');
    fill.className = `bar-fill ${colorClass || ''}`.trim();
    fill.style.width = `${(valueFor(item) / max) * 100}%`;
    track.appendChild(fill);
    row.append(name, value, track);
    container.appendChild(row);
  }
}

async function loadAnalytics() {
  try {
    const stats = await api('/api/stats');
    showError('');

    $('anaRevenue').textContent = formatMoney(stats.revenue.total);
    $('anaOrders').textContent = stats.orders.total;
    $('anaAverage').textContent = formatMoney(stats.revenue.average);
    const rate = stats.orders.total ? Math.round((stats.orders.ready / stats.orders.total) * 100) : 0;
    $('anaCompletion').textContent = `${rate}%`;

    const total = Math.max(1, stats.orders.total);
    const p1 = (stats.orders.pending / total) * 100;
    const p2 = p1 + (stats.orders.preparing / total) * 100;
    $('distributionDonut').style.setProperty('--p1', `${p1}%`);
    $('distributionDonut').style.setProperty('--p2', `${p2}%`);
    $('donutTotal').textContent = stats.orders.total;
    $('legendPending').textContent = stats.orders.pending;
    $('legendPreparing').textContent = stats.orders.preparing;
    $('legendReady').textContent = stats.orders.ready;

    // 7-day volume, including days with no orders
    const byDay = new Map(stats.daily.map((d) => [d.day, d.orders]));
    const revenueByDay = new Map(stats.daily.map((d) => [d.day, d.revenue]));
    const days = lastSevenDays();
    const trend = $('trendBars');
    trend.replaceChildren();
    const maxOrders = Math.max(1, ...days.map((d) => byDay.get(d) || 0));
    for (const day of days) {
      const count = byDay.get(day) || 0;
      const col = document.createElement('div');
      col.className = 'trend-col';
      const value = document.createElement('span');
      value.className = 'trend-value';
      value.textContent = count;
      const bar = document.createElement('div');
      bar.className = `trend-bar ${count === 0 ? 'zero' : ''}`;
      bar.style.height = count ? `${Math.max(8, (count / maxOrders) * 70)}%` : '3px';
      bar.title = `${day}: ${count} order${count === 1 ? '' : 's'}`;
      const label = document.createElement('span');
      label.className = 'trend-label';
      label.textContent = new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' });
      col.append(value, bar, label);
      trend.appendChild(col);
    }

    renderBars($('analyticsTopItems'), stats.topItems, (i) => i.item_name, (i) => Math.round(i.revenue), '');
    renderBars(
      $('revenueBars'),
      days.map((day) => ({ day, revenue: Math.round(revenueByDay.get(day) || 0) })),
      (i) => new Date(`${i.day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
      (i) => i.revenue,
      'green'
    );
  } catch (err) {
    showError(`Could not load analytics: ${err.message}`);
  }
}

$('refreshBtn').addEventListener('click', loadAnalytics);
loadAnalytics();
