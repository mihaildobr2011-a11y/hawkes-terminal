// Интерфейс: загрузка данных, графики, панели.
(function () {
  'use strict';
  const LC = window.LightweightCharts;
  const { TF, TF_KEYS, run } = window.Strategy;

  const ASSETS = [{ id: 'BTCUSDT', label: 'BTC' }, { id: 'ETHUSDT', label: 'ETH' }];
  const MARKETS = [{ id: 'linear', label: 'Фьючерс' }, { id: 'spot', label: 'Спот' }];
  const PANES = [
    { id: 'vol', label: 'Волатильность Хоукса', color: '#38bdf8' },
    { id: 'zp', label: 'Z-score цены', color: '#e8b44a' },
    { id: 'zv', label: 'Z-score волатильности', color: '#a78bfa' },
    { id: 'eq', label: 'Доходность, %', color: '#2fbf8a' },
  ];
  const C = { long: '#2fbf8a', short: '#ef5468', accent: '#e8b44a', muted: '#8592a3', line: '#242c37', grid: '#151a21', bg: '#0d1015' };

  // ---------- Настройки ----------
  const KEY = 'hawkes.v1';
  const defaults = () => ({
    asset: 'BTCUSDT', tf: '4h', market: 'linear', auto: false,
    panes: { vol: true, zp: true, zv: true, eq: true },
    tab: 'stats',
    params: Object.fromEntries(TF_KEYS.map(k => [k, defParams(k)])),
  });
  function defParams(k) { const t = TF[k]; return { kappa: t.kappa, norm: t.norm, look: t.look, zPrice: t.zw, zVol: t.zw, fee: 0 }; }
  let S;
  try { S = Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { S = defaults(); }
  for (const k of TF_KEYS) S.params[k] = Object.assign(defParams(k), S.params[k] || {});
  const save = () => localStorage.setItem(KEY, JSON.stringify(S));

  // ---------- Данные ----------
  const DATA = {};   // `${market}:${symbol}:${tf}` -> свечи
  const RES = {};    // тот же ключ -> результат расчёта
  const key = (m, s, t) => `${m}:${s}:${t}`;
  const pending = {};

  function toCandles(rows, ms) {
    const now = Date.now();
    rows = rows.filter(r => r[0] + ms <= now); // только закрытые свечи
    const c = { ms: [], time: [], open: [], high: [], low: [], close: [], volume: [] };
    for (const r of rows) {
      c.ms.push(r[0]);
      c.time.push(Math.floor(r[0] / 1000) - new Date(r[0]).getTimezoneOffset() * 60); // местное время на шкале
      c.open.push(r[1]); c.high.push(r[2]); c.low.push(r[3]); c.close.push(r[4]); c.volume.push(r[5]);
    }
    return c;
  }

  function load(market, symbol, tf) {
    const k = key(market, symbol, tf);
    if (pending[k]) return pending[k];
    const t = TF[tf];
    status(`busy`, `Загрузка ${label(symbol)} ${t.label}…`);
    pending[k] = window.desk.klines({ key: k, category: market, symbol, interval: t.interval, ms: t.ms, days: t.days })
      .then(rows => {
        DATA[k] = toCandles(rows, t.ms);
        compute(market, symbol, tf);
        return DATA[k];
      })
      .finally(() => { delete pending[k]; });
    return pending[k];
  }
  window.desk.onProgress(d => {
    const [, s, t] = d.key.split(':');
    status('busy', `Загрузка ${label(s)} ${TF[t].label}: ${d.n.toLocaleString('ru-RU')} свечей`);
    if (d.key === key(S.market, S.asset, S.tf)) $('#loaderText').textContent = `Загружено ${d.n.toLocaleString('ru-RU')} свечей с Bybit…`;
  });

  function compute(market, symbol, tf) {
    const k = key(market, symbol, tf);
    if (!DATA[k] || DATA[k].close.length < 10) { RES[k] = null; return; }
    RES[k] = run(DATA[k], S.params[tf]);
  }

  // ---------- Помощники ----------
  const $ = s => document.querySelector(s);
  const label = id => (ASSETS.find(a => a.id === id) || {}).label || id;
  const pct = (v, d = 2) => Number.isFinite(v) ? (v >= 0 ? '+' : '') + (v * 100).toFixed(d) + '%' : '—';
  const pcls = v => !Number.isFinite(v) ? '' : v >= 0 ? 'pos' : 'neg';
  const num = (v, d = 2) => Number.isFinite(v) ? v.toLocaleString('ru-RU', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—';
  const price = v => num(v, v >= 1000 ? 1 : 2);
  const pad = n => String(n).padStart(2, '0');
  function fdate(ms, tf) {
    const d = new Date(ms);
    const day = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}`;
    return tf === '1d' ? day : `${day} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fshort(ms, tf) {
    const d = new Date(ms);
    return tf === '1d' ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}` : `${pad(d.getDate())}.${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  let toastT;
  function toast(text, err) { const t = $('#toast'); t.textContent = text; t.className = 'toast on' + (err ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', 4000); }
  function status(kind, text) {
    $('#status').innerHTML = `<span class="dot ${kind === 'busy' ? 'busy' : kind === 'err' ? 'err' : ''}"></span>${text}`;
  }
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  // ---------- Верхняя панель ----------
  function seg(el, items, cur, onPick) {
    el.innerHTML = items.map(i => `<button data-id="${i.id}" class="${i.id === cur ? 'on' : ''}">${i.label}</button>`).join('');
    el.onclick = e => { const b = e.target.closest('button'); if (b) onPick(b.dataset.id); };
  }
  function renderTop() {
    seg($('#asset'), ASSETS, S.asset, id => { S.asset = id; save(); show(); });
    seg($('#tf'), TF_KEYS.map(k => ({ id: k, label: TF[k].label })), S.tf, id => { S.tf = id; save(); show(); });
    seg($('#market'), MARKETS, S.market, id => { S.market = id; save(); show().then(loadAll); });
    $('#paneToggles').innerHTML = PANES.map(p => `<button class="chip ${S.panes[p.id] ? 'on' : ''}" data-id="${p.id}"><i style="background:${p.color}"></i>${p.label}</button>`).join('');
  }
  $('#paneToggles').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    S.panes[b.dataset.id] = !S.panes[b.dataset.id]; save(); renderTop(); drawChart(true);
  };
  $('#reload').onclick = () => {
    for (const k of Object.keys(DATA)) if (k.startsWith(S.market + ':')) delete DATA[k];
    show().then(loadAll);
  };
  $('#auto').checked = S.auto;
  $('#auto').onchange = e => { S.auto = e.target.checked; save(); toast(S.auto ? 'Новые свечи будут подгружаться каждую минуту' : 'Автообновление выключено'); };
  setInterval(() => {
    if (!S.auto) return;
    const k = key(S.market, S.asset, S.tf);
    const before = DATA[k] ? DATA[k].ms.length : 0;
    Promise.all(ASSETS.map(a => load(S.market, a.id, S.tf))).then(() => {
      if (DATA[k] && DATA[k].ms.length !== before) drawChart(true);
      renderSide(); updated();
    }).catch(() => {});
  }, 60e3);

  // ---------- График ----------
  let chart, series = {}, idx = new Map(), drawnKey = '';

  function seriesData(times, arr, f = v => v) {
    return times.map((t, i) => Number.isFinite(arr[i]) ? { time: t, value: f(arr[i]) } : { time: t });
  }
  function hline(s, price, color, style = 2) {
    s.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: false, lineVisible: true });
  }

  function drawChart(keepRange) {
    const k = key(S.market, S.asset, S.tf);
    const c = DATA[k], r = RES[k];
    let range = null;
    if (chart) {
      if (keepRange && drawnKey === k) range = chart.timeScale().getVisibleLogicalRange();
      chart.remove(); chart = null;
    }
    if (!c || !r) return;
    drawnKey = k;
    const tf = S.tf, T = c.time, n = T.length;
    idx = new Map(T.map((t, i) => [t, i]));

    chart = LC.createChart($('#chart'), {
      autoSize: true,
      layout: {
        background: { type: 'solid', color: C.bg }, textColor: C.muted, fontSize: 11,
        fontFamily: '"Segoe UI", system-ui, sans-serif',
        panes: { separatorColor: C.line, separatorHoverColor: '#3a4757', enableResize: true },
      },
      grid: { vertLines: { color: C.grid }, horzLines: { color: C.grid } },
      crosshair: { mode: LC.CrosshairMode.Normal, vertLine: { color: '#3a4757', labelBackgroundColor: '#2a3240' }, horzLine: { color: '#3a4757', labelBackgroundColor: '#2a3240' } },
      rightPriceScale: { borderColor: C.line, minimumWidth: 74 },
      timeScale: { borderColor: C.line, timeVisible: tf !== '1d', secondsVisible: false, rightOffset: 8 },
      localization: { locale: 'ru-RU' },
    });
    series = {};

    // Панель цены: фон позиции, свечи, отметки сделок
    const pos = chart.addSeries(LC.AreaSeries, { priceScaleId: 'pos', lineVisible: false, lineWidth: 1, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, lineType: 1, autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 1 } }) }, 0);
    pos.priceScale().applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    pos.setData(T.map((t, i) => {
      const col = r.sig[i] === 1 ? 'rgba(47,191,138,0.08)' : r.sig[i] === -1 ? 'rgba(239,84,104,0.09)' : 'rgba(0,0,0,0)';
      return { time: t, value: 1, topColor: col, bottomColor: col, lineColor: 'rgba(0,0,0,0)' };
    }));

    const candles = chart.addSeries(LC.CandlestickSeries, {
      upColor: C.long, downColor: C.short, wickUpColor: C.long, wickDownColor: C.short, borderVisible: false,
      priceFormat: { type: 'price', precision: c.close[n - 1] >= 1000 ? 1 : 2, minMove: c.close[n - 1] >= 1000 ? 0.1 : 0.01 },
    }, 0);
    candles.setData(T.map((t, i) => ({ time: t, open: c.open[i], high: c.high[i], low: c.low[i], close: c.close[i] })));
    series.candles = candles;

    const marks = [];
    for (let i = 1; i < n; i++) {
      const s = r.sig[i], p = r.sig[i - 1];
      if (s === p) continue;
      if (s === 1) marks.push({ time: T[i], position: 'belowBar', color: C.long, shape: 'arrowUp', text: 'L' });
      else if (s === -1) marks.push({ time: T[i], position: 'aboveBar', color: C.short, shape: 'arrowDown', text: 'S' });
      else marks.push({ time: T[i], position: p === 1 ? 'aboveBar' : 'belowBar', color: C.accent, shape: 'circle', size: 0.6 });
    }
    LC.createSeriesMarkers(candles, marks);

    let pane = 0;
    const factors = [3];

    if (S.panes.vol) {
      pane++; factors.push(1);
      const vh = chart.addSeries(LC.LineSeries, { color: '#38bdf8', lineWidth: 2, priceLineVisible: false, lastValueVisible: true, priceFormat: { type: 'price', precision: 3, minMove: 0.001 } }, pane);
      vh.setData(seriesData(T, r.vh));
      const q95 = chart.addSeries(LC.LineSeries, { color: 'rgba(239,84,104,.7)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, pane);
      q95.setData(seriesData(T, r.q95));
      const q05 = chart.addSeries(LC.LineSeries, { color: 'rgba(47,191,138,.7)', lineWidth: 1, lineStyle: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, pane);
      q05.setData(seriesData(T, r.q05));
    }

    if (S.panes.zp) {
      pane++; factors.push(1);
      const other = ASSETS.find(a => a.id !== S.asset);
      const ro = RES[key(S.market, other.id, tf)], co = DATA[key(S.market, other.id, tf)];
      if (ro && co) {
        const zo = chart.addSeries(LC.LineSeries, { color: 'rgba(133,146,163,.55)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: other.label }, pane);
        zo.setData(co.time.map((t, i) => Number.isFinite(ro.zPrice[i]) ? { time: t, value: ro.zPrice[i] } : { time: t }));
      }
      const zp = chart.addSeries(LC.LineSeries, { color: '#e8b44a', lineWidth: 2, priceLineVisible: false, title: label(S.asset), priceFormat: { type: 'price', precision: 2, minMove: 0.01 } }, pane);
      zp.setData(seriesData(T, r.zPrice));
      hline(zp, 2, 'rgba(239,84,104,.6)'); hline(zp, -2, 'rgba(47,191,138,.6)'); hline(zp, 0, '#2a3240', 0);
    }

    if (S.panes.zv) {
      pane++; factors.push(1);
      const zv = chart.addSeries(LC.HistogramSeries, { priceLineVisible: false, lastValueVisible: true, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } }, pane);
      zv.setData(T.map((t, i) => {
        const v = r.zVol[i];
        if (!Number.isFinite(v)) return { time: t };
        const a = Math.min(1, Math.abs(v) / 3) * 0.75 + 0.2;
        return { time: t, value: v, color: v >= 0 ? `rgba(167,139,250,${a})` : `rgba(76,141,255,${a * 0.7})` };
      }));
      hline(zv, 2, 'rgba(167,139,250,.6)'); hline(zv, -2, 'rgba(76,141,255,.5)');
    }

    if (S.panes.eq) {
      pane++; factors.push(1.2);
      const fmt = { type: 'custom', formatter: v => (v >= 0 ? '+' : '') + v.toFixed(Math.abs(v) < 10 ? 1 : 0) + '%', minMove: 0.1 };
      const hold = chart.addSeries(LC.LineSeries, { color: 'rgba(133,146,163,.6)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, title: 'Держать', priceFormat: fmt }, pane);
      hold.setData(T.map((t, i) => ({ time: t, value: (r.hold[i] - 1) * 100 })));
      const eq = chart.addSeries(LC.BaselineSeries, {
        baseValue: { type: 'price', price: 0 }, lineWidth: 2, priceLineVisible: false, title: 'Стратегия', priceFormat: fmt,
        topLineColor: C.long, topFillColor1: 'rgba(47,191,138,.22)', topFillColor2: 'rgba(47,191,138,.02)',
        bottomLineColor: C.short, bottomFillColor1: 'rgba(239,84,104,.02)', bottomFillColor2: 'rgba(239,84,104,.22)',
      }, pane);
      eq.setData(T.map((t, i) => ({ time: t, value: (r.equity[i] - 1) * 100 })));
    }

    const panes = chart.panes();
    panes.forEach((p, i) => p.setStretchFactor(factors[i] || 1));

    if (range) chart.timeScale().setVisibleLogicalRange(range);
    else chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 260), to: n + 6 });

    chart.subscribeCrosshairMove(p => legend(p && p.time !== undefined ? idx.get(p.time) : undefined));
    legend();
  }

  function legend(i) {
    const k = key(S.market, S.asset, S.tf), c = DATA[k], r = RES[k];
    if (!c || !r) { $('#legend').innerHTML = ''; return; }
    if (i === undefined) i = c.close.length - 1;
    const ch = i > 0 ? c.close[i] / c.close[i - 1] - 1 : NaN;
    const sig = r.sig[i] === 1 ? '<b class="pos">Лонг</b>' : r.sig[i] === -1 ? '<b class="neg">Шорт</b>' : '<b>Вне рынка</b>';
    $('#legend').innerHTML = `
      <span><b>${label(S.asset)}/USDT · ${TF[S.tf].name}</b></span>
      <span>${fdate(c.ms[i], S.tf)}</span>
      <span>О <b>${price(c.open[i])}</b></span><span>М <b>${price(c.high[i])}</b></span>
      <span>Н <b>${price(c.low[i])}</b></span><span>З <b>${price(c.close[i])}</b> <span class="${pcls(ch)}">${pct(ch)}</span></span>
      <span>${sig}</span>
      <span>Хоукс <b>${num(r.vh[i], 3)}</b></span>
      <span>Z цены <b>${num(r.zPrice[i])}</b></span>
      <span>Z волат. <b>${num(r.zVol[i])}</b></span>
      <span>Капитал <b class="${pcls(r.equity[i] - 1)}">${pct(r.equity[i] - 1, 1)}</b></span>`;
  }

  // ---------- Боковая панель ----------
  function zColor(z) {
    if (!Number.isFinite(z)) return null;
    const t = Math.min(1, Math.abs(z) / 3);
    const a = [42, 50, 64], b = z < 0 ? [47, 111, 224] : [224, 97, 47];
    return `rgb(${a.map((x, j) => Math.round(x + (b[j] - x) * t)).join(',')})`;
  }

  function renderHeat() {
    let h = '<div></div>' + TF_KEYS.map(k => `<div class="h">${TF[k].label}</div>`).join('');
    ASSETS.forEach((a, ai) => {
      if (ai) h += '<div class="sep"></div>';
      const rows = [['Цена', 'zPrice'], ['Волат.', 'zVol'], ['Сигнал', 'sig']];
      for (const [name, f] of rows) {
        h += `<div class="rl">${name === 'Цена' ? `<b>${a.label}</b>` : '<b style="visibility:hidden">' + a.label + '</b>'}${name}</div>`;
        for (const tf of TF_KEYS) {
          const r = RES[key(S.market, a.id, tf)];
          const cur = a.id === S.asset && tf === S.tf ? ' cur' : '';
          if (!r) { h += `<div class="c na${cur}" data-a="${a.id}" data-t="${tf}">…</div>`; continue; }
          const v = r[f][r[f].length - 1];
          if (f === 'sig') {
            const [txt, col] = v === 1 ? ['L', 'rgba(47,191,138,.28)'] : v === -1 ? ['S', 'rgba(239,84,104,.3)'] : ['—', '#1a2029'];
            h += `<div class="c${cur}" style="background:${col}" data-a="${a.id}" data-t="${tf}" title="${a.label} ${TF[tf].name}: ${v === 1 ? 'лонг' : v === -1 ? 'шорт' : 'вне рынка'}">${txt}</div>`;
          } else {
            const col = zColor(v);
            h += `<div class="c${cur}${col ? '' : ' na'}" style="${col ? 'background:' + col : ''}" data-a="${a.id}" data-t="${tf}" title="${a.label} ${TF[tf].name}, окно ${f === 'zPrice' ? S.params[tf].zPrice : S.params[tf].zVol}">${Number.isFinite(v) ? (v > 0 ? '+' : '') + v.toFixed(1) : '—'}</div>`;
          }
        }
      }
    });
    $('#heat').innerHTML = h;
  }
  $('#heat').onclick = e => {
    const c = e.target.closest('.c'); if (!c) return;
    S.asset = c.dataset.a; S.tf = c.dataset.t; save(); show();
  };

  function renderNow() {
    const k = key(S.market, S.asset, S.tf), c = DATA[k], r = RES[k];
    if (!c || !r) { $('#now').innerHTML = '<span class="label">Нет данных</span>'; return; }
    const n = c.close.length - 1, s = r.sig[n];
    const ch = c.close[n] / c.close[n - 1] - 1;
    const last = r.trades[r.trades.length - 1];
    let sub = '';
    if (s !== 0 && last && last.open) sub = `С ${fdate(last.entryTime * 1000 + new Date().getTimezoneOffset() * 60e3, S.tf)} по ${price(last.entryPrice)} · <span class="${pcls(last.pct)}">${pct(last.pct)}</span>`;
    else if (last) sub = `Последняя сделка: ${last.side === 1 ? 'лонг' : 'шорт'} <span class="${pcls(last.pct)}">${pct(last.pct)}</span>`;
    const st = s === 1 ? ['long', 'Лонг'] : s === -1 ? ['short', 'Шорт'] : ['flat', 'Вне рынка'];
    $('#now').innerHTML = `
      <span class="label">${label(S.asset)} · ${TF[S.tf].name} · сигнал</span><span class="label" style="text-align:right">Закрытие свечи</span>
      <span class="state ${st[0]}">${st[1]}</span><span class="price">${price(c.close[n])}</span>
      <span class="sub">${sub}</span><span class="sub r ${pcls(ch)}">${pct(ch)}</span>
      <span class="sub" style="grid-column:1/-1">Волатильность ${num(r.vh[n], 3)} · вход выше ${num(r.q95[n], 3)} · выход ниже ${num(r.q05[n], 3)}</span>`;
  }

  function renderStats() {
    const k = key(S.market, S.asset, S.tf), c = DATA[k], r = RES[k];
    if (!c || !r) { $('#tab-stats').innerHTML = ''; return; }
    const m = r.m, p = S.params[S.tf];
    $('#tab-stats').innerHTML = `
      <div class="metrics">
        <div class="metric wide"><span>Доходность стратегии</span><b class="${pcls(m.total)}">${pct(m.total, 1)}</b></div>
        <div class="metric"><span>Купить и держать</span><b class="${pcls(m.hold)}">${pct(m.hold, 1)}</b></div>
        <div class="metric"><span>Profit factor</span><b>${num(m.pf)}</b></div>
        <div class="metric"><span>Макс. просадка</span><b class="neg">${pct(m.maxDD, 1)}</b></div>
        <div class="metric"><span>Сделок</span><b>${m.trades}</b> <span style="display:inline;margin-left:6px;font-size:12px">${Number.isFinite(m.winRate) ? Math.round(m.winRate * 100) + '% в плюс' : ''}</span></div>
      </div>
      <div class="rows">
        <div class="row"><span>Лонги</span><b>${m.longs} · ${Number.isFinite(m.longWin) ? Math.round(m.longWin * 100) + '%' : '—'} · <span class="${pcls(m.longAvg)}">${pct(m.longAvg)}</span></b></div>
        <div class="row"><span>Шорты</span><b>${m.shorts} · ${Number.isFinite(m.shortWin) ? Math.round(m.shortWin * 100) + '%' : '—'} · <span class="${pcls(m.shortAvg)}">${pct(m.shortAvg)}</span></b></div>
        <div class="row"><span>Средняя сделка</span><b class="${pcls(m.avg)}">${pct(m.avg)}</b></div>
        <div class="row"><span>Время в рынке</span><b>${Math.round(m.inMarket * 100)}%</b></div>
        <div class="row"><span>Период</span><b>${fdate(c.ms[0], '1d')} — ${fdate(c.ms[c.ms.length - 1], '1d')}</b></div>
        <div class="row"><span>Свечей</span><b>${c.close.length.toLocaleString('ru-RU')}</b></div>
      </div>
      <div class="note">Лонги и шорты: количество · доля прибыльных · средний результат. Доходность в обычных процентах, с реинвестированием, комиссия ${p.fee}% за сторону. Сигналы считаются только по закрытым свечам. Прошлые результаты не гарантируют будущих.</div>`;
  }

  const PARAMS = [
    { group: 'Сигнал' },
    { id: 'kappa', label: 'Затухание Хоукса (κ)', min: 0.01, max: 0.5, step: 0.01, hint: 'Меньше — волатильность «помнит» дольше и сигналов меньше. Больше — реагирует быстрее.' },
    { id: 'norm', label: 'Окно ATR, свечей', min: 10, max: 1500, step: 1, hint: 'За сколько свечей считать средний размах для нормализации.' },
    { id: 'look', label: 'Окно процентилей, свечей', min: 10, max: 1500, step: 1, hint: 'За сколько свечей искать 5-й и 95-й процентили волатильности.' },
    { group: 'Z-score' },
    { id: 'zPrice', label: 'Окно z-score цены', min: 5, max: 2000, step: 1, presets: [20, 50, 100, 200, 500] },
    { id: 'zVol', label: 'Окно z-score волатильности', min: 5, max: 2000, step: 1, presets: [20, 50, 100, 200, 500] },
    { group: 'Торговля' },
    { id: 'fee', label: 'Комиссия за сторону, %', min: 0, max: 0.2, step: 0.005, hint: 'На Bybit тейкер около 0,055% на фьючерсах и 0,1% на споте.' },
  ];
  function renderParams() {
    const p = S.params[S.tf], t = TF[S.tf];
    $('#tab-params').innerHTML = `
      <div class="card-h"><h3>Параметры · ${t.name}</h3><button class="btn ghost" id="resetP" style="padding:3px 9px;font-size:12px">Стандартные</button></div>
      ${PARAMS.map(d => d.group ? `<div class="group-t">${d.group}</div>` : `
        <div class="param">
          <div class="ph"><label for="p-${d.id}">${d.label}</label><input type="number" id="p-${d.id}" data-id="${d.id}" min="${d.min}" max="${d.max}" step="${d.step}" value="${p[d.id]}"></div>
          <input type="range" data-id="${d.id}" min="${d.min}" max="${d.max}" step="${d.step}" value="${p[d.id]}">
          ${d.presets ? `<div class="presets">${d.presets.map(v => `<button data-id="${d.id}" data-v="${v}" class="${+p[d.id] === v ? 'on' : ''}">${v}</button>`).join('')}<button data-id="${d.id}" data-v="${t.zw}" class="${+p[d.id] === t.zw ? 'on' : ''}">Стандарт ${t.zw}</button></div>` : ''}
          ${d.hint ? `<small>${d.hint}</small>` : ''}
        </div>`).join('')}
      <div class="note">Настройки сохраняются отдельно для каждого таймфрейма и применяются к BTC и ETH.</div>`;
  }
  const applyParams = debounce(() => {
    for (const a of ASSETS) compute(S.market, a.id, S.tf);
    drawChart(true); renderSide();
  }, 120);
  function setParam(id, v) {
    const d = PARAMS.find(x => x.id === id);
    v = Math.min(d.max, Math.max(d.min, +v));
    if (!Number.isFinite(v)) return;
    if (d.step >= 1) v = Math.round(v);
    S.params[S.tf][id] = v; save();
    document.querySelectorAll(`#tab-params [data-id="${id}"]`).forEach(el => {
      if (el.tagName === 'INPUT') { if (document.activeElement !== el) el.value = v; }
      else el.classList.toggle('on', +el.dataset.v === v);
    });
    applyParams();
  }
  $('#tab-params').addEventListener('input', e => { if (e.target.dataset.id) setParam(e.target.dataset.id, e.target.value); });
  $('#tab-params').addEventListener('click', e => {
    if (e.target.id === 'resetP') { S.params[S.tf] = defParams(S.tf); save(); renderParams(); applyParams(); return; }
    const b = e.target.closest('.presets button'); if (b) setParam(b.dataset.id, b.dataset.v);
  });

  function renderTrades() {
    const k = key(S.market, S.asset, S.tf), r = RES[k];
    if (!r) { $('#tab-trades').innerHTML = ''; return; }
    const tz = new Date().getTimezoneOffset() * 60e3;
    const list = r.trades.slice().reverse().slice(0, 300);
    $('#tab-trades').innerHTML = !list.length ? '<div class="note">Сделок нет. Попробуй уменьшить окна или изменить κ.</div>' : `
      <div class="tbl-wrap"><table class="trades">
        <thead><tr><th></th><th>Вход</th><th>Цена</th><th title="Сколько свечей длилась сделка">Св.</th><th style="text-align:right">Итог</th></tr></thead>
        <tbody>${list.map(t => `<tr data-t="${t.entryTime}">
          <td><span class="tag ${t.side === 1 ? 'l' : 's'}">${t.side === 1 ? 'L' : 'S'}</span></td>
          <td title="Выход: ${t.open ? 'сделка открыта' : fdate(t.exitTime * 1000 + tz, S.tf) + ' по ' + price(t.exitPrice)}">${fshort(t.entryTime * 1000 + tz, S.tf)}</td>
          <td>${price(t.entryPrice)}</td>
          <td>${t.bars}</td>
          <td style="text-align:right" class="${pcls(t.pct)}">${t.open ? '<span class="open-dot" title="Сделка открыта"></span>' : ''}${pct(t.pct)}</td></tr>`).join('')}</tbody>
      </table></div>
      <div class="note">Показаны последние ${list.length} из ${r.trades.length}. Нажми на сделку — график перейдёт к ней. Наведи на дату — увидишь выход.</div>`;
  }
  $('#tab-trades').onclick = e => {
    const tr = e.target.closest('tr[data-t]'); if (!tr || !chart) return;
    const i = idx.get(+tr.dataset.t); if (i === undefined) return;
    chart.timeScale().setVisibleLogicalRange({ from: i - 120, to: i + 120 });
  };

  $('#sideTabs').onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    S.tab = b.dataset.t; save(); tabs();
  };
  function tabs() {
    document.querySelectorAll('#sideTabs button').forEach(b => b.classList.toggle('on', b.dataset.t === S.tab));
    for (const t of ['stats', 'params', 'trades']) $('#tab-' + t).hidden = t !== S.tab;
  }

  function renderSide() { renderNow(); renderHeat(); renderStats(); renderTrades(); }
  function updated() {
    const d = new Date();
    status('ok', `Bybit · ${MARKETS.find(m => m.id === S.market).label.toLowerCase()} · обновлено ${pad(d.getHours())}:${pad(d.getMinutes())}`);
  }

  // ---------- Показ ----------
  let showId = 0;
  async function show() {
    const my = ++showId;
    renderTop(); renderParams(); tabs();
    const k = key(S.market, S.asset, S.tf);
    if (!DATA[k]) $('#loader').classList.add('on'), $('#loaderText').textContent = 'Загрузка свечей с Bybit…';
    try {
      const other = ASSETS.find(a => a.id !== S.asset);
      await load(S.market, S.asset, S.tf);
      if (my !== showId) return;
      $('#loader').classList.remove('on');
      drawChart(false); renderSide(); updated();
      if (!DATA[key(S.market, other.id, S.tf)]) { await load(S.market, other.id, S.tf).catch(() => {}); if (my === showId) { drawChart(true); renderSide(); updated(); } }
    } catch (e) {
      if (my !== showId) return;
      $('#loader').classList.remove('on');
      status('err', 'Нет связи с Bybit');
      toast('Не удалось загрузить данные с Bybit: ' + (e.message || e) + '. Проверь интернет и нажми «Обновить».', true);
      renderSide();
    }
  }

  // Фоновая загрузка всех пар и таймфреймов для таблицы z-score
  async function loadAll() {
    for (const tf of TF_KEYS) for (const a of ASSETS) {
      const k = key(S.market, a.id, tf);
      if (DATA[k] && !pending[k]) continue;
      try { await load(S.market, a.id, tf); renderHeat(); } catch {}
    }
    updated();
  }

  show().then(loadAll);
})();
