/* Tawaana courier dashboard. data.enc.json is AES-GCM encrypted; it opens in the browser with the password. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const KEY = 'tawaana-courier-pw';
  const RM = window.matchMedia('(prefers-reduced-motion: reduce)');
  const dur = (ms) => (RM.matches ? 0 : ms);
  const store = {
    get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(KEY, v); } catch (e) { /* private mode */ } },
    del() { try { localStorage.removeItem(KEY); } catch (e) { /* private mode */ } },
  };
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function decrypt(pw) {
    let r;
    try { r = await fetch('data.enc.json?t=' + Date.now(), { cache: 'no-store' }); } catch (e) { throw new Error('fetch'); }
    if (!r.ok) throw new Error(r.status === 404 ? 'missing' : 'fetch');
    const e = await r.json();
    const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(e.salt), iterations: e.iter, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
    let plain;
    try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(e.iv) }, key, b64(e.ct)); } catch (err) { throw new Error('password'); }
    return JSON.parse(new TextDecoder().decode(plain));
  }

  let D = null;
  async function unlock(pw, remember) {
    const go = $('go');
    go.disabled = true; go.textContent = 'Opening'; $('err').textContent = ''; $('prog').classList.add('on');
    try {
      D = window.TAWAANA_PREVIEW || await decrypt(pw);
      if (remember) store.set(pw); else store.del();
      $('app').hidden = false;
      boot();
      const lock = $('lock');
      if (dur(1)) { lock.classList.add('is-leaving'); setTimeout(() => { lock.hidden = true; lock.classList.remove('is-leaving'); }, 600); } else lock.hidden = true;
    } catch (err) {
      store.del();
      $('pw').setAttribute('aria-invalid', 'true');
      $('err').textContent = err.message === 'missing' ? 'No data yet. The first check runs at 8:38 AM or 5:38 PM.'
        : err.message === 'fetch' ? 'The data file could not be loaded. Check the connection and try again.'
        : 'That password did not open the dashboard.';
      $('pw').focus();
    } finally { go.disabled = false; go.textContent = 'Open the dashboard'; $('prog').classList.remove('on'); }
  }
  $('unlock').addEventListener('submit', (e) => { e.preventDefault(); const v = $('pw').value; if (v) unlock(v, $('remember').checked); else { $('err').textContent = 'Enter the password.'; $('pw').focus(); } });
  $('pw').addEventListener('input', () => { $('pw').removeAttribute('aria-invalid'); $('err').textContent = ''; });
  $('lockout').addEventListener('click', () => { store.del(); D = null; $('lock').hidden = false; $('app').hidden = true; $('pw').value = ''; $('pw').focus(); });

  // ---------- helpers ----------
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const fInt = (v) => (v == null || isNaN(v)) ? '-' : Math.round(v).toLocaleString('en-PK');
  const fRs = (v) => (v == null || isNaN(v)) ? '-' : 'Rs ' + Math.round(v).toLocaleString('en-PK');
  const fK = (v) => (v == null || isNaN(v)) ? '-' : Math.abs(v) >= 1e5 ? 'Rs ' + (v / 1e5).toFixed(v >= 1e6 ? 1 : 2).replace(/\.?0+$/, '') + ' lac' : fRs(v);
  const fPct = (v) => (v == null || isNaN(v)) ? '-' : Math.round(v * 100) + '%';
  const fDay = (v) => (v == null || isNaN(v)) ? '-' : v.toFixed(1);
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fD = (s) => { if (!s) return '-'; const d = new Date(s.slice(0, 10) + 'T00:00:00Z'); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()] + (s.length > 10 ? ', ' + s.slice(11, 16) : ''); };
  const fDs = (s) => { const d = new Date(s.slice(0, 10) + 'T00:00:00Z'); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; };
  const sum = (a, f) => a.reduce((t, x) => t + (f(x) || 0), 0);
  const days = (n) => n === 1 ? '1 day' : n + ' days';
  const STATUS = { delivered: ['Delivered', 'ok'], returned: ['Returned', 'bad'], returning: ['Returning', 'bad'], in_transit: ['In transit', ''], awaiting_pickup: ['Waiting for pickup', 'warn'], cancelled: ['Cancelled', ''], unknown: ['Not in PostEx', 'warn'] };
  const tag = (st) => { const [t, c] = STATUS[st] || [st, '']; return el('span', 'tag ' + c, t); };
  const DLAB = ['Same day', 'Next day', '2 days', '3 days', '4 days', '5 days or more'];
  const REASON = { RFD: 'Refused at the door', CNA: 'Customer not reachable', OPN: 'Wanted to open the parcel', ICA: 'Address problem', HCR: 'Asked to deliver later', PNA: 'Payment not ready' };
  const why = (t) => { if (!t) return '-'; const m = /attempt made:\s*([A-Z]{3})/i.exec(t); return m && REASON[m[1].toUpperCase()] ? REASON[m[1].toUpperCase()] : t; };
  const monday = (s) => { const d = new Date(s.slice(0, 10) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };

  // tooltip
  const tip = $('tip');
  const showTip = (ev, html) => { tip.innerHTML = html; tip.hidden = false; moveTip(ev); };
  const moveTip = (ev) => { const w = tip.offsetWidth, h = tip.offsetHeight; let x = ev.clientX + 14, y = ev.clientY - h - 12; if (x + w > innerWidth - 8) x = ev.clientX - w - 14; if (y < 8) y = ev.clientY + 16; tip.style.left = x + 'px'; tip.style.top = y + 'px'; };
  const hideTip = () => { tip.hidden = true; };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // number tween: figures settle on the new range
  const last = new Map();
  function tweenNum(node, key, v, fmt) {
    const from = last.has(key) ? last.get(key) : 0; last.set(key, v);
    if (v == null || isNaN(v) || !dur(1) || from === v) { node.textContent = fmt(v); return; }
    const t0 = performance.now(), D2 = 450, ease = (t) => 1 - Math.pow(1 - t, 3);
    const step = (t) => { const k = Math.min(1, (t - t0) / D2); node.textContent = fmt(from + (v - from) * ease(k)); if (k < 1) requestAnimationFrame(step); };
    node.textContent = fmt(from); requestAnimationFrame(step);
  }
  function figs(items) {
    const g = el('div', 'figs');
    items.forEach((it) => {
      const f = el('div', 'fig' + (it.hot ? ' is-hot' : '') + (it.alert ? ' is-alert' : ''));
      const v = el('span', 'fig-value');
      f.append(el('span', 'fig-label', it.l), v); if (it.sub) f.append(el('span', 'fig-sub', it.sub));
      tweenNum(v, st.tab + ':' + it.l, it.v, it.f || fInt); g.append(f);
    });
    return g;
  }

  function table(cols, rows, opts = {}) {
    const wrap = el('div', 'table-wrap'); const t = el('table'); const th = el('thead'); const tr = el('tr');
    cols.forEach((c) => { const h = el('th', c.n ? 'n' : '', c.h); h.scope = 'col'; tr.append(h); });
    th.append(tr); t.append(th);
    const tb = el('tbody'); const lim = opts.limit || 50; let shown = 0;
    const add = () => {
      rows.slice(shown, shown + lim).forEach((r, i) => {
        const row = el('tr', 'in'); row.style.animationDelay = Math.min(i, 14) * 28 + 'ms';
        cols.forEach((c) => {
          const td = el('td', (c.n ? 'n' : '') + (c.mono ? ' mono' : '') + (c.big ? ' cell-big' : ''));
          const v = c.v(r);
          if (v instanceof Node) td.append(v);
          else if (Array.isArray(v)) { td.append(v[0] instanceof Node ? v[0] : document.createTextNode(v[0] ?? '-')); if (v[1]) td.append(el('span', 'sub', v[1])); }
          else td.textContent = v ?? '-';
          row.append(td);
        });
        tb.append(row);
      });
      shown += lim; more.hidden = shown >= rows.length; more.textContent = 'Show ' + Math.min(lim, rows.length - shown) + ' more';
    };
    const more = el('button', 'btn btn-quiet more'); more.type = 'button'; more.addEventListener('click', add);
    t.append(tb); wrap.append(t); add();
    const box = el('div', 'block'); box.append(wrap, more);
    return box;
  }
  function sec(title, note, ...kids) {
    const s = el('section', 'sec'); const h = el('div', 'sec-head'); const d = el('div');
    d.append(el('h2', null, title)); if (note) d.append(el('p', null, note)); h.append(d); s.append(h, ...kids.filter(Boolean)); return s;
  }
  function block(title, ...kids) { const b = el('div', 'block'); if (title) b.append(el('h3', null, title)); b.append(...kids.filter(Boolean)); return b; }
  function empty(head, text, ok) { const e = el('div', 'empty' + (ok ? ' ok' : '')); const p = el('p'); p.append(el('b', null, head), text || ''); e.append(p); return e; }
  function keys(items) { const k = el('div', 'keys'); items.forEach(([lab, cls]) => { const s = el('span'); const i = el('i', cls); s.append(i, lab); k.append(s); }); return k; }
  function csv(name, cols, rows) {
    const q = (v) => { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    const txt = [cols.map((c) => q(c.h)).join(',')].concat(rows.map((r) => cols.map((c) => { const v = c.csv ? c.csv(r) : c.v(r); return q(Array.isArray(v) ? v.map((x) => x instanceof Node ? x.textContent : x).filter(Boolean).join(' / ') : v instanceof Node ? v.textContent : v); }).join(','))).join('\n');
    const a = el('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function csvBtn(name, cols, rows) { const b = el('button', 'btn btn-secondary', 'Download CSV'); b.type = 'button'; b.disabled = !rows.length; b.addEventListener('click', () => csv(name, cols, rows)); return b; }
  function tools(note, ...kids) { const t = el('div', 'tools'); t.append(el('p', 'note', note), ...kids); return t; }

  // ---------- charts (d3) ----------
  const hasD3 = () => typeof window.d3 !== 'undefined';
  const charts = [];
  function chartHost(label, h, draw) {
    const host = el('div', 'chart'); host.setAttribute('role', 'img'); host.setAttribute('aria-label', label); host.style.minHeight = h + 'px';
    charts.push({ host, draw, w: 0 });
    return host;
  }
  function drawCharts() {
    charts.forEach((c) => {
      if (!c.host.isConnected) return;
      const w = Math.round(c.host.clientWidth); if (!w || w === c.w) return;
      const first = c.w === 0; c.w = w; c.host.replaceChildren();
      if (!hasD3()) { c.host.append(empty('Chart did not load', ' The chart library is blocked on this network; the tables below have every number.')); return; }
      c.draw(c.host, w, first);
    });
  }
  let rz; new ResizeObserver(() => { clearTimeout(rz); rz = setTimeout(drawCharts, 120); }).observe(document.body);
  function frame(host, w, h, m) {
    const svg = d3.select(host).append('svg').attr('width', w).attr('height', h).attr('viewBox', `0 0 ${w} ${h}`);
    return { svg, g: svg.append('g').attr('transform', `translate(${m.l},${m.t})`), iw: w - m.l - m.r, ih: h - m.t - m.b };
  }
  const yAxis = (g, y, iw, fmt, n = 4) => g.append('g').call(d3.axisLeft(y).ticks(n).tickSize(-iw).tickFormat(fmt)).call((a) => a.select('.domain').remove()).call((a) => a.selectAll('.tick text').attr('x', -8));
  const xAxis = (g, x, ih, fmt, every = 1) => g.append('g').attr('transform', `translate(0,${ih})`).call(d3.axisBottom(x).tickSize(0).tickPadding(10).tickFormat((d, i) => (i % every ? '' : fmt(d))));
  const hover = (sel, html) => sel.on('pointerenter', (ev, d) => showTip(ev, html(d))).on('pointermove', moveTip).on('pointerleave', hideTip);

  // stacked bars rising from the baseline
  function stackBars(series, keysDef, fmtX, label) {
    return chartHost(label, 260, (host, w) => {
      const h = 260, m = { t: 12, r: 8, b: 30, l: 40 }, { g, iw, ih } = frame(host, w, h, m);
      const x = d3.scaleBand().domain(series.map((s) => s.k)).range([0, iw]).padding(0.28);
      const tot = (s) => keysDef.reduce((t, k) => t + (s[k.key] || 0), 0);
      const y = d3.scaleLinear().domain([0, Math.max(1, d3.max(series, tot))]).nice().range([ih, 0]);
      yAxis(g, y, iw, d3.format('d'));
      xAxis(g, x, ih, fmtX, Math.ceil(series.length / Math.max(3, Math.floor(iw / 70))));
      const stack = d3.stack().keys(keysDef.map((k) => k.key))(series);
      stack.forEach((layer, li) => {
        g.append('g').attr('class', keysDef[li].cls).selectAll('rect').data(layer).join('rect')
          .attr('x', (d) => x(d.data.k)).attr('width', x.bandwidth()).attr('rx', 1.5)
          .attr('y', ih).attr('height', 0)
          .call(hover, (d) => `<b>${esc(fmtX(d.data.k))}</b>` + keysDef.map((k) => `${k.lab}: ${d.data[k.key] || 0}`).join('<br>'))
          .transition().duration(dur(450)).delay((d, i) => dur(i * 18 + li * 60)).ease(d3.easeCubicOut)
          .attr('y', (d) => y(d[1])).attr('height', (d) => Math.max(0, y(d[0]) - y(d[1])));
      });
      g.selectAll('rect').each(function () { const c = this.parentNode.getAttribute('class'); this.style.fill = `var(--${c})`; });
    });
  }

  // a line that draws itself in
  function lineChart(points, fmtX, fmtY, yMax, label, band) {
    return chartHost(label, 240, (host, w) => {
      const h = 240, m = { t: 14, r: 16, b: 30, l: 44 }, { g, iw, ih } = frame(host, w, h, m);
      const x = d3.scalePoint().domain(points.map((p) => p.k)).range([0, iw]).padding(0.3);
      const y = d3.scaleLinear().domain([0, yMax ?? Math.max(0.01, d3.max(points, (p) => p.v) * 1.15)]).nice().range([ih, 0]);
      yAxis(g, y, iw, fmtY);
      xAxis(g, x, ih, fmtX, Math.ceil(points.length / Math.max(3, Math.floor(iw / 70))));
      if (band != null) g.append('line').attr('x1', 0).attr('x2', iw).attr('y1', y(band)).attr('y2', y(band)).style('stroke', 'var(--color-rule-2)').style('stroke-dasharray', '3 4');
      const pts = points.filter((p) => p.v != null);
      const line = d3.line().x((p) => x(p.k)).y((p) => y(p.v)).curve(d3.curveMonotoneX);
      const path = g.append('path').datum(pts).attr('d', line).style('fill', 'none').style('stroke', 'var(--color-accent-deep)').style('stroke-width', 2.5).style('stroke-linecap', 'round');
      const L = path.node().getTotalLength();
      if (dur(1)) path.attr('stroke-dasharray', `${L} ${L}`).attr('stroke-dashoffset', L).transition().duration(700).ease(d3.easeCubicOut).attr('stroke-dashoffset', 0);
      g.selectAll('circle').data(pts).join('circle').attr('cx', (p) => x(p.k)).attr('cy', (p) => y(p.v)).attr('r', 4)
        .style('fill', 'var(--color-paper)').style('stroke', 'var(--color-accent-deep)').style('stroke-width', 2)
        .style('opacity', 0).call(hover, (p) => `<b>${esc(fmtX(p.k))}</b>${fmtY(p.v)}${p.n != null ? ' of ' + p.n + ' parcels' : ''}`)
        .transition().delay(dur(500)).duration(dur(220)).style('opacity', 1);
    });
  }

  // horizontal bars
  function hbars(items, fmt, label, opts = {}) {
    const rowH = 34, h = Math.max(60, items.length * rowH + 8);
    return chartHost(label, h, (host, w) => {
      const lw = Math.min(opts.lw || 170, w * 0.42), m = { t: 4, r: 64, b: 4, l: lw }, { g, iw } = frame(host, w, h, m);
      const y = d3.scaleBand().domain(items.map((d) => d.k)).range([0, items.length * rowH]).padding(0.32);
      const x = d3.scaleLinear().domain([0, opts.max ?? Math.max(1e-9, d3.max(items, (d) => d.v))]).range([0, iw]);
      g.selectAll('rect.bg').data(items).join('rect').attr('class', 'bg').attr('x', 0).attr('y', (d) => y(d.k)).attr('width', iw).attr('height', y.bandwidth()).attr('rx', 2).style('fill', 'var(--color-paper-2)');
      g.selectAll('rect.v').data(items).join('rect').attr('class', 'v').attr('x', 0).attr('y', (d) => y(d.k)).attr('height', y.bandwidth()).attr('rx', 2)
        .style('fill', (d) => d.cls ? `var(--${d.cls})` : 'var(--color-accent)').attr('width', 0)
        .call(hover, (d) => `<b>${esc(d.k)}</b>${d.tip || fmt(d.v)}`)
        .transition().duration(dur(450)).delay((d, i) => dur(i * 30)).ease(d3.easeCubicOut).attr('width', (d) => x(d.v));
      g.selectAll('text.k').data(items).join('text').attr('class', 'lbl').attr('x', -10).attr('y', (d) => y(d.k) + y.bandwidth() / 2).attr('dy', '0.35em').attr('text-anchor', 'end').text((d) => d.k);
      g.selectAll('text.v').data(items).join('text').attr('class', 'val').attr('x', iw + 8).attr('y', (d) => y(d.k) + y.bandwidth() / 2).attr('dy', '0.35em').text((d) => d.lab ?? fmt(d.v));
    });
  }

  // grouped columns
  function groupBars(series, keysDef, fmtX, label, opts = {}) {
    const H = opts.h || 260;
    return chartHost(label, H, (host, w) => {
      const m = { t: 12, r: 8, b: 30, l: 44 }, { g, iw, ih } = frame(host, w, H, m);
      const x0 = d3.scaleBand().domain(series.map((s) => s.k)).range([0, iw]).padding(0.22);
      const x1 = d3.scaleBand().domain(keysDef.map((k) => k.key)).range([0, x0.bandwidth()]).padding(0.08);
      const y = d3.scaleLinear().domain([0, Math.max(1, d3.max(series, (s) => d3.max(keysDef, (k) => s[k.key] || 0)))]).nice().range([ih, 0]);
      yAxis(g, y, iw, opts.yFmt || d3.format('d'));
      xAxis(g, x0, ih, fmtX, Math.ceil(series.length / Math.max(3, Math.floor(iw / (opts.tickW || 64)))));
      if (opts.mark != null) {
        const mx = x0(opts.mark);
        if (mx != null) {
          g.append('line').attr('x1', mx - x0.step() * x0.padding() / 2).attr('x2', mx - x0.step() * x0.padding() / 2).attr('y1', -6).attr('y2', ih).style('stroke', 'var(--color-ink)').style('stroke-dasharray', '2 3');
          g.append('text').attr('class', 'lbl').attr('x', mx - x0.step() * x0.padding() / 2 - 6).attr('y', 4).attr('text-anchor', 'end').text(opts.markLab);
        }
      }
      const grp = g.selectAll('g.grp').data(series).join('g').attr('transform', (s) => `translate(${x0(s.k)},0)`);
      grp.selectAll('rect').data((s) => keysDef.map((k, i) => ({ s, k, i }))).join('rect')
        .attr('x', (d) => x1(d.k.key)).attr('width', x1.bandwidth()).attr('rx', 1.5).attr('y', ih).attr('height', 0)
        .style('fill', (d) => `var(--${d.k.cls})`)
        .call(hover, (d) => `<b>${esc(fmtX(d.s.k))}</b>` + keysDef.map((k) => `${k.lab}: ${opts.vFmt ? opts.vFmt(d.s[k.key] || 0) : d.s[k.key] || 0}`).join('<br>'))
        .transition().duration(dur(450)).delay((d, i, n) => dur(series.indexOf(d.s) * 16 + d.i * 50)).ease(d3.easeCubicOut)
        .attr('y', (d) => y(d.s[d.k.key] || 0)).attr('height', (d) => ih - y(d.s[d.k.key] || 0));
    });
  }

  // split bar: days to deliver
  function split(buckets) {
    const tot = buckets.reduce((a, b) => a + b, 0) || 1;
    const bar = el('div', 'split'); bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', buckets.map((b, i) => DLAB[i] + ' ' + Math.round(b / tot * 100) + '%').join(', '));
    const segs = buckets.map((b, i) => { const s = el('i', 'k' + i); s.addEventListener('pointerenter', (ev) => showTip(ev, `<b>${DLAB[i]}</b>${b} parcels, ${Math.round(b / tot * 100)}%`)); s.addEventListener('pointermove', moveTip); s.addEventListener('pointerleave', hideTip); bar.append(s); return [s, b]; });
    requestAnimationFrame(() => requestAnimationFrame(() => segs.forEach(([s, b]) => { s.style.flexGrow = b; })));
    const box = el('div', 'block'); box.append(bar, keys(DLAB.map((l, i) => [l + ' ' + Math.round(buckets[i] / tot * 100) + '%', 'k' + i])));
    return box;
  }

  // ---------- state ----------
  const TABS = [['todo', 'To do'], ['overview', 'Overview'], ['due', 'Delivery due'], ['late', 'Late parcels'], ['cities', 'Speed by city'], ['returns', 'Returns'], ['pickups', 'Pickups'], ['costs', 'Costs'], ['bills', 'Bills'], ['money', 'Money'], ['profit', 'Profit'], ['influencers', 'Influencers'], ['payfast', 'PayFast']];
  const RANGED = new Set(['overview', 'cities', 'returns', 'costs', 'profit']);
  const RANGES = ['7', '30', '60', 'all'];
  const st = { tab: 'todo', r: '30' };
  const readHash = () => { const q = new URLSearchParams(location.hash.slice(1)); if (TABS.some((t) => t[0] === q.get('t'))) st.tab = q.get('t'); if (RANGES.includes(q.get('r'))) st.r = q.get('r'); };
  readHash();
  const save = () => history.replaceState(null, '', '#t=' + st.tab + '&r=' + st.r);
  window.addEventListener('hashchange', () => { readHash(); if (D) render(); });

  function inRange(p) {
    if (st.r === 'all' || !p.hd) return true;
    const end = new Date(D.app.as_of.slice(0, 10) + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() - (+st.r)); return p.hd >= end.toISOString().slice(0, 10);
  }
  function placeInd(container, ind, btn, instant) {
    if (!btn) return;
    const cr = container.getBoundingClientRect(), br = btn.getBoundingClientRect();
    const x = br.left - cr.left + container.scrollLeft;
    if (instant) ind.style.transition = 'none';
    ind.style.transform = `translateX(${x}px) scaleX(${br.width / 100})`;
    if (instant) { void ind.offsetWidth; ind.style.transition = ''; }
  }

  function boot() {
    const as = D.app.as_of, age = (Date.now() - new Date(as.replace(' ', 'T') + ':00+05:00')) / 36e5;
    const fr = $('fresh'); fr.replaceChildren(el('span', 'pulse'), 'Checked ' + fD(as) + (D.app.live && D.app.live.postex === false ? '. PostEx did not answer' : ''));
    fr.classList.toggle('is-stale', age > 14 || (D.app.live && D.app.live.postex === false));
    const tabs = $('tabs'); tabs.querySelectorAll('.tab').forEach((b) => b.remove());
    const counts = { todo: D.app.action_count, due: dueRows().filter((p) => p.over > 0).length, late: lateRows().length };
    TABS.forEach(([k, lab]) => {
      const b = el('button', 'tab'); b.type = 'button'; b.setAttribute('role', 'tab'); b.id = 't-' + k; b.append(lab);
      if (counts[k] != null) b.append(el('span', 'count', counts[k] ? String(counts[k]) : ''));
      b.addEventListener('click', () => { st.tab = k; render(); b.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
      tabs.append(b);
    });
    $('presets').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { st.r = b.dataset.p; render(true); }));
    render();
    document.fonts && document.fonts.ready.then(() => placeAll(true));
    addEventListener('resize', () => placeAll(true));
  }
  function placeAll(instant) {
    placeInd($('tabs'), $('tab-ind'), $('t-' + st.tab), instant);
    const seg = $('presets'); placeInd(seg, seg.querySelector('.seg-ind'), seg.querySelector(`[data-p="${st.r}"]`), instant);
  }
  let firstRender = true;
  function render(rangeOnly) {
    save(); hideTip();
    document.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-selected', String(b.id === 't-' + st.tab)));
    $('presets').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === st.r)));
    $('rangebar').hidden = !RANGED.has(st.tab);
    if (RANGED.has(st.tab)) {
      const n = parcels().length;
      $('range-say').innerHTML = '';
      $('range-say').append(el('b', null, fInt(n) + ' parcels'), st.r === 'all' ? ' since ' + fD(D.app.since) : ' handed to PostEx in the last ' + st.r + ' days');
    }
    charts.length = 0;
    const m = $('main'); const P = { todo, overview, due, late, cities, returns, pickups, costs, bills, money, profit, influencers, payfast }[st.tab]();
    P.classList.add('panel-tab'); if (!rangeOnly) P.classList.add('enter');
    m.replaceChildren(P);
    requestAnimationFrame(() => { drawCharts(); placeAll(firstRender); firstRender = false; });
    if (!rangeOnly) scrollTo({ top: 0 });
  }
  const go = (tab) => { st.tab = tab; render(); };

  // ---------- To do ----------
  const MK = { cod_diff: 'COD amount differs', cancelled_live: 'Cancelled, still with PostEx', refunded_live: 'Refunded, still with PostEx', no_tracking: 'Fulfilled, no tracking', not_fulfilled: 'Booked, not fulfilled', not_in_shopify: 'Not in Shopify', weight_over: 'Weight above Shopify' };
  const wait = (h) => h >= 48 ? days(Math.floor(h / 24)) : h + ' h';
  function todo() {
    const A = D.actions, M = D.mism, cfg = D.app.cfg;
    const groups = [
      ['city', 'City will not match', A.city, 'Fix the city in Shopify before booking, or PostEx rejects it.', 'c-act'],
      ['unbooked', 'Not booked after a day', A.unbooked, 'Open orders from the last 45 days with no PostEx booking.', 'c-act'],
      ['not_picked', 'Booked, not picked up', A.not_picked, 'Booked over ' + cfg.pickup_hours + ' hours ago with no pickup scan. Check the loadsheet went with the rider.', 'c-act'],
      ['stuck', 'Stuck or coming back', A.stuck, 'Past promise, no movement for ' + cfg.stuck_days + ' days, a failed attempt, or returning. Call before it comes back.', 'c-bad'],
      ['cod', 'COD not paid out', A.cod, 'Delivered ' + cfg.cod_settle_days + ' or more days ago and PostEx has not settled the cash.', 'c-bad'],
      ['mism', 'Shopify and PostEx disagree', M, 'Money, status or weight that does not match between the two.', 'c-bad'],
    ];
    const w = el('div');
    const total = groups.reduce((t, g) => t + g[2].length, 0);
    const head = sec(total ? total + (total === 1 ? ' thing needs a hand' : ' things need a hand') : 'Nothing needs a hand', 'Every open problem from the last check, grouped. Pick a group to jump to its list.');
    const board = el('div', 'board');
    groups.forEach(([k, lab, rows, , cls]) => {
      const n = rows.length, b = el('button', 'card ' + (n ? cls : 'c-ok')); b.type = 'button';
      const v = el('span', 'card-v'); tweenNum(v, 'todo:' + k, n, fInt);
      const cod = sum(rows, (r) => r.cod === true ? r.total : 0);
      b.append(v, el('span', 'card-l', lab), el('span', 'card-t', n ? (k === 'cod' ? fRs(sum(rows, (r) => r.amt)) + ' waiting' : cod ? fRs(cod) + ' COD at stake' : 'Open the list') : 'All clear'));
      b.addEventListener('click', () => { const t = document.getElementById('g-' + k); if (t) t.scrollIntoView({ behavior: dur(1) ? 'smooth' : 'auto', block: 'start' }); });
      board.append(b);
    });
    head.append(board); w.append(head);
    const base = [{ h: 'Order', v: (r) => [r.o, fD(r.d)] }, { h: 'City', v: (r) => r.city }];
    const cols = {
      city: [...base, { h: 'Change it to', v: (r) => el('span', 'tag warn', r.fix || 'Check by hand') }, { h: 'Items', v: (r) => r.items }, { h: 'Amount', n: 1, v: (r) => fRs(r.total) }],
      unbooked: [...base, { h: 'Waiting', n: 1, v: (r) => wait(r.age) }, { h: 'Payment', v: (r) => r.cod ? 'COD' : 'Prepaid' }, { h: 'Items', v: (r) => r.items }, { h: 'Amount', n: 1, v: (r) => fRs(r.total) }],
      not_picked: [...base, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Booked', v: (r) => fD(r.bk) }, { h: 'Waiting', n: 1, v: (r) => wait(r.age) }],
      stuck: [...base, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Status', v: (r) => [tag(r.st), r.last] }, { h: 'Attempts', n: 1, v: (r) => r.att ?? '-' }, { h: 'Reason', v: (r) => why(r.why) }, { h: 'Late by', n: 1, v: (r) => r.over ? days(r.over) : '-' }, { h: 'Still for', n: 1, v: (r) => r.still != null ? days(Math.max(0, r.still)) : '-' }],
      cod: [...base, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Delivered', v: (r) => fD(r.dl) }, { h: 'Days unpaid', n: 1, v: (r) => r.days }, { h: 'COD', n: 1, v: (r) => fRs(r.amt) }],
      mism: [{ h: 'Problem', v: (r) => el('span', 'tag ' + (['cod_diff', 'cancelled_live', 'refunded_live', 'not_in_shopify'].includes(r.k) ? 'bad' : 'warn'), MK[r.k] || r.k) }, ...base, { h: 'Tracking', mono: 1, v: (r) => r.t || '-' }, { h: 'What is wrong', v: (r) => r.say }],
    };
    const order = { stuck: (a, b) => (b.over || 0) - (a.over || 0) || (b.still || 0) - (a.still || 0), unbooked: (a, b) => b.age - a.age, cod: (a, b) => b.days - a.days };
    groups.forEach(([k, lab, rows, note]) => {
      const rs = order[k] ? [...rows].sort(order[k]) : rows;
      const s = sec(lab, note, rs.length ? table(cols[k], rs, { limit: 25 }) : empty('All clear', ' Nothing in this group right now.', true));
      s.id = 'g-' + k; w.append(s);
    });
    return w;
  }

  // ---------- shared stats ----------
  const parcels = () => D.parcels.filter((p) => p.src === 'postex' && p.st !== 'cancelled' && inRange(p));
  function buckets(ps) { const b = [0, 0, 0, 0, 0, 0]; ps.forEach((p) => { if (p.st === 'delivered' && p.days != null) b[Math.min(5, Math.max(0, p.days))]++; }); return b; }
  function stats(ps) {
    const dl = ps.filter((p) => p.st === 'delivered'), ret = ps.filter((p) => p.st === 'returned' || p.st === 'returning');
    const judged = ps.filter((p) => p.judged), on = judged.filter((p) => p.ontime), done = dl.length + ret.length;
    const dd = dl.filter((p) => p.days != null), a = dl.filter((p) => p.att != null);
    return { n: ps.length, dl: dl.length, ret: ret.length, retRate: done ? ret.length / done : null, onRate: judged.length ? on.length / judged.length : null, judged: judged.length,
      avg: dd.length ? sum(dd, (p) => Math.max(0, p.days)) / dd.length : null, open: ps.filter((p) => ['in_transit', 'awaiting_pickup'].includes(p.st)).length,
      cod: sum(dl, (p) => p.cod), att1: a.length ? a.filter((p) => p.att <= 1).length / a.length : null };
  }
  function weekly(ps) {
    const W = {};
    ps.forEach((p) => {
      if (!p.hd) return; const k = monday(p.hd); const x = W[k] || (W[k] = { k, on: 0, late: 0, ret: 0, open: 0, j: 0 });
      if (p.st === 'returned' || p.st === 'returning') x.ret++;
      else if (p.st === 'delivered' && p.ontime) x.on++;
      else if (p.st === 'delivered') x.late++;
      else x.open++;
      if (p.judged) { x.j++; }
      x.jon = (x.jon || 0) + (p.judged && p.ontime ? 1 : 0);
    });
    return Object.values(W).sort((a, b) => a.k < b.k ? -1 : 1);
  }
  const wkLab = (k) => 'Wk of ' + fDs(k);

  // ---------- Overview ----------
  function overview() {
    const ps = parcels(), S = stats(ps), w = el('div'), cfg = D.app.cfg;
    if (!ps.length) { w.append(empty('No parcels in these dates', ' Pick a longer range above.')); return w; }
    const near = stats(ps.filter((p) => p.g === 'near')), far = stats(ps.filter((p) => p.g === 'far'));
    const A = D.actions, open = D.app.action_count, lateN = lateRows().length;
    const brief = el('section', 'brief');
    const bh = el('div', 'brief-head'); bh.append(el('h2', null, 'The short version'), el('p', null, 'Checked ' + fD(D.app.as_of)));
    const list = el('ul', 'brief-list');
    const line = (k, parts, tab, i) => {
      const li = el('li', 'in'); li.style.animationDelay = i * 60 + 'ms';
      const t = el('p', 'brief-t'); parts.forEach((p) => t.append(typeof p === 'string' ? p : el('b', p[1] || '', p[0])));
      li.append(el('span', 'brief-k', k), t);
      if (tab) { const b = el('button', 'brief-go', 'Open ' + TABS.find((x) => x[0] === tab)[1].toLowerCase()); b.type = 'button'; b.addEventListener('click', () => go(tab)); li.append(b); } else li.append(el('span'));
      list.append(li);
    };
    line('Delivery', [[fInt(S.n) + ' parcels'], ' handed over. ', [fPct(S.onRate), S.onRate >= 0.85 ? 'good' : 'warn'], ' reached the customer on promise (' + cfg.promise_days_near + ' days near, ' + cfg.promise_days_far + ' elsewhere).'], 'cities', 0);
    line('Speed', [[fDay(S.avg) + ' days'], ' on average. ', [fPct(S.att1)], ' delivered on the first attempt.'], null, 1);
    line('Returns', [[fPct(S.retRate), S.retRate > 0.15 ? 'warn' : ''], ' came back, ' + fInt(S.ret) + ' parcels.'], 'returns', 2);
    line('Action', open ? [[fInt(open) + ' open', 'warn'], ' items, ' + fInt(lateN) + ' parcels past promise, ' + fInt(A.cod.length) + ' COD payouts overdue.'] : [['Nothing open', 'good'], ' from the last check.'], 'todo', 3);
    brief.append(bh, list); w.append(brief);
    w.append(figs([
      { l: 'Parcels', v: S.n }, { l: 'On promise', v: S.onRate, f: fPct, sub: fInt(S.judged) + ' could be judged' },
      { l: 'Avg days', v: S.avg, f: fDay, sub: 'handover to delivery' }, { l: 'Returned', v: S.retRate, f: fPct, alert: S.retRate > 0.15 },
      { l: 'COD delivered', v: S.cod, f: fK, hot: true, sub: fInt(S.dl) + ' parcels' },
    ]));
    const wk = weekly(ps);
    w.append(sec('Every week, by outcome', 'Parcels handed to PostEx each week and where they ended up.',
      stackBars(wk, [{ key: 'on', lab: 'On promise', cls: 'color-good' }, { key: 'late', lab: 'Late', cls: 'color-accent' }, { key: 'ret', lab: 'Returned', cls: 'color-error' }, { key: 'open', lab: 'Still out', cls: 'color-paper-3' }], wkLab, 'Parcels per week by outcome'),
      keys([['On promise', 'k0'], ['Delivered late', 'k3'], ['Returned', 'k5'], ['Still out', 'k-open']])));
    const two = el('div', 'two');
    two.append(block('On promise, week by week', lineChart(wk.map((x) => ({ k: x.k, v: x.j ? x.jon / x.j : null, n: x.j })), wkLab, (v) => Math.round(v * 100) + '%', 1, 'Share delivered on promise per week', 0.85), el('p', 'note', 'Dashed line: 85%, a fair target for cash-on-delivery.')),
      block('Days to deliver', split(buckets(ps)),
        table([{ h: '', v: (r) => r[0] }, { h: 'Parcels', n: 1, v: (r) => fInt(r[1].n) }, { h: 'On promise', n: 1, v: (r) => fPct(r[1].onRate) }, { h: 'Avg days', n: 1, v: (r) => fDay(r[1].avg) }, { h: 'Returned', n: 1, v: (r) => fPct(r[1].retRate) }], [['Near Gujranwala', near], ['Other cities', far]])));
    w.append(two);
    return w;
  }

  // ---------- Delivery due ----------
  // Promise clock = PostEx pickup scan + 2 working days (near Gujranwala/Lahore) or 4 (Karachi and other cities); Sundays skipped.
  const todayK = () => D.app.as_of.slice(0, 10);
  function dueRows() { return D.parcels.filter((p) => ['in_transit', 'returning', 'awaiting_pickup'].includes(p.st)); }
  function due() {
    const all = dueRows(), w = el('div'), t = todayK();
    const picked = all.filter((p) => p.due).sort((a, b) => (b.over - a.over) || String(a.due).localeCompare(String(b.due)));
    const notPicked = all.filter((p) => !p.due).sort((a, b) => String(a.bk).localeCompare(String(b.bk)));
    const lateN = picked.filter((p) => p.over > 0), today = picked.filter((p) => !p.over && String(p.due).slice(0, 10) === t);
    w.append(figs([{ l: 'Late, PostEx', v: lateN.length, alert: lateN.length > 0 }, { l: 'Due today', v: today.length }, { l: 'On the way, in time', v: picked.length - lateN.length - today.length }, { l: 'Not picked up yet', v: notPicked.length, alert: notPicked.some((p) => p.bk && p.bk.slice(0, 10) < t) }]));
    const when = (r) => r.over > 0 ? el('span', 'tag bad', 'Late ' + days(r.over)) : String(r.due).slice(0, 10) === t ? el('span', 'tag warn', 'Due today') : el('span', 'tag ok', 'On time');
    const cols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Picked up', v: (r) => fD(r.pk) },
      { h: 'Due', v: (r) => [fD(r.due), (r.wd || '') + ' working days'] }, { h: 'Delivery', v: (r) => when(r) }, { h: 'Last scan', v: (r) => [r.last || '-', r.moved ? 'at ' + fD(r.moved) : ''] }];
    const pxCols = [{ h: 'Tracking', v: (r) => r.t }, { h: 'Order', v: (r) => r.o }, { h: 'City', v: (r) => r.city }, { h: 'Picked up', v: (r) => r.pk }, { h: 'Due by', v: (r) => r.due },
      { h: 'Working days late', v: (r) => r.over }, { h: 'Last scan', v: (r) => r.last }, { h: 'Last moved', v: (r) => r.moved }];
    w.append(sec('Every parcel on the way, by due date', 'Due = PostEx pickup + 2 working days near Gujranwala and Lahore, 4 for Karachi and other cities. Sundays do not count. Late ones first.',
      tools('The PostEx file has tracking, city, dates and last scan only: no customer names or phones.', csvBtn('tawaana-late-for-postex.csv', pxCols, lateN), csvBtn('tawaana-delivery-due.csv', cols, picked)),
      picked.length ? table(cols, picked) : empty('Nothing on the way', ' No picked-up parcel is waiting for delivery.', true)));
    const npCols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Booked', v: (r) => fD(r.bk) }, { h: 'Last scan', v: (r) => r.last || '-' }];
    w.append(sec('Booked, not picked up yet', 'No due date until the rider scans it. Anything booked before today should have been collected.',
      notPicked.length ? table(npCols, notPicked) : empty('All collected', ' Every booked parcel has a pickup scan.', true)));
    return w;
  }

  // ---------- Late ----------
  function lateRows() { return D.parcels.filter((p) => ['in_transit', 'awaiting_pickup', 'returning'].includes(p.st) && p.over > 0).sort((a, b) => b.over - a.over); }
  function late() {
    const rows = lateRows(), w = el('div');
    w.append(figs([{ l: 'Past promise', v: rows.length, alert: rows.length > 0 }, { l: 'COD at stake', v: sum(rows, (p) => p.cod), f: fK, hot: rows.length > 0 }, { l: 'Average late by', v: rows.length ? sum(rows, (p) => p.over) / rows.length : null, f: (v) => v == null ? '-' : v.toFixed(1) + 'd' }, { l: 'Already returning', v: rows.filter((p) => p.st === 'returning').length }]));
    const cols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Picked up', v: (r) => fD(r.pk) }, { h: 'Due', v: (r) => fD(r.due) }, { h: 'Status', v: (r) => [tag(r.st), r.last] },
      { h: 'Attempts', n: 1, v: (r) => r.att ?? '-' }, { h: 'Reason', v: (r) => why(r.why) }, { h: 'Late by', n: 1, v: (r) => days(r.over) }, { h: 'COD', n: 1, v: (r) => fRs(r.cod) }];
    w.append(sec('Still out after the promise', 'Latest first. Call these customers before PostEx sends the parcel back.',
      tools('One row per parcel, for the call list.', csvBtn('tawaana-late-parcels.csv', cols, rows)),
      rows.length ? table(cols, rows) : empty('Nothing late', ' Every parcel still out is within its promise.', true)));
    return w;
  }

  // ---------- Cities ----------
  function cities() {
    const ps = parcels(), w = el('div');
    const by = {}; ps.forEach((p) => { (by[p.city] = by[p.city] || []).push(p); });
    const rows = Object.entries(by).map(([c, a]) => ({ c, near: a[0].g === 'near', ...stats(a) })).sort((a, b) => b.n - a.n);
    if (!rows.length) { w.append(empty('No parcels in these dates', ' Pick a longer range above.')); return w; }
    const top = rows.filter((r) => r.onRate != null).slice(0, 12);
    const two = el('div', 'two');
    two.append(block('On promise, busiest cities', hbars(top.map((r) => ({ k: r.c, v: r.onRate, lab: fPct(r.onRate), cls: r.onRate >= 0.85 ? 'color-good' : r.onRate >= 0.6 ? 'color-accent' : 'color-error', tip: fPct(r.onRate) + ' of ' + r.judged + ' judged, ' + fDay(r.avg) + ' days avg' })), fPct, 'On promise by city', { max: 1 }), keys([['85% or more', 'k0'], ['60 to 84%', 'k3'], ['Below 60%', 'k5']])),
      block('Average days to deliver', hbars(top.filter((r) => r.avg != null).map((r) => ({ k: r.c, v: r.avg, lab: fDay(r.avg) + 'd', cls: r.near ? 'color-accent' : 'color-ink-2' })), fDay, 'Average days by city'), keys([['Near Gujranwala', 'k3'], ['Other cities', 'k-ink']])));
    w.append(sec('Speed by city', 'Busiest cities first. A city with fewer than 10 parcels is a hint, not a verdict.', two));
    w.append(sec('Every city', null, table([{ h: 'City', v: (r) => [r.c, r.near ? 'Near' : ''] }, { h: 'Parcels', n: 1, v: (r) => fInt(r.n) }, { h: 'Delivered', n: 1, v: (r) => fInt(r.dl) }, { h: 'On promise', n: 1, v: (r) => fPct(r.onRate) }, { h: 'Avg days', n: 1, v: (r) => fDay(r.avg) }, { h: 'Returned', n: 1, v: (r) => fPct(r.retRate) }, { h: 'Still out', n: 1, v: (r) => fInt(r.open) }], rows)));
    return w;
  }

  // ---------- Returns ----------
  function returns() {
    const ps = parcels(), w = el('div');
    const ret = ps.filter((p) => p.st === 'returned' || p.st === 'returning'), S = stats(ps);
    w.append(figs([{ l: 'Returned or returning', v: ret.length, alert: ret.length > 0 }, { l: 'Return rate', v: S.retRate, f: fPct, sub: 'of parcels with an outcome' }, { l: 'Return charges', v: sum(ret, (p) => (p.rfee || 0) + (p.rtax || 0)), f: fK }, { l: 'COD lost', v: sum(ret, (p) => p.cod), f: fK, hot: ret.length > 0 }]));
    const rsn = {}; ret.forEach((p) => { const k = p.why ? why(p.why) : 'No reason given'; rsn[k] = (rsn[k] || 0) + 1; });
    const att = [0, 0, 0]; ps.filter((p) => p.att != null && (p.st === 'delivered' || p.st === 'returned')).forEach((p) => att[Math.min(2, Math.max(0, p.att - 1))]++);
    const two = el('div', 'two');
    two.append(block('Why parcels came back', Object.keys(rsn).length ? hbars(Object.entries(rsn).sort((x, y) => y[1] - x[1]).map(([k, v]) => ({ k, v, cls: 'color-error' })), fInt, 'Return reasons', { lw: 200 }) : empty('No returns', ' Nothing came back in these dates.', true)),
      block('Attempts before the outcome', hbars([['First attempt', att[0]], ['Second attempt', att[1]], ['Three or more', att[2]]].map(([k, v], i) => ({ k, v, cls: ['color-good', 'color-accent', 'color-error'][i] })), fInt, 'Attempts before outcome')));
    w.append(sec('Why they come back', null, two));
    const wk = weekly(ps).map((x) => ({ k: x.k, v: (x.on + x.late + x.ret) ? x.ret / (x.on + x.late + x.ret) : null, n: x.on + x.late + x.ret }));
    w.append(sec('Return rate, week by week', 'Returned as a share of parcels that reached an outcome that week.', lineChart(wk, wkLab, (v) => Math.round(v * 100) + '%', null, 'Return rate per week')));
    const cols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Handed over', v: (r) => fD(r.hd) }, { h: 'Status', v: (r) => tag(r.st) }, { h: 'Attempts', n: 1, v: (r) => r.att ?? '-' }, { h: 'Reason', v: (r) => why(r.why) }, { h: 'COD', n: 1, v: (r) => fRs(r.cod) }];
    w.append(sec('Returned parcels', null, ret.length ? table(cols, [...ret].sort((x, y) => (y.hd || '').localeCompare(x.hd || ''))) : empty('No returns', ' Nothing came back in these dates.', true)));
    return w;
  }

  // ---------- Pickups ----------
  function pickups() {
    const w = el('div'), cut = D.app.cfg.pickup_cutoff, ch = +cut.slice(0, 2), hrs = D.hours, tot = hrs.reduce((a, b) => a + b, 0) || 1;
    const before = hrs.slice(0, ch).reduce((a, b) => a + b, 0);
    const legs = el('div', 'legs');
    const leg = (time, title, text) => { const l = el('div', 'leg'); l.append(el('span', 'leg-time', time), el('span', 'leg-title', title), el('p', null, text)); return l; };
    legs.append(leg(fPct(before / tot), 'Before ' + cut, 'of orders, last 30 days. Booked before the cut-off, these go out with the same-day pickup.'),
      leg(fPct(1 - before / tot), 'After ' + cut, 'wait for the next pickup. A slow afternoon booking adds a full day to these.'));
    w.append(sec('The ' + cut + ' cut-off', 'When orders arrive decides whether they leave today.', legs,
      groupBars(hrs.map((v, i) => ({ k: i, v })).filter((x) => x.k >= 7 || x.v), [{ key: 'v', lab: 'Orders', cls: 'color-accent' }], (h) => String(h).padStart(2, '0') + ':00', 'Orders by hour of day', { h: 220, mark: ch, markLab: 'Cut-off ' + cut, tickW: 52 })));
    const dd = D.daily.slice(-21);
    w.append(sec('Orders, bookings and pickups', 'Last 21 days. Booked and picked up count PostEx scans on that day.',
      groupBars(dd.map((x) => ({ k: x.d, o: x.orders, b: x.booked, p: x.picked })), [{ key: 'o', lab: 'Orders', cls: 'color-ink-2' }, { key: 'b', lab: 'Booked', cls: 'color-accent' }, { key: 'p', lab: 'Picked up', cls: 'color-good' }], fDs, 'Orders, bookings and pickups per day'),
      keys([['Orders', 'k-ink'], ['Booked', 'k3'], ['Picked up', 'k0']]),
      table([{ h: 'Day', v: (r) => fD(r.d) }, { h: 'Orders', n: 1, v: (r) => fInt(r.orders) }, { h: 'Cancelled', n: 1, v: (r) => fInt(r.cancelled) }, { h: 'Booked', n: 1, v: (r) => fInt(r.booked) }, { h: 'Picked up', n: 1, v: (r) => fInt(r.picked) }], [...dd].reverse(), { limit: 7 })));
    return w;
  }

  // ---------- Costs ----------
  function costs() {
    const ps = parcels(), w = el('div');
    const paid = ps.filter((p) => p.fee != null);
    const cost = (p) => (p.fee || 0) + (p.tax || 0) + (p.st === 'returned' ? (p.rfee || 0) + (p.rtax || 0) : 0);
    const tc = sum(paid, cost), ship = sum(paid, (p) => p.ship), sales = sum(paid, (p) => p.total);
    const under = paid.filter((p) => (p.ship || 0) < cost(p));
    if (!paid.length) { w.append(empty('No PostEx charges in these dates', ' Pick a longer range above.')); return w; }
    w.append(figs([{ l: 'Cost per parcel', v: tc / paid.length, f: fRs, sub: 'fee, tax and returns' }, { l: 'Total PostEx cost', v: tc, f: fK }, { l: 'Delivery charged', v: ship, f: fK }, { l: 'Cost covered', v: tc ? ship / tc : null, f: fPct, hot: true, sub: 'by what customers paid' }, { l: 'Of order value', v: sales ? tc / sales : null, f: fPct }]));
    const g = (k) => { const a = paid.filter((p) => p.g === k); return { n: a.length, fee: a.length ? sum(a, (p) => p.fee) / a.length : 0, tax: a.length ? sum(a, (p) => p.tax) / a.length : 0, ret: a.length ? sum(a.filter((p) => p.st === 'returned'), (p) => (p.rfee || 0) + (p.rtax || 0)) / a.length : 0, ship: a.length ? sum(a, (p) => p.ship) / a.length : 0 }; };
    const N = g('near'), F = g('far');
    w.append(sec('Cost per parcel against what customers paid', 'From the fee and tax PostEx reports on each parcel. Return charges are spread over every parcel in the group.',
      groupBars([{ k: 'Near Gujranwala', ...N }, { k: 'Other cities', ...F }].map((x) => ({ k: x.k, fee: x.fee, tax: x.tax, ret: x.ret, ship: x.ship })), [{ key: 'fee', lab: 'Fee', cls: 'color-ink-2' }, { key: 'tax', lab: 'Tax', cls: 'color-muted' }, { key: 'ret', lab: 'Returns', cls: 'color-error' }, { key: 'ship', lab: 'Charged', cls: 'color-accent' }], (k) => k, 'Average cost per parcel', { h: 240, yFmt: (v) => 'Rs ' + v, vFmt: fRs, tickW: 40 }),
      keys([['Fee', 'k-ink'], ['Tax', 'k-mute'], ['Return charges', 'k5'], ['Delivery charged', 'k3']]),
      table([{ h: '', v: (r) => r[0] }, { h: 'Parcels', n: 1, v: (r) => fInt(r[1].n) }, { h: 'Avg fee', n: 1, v: (r) => fRs(r[1].fee) }, { h: 'Avg tax', n: 1, v: (r) => fRs(r[1].tax) }, { h: 'Returns per parcel', n: 1, v: (r) => fRs(r[1].ret) }, { h: 'Avg charged', n: 1, v: (r) => fRs(r[1].ship) }], [['Near Gujranwala', N], ['Other cities', F]])));
    w.append(sec('Charged less than it cost', fInt(under.length) + ' of ' + fInt(paid.length) + ' parcels. Expected on orders with free delivery.',
      under.length ? table([{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Order value', n: 1, v: (r) => fRs(r.total) }, { h: 'Charged', n: 1, v: (r) => fRs(r.ship) }, { h: 'PostEx cost', n: 1, v: (r) => fRs(cost(r)) }, { h: 'Gap', n: 1, v: (r) => fRs(cost(r) - (r.ship || 0)) }], under, { limit: 15 }) : empty('Every parcel paid its way', ' Delivery charged covered the PostEx cost each time.', true)));
    return w;
  }

  // ---------- Bills ----------
  function bills() {
    const w = el('div'), tol = D.app.cfg.weight_tolerance_kg;
    const over = D.parcels.filter((p) => p.pw && p.sw && p.pw > p.sw + tol).sort((a, b) => (b.pw - b.sw) - (a.pw - a.sw));
    w.append(figs([{ l: 'Weight claims', v: over.length, alert: over.length > 0 }, { l: 'Extra weight billed', v: sum(over, (p) => p.pw - p.sw), f: (v) => v.toFixed(1) + ' kg' }, { l: 'Fees on these', v: sum(over, (p) => p.fee), f: fK, hot: over.length > 0 }, { l: 'Products with no weight', v: D.weights.length, alert: D.weights.length > 0 }]));
    const cols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Handed over', v: (r) => fD(r.hd) }, { h: 'Shopify', n: 1, v: (r) => r.sw.toFixed(2) + ' kg' }, { h: 'PostEx', n: 1, v: (r) => r.pw.toFixed(2) + ' kg' }, { h: 'Difference', n: 1, v: (r) => '+' + (r.pw - r.sw).toFixed(2) + ' kg' }, { h: 'PostEx fee', n: 1, v: (r) => fRs(r.fee) }];
    w.append(sec('Weight claims', 'PostEx weighed these more than ' + tol + ' kg above the packed weight in Shopify. Raise them before paying the bill.',
      tools('The list PostEx support needs.', csvBtn('tawaana-weight-claims.csv', cols, over)),
      over.length ? table(cols, over) : empty('Weights match', ' PostEx weights match Shopify on every parcel.', true)));
    const cc = !D.app.cfg.contract ? [] : D.parcels.filter((p) => p.fee != null).map((p) => ({ ...p, ex: contractCost(p) })).filter((p) => p.ex);
    const flag = cc.filter((p) => (p.fee || 0) + (p.tax || 0) - p.ex.total > (D.app.cfg.contract || {}).tolerance_rs);
    const ccols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Service', v: (r) => r.ex.svc }, { h: 'Billed kg', n: 1, v: (r) => r.ex.kg + ' kg' }, { h: 'Contract', n: 1, v: (r) => fRs(r.ex.total) }, { h: 'PostEx billed', n: 1, v: (r) => fRs((r.fee || 0) + (r.tax || 0)) }, { h: 'Difference', n: 1, v: (r) => { const d = (r.fee || 0) + (r.tax || 0) - r.ex.total; const t = el('span', 'tag ' + (d > (D.app.cfg.contract || {}).tolerance_rs ? 'bad' : d < -5 ? 'ok' : ''), (d > 0 ? '+' : '') + fRs(d)); return t; } }];
    w.append(sec('Contract check', 'What each parcel should cost under the PostEx contract (first kg, extra kg, Overland, 20% fuel, 16% tax) against what PostEx billed. Over by more than Rs ' + (D.app.cfg.contract || {}).tolerance_rs + ' is flagged.',
      figs([{ l: 'Parcels billed', v: cc.length }, { l: 'Over contract', v: flag.length, alert: flag.length > 0 }, { l: 'Overcharged', v: sum(flag, (p) => (p.fee || 0) + (p.tax || 0) - p.ex.total), f: fRs, hot: flag.length > 0 }, { l: 'Billed against contract', v: sum(cc, (p) => p.ex.total) ? sum(cc, (p) => (p.fee || 0) + (p.tax || 0)) / sum(cc, (p) => p.ex.total) : null, f: fPct }]),
      flag.length ? tools('The overcharges, for PostEx support.', csvBtn('tawaana-contract-overcharges.csv', ccols, flag)) : null,
      !D.app.cfg.contract ? empty('Contract rates are not loaded yet', ' They come from the COSTING_JSON secret in GitHub.') : cc.length ? table(ccols, [...cc].sort((a, b) => ((b.fee || 0) + (b.tax || 0) - b.ex.total) - ((a.fee || 0) + (a.tax || 0) - a.ex.total))) : empty('PostEx has not billed a parcel yet', ' The fee appears on a parcel once PostEx invoices it, usually after delivery. The check fills in then.')));
    w.append(sec('Products with no weight in Shopify', 'Sold in the last 60 days with 0 g. PostEx then books them at the default weight.',
      D.weights.length ? table([{ h: 'Product', v: (r) => r.item }, { h: 'Orders', n: 1, v: (r) => fInt(r.orders) }], D.weights) : empty('Every product has a weight', null, true)));
    return w;
  }

  // ---------- Money ----------
  function money() {
    const w = el('div');
    const dl = D.parcels.filter((p) => p.st === 'delivered' && (p.cod || 0) > 0);
    const settled = dl.filter((p) => p.settle), pend = dl.filter((p) => !p.settle);
    const net = (p) => (p.cod || 0) - (p.fee || 0) - (p.tax || 0);
    const retCost = sum(D.parcels.filter((p) => p.st === 'returned'), (p) => (p.fee || 0) + (p.tax || 0) + (p.rfee || 0) + (p.rtax || 0));
    w.append(figs([{ l: 'COD collected', v: sum(dl, (p) => p.cod), f: fK }, { l: 'Paid out', v: sum(settled, (p) => p.cod), f: fK }, { l: 'Still to be paid', v: sum(pend, (p) => p.cod), f: fK, hot: pend.length > 0, sub: fInt(pend.length) + ' parcels' }, { l: 'After fees', v: sum(pend, net), f: fK, sub: 'what should land' }, { l: 'Return charges', v: retCost, f: fK }]));
    const by = {}; settled.forEach((p) => { const k = p.sdate || 'No date'; const x = by[k] || (by[k] = { d: k, n: 0, cod: 0, fees: 0, cpr: new Set() }); x.n++; x.cod += p.cod || 0; x.fees += (p.fee || 0) + (p.tax || 0); if (p.cpr) x.cpr.add(p.cpr); });
    const rows = Object.values(by).sort((a, b) => b.d.localeCompare(a.d));
    const dated = rows.filter((r) => r.d !== 'No date').slice(0, 16).reverse();
    w.append(sec('Payouts by settlement date', 'What PostEx settled each day, and what should reach the bank after its fees and tax. Match these against the bank statement.',
      dated.length ? groupBars(dated.map((r) => ({ k: r.d, cod: r.cod, bank: r.cod - r.fees })), [{ key: 'cod', lab: 'COD settled', cls: 'color-ink-2' }, { key: 'bank', lab: 'To the bank', cls: 'color-good' }], fDs, 'Payouts by settlement date', { yFmt: (v) => v >= 1000 ? (v / 1000) + 'k' : v, vFmt: fRs }) : null,
      dated.length ? keys([['COD settled', 'k-ink'], ['Should reach the bank', 'k0']]) : null,
      rows.length ? table([{ h: 'Settled on', v: (r) => r.d === 'No date' ? r.d : fD(r.d) }, { h: 'Parcels', n: 1, v: (r) => fInt(r.n) }, { h: 'COD', n: 1, v: (r) => fRs(r.cod) }, { h: 'Fees and tax', n: 1, v: (r) => fRs(r.fees) }, { h: 'To the bank', n: 1, v: (r) => fRs(r.cod - r.fees) }, { h: 'Receipt no.', mono: 1, v: (r) => [...r.cpr].join(', ') || '-' }], rows, { limit: 10 }) : empty('No payouts yet', ' PostEx has not settled any parcel.')));
    const asof = new Date(D.app.as_of.replace(' ', 'T') + ':00+05:00');
    const cols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'Delivered', v: (r) => fD(r.dl) }, { h: 'Days waiting', n: 1, v: (r) => r.dl ? Math.floor((asof - new Date(r.dl.replace(' ', 'T') + ':00+05:00')) / 864e5) : '-' }, { h: 'COD', n: 1, v: (r) => fRs(r.cod) }, { h: 'After fees', n: 1, v: (r) => fRs(net(r)) }];
    w.append(sec('COD still to be paid', 'Delivered COD parcels PostEx has not settled, oldest first.',
      tools('For a payout query with PostEx.', csvBtn('tawaana-cod-unpaid.csv', cols, pend)),
      pend.length ? table(cols, [...pend].sort((a, b) => (a.dl || '').localeCompare(b.dl || ''))) : empty('All paid', ' Every delivered COD parcel has been settled.', true)));
    return w;
  }

  // ---------- costing model ----------
  const PARTS = (sku) => {
    const s = String(sku || '').toUpperCase().replace(/^TW-/, '');
    if (s === 'SET-STARTER') return ['TAWA-13', 'PAN-24'];
    const st = /^SET-STARTER-(\d+)-(\d+)$/.exec(s);
    if (st) return ['TAWA-' + st[1], 'PAN-' + st[2]];
    const k = /^SET-KIT-T(\d+)-P(\d+)-H(\d+)$/.exec(s);
    if (k) return ['TAWA-' + k[1], 'PAN-' + k[2], 'HOT-' + k[3]];
    return [s];
  };
  const unitCost = (sku) => { const c = D.app.cfg.product_cost || {}; let t = 0; for (const p of PARTS(sku)) { if (c[p] == null) return null; t += c[p]; } return t; };
  const BIG = (sku) => /SET-STARTER|SET-KIT/i.test(sku || '');
  const prodName = (sku) => { const s = String(sku || '').toUpperCase().replace(/^TW-/, ''); if (/^SET-STARTER/.test(s)) return 'Starter set'; if (/^SET-KIT/.test(s)) return 'Jahez set'; const m = /^(TAWA|PAN|HOT)-(\d+)$/.exec(s); if (m) return { TAWA: 'Tawa ', PAN: 'Fry pan ', HOT: 'Hot plate ' }[m[1]] + m[2] + (m[1] === 'PAN' ? 'cm' : '"'); if (s === 'TURNER') return 'Turner'; return sku || 'No SKU'; };
  function contractCost(p) {
    const k = D.app.cfg.contract; if (!k) return null;
    const kg = Math.max(1, Math.ceil(((p.pw || p.sw || 0.5) - 1e-9)));
    const ot = String(p.otype || '').toLowerCase();
    const over = ot ? /overland/.test(ot) : (p.skus || []).some((x) => BIG(x[0]));
    const within = String(p.city || '').toUpperCase().replace(/[^A-Z]/g, '') === String(k.pickup_city || '').toUpperCase();
    const base = over ? k.overland_up_to_4kg + Math.max(0, kg - 4) * k.overland_extra_kg : (within ? k.within_city_first_kg : k.other_city_first_kg) + (kg - 1) * k.extra_kg;
    const fee = base * (1 + k.fuel_pct), tax = fee * k.tax_pct;
    return { kg, svc: (over ? 'Overland' : 'Normal') + (ot ? '' : ' (assumed)'), fee, tax, total: fee + tax };
  }
  const isInf = (c) => !((D.app.cfg.house_codes || []).map((x) => x.toUpperCase()).includes(String(c).toUpperCase()));
  function orderPL(p) {
    const M = D.app.cfg.model || {}, skus = p.skus || [];
    const cogs = skus.reduce((t, [sku, q]) => { const u = unitCost(sku); return u == null ? NaN : t + u * q; }, 0);
    const goods = (p.sub != null ? p.sub : (p.total || 0) - (p.ship || 0));
    const done = p.st === 'delivered', back = p.st === 'returned' || p.st === 'returning';
    const billed = p.fee != null ? (p.fee || 0) + (p.tax || 0) + (back ? (p.rfee || 0) + (p.rtax || 0) : 0) : null;
    const ex = contractCost(p); const post = billed != null ? billed : ex ? ex.total : 0;
    const inf = (p.codes || []).filter(isInf);
    const pr = p.kind === 'pr';
    const rev = back || pr ? 0 : (p.total || 0);
    const pf = p.pay === 'payfast' && !back ? (p.total || 0) * ((M.payfast_fee_pct || 0) + (M.shopify_third_party_fee_pct || 0)) : 0;
    const comm = inf.length && !back && !pr ? goods * (M.influencer_commission_pct || 0) : 0;
    // 28 Dec 2026: Finance Act 2025 e-commerce tax. PostEx keeps 2% income tax + 2% sales tax of the COD it collects; on online payments the bank keeps about 1% + 2%. Overridable from COSTING_JSON model.cod_tax_pct / online_tax_pct.
    const codTax = M.cod_tax_pct != null ? M.cod_tax_pct : 0.04, onTax = M.online_tax_pct != null ? M.online_tax_pct : 0.03;
    const gtax = pr ? 0 : (done ? (p.cod || 0) * codTax : 0) + (p.pay === 'payfast' && !back ? (p.total || 0) * onTax : 0);
    const prod = back ? 0 : cogs;
    const pack = M.packaging_per_order || 0, fixed = M.fixed_per_order || 0;
    const margin = rev - prod - pack - post - pf - comm - gtax - fixed;
    return { rev, cogs: prod, post, postEst: billed == null, pf, comm, gtax, pack, fixed, margin, inf, done, back, pr, missing: isNaN(cogs) };
  }
  const month = (s) => (s || '').slice(0, 7);
  const fMon = (k) => { const [y, m] = k.split('-'); return MON[+m - 1] + ' ' + y; };
  function adSpend(fromDay) {
    const m = D.meta; if (!m || !m.ok) return null;
    return sum(m.days.filter((x) => !fromDay || x.d >= fromDay), (x) => x.spend);
  }
  function rangeStart() { if (st.r === 'all') return null; const end = new Date(D.app.as_of.slice(0, 10) + 'T00:00:00Z'); end.setUTCDate(end.getUTCDate() - (+st.r)); return end.toISOString().slice(0, 10); }

  // ---------- Profit ----------
  function profit() {
    const w = el('div'), M = D.app.cfg.model || {};
    if (!D.app.cfg.model || !D.app.cfg.product_cost) { w.append(empty('Costs are not loaded yet', ' The product costs, PostEx contract and margin model come from the COSTING_JSON secret in GitHub. Add it and this tab fills in at the next check.')); return w; }
    const ps = parcels().filter((p) => p.kind !== 'test' && p.kind !== 'personal' && p.st !== 'cancelled');
    if (!ps.length) { w.append(empty('No parcels in these dates', ' Pick a longer range above.')); return w; }
    const rows = ps.map((p) => ({ ...p, pl: orderPL(p) }));
    const sales = rows.filter((r) => !r.pl.pr), dl = sales.filter((r) => r.pl.done), moving = sales.filter((r) => !r.pl.done && !r.pl.back), back = sales.filter((r) => r.pl.back), pr = rows.filter((r) => r.pl.pr);
    const spend = adSpend(rangeStart());
    const adPer = spend != null && dl.length ? spend / dl.length : null;
    const adTarget = M.ad_per_delivered_order || 0;
    const ad = adPer != null ? adPer : adTarget;
    const prCost = sum(pr, (r) => r.pl.cogs + r.pl.post + r.pl.pack);
    const retCost = sum(back, (r) => r.pl.post + r.pl.pack);
    const dlMargin = sum(dl, (r) => r.pl.margin) - ad * dl.length;
    const per = dl.length ? dlMargin / dl.length : null;
    w.append(figs([
      { l: 'Delivered orders', v: dl.length, sub: fInt(moving.length) + ' still moving, ' + fInt(back.length) + ' returned' },
      { l: 'Profit per delivered order', v: per, f: fRs, hot: true, sub: 'after product, packing, PostEx, fees, tax, ads, fixed' },
      { l: 'Profit on delivered', v: dlMargin, f: fK, alert: dlMargin < 0 },
      { l: 'Ad cost per delivered', v: adPer, f: fRs, sub: 'target ' + fRs(adTarget) + (spend == null ? '. Meta not connected' : ''), alert: adPer != null && adPer > adTarget },
      { l: 'Returns and PR cost', v: retCost + prCost, f: fK, sub: fInt(back.length) + ' returns, ' + fInt(pr.length) + ' PR parcels' }]));
    // should be vs actual
    const lines = [
      ['Product cost', dl.length ? sum(dl, (r) => r.pl.cogs) / dl.length : null, null],
      ['Packaging and flyer', M.packaging_per_order, M.packaging_per_order],
      ['PostEx, all in', dl.length ? sum(dl, (r) => r.pl.post) / dl.length : null, dl.length ? sum(dl, (r) => (contractCost(r) || {}).total || 0) / dl.length : null],
      ['PayFast and Shopify fees', dl.length ? sum(dl, (r) => r.pl.pf) / dl.length : null, null],
      ['Influencer commission', dl.length ? sum(dl, (r) => r.pl.comm) / dl.length : null, null],
      ['Tax kept by PostEx and bank', dl.length ? sum(dl, (r) => r.pl.gtax) / dl.length : null, null],
      ['Meta ads', adPer, adTarget],
      ['Fixed costs', M.fixed_per_order, M.fixed_per_order]];
    const tcols = [{ h: 'Per delivered order', v: (r) => r[0] }, { h: 'Should be (model, contract)', n: 1, v: (r) => r[2] == null ? 'Varies by order' : fRs(r[2]) }, { h: 'Actual', n: 1, v: (r) => r[1] == null ? (r[0] === 'Meta ads' ? 'Not connected' : '-') : fRs(r[1]) }, { h: 'Gap', n: 1, v: (r) => r[1] == null || r[2] == null ? '-' : el('span', 'tag ' + (r[1] - r[2] > 1 ? 'bad' : r[1] - r[2] < -1 ? 'ok' : ''), (r[1] - r[2] > 0 ? '+' : '') + fRs(r[1] - r[2])) }];
    w.append(sec('Should be against actual', 'Per delivered order. Tax is ' + fPct(M.cod_tax_pct != null ? M.cod_tax_pct : 0.04) + ' of COD collected (2% income + 2% sales tax, kept by PostEx) and ' + fPct(M.online_tax_pct != null ? M.online_tax_pct : 0.03) + ' of online payments. The model is the pricing sheet of 24 Dec: Rs ' + fInt(M.packaging_per_order) + ' packing, Rs ' + fInt(adTarget) + ' ads, Rs ' + fInt(M.fixed_per_order) + ' fixed.' + (spend == null ? ' Meta spend is not connected yet, so ads use the target.' : ' Meta spend in these dates: ' + fRs(spend) + '.'), table(tcols, lines)));
    // per product
    const byP = {};
    sales.forEach((r) => { (r.skus || []).forEach(([sku, q]) => { const k = prodName(sku); const x = byP[k] || (byP[k] = { k, units: 0, orders: new Set(), dl: 0, rev: 0, margin: 0 }); x.units += q; x.orders.add(r.o); if (r.pl.done) { const share = (r.skus.length ? 1 / r.skus.length : 1); x.dl += share; x.rev += r.pl.rev * share; x.margin += (r.pl.margin - ad) * share; } }); });
    const pr_ = Object.values(byP).sort((a, b) => b.units - a.units);
    w.append(sec('By product', 'Delivered profit is split evenly across the products in an order. Sets count as one product.',
      table([{ h: 'Product', v: (r) => r.k }, { h: 'Units sold', n: 1, v: (r) => fInt(r.units) }, { h: 'Delivered orders', n: 1, v: (r) => fDay(r.dl) }, { h: 'Delivered sales', n: 1, v: (r) => fRs(r.rev) }, { h: 'Profit', n: 1, v: (r) => fRs(r.margin) }, { h: 'Per delivered', n: 1, v: (r) => r.dl ? fRs(r.margin / r.dl) : '-' }], pr_)));
    // per month
    const byM = {};
    rows.forEach((r) => { const k = month(r.od || r.hd); const x = byM[k] || (byM[k] = { k, orders: 0, dl: 0, rev: 0, margin: 0, back: 0, pr: 0 }); if (r.pl.pr) { x.pr += r.pl.cogs + r.pl.post + r.pl.pack; return; } x.orders++; if (r.pl.done) { x.dl++; x.rev += r.pl.rev; x.margin += r.pl.margin; } if (r.pl.back) x.back += r.pl.post + r.pl.pack; });
    const mrows = Object.values(byM).sort((a, b) => b.k.localeCompare(a.k));
    mrows.forEach((x) => { const sp = D.meta && D.meta.ok ? sum(D.meta.days.filter((d) => month(d.d) === x.k), (d) => d.spend) : null; x.ads = sp != null ? sp : adTarget * x.dl; x.adReal = sp != null; x.net = x.margin - x.ads - x.back - x.pr; x.target = x.dl * (adTarget); });
    w.append(sec('By month', 'Ads use real Meta spend for the month when connected, else Rs ' + fInt(adTarget) + ' per delivered order. Fixed costs are in at Rs ' + fInt(M.fixed_per_order) + ' per order (Rs ' + fInt(M.fixed_per_month) + ' a month at plan volume).',
      table([{ h: 'Month', v: (r) => fMon(r.k) }, { h: 'Orders', n: 1, v: (r) => fInt(r.orders) }, { h: 'Delivered', n: 1, v: (r) => fInt(r.dl) }, { h: 'Delivered sales', n: 1, v: (r) => fRs(r.rev) }, { h: 'Ads', n: 1, v: (r) => [fRs(r.ads), r.adReal ? 'Meta, target ' + fRs(r.target) : 'target'] }, { h: 'Returns', n: 1, v: (r) => fRs(r.back) }, { h: 'PR parcels', n: 1, v: (r) => fRs(r.pr) }, { h: 'Profit', n: 1, v: (r) => el('span', 'tag ' + (r.net < 0 ? 'bad' : 'ok'), fRs(r.net)) }], mrows)));
    // per order
    const ocols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Status', v: (r) => r.pl.pr ? el('span', 'tag', 'PR') : tag(r.st) }, { h: 'Sale', n: 1, v: (r) => fRs(r.pl.rev) }, { h: 'Product', n: 1, v: (r) => r.pl.missing ? 'No cost' : fRs(r.pl.cogs) }, { h: 'PostEx', n: 1, v: (r) => [fRs(r.pl.post), r.pl.postEst ? 'contract est.' : 'billed'] }, { h: 'Fees', n: 1, v: (r) => fRs(r.pl.pf) }, { h: 'Commission', n: 1, v: (r) => r.pl.comm ? [fRs(r.pl.comm), r.pl.inf.join(', ')] : '-' }, { h: 'Tax', n: 1, v: (r) => r.pl.gtax ? fRs(r.pl.gtax) : '-' }, { h: 'Before ads', n: 1, v: (r) => fRs(r.pl.margin) }, { h: 'After ads', n: 1, v: (r) => { const v = r.pl.margin - (r.pl.pr || r.pl.back ? 0 : ad); return el('span', 'tag ' + (v < 0 ? 'bad' : 'ok'), fRs(v)); } }];
    w.append(sec('Every order', 'Orders still moving use the contract cost until PostEx bills them. Returns keep only the PostEx and packing cost. PR parcels are a marketing cost.',
      tools('All orders with their costs.', csvBtn('tawaana-profit-by-order.csv', ocols, rows)),
      table(ocols, [...rows].sort((a, b) => (b.od || b.hd || '').localeCompare(a.od || a.hd || '')), { limit: 20 })));
    return w;
  }

  // ---------- Influencers ----------
  function influencers() {
    const w = el('div'), M = D.app.cfg.model || {};
    const all = D.parcels.filter((p) => p.kind === 'sale' && (p.codes || []).some(isInf));
    const by = {};
    all.forEach((p) => { (p.codes || []).filter(isInf).forEach((c) => { const k = c.toUpperCase(); const x = by[k] || (by[k] = { k, orders: 0, dl: 0, moving: 0, back: 0, sales: 0, owed: 0 }); x.orders++; const goods = p.sub != null ? p.sub : (p.total || 0) - (p.ship || 0); if (p.st === 'delivered') { x.dl++; x.sales += goods; x.owed += goods * (M.influencer_commission_pct || 0); } else if (p.st === 'returned' || p.st === 'returning') x.back++; else x.moving++; }); });
    const rows = Object.values(by).sort((a, b) => b.owed - a.owed || b.orders - a.orders);
    w.append(figs([{ l: 'Codes used', v: rows.length }, { l: 'Orders with a code', v: all.length }, { l: 'Delivered', v: sum(rows, (r) => r.dl) }, { l: 'Sales delivered', v: sum(rows, (r) => r.sales), f: fK }, { l: 'Commission owed', v: sum(rows, (r) => r.owed), f: fRs, hot: true, sub: fPct(M.influencer_commission_pct) + ' of product value, delivered only' }]));
    const cols = [{ h: 'Code', mono: 1, v: (r) => r.k }, { h: 'Orders', n: 1, v: (r) => fInt(r.orders) }, { h: 'Delivered', n: 1, v: (r) => fInt(r.dl) }, { h: 'Still moving', n: 1, v: (r) => fInt(r.moving) }, { h: 'Returned', n: 1, v: (r) => fInt(r.back) }, { h: 'Sales delivered', n: 1, v: (r) => fRs(r.sales) }, { h: 'Commission owed', n: 1, v: (r) => fRs(r.owed) }];
    w.append(sec('By code', 'Commission is ' + fPct(M.influencer_commission_pct) + ' of product value after discounts, without delivery, on delivered orders only. Codes PREPAID10, WELCOME10, SHUKRIYA10 and PR gifts are not influencer codes.',
      rows.length ? tools('For the monthly payout.', csvBtn('tawaana-influencer-commission.csv', cols, rows)) : null,
      rows.length ? table(cols, rows) : empty('No influencer code used yet', ' Orders show here once a customer checks out with one of the 15 codes.')));
    const ocols = [{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Code', mono: 1, v: (r) => r.codes.filter(isInf).join(', ') }, { h: 'Ordered', v: (r) => fD(r.od || r.hd) }, { h: 'Status', v: (r) => tag(r.st) }, { h: 'Product value', n: 1, v: (r) => fRs(r.sub) }, { h: 'Commission', n: 1, v: (r) => r.st === 'delivered' ? fRs((r.sub || 0) * (M.influencer_commission_pct || 0)) : 'When delivered' }];
    if (all.length) w.append(sec('Orders with a code', null, table(ocols, [...all].sort((a, b) => (b.od || '').localeCompare(a.od || '')))));
    return w;
  }

  // ---------- PayFast ----------
  function payfast() {
    const w = el('div'), M = D.app.cfg.model || {};
    const rate = (M.payfast_fee_pct || 0) + (M.shopify_third_party_fee_pct || 0);
    const pf = (D.payfast || []).map((o) => { const ok = o.tx.filter((t) => t.st === 'SUCCESS' && (t.kind === 'SALE' || t.kind === 'CAPTURE')); const ref = o.tx.filter((t) => t.st === 'SUCCESS' && t.kind === 'REFUND'); const paid = sum(ok, (t) => t.amt) - sum(ref, (t) => t.amt); const p = D.parcels.find((x) => x.o === o.o); return { ...o, paid, refunded: sum(ref, (t) => t.amt), failed: o.tx.filter((t) => t.st !== 'SUCCESS').length, pfee: paid * (M.payfast_fee_pct || 0), sfee: paid * (M.shopify_third_party_fee_pct || 0), st: p ? p.st : null, at: (ok[0] || {}).at || o.d }; });
    const paid = pf.filter((o) => o.paid > 0);
    const allSales = D.parcels.filter((p) => p.kind === 'sale' && p.st !== 'cancelled').length + 0;
    w.append(figs([{ l: 'Paid by PayFast', v: paid.length, sub: allSales ? fPct(paid.length / allSales) + ' of orders' : null }, { l: 'Taken by card', v: sum(paid, (o) => o.paid), f: fK }, { l: 'PayFast fee', v: sum(paid, (o) => o.pfee), f: fRs, sub: fPct(M.payfast_fee_pct) + ' assumed' }, { l: 'Shopify fee', v: sum(paid, (o) => o.sfee), f: fRs, sub: fPct(M.shopify_third_party_fee_pct) + ' on outside gateways' }, { l: 'Should reach the bank', v: sum(paid, (o) => o.paid * (1 - rate)), f: fK, hot: true }, { l: 'Failed or pending tries', v: sum(pf, (o) => o.failed), alert: sum(pf, (o) => o.failed) > 0 }]));
    const cols = [{ h: 'Order', v: (r) => r.o }, { h: 'Paid on', v: (r) => fD(r.at) }, { h: 'Discount', v: (r) => r.codes.join(', ') || '-' }, { h: 'Taken', n: 1, v: (r) => fRs(r.paid) }, { h: 'Refunded', n: 1, v: (r) => r.refunded ? fRs(r.refunded) : '-' }, { h: 'PayFast fee', n: 1, v: (r) => fRs(r.pfee) }, { h: 'Shopify fee', n: 1, v: (r) => fRs(r.sfee) }, { h: 'Net', n: 1, v: (r) => fRs(r.paid - r.pfee - r.sfee) }, { h: 'Parcel', v: (r) => r.st ? tag(r.st) : '-' }];
    w.append(sec('PayFast orders', 'From the PayFast transactions on each Shopify order. Fees use the rates in the model until PayFast settlement data is connected. Match the net against PayFast payouts in the bank.',
      tools('For PayFast reconciliation.', csvBtn('tawaana-payfast.csv', cols, pf)),
      pf.length ? table(cols, [...pf].sort((a, b) => (b.at || '').localeCompare(a.at || ''))) : empty('No PayFast payments yet', null)));
    const notZero = paid.map((o) => D.parcels.find((p) => p.o === o.o)).filter((p) => p && (p.cod || 0) > 0);
    w.append(sec('Prepaid but PostEx will collect', 'PayFast orders where PostEx still shows a COD amount. The customer would pay twice.',
      notZero.length ? table([{ h: 'Order', v: (r) => [r.o, r.city] }, { h: 'Tracking', mono: 1, v: (r) => r.t }, { h: 'PostEx COD', n: 1, v: (r) => fRs(r.cod) }], notZero) : empty('All clear', ' Every PayFast order is booked at COD 0.', true)));
    return w;
  }

  // ---------- start ----------
  const remembered = store.get();
  if (window.TAWAANA_PREVIEW) unlock('preview', false);
  else if (remembered) unlock(remembered, true);
  else $('pw').focus();
})();
