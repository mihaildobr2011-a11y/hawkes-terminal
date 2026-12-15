"""
Стратегия волатильности Хоукса на данных Bybit — версия для Python.
Те же расчёты, что и в программе Hawkes Terminal: доходность в обычных процентах,
z-score цены и волатильности, сигналы на графике.

Пример:
    pip install pandas numpy matplotlib requests
    python hawkes_bybit.py --symbol BTCUSDT --tf 4h
    python hawkes_bybit.py --symbol ETHUSDT --tf 1h --zprice 100 --zvol 50 --fee 0.055
"""
import argparse
import time

import numpy as np
import pandas as pd
import requests

# Таймфреймы и стандартные параметры (такие же, как в программе)
TF = {
    '5m':  dict(interval='5',   ms=5 * 60_000,    days=30,   norm=288, look=144, kappa=0.10, zw=288),
    '15m': dict(interval='15',  ms=15 * 60_000,   days=90,   norm=384, look=192, kappa=0.10, zw=192),
    '1h':  dict(interval='60',  ms=60 * 60_000,   days=365,  norm=336, look=168, kappa=0.10, zw=168),
    '4h':  dict(interval='240', ms=240 * 60_000,  days=730,  norm=84,  look=42,  kappa=0.10, zw=84),
    '1d':  dict(interval='D',   ms=1440 * 60_000, days=2200, norm=60,  look=30,  kappa=0.15, zw=50),
}
API = 'https://api.bybit.com/v5/market/kline'


def download_bybit(symbol='BTCUSDT', tf='4h', category='linear', days=None):
    """Свечи Bybit от (сейчас − days) до сейчас, только закрытые. Пагинация по 1000 назад."""
    t = TF[tf]
    now = int(time.time() * 1000)
    start = now - (days or t['days']) * 86_400_000
    rows, end = {}, now
    while end >= start:
        r = requests.get(API, params=dict(category=category, symbol=symbol, interval=t['interval'],
                                          start=start, end=end, limit=1000), timeout=20).json()
        if r['retCode'] != 0:
            raise RuntimeError(r['retMsg'])
        lst = r['result']['list']
        if not lst:
            break
        for k in lst:
            rows[int(k[0])] = [float(x) for x in k[:6]]
        oldest = min(int(k[0]) for k in lst)
        print(f'  загружено {len(rows)} свечей')
        if oldest <= start or len(lst) < 1000:
            break
        end = oldest - 1
    df = pd.DataFrame(sorted(rows.values()), columns=['ts', 'open', 'high', 'low', 'close', 'volume'])
    df = df[df['ts'] + t['ms'] <= now]  # только закрытые свечи
    df['date'] = pd.to_datetime(df['ts'], unit='ms', utc=True)
    return df.set_index('date')


def atr_wilder(high, low, close, n):
    """ATR по Уайлдеру: первые n значений — среднее, дальше сглаживание 1/n."""
    h, l, c = high.to_numpy(), low.to_numpy(), close.to_numpy()
    out = np.full(len(c), np.nan)
    s, cnt, prev = 0.0, 0, np.nan
    for i in range(1, len(c)):
        tr = max(h[i] - l[i], abs(h[i] - c[i - 1]), abs(l[i] - c[i - 1]))
        if cnt < n:
            s += tr
            cnt += 1
            if cnt == n:
                prev = s / n
                out[i] = prev
        else:
            prev = prev + (tr - prev) / n
            out[i] = prev
    return pd.Series(out, index=close.index)


def hawkes_process(data: pd.Series, kappa: float) -> pd.Series:
    alpha = np.exp(-kappa)
    arr = data.to_numpy()
    out = np.full(len(arr), np.nan)
    for i in range(1, len(arr)):
        out[i] = arr[i] if np.isnan(out[i - 1]) else out[i - 1] * alpha + arr[i]
    return pd.Series(out, index=data.index) * kappa


def vol_signal(close, vh, lookback):
    q05 = vh.rolling(lookback).quantile(0.05)
    q95 = vh.rolling(lookback).quantile(0.95)
    sig = np.zeros(len(close))
    last_below, cur = -1, 0
    for i in range(1, len(sig)):
        if vh.iloc[i] < q05.iloc[i]:
            last_below, cur = i, 0
        if vh.iloc[i] > q95.iloc[i] and vh.iloc[i - 1] <= q95.iloc[i - 1] and last_below > 0:
            cur = 1 if close.iloc[i] - close.iloc[last_below] > 0 else -1
        sig[i] = cur
    return sig, q05, q95


def zscore(x: pd.Series, w: int) -> pd.Series:
    m, sd = x.rolling(w).mean(), x.rolling(w).std()
    return ((x - m) / sd).where(sd > 0, 0.0).where(m.notna())


def backtest(df, fee=0.0):
    """Доходность в обычных процентах с реинвестированием. fee — доля за сторону."""
    r = df['close'].shift(-1) / df['close'] - 1
    change = df['sig'].diff().fillna(df['sig']).abs()
    df['ret'] = (df['sig'] * r - change * fee).fillna(0.0)
    df['equity'] = (1 + df['ret']).cumprod().shift(1).fillna(1.0)
    df['hold'] = df['close'] / df['close'].iloc[0]

    trades, open_t = [], None
    sig, close, idx = df['sig'].to_numpy(), df['close'].to_numpy(), df.index
    for i in range(len(df)):
        prev = sig[i - 1] if i else 0
        if sig[i] != prev:
            if open_t:
                trades.append(dict(side=open_t[0], entry_time=open_t[1], entry=open_t[2], exit_time=idx[i], exit=close[i],
                                   pct=open_t[0] * (close[i] / open_t[2] - 1) - 2 * fee, open=False))
                open_t = None
            if sig[i] != 0:
                open_t = (sig[i], idx[i], close[i])
    if open_t:
        trades.append(dict(side=open_t[0], entry_time=open_t[1], entry=open_t[2], exit_time=idx[-1], exit=close[-1],
                           pct=open_t[0] * (close[-1] / open_t[2] - 1) - 2 * fee, open=True))
    return pd.DataFrame(trades)


def run(df, kappa, norm, look, zprice, zvol, fee=0.0):
    lh, ll, lc = np.log(df['high']), np.log(df['low']), np.log(df['close'])
    df['atr'] = atr_wilder(lh, ll, lc, norm)
    df['norm_range'] = (lh - ll) / df['atr']
    df['v_hawk'] = hawkes_process(df['norm_range'], kappa)
    df['sig'], df['q05'], df['q95'] = vol_signal(df['close'], df['v_hawk'], look)
    df['z_price'] = zscore(df['close'], zprice)
    df['z_vol'] = zscore(df['v_hawk'], zvol)
    trades = backtest(df, fee / 100)
    return df, trades


def report(df, trades):
    ret = df['ret']
    pf = ret[ret > 0].sum() / -ret[ret < 0].sum() if (ret < 0).any() else np.nan
    eq = df['equity']
    closed = trades[~trades['open']] if len(trades) else trades
    def stats(t):
        return (len(t), (t['pct'] > 0).mean() if len(t) else np.nan, t['pct'].mean() if len(t) else np.nan)
    L = stats(closed[closed['side'] == 1]) if len(closed) else (0, np.nan, np.nan)
    S = stats(closed[closed['side'] == -1]) if len(closed) else (0, np.nan, np.nan)
    print('\n=== Результаты ===')
    print(f'Доходность стратегии : {(eq.iloc[-1] - 1) * 100:+.2f}%')
    print(f'Купить и держать     : {(df["hold"].iloc[-1] - 1) * 100:+.2f}%')
    print(f'Profit factor        : {pf:.3f}')
    print(f'Макс. просадка       : {((eq / eq.cummax()) - 1).min() * 100:.2f}%')
    print(f'Лонги                : {L[0]} | прибыльных {L[1] * 100:.0f}% | средняя {L[2] * 100:+.2f}%')
    print(f'Шорты                : {S[0]} | прибыльных {S[1] * 100:.0f}% | средняя {S[2] * 100:+.2f}%')
    print(f'Время в рынке        : {(df["sig"] != 0).mean() * 100:.0f}%')
    print(f'Сейчас               : {"лонг" if df["sig"].iloc[-1] == 1 else "шорт" if df["sig"].iloc[-1] == -1 else "вне рынка"}'
          f' | z цены {df["z_price"].iloc[-1]:+.2f} | z волат. {df["z_vol"].iloc[-1]:+.2f}')


def plot(df, title):
    import matplotlib.pyplot as plt
    plt.style.use('dark_background')
    fig, ax = plt.subplots(5, 1, figsize=(16, 12), sharex=True, gridspec_kw={'height_ratios': [3, 1, 1, 1, 1.2]})
    x = df.index
    ax[0].plot(x, df['close'], color='#d0d6de', lw=0.8)
    sig = df['sig'].to_numpy(); prev = np.r_[0, sig[:-1]]
    for cond, m, col in [((sig == 1) & (prev != 1), '^', '#2fbf8a'), ((sig == -1) & (prev != -1), 'v', '#ef5468'), ((sig == 0) & (prev != 0), 'o', '#e8b44a')]:
        ax[0].scatter(x[cond], df['close'][cond], marker=m, color=col, s=40, zorder=5)
    lo, hi = df['close'].min(), df['close'].max()
    ax[0].fill_between(x, lo, hi, where=sig == 1, color='#2fbf8a', alpha=0.07, step='post')
    ax[0].fill_between(x, lo, hi, where=sig == -1, color='#ef5468', alpha=0.08, step='post')
    ax[0].set_title(title)
    ax[1].plot(x, df['v_hawk'], color='#38bdf8', lw=0.8); ax[1].plot(x, df['q95'], '--', color='#ef5468', lw=0.6); ax[1].plot(x, df['q05'], '--', color='#2fbf8a', lw=0.6)
    ax[1].set_ylabel('Хоукс')
    ax[2].plot(x, df['z_price'], color='#e8b44a', lw=0.8); ax[2].set_ylabel('Z цены')
    ax[3].bar(x, df['z_vol'], color=np.where(df['z_vol'] >= 0, '#a78bfa', '#4c8dff'), width=(x[1] - x[0]) * 0.9); ax[3].set_ylabel('Z волат.')
    for a in (ax[2], ax[3]):
        for lvl in (2, -2):
            a.axhline(lvl, ls='--', lw=0.6, color='#8592a3')
    ax[4].plot(x, (df['equity'] - 1) * 100, color='#2fbf8a', lw=1.2, label='Стратегия')
    ax[4].plot(x, (df['hold'] - 1) * 100, color='#8592a3', lw=0.8, label='Держать')
    ax[4].axhline(0, color='#444', lw=0.6); ax[4].set_ylabel('%'); ax[4].legend(loc='upper left')
    for a in ax:
        a.grid(alpha=0.12)
    plt.tight_layout(); plt.show()


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description='Стратегия Хоукса на данных Bybit')
    ap.add_argument('--symbol', default='BTCUSDT')
    ap.add_argument('--tf', default='4h', choices=list(TF))
    ap.add_argument('--category', default='linear', choices=['linear', 'spot'])
    ap.add_argument('--days', type=int)
    ap.add_argument('--kappa', type=float)
    ap.add_argument('--norm', type=int)
    ap.add_argument('--look', type=int)
    ap.add_argument('--zprice', type=int)
    ap.add_argument('--zvol', type=int)
    ap.add_argument('--fee', type=float, default=0.0, help='комиссия за сторону, %')
    ap.add_argument('--csv', help='взять свечи из CSV (ts,open,high,low,close) вместо Bybit')
    ap.add_argument('--no-plot', action='store_true')
    a = ap.parse_args()
    t = TF[a.tf]
    if a.csv:
        df = pd.read_csv(a.csv)
        df['date'] = pd.to_datetime(df['ts'], unit='ms', utc=True)
        df = df.set_index('date')
    else:
        print(f'Загрузка {a.symbol} {a.tf} с Bybit...')
        df = download_bybit(a.symbol, a.tf, a.category, a.days)
    df, trades = run(df, a.kappa or t['kappa'], a.norm or t['norm'], a.look or t['look'],
                     a.zprice or t['zw'], a.zvol or t['zw'], a.fee)
    report(df, trades)
    if not a.no_plot:
        plot(df, f'{a.symbol} {a.tf} — стратегия Хоукса')
