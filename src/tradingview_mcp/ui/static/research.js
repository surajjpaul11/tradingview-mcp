const el = id => document.getElementById(id);
const pct = value => value.toFixed(2) + '%';
const label = name => name.replace('_', ' ').toUpperCase();

function table(id, headings, rows) {
  const target = el(id);
  target.replaceChildren();
  for (const [i, values] of [headings, ...rows].entries()) {
    const row = target.insertRow();
    for (const value of values) {
      const cell = document.createElement(i ? 'td' : 'th');
      cell.append(value);
      row.append(cell);
    }
  }
}

function show(data, row, button) {
  document.querySelectorAll('#grid button').forEach(b => b.setAttribute('aria-pressed', b === button));
  el('detail').hidden = false;
  const {summary: s, investigation: inv, simulation: sim} = row;
  el('title').textContent = [data.symbol, label(row.strategy), data.interval, data.first, data.last].join(' · ');
  el('summary').textContent = [
    data.bars + ' bars', pct(s.return_pct) + ' total return', pct(s.drawdown_pct) + ' maximum close drawdown',
    s.count + ' closed trades', s.open ? 'One position still open' : 'Flat at end'
  ].join('  /  ');
  el('loss').textContent = `${inv.losses} losses in ${s.count} closes. Groups compare signal close with its 20-bar average. Entry gap measures the move from signal close to fill. Associations alone cannot explain causation.`;
  table('groups', ['Signal vs average', 'Closed', 'Losses', 'Mean net return'],
    inv.groups.map(g => [g.trend, g.count, g.losses, pct(g.mean_pct)]));
  table('worst', ['Entry', 'Exit', 'Entry gap', 'Net result'], inv.worst.length ?
    inv.worst.map(t => [t.entry, t.exit, pct(t.gap), pct(t.net)]) : [['No losses', '—', '—', '—']]);
  el('simulation').textContent = sim ?
    `${sim.paths} paths of 30 trades resampled in blocks of three. Median return ${pct(sim.median)}, 5th–95th percentiles ${pct(sim.p05)} to ${pct(sim.p95)}. ${pct(sim.loss_pct)} ended below initial capital. 95th percentile trade-close drawdown was ${pct(sim.drawdown95)}. Historical simulation only.` :
    'Requires at least 20 closed trades. Try a longer history.';
  el('split').textContent = 'First 70% for training. Test begins ' + data.test_start + '. * includes an open position.';
  const marked = stats => pct(stats.return_pct) + (stats.open ? '*' : '');
  table('variants', [row.parameter, 'Training', 'Return', 'Drawdown', 'Closes', 'Test return', 'Test drawdown', 'Test closes'],
    row.variants.map(({value, frontier, train, test}, i) => [value + (i ? '' : ' · default'),
      train.count < 10 ? 'Limited' : frontier ? 'Frontier' : 'Dominated',
      marked(train), pct(train.drawdown_pct), train.count, marked(test), pct(test.drawdown_pct), test.count]));
  el('prompt').value = `Use research_copilot with symbol ${data.symbol}, strategy ${row.strategy}, period ${data.period}, interval ${data.interval}. Compare the default to training frontier settings on the later test. Explain the worst losses, uncertainty and simulated downside. Flag sparse data and open trades. Do not place orders.`;
}

function render(results) {
  let first;
  const rows = results.map(data => [data.symbol, ...data.rows.map(row => {
    const s = row.summary;
    const button = document.createElement('button');
    button.className = s.count < 20 || !s.return_pct ? 'thin' : s.return_pct > 0 ? 'up' : 'down';
    button.textContent = pct(s.return_pct) + ' · ' + s.count;
    button.setAttribute('aria-label', data.symbol + ' ' + label(row.strategy) + ' ' + button.textContent);
    button.onclick = () => show(data, row, button);
    first ??= button;
    return button;
  })]);
  table('grid', ['Stock', ...results[0].rows.map(r => label(r.strategy))], rows);
  el('matrix').hidden = false;
  first.click();
}

el('interval').onchange = () => {
  const hourly = el('interval').value === '1h';
  for (const option of el('period').options) option.disabled = hourly && parseInt(option.value) > 2;
  if (hourly && parseInt(el('period').value) > 2) el('period').value = '2y';
};

el('controls').onsubmit = async event => {
  event.preventDefault();
  const symbols = [...new Set(el('symbols').value.toUpperCase().split(',').map(s => s.trim()).filter(Boolean))];
  el('matrix').hidden = el('detail').hidden = true;
  if (!symbols.length || symbols.length > 10) {
    el('status').textContent = 'Choose between 1 and 10 symbols.';
    return;
  }
  const results = [], errors = [];
  const period = el('period').value, interval = el('interval').value;
  const controls = [...event.target.elements];
  controls.forEach(c => c.disabled = true);
  try {
    for (const symbol of symbols) {
      el('status').textContent = 'Evaluating ' + symbol + '…';
      try {
        const response = await fetch('/api/research?' + new URLSearchParams({symbol, period, interval}));
        const data = await response.json();
        if (!response.ok) throw Error(data.detail);
        results.push(data);
      } catch (error) {
        errors.push(symbol + ' — ' + error.message);
      }
    }
    if (results.length) render(results);
    el('status').textContent = [results.length + ' symbols · ' + interval + ' · requested ' + period, ...errors].join(' · ');
  } finally {
    controls.forEach(c => c.disabled = false);
  }
};
