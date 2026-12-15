"""Проверка: программа (strategy.js) и Python-версия считают одинаково на реальных свечах Bybit."""
import json, subprocess, sys, os, tempfile
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'python'))
import hawkes_bybit as hb

JS = r"""
const S = require(process.argv[1] + '/app/strategy.js');
const c = JSON.parse(require('fs').readFileSync(process.argv[2]));
const p = JSON.parse(process.argv[3]);
const r = S.run(c, p);
console.log(JSON.stringify({ sig: r.sig, vh: r.vh, zp: r.zPrice, zv: r.zVol, eq: r.equity, m: r.m, nt: r.trades.length, tp: r.trades.map(t => t.pct) }));
"""
bad = 0
for tf in sys.argv[1:] or list(hb.TF):
    t = hb.TF[tf]
    df = hb.download_bybit('BTCUSDT', tf, days=min(t['days'], 400) if tf != '1d' else t['days'])
    p = dict(kappa=t['kappa'], norm=t['norm'], look=t['look'], zPrice=50, zVol=t['zw'], fee=0.055)
    c = dict(time=(df['ts'] // 1000).astype(int).tolist(), open=df['open'].tolist(), high=df['high'].tolist(), low=df['low'].tolist(), close=df['close'].tolist())
    f = tempfile.mktemp(suffix='.json'); json.dump(c, open(f, 'w'))
    js = json.loads(subprocess.run(['node', '-e', JS, os.getcwd(), f, json.dumps(p)], capture_output=True, text=True, check=True).stdout)
    d, trades = hb.run(df.copy(), p['kappa'], p['norm'], p['look'], p['zPrice'], p['zVol'], p['fee'])
    def cmp(a, b):
        a, b = np.array(a, float), np.array(b, float)
        both = ~np.isnan(a) & ~np.isnan(b)
        return int((np.isnan(a) != np.isnan(b)).sum()), float(np.nanmax(np.abs(a[both] - b[both])) if both.any() else 0)
    res = {k: cmp(js[j], d[c_]) for k, j, c_ in [('sig', 'sig', 'sig'), ('hawkes', 'vh', 'v_hawk'), ('zprice', 'zp', 'z_price'), ('zvol', 'zv', 'z_vol'), ('equity', 'eq', 'equity')]}
    tp = cmp(js['tp'], trades['pct']) if len(trades) == js['nt'] else ('разное число сделок', js['nt'], len(trades))
    ok = all(v[0] == 0 and v[1] < 1e-6 for v in res.values()) and isinstance(tp, tuple) and tp[0] == 0 and tp[1] < 1e-9
    bad += not ok
    print(f"{tf:>4} свечей {len(df):5d} сделок {js['nt']:4d} итог {js['m']['total']*100:+8.1f}% PF {js['m']['pf']:.2f}  {'ОК' if ok else 'РАСХОЖДЕНИЕ'} {res} {tp}")
sys.exit(1 if bad else 0)
