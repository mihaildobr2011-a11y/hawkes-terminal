// Окно программы и загрузка свечей с Bybit (публичный API, ключи не нужны).
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

const API = 'https://api.bybit.com/v5/market/kline';
const cacheDir = () => { const d = path.join(app.getPath('userData'), 'cache'); fs.mkdirSync(d, { recursive: true }); return d; };

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'hawkes-terminal' } });
      const j = await r.json();
      if (j.retCode === 0) return j.result.list;
      if (j.retCode === 10006) { await sleep(1500); continue; } // слишком часто — подождать
      throw new Error(j.retMsg || 'Bybit: ошибка ' + j.retCode);
    } catch (e) {
      if (attempt === 3) throw e;
      await sleep(800 * (attempt + 1));
    }
  }
}

// Свечи в промежутке [start, end], идём от конца к началу по 1000 штук.
async function fetchRange({ category, symbol, interval }, start, end, onPage) {
  const rows = new Map();
  let cursor = end;
  while (cursor >= start) {
    const list = await getJson(`${API}?category=${category}&symbol=${symbol}&interval=${interval}&start=${start}&end=${cursor}&limit=1000`);
    if (!list || !list.length) break;
    for (const k of list) rows.set(+k[0], k);
    const oldest = Math.min(...list.map(k => +k[0]));
    if (onPage) onPage(rows.size);
    if (oldest <= start || list.length < 1000) break;
    cursor = oldest - 1;
  }
  return [...rows.values()];
}

ipcMain.handle('klines', async (e, q) => {
  // q: { category, symbol, interval, ms, days }
  const now = Date.now();
  const start = now - q.days * 864e5;
  const file = path.join(cacheDir(), `${q.category}_${q.symbol}_${q.interval}.json`);
  let cached = [];
  try { cached = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const progress = n => { if (!e.sender.isDestroyed()) e.sender.send('klines:progress', { key: q.key, n }); };

  const map = new Map(cached.map(k => [k[0], k]));
  const first = cached.length ? cached[0][0] : Infinity;
  const last = cached.length ? cached[cached.length - 1][0] : -Infinity;
  const parts = [];
  if (!cached.length) parts.push(await fetchRange(q, start, now, progress));
  else {
    if (first > start + q.ms) parts.push(await fetchRange(q, start, first - 1, progress));
    parts.push(await fetchRange(q, last, now, progress)); // последняя сохранённая свеча могла быть незакрытой
  }
  for (const list of parts) for (const k of list) map.set(+k[0], [+k[0], +k[1], +k[2], +k[3], +k[4], +k[5]]);
  const all = [...map.values()].filter(k => k[0] >= start - q.ms).sort((a, b) => a[0] - b[0]);
  try { fs.writeFileSync(file, JSON.stringify(all)); } catch {}
  return all;
});

ipcMain.handle('open', (_e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });

function createWindow() {
  const win = new BrowserWindow({
    width: 1480, height: 920, minWidth: 1100, minHeight: 680,
    backgroundColor: '#0e1116',
    title: 'Hawkes Terminal',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (ev, url) => { if (!url.startsWith('file:')) { ev.preventDefault(); if (/^https:/.test(url)) shell.openExternal(url); } });
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  return win;
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

module.exports = { fetchRange };
