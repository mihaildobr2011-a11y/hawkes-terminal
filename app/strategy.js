// Расчёты стратегии: ATR, фильтр Хоукса, сигнал, z-score, бэктест в обычных процентах.
// Работает и в программе (window.Strategy), и в Node (require) — для проверок.
(function (root) {
  'use strict';

  // Таймфреймы Bybit и стандартные параметры под каждый.
  // norm — окно ATR для нормализации диапазона свечи, look — окно процентилей сигнала,
  // kappa — скорость затухания фильтра Хоукса, days — сколько истории грузить.
  const TF = {
    '5m':  { interval: '5',   ms: 5 * 60e3,   label: '5м',  name: '5 минут',  days: 30,   norm: 288, look: 144, kappa: 0.1,  zw: 288 },
    '15m': { interval: '15',  ms: 15 * 60e3,  label: '15м', name: '15 минут', days: 90,   norm: 384, look: 192, kappa: 0.1,  zw: 192 },
    '1h':  { interval: '60',  ms: 60 * 60e3,  label: '1ч',  name: '1 час',    days: 365,  norm: 336, look: 168, kappa: 0.1,  zw: 168 },
    '4h':  { interval: '240', ms: 240 * 60e3, label: '4ч',  name: '4 часа',   days: 730,  norm: 84,  look: 42,  kappa: 0.1,  zw: 84 },
    '1d':  { interval: 'D',   ms: 1440 * 60e3, label: '1д', name: '1 день',   days: 2200, norm: 60,  look: 30,  kappa: 0.15, zw: 50 },
  };
  const TF_KEYS = Object.keys(TF);

  const isNum = v => typeof v === 'number' && !Number.isNaN(v);

  // Средний истинный диапазон по Уайлдеру: первые n значений — простое среднее, дальше сглаживание 1/n.
  function atr(high, low, close, n) {
    const len = close.length, out = new Array(len).fill(NaN);
    let sum = 0, cnt = 0, prev = NaN;
    for (let i = 1; i < len; i++) {
      const tr = Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
      if (cnt < n) {
        sum += tr; cnt++;
        if (cnt === n) { prev = sum / n; out[i] = prev; }
      } else {
        prev = prev + (tr - prev) / n;
        out[i] = prev;
      }
    }
    return out;
  }

  // Экспоненциально затухающий фильтр (интенсивность процесса Хоукса), как в исходном скрипте.
  function hawkes(x, kappa) {
    const a = Math.exp(-kappa), out = new Array(x.length).fill(NaN);
    for (let i = 1; i < x.length; i++) {
      out[i] = Number.isNaN(out[i - 1]) ? x[i] : out[i - 1] * a + x[i];
    }
    return out.map(v => v * kappa);
  }

  // Скользящий процентиль с линейной интерполяцией (как pandas rolling().quantile()).
  // Если в окне есть пропуск — результат пропуск.
  function rollingQuantile(x, w, q) {
    const out = new Array(x.length).fill(NaN);
    const win = [];
    let nan = 0;
    const ins = v => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m] < v) lo = m + 1; else hi = m; } win.splice(lo, 0, v); };
    const del = v => { let lo = 0, hi = win.length; while (lo < hi) { const m = (lo + hi) >> 1; if (win[m] < v) lo = m + 1; else hi = m; } win.splice(lo, 1); };
    for (let i = 0; i < x.length; i++) {
      const v = x[i];
      if (isNum(v)) ins(v); else nan++;
      if (i >= w) { const o = x[i - w]; if (isNum(o)) del(o); else nan--; }
      if (i >= w - 1 && nan === 0) {
        const pos = (w - 1) * q, f = Math.floor(pos), c = Math.min(f + 1, w - 1);
        out[i] = win[f] + (win[c] - win[f]) * (pos - f);
      }
    }
    return out;
  }

  // Z-score: насколько текущее значение отклонилось от среднего за окно, в стандартных отклонениях.
  function zscore(x, w) {
    const out = new Array(x.length).fill(NaN);
    if (w < 2) return out;
    for (let i = w - 1; i < x.length; i++) {
      let s = 0, ok = true;
      for (let j = i - w + 1; j <= i; j++) { if (!isNum(x[j])) { ok = false; break; } s += x[j]; }
      if (!ok) continue;
      const m = s / w;
      let v = 0;
      for (let j = i - w + 1; j <= i; j++) v += (x[j] - m) ** 2;
      const sd = Math.sqrt(v / (w - 1));
      out[i] = sd > 0 ? (x[i] - m) / sd : 0;
    }
    return out;
  }

  // Сигнал −1/0/+1: волатильность пробила 95-й процентиль после того, как была ниже 5-го.
  // Направление — куда ушла цена с момента «тишины». Выход — когда волатильность снова ниже 5-го процентиля.
  function signal(close, vh, look) {
    const q05 = rollingQuantile(vh, look, 0.05), q95 = rollingQuantile(vh, look, 0.95);
    const sig = new Array(close.length).fill(0);
    let lastBelow = -1, cur = 0;
    for (let i = 1; i < close.length; i++) {
      if (vh[i] < q05[i]) { lastBelow = i; cur = 0; }
      if (vh[i] > q95[i] && vh[i - 1] <= q95[i - 1] && lastBelow > 0) {
        cur = close[i] - close[lastBelow] > 0 ? 1 : -1;
      }
      sig[i] = cur;
    }
    return { sig, q05, q95 };
  }

  // Бэктест в обычных (не логарифмических) процентах.
  // Позиция sig[i] держится от закрытия свечи i до закрытия i+1. fee — комиссия за сторону сделки, в долях.
  function backtest(time, close, sig, fee) {
    const n = close.length;
    const ret = new Array(n).fill(0);       // доходность стратегии за свечу
    const equity = new Array(n).fill(1);    // капитал, старт = 1
    const hold = new Array(n).fill(1);      // просто купить и держать
    for (let i = 0; i < n - 1; i++) {
      const r = close[i + 1] / close[i] - 1;
      const change = Math.abs(sig[i] - (i ? sig[i - 1] : 0));
      ret[i] = sig[i] * r - change * fee;
      equity[i + 1] = equity[i] * (1 + ret[i]);
      hold[i + 1] = close[i + 1] / close[0];
    }

    // Сделки
    const trades = [];
    let open = null;
    const closeTrade = (i, last) => {
      const p = open.side * (close[i] / open.price - 1) - 2 * fee;
      trades.push({ side: open.side, entryTime: open.time, entryPrice: open.price, exitTime: time[i], exitPrice: close[i], pct: p, bars: i - open.i, open: !!last });
      open = null;
    };
    for (let i = 0; i < n; i++) {
      const prev = i ? sig[i - 1] : 0;
      if (sig[i] !== prev) {
        if (open) closeTrade(i, false);
        if (sig[i] !== 0) open = { side: sig[i], time: time[i], price: close[i], i };
      }
    }
    if (open) closeTrade(n - 1, true);

    // Метрики
    let win = 0, loss = 0, peak = 1, mdd = 0, inMarket = 0;
    for (let i = 0; i < n; i++) {
      if (ret[i] > 0) win += ret[i]; else loss -= ret[i];
      if (sig[i] !== 0) inMarket++;
      peak = Math.max(peak, equity[i]);
      mdd = Math.min(mdd, equity[i] / peak - 1);
    }
    const closed = trades.filter(t => !t.open);
    const side = s => closed.filter(t => t.side === s);
    const rate = a => a.length ? a.filter(t => t.pct > 0).length / a.length : NaN;
    const avg = a => a.length ? a.reduce((x, t) => x + t.pct, 0) / a.length : NaN;
    const L = side(1), S = side(-1);
    return {
      ret, equity, hold, trades,
      m: {
        total: equity[n - 1] - 1,
        hold: hold[n - 1] - 1,
        pf: loss ? win / loss : NaN,
        maxDD: mdd,
        trades: closed.length,
        winRate: rate(closed),
        longs: L.length, longWin: rate(L), longAvg: avg(L),
        shorts: S.length, shortWin: rate(S), shortAvg: avg(S),
        avg: avg(closed),
        inMarket: inMarket / n,
      },
    };
  }

  // Полный расчёт по свечам: { time[], open[], high[], low[], close[] } и параметрам.
  function run(c, p) {
    const lh = c.high.map(Math.log), ll = c.low.map(Math.log), lc = c.close.map(Math.log);
    const a = atr(lh, ll, lc, p.norm);
    const normRange = lh.map((h, i) => (h - ll[i]) / a[i]);
    const vh = hawkes(normRange, p.kappa);
    const { sig, q05, q95 } = signal(c.close, vh, p.look);
    const bt = backtest(c.time, c.close, sig, (p.fee || 0) / 100);
    return { vh, q05, q95, sig, zPrice: zscore(c.close, p.zPrice), zVol: zscore(vh, p.zVol), ...bt };
  }

  const api = { TF, TF_KEYS, atr, hawkes, rollingQuantile, zscore, signal, backtest, run };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Strategy = api;
})(typeof window !== 'undefined' ? window : globalThis);
