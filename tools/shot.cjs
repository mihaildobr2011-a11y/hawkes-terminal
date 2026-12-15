// Снимки экрана настоящей программы (для проверки и README). Запуск: xvfb-run npx electron tools/shot.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const out = process.env.SHOTS || '.';
let cleared = false;
app.on('browser-window-created', (_e, win) => {
  win.webContents.on('console-message', ev => console.log('[page]', ev.message));
  win.webContents.on('did-finish-load', async () => {
    const js = s => win.webContents.executeJavaScript(s);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const snap = async n => fs.writeFileSync(`${out}/${n}.png`, (await win.webContents.capturePage()).toPNG());
    if (!cleared) { cleared = true; await js('localStorage.clear()'); win.webContents.reload(); return; }
    try {
      for (let i = 0; i < 180; i++) { await wait(1000); if (await js(`!document.querySelector('#loader').classList.contains('on') && document.querySelectorAll('#heat .c.na').length === 0`)) break; }
      await wait(1500); await snap('main');
      await js(`document.querySelector('#sideTabs [data-t=params]').click()`); await wait(500); await snap('params');
      await js(`document.querySelector('#sideTabs [data-t=trades]').click()`); await wait(500); await snap('trades');
      await js(`document.querySelector('#asset [data-id=ETHUSDT]').click()`); await wait(800);
      await js(`document.querySelector('#tf [data-id="1h"]').click()`); await wait(1500); await snap('eth1h');
      await js(`document.querySelector('#sideTabs [data-t=stats]').click()`);
      await js(`document.querySelector('#market [data-id=spot]').click()`); await wait(1000);
      for (let i = 0; i < 180; i++) { await wait(1000); if (await js(`document.querySelectorAll('#heat .c.na').length === 0`)) break; }
      await wait(1000); await snap('spot');
      await js(`document.querySelector('#market [data-id=linear]').click(); document.querySelector('#asset [data-id=BTCUSDT]').click(); document.querySelector('#tf [data-id="4h"]').click()`);
      console.log('STATUS', await js(`document.querySelector('#status').textContent`));
    } catch (e) { console.log('FAIL', e.message); }
    app.quit();
  });
});
require('../main.js');
