const { app, BrowserWindow, ipcMain, globalShortcut, Menu, screen, shell, dialog, Notification } = require('electron');
const pptx = require('./pptx');

// Chromium 会认为「被遮住的窗口不用画」，窗口重新出现时那块就一直是黑的。
// 关掉这个优化，避免整块区域不重绘。
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// 绕过 DirectComposition 的交换链：Windows 上「局部黑块/残影」多数来自这里
app.commandLine.appendSwitch('disable-direct-composition');
const path = require('path');

let mainWin = null;
let promptWin = null;
let topTimer = null;

// PPT 全屏放映会抢最顶层，单靠 setAlwaysOnTop 不够，
// 需要周期性把窗口重新抬到最前（不抢焦点）。
let promptDragging = false;
let dragTimer = null;
function markDragging() {
  promptDragging = true;
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => { promptDragging = false; }, 600);
}

function startTopWatch() {
  stopTopWatch();
  topTimer = setInterval(() => {
    if (!promptWin || promptWin.isDestroyed() || !promptWin.isVisible()) return;
    // 正在拖动时千万别动 z-order：SetWindowPos 会打断系统的拖动循环，
    // 表现就是「浮窗拖不动」。
    if (promptDragging) return;
    try {
      if (!promptWin.isAlwaysOnTop()) promptWin.setAlwaysOnTop(true, 'screen-saver');
      promptWin.moveTop();
    } catch (e) { /* ignore */ }
  }, 1500);
}
function stopTopWatch() {
  if (topTimer) { clearInterval(topTimer); topTimer = null; }
}

const isDev = !!process.env.BM_DEV;

function createMain() {
  // 屏幕 150% 缩放时，1200x780 会超出显示器，右侧被切掉
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const winW = Math.max(900, Math.min(1200, wa.width - 80));
  const winH = Math.max(600, Math.min(780, wa.height - 80));

  mainWin = new BrowserWindow({
    width: winW,
    height: winH,
    minWidth: 900,
    minHeight: 560,
    center: true,
    backgroundColor: '#0E1116',
    title: '八分钟 · 答辩提词与排练助手',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWin.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWin.maximize();   // 非最大化窗口在部分缩放下会丢图层，启动即最大化
  if (isDev) mainWin.webContents.openDevTools({ mode: 'detach' });

  // 关主窗 = 退出程序：把浮窗一起收掉，避免只剩一个关不掉的浮窗
  mainWin.on('close', () => {
    if (promptWin && !promptWin.isDestroyed()) { try { promptWin.destroy(); } catch (e) {} }
    promptWin = null;
    if (projWin && !projWin.isDestroyed()) { try { projWin.destroy(); } catch (e) {} }
    projWin = null;
  });
  mainWin.on('closed', () => { mainWin = null; });
  mainWin.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
}

// PowerPoint 全屏放映会盖住普通置顶窗口：用最高层级 + 定时重申
let promptWatch = null;

function startPromptWatch() {
  stopPromptWatch();
  promptWatch = setInterval(() => {
    if (!promptWin || promptWin.isDestroyed()) return;
    try {
      promptWin.setAlwaysOnTop(true, 'screen-saver');
      if (promptWin.isVisible()) promptWin.moveTop();
    } catch (e) {}
  }, 1200);
}

function stopPromptWatch() {
  if (promptWatch) { clearInterval(promptWatch); promptWatch = null; }
}

function notifyPromptVisible() {
  if (!mainWin || mainWin.isDestroyed()) return;
  const v = !!(promptWin && !promptWin.isDestroyed() && promptWin.isVisible());
  mainWin.webContents.send('prompt:visible', v);
}

function createPrompt() {
  if (promptWin && !promptWin.isDestroyed()) { promptWin.showInactive(); return; }
  const display = screen.getPrimaryDisplay().workAreaSize;

  promptWin = new BrowserWindow({
    width: 420,
    height: 300,
    x: Math.max(20, display.width - 444),
    y: 24,
    frame: false,
    show: false,
    transparent: false,
    backgroundColor: '#0B0F14',
    hasShadow: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  promptWin.setAlwaysOnTop(true, 'screen-saver');
  promptWin.setVisibleOnAllWorkspaces(true);
  promptWin.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      if (!promptWin || promptWin.isDestroyed()) return;
      promptWin.setAlwaysOnTop(false);
      promptWin.setAlwaysOnTop(true, 'screen-saver');
      promptWin.moveTop();
    }, 400);
  });
  startTopWatch();
  promptWin.loadFile(path.join(__dirname, 'renderer', 'prompt.html'));
  let moveTimer = 0;
  const reportMove = () => {
    if (!mainWin || mainWin.isDestroyed() || !promptWin || promptWin.isDestroyed()) return;
    const b = promptWin.getBounds();
    mainWin.webContents.send('prompt:moved', { x: b.x, y: b.y, w: b.width, h: b.height });
  };
  promptWin.on('move', () => { markDragging(); clearTimeout(moveTimer); moveTimer = setTimeout(reportMove, 260); });
  promptWin.on('will-move', markDragging);
  promptWin.on('moved', reportMove);

  promptWin.webContents.on('did-finish-load', () => {
    if (lastPromptStyle) promptWin.webContents.send('prompt:theme', lastPromptStyle);
  });

  promptWin.setAlwaysOnTop(true, 'screen-saver');
  promptWin.setVisibleOnAllWorkspaces(true);
  startPromptWatch();
  promptWin.on('show', notifyPromptVisible);
  promptWin.on('hide', notifyPromptVisible);

  promptWin.once('ready-to-show', () => {
    if (!promptWin || promptWin.isDestroyed()) return;
    promptWin.show();
    promptWin.setAlwaysOnTop(true, 'screen-saver');
    promptWin.moveTop();
  });
  promptWin.webContents.on('did-finish-load', () => {
    if (mainWin) mainWin.webContents.send('prompt:opened');
  });
  promptWin.on('closed', () => {
    stopTopWatch();
    promptWin = null;
    if (mainWin) mainWin.webContents.send('prompt:closed');
  });
}


// 只允许一个实例：重复双击时把已有窗口叫到前面，避免快捷键被抢
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWin) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.focus();
    }
  });
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createMain();

  const ok1 = globalShortcut.register('CommandOrControl+Alt+Right', () => mainWin && mainWin.webContents.send('shortcut', 'next'));
  const ok2 = globalShortcut.register('CommandOrControl+Alt+Left', () => mainWin && mainWin.webContents.send('shortcut', 'prev'));
  const ok3 = globalShortcut.register('CommandOrControl+Alt+Space', () => mainWin && mainWin.webContents.send('shortcut', 'toggle'));
  const ok4 = globalShortcut.register('CommandOrControl+Alt+P', () => {
    if (!promptWin) createPrompt();
    else if (promptWin.isVisible()) promptWin.hide();
    else {
      promptWin.showInactive();
      promptWin.moveTop();
      if (mainWin) mainWin.webContents.send('prompt:opened');
    }
  });
  globalShortcut.register('CommandOrControl+Alt+M', showMainWindow);
  globalShortcut.register('CommandOrControl+Alt+F', () => {
    if (mainWin) mainWin.webContents.send('shortcut', 'tele');
  });
  globalShortcut.register('CommandOrControl+Alt+R', () => {
    if (!promptWin || promptWin.isDestroyed()) return;
    promptWin.setAlwaysOnTop(false);
    promptWin.setAlwaysOnTop(true, 'screen-saver');
    promptWin.moveTop();
    promptWin.showInactive();
  });
  if (!ok1 || !ok2) console.warn('部分全局快捷键被占用');

  const dispLog = require('path').join(require('os').tmpdir(), 'bm_display.log');
function dlog(msg) {
  try { require('fs').appendFileSync(dispLog, '[' + new Date().toLocaleTimeString() + '] ' + msg + '\n'); } catch (e) {}
}
let lastDispCount = -1;
let lastExtendAt = 0;
function watchDisplays() {
  setInterval(() => {
    try {
      const n = screen.getAllDisplays().length;
      if (n !== lastDispCount) {
        dlog('displays changed: ' + lastDispCount + ' -> ' + n +
             '  ' + JSON.stringify(screen.getAllDisplays().map((d) => ({ id: d.id, w: d.bounds.width, x: d.bounds.x }))));
        lastDispCount = n;
        if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('display:changed', n);
      }
    } catch (e) {}
  }, 2000);
}

function autoEnsureExtend() {
  try {
    if (screen.getAllDisplays().length >= 2) return;
    if (physicalMonitorCount() < 2) return;
    dlog('auto: run DisplaySwitch /extend');
    require('child_process').execFileSync('DisplaySwitch.exe', ['/extend'], { windowsHide: true });
    setTimeout(() => {
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.webContents.send('display:changed', screen.getAllDisplays().length);
      }
    }, 2500);
  } catch (e) {}
}
app.whenReady().then(() => { watchDisplays(); setTimeout(autoEnsureExtend, 2500); });

app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMain(); });
});

app.on('window-all-closed', () => { app.quit(); });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  try { stopExternalShow(extFile, true); } catch (e) {}
});

/* ---------- IPC ---------- */
function showMainWindow() {
  if (!mainWin || mainWin.isDestroyed()) { createMain(); return; }
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

/* ---------- 调用 PowerPoint / WPS 自己放映，我们只观察页码 ---------- */
let extProc = null;
let extFile = '';
let ppBefore = [];

// 当前所有 PowerPoint 进程号（区分「原本就开着的」和「我们启动的」）
function ppPids() {
  try {
    const out = require('child_process').execSync(
      'tasklist /fi "imagename eq POWERPNT.exe" /fo csv /nh', { windowsHide: true }
    ).toString();
    // CSV 第一列是映像名，第二列才是 PID
    return out.split(/\r?\n/)
      .map((l) => (l.split(',')[1] || '').replace(/"/g, '').trim())
      .filter((s) => /^\d+$/.test(s)).map(Number);
  } catch (e) { return []; }
}

function killOurPowerPoint() {
  const now = ppPids();
  if (!now.length) return;
  const ours = now.filter((id) => ppBefore.indexOf(id) < 0);
  ours.forEach((id) => {
    try {
      require('child_process').execFileSync('taskkill', ['/PID', String(id), '/F'], { windowsHide: true });
    } catch (e) {}
  });
}

function stopExternalShow(file, killOrphans) {
  if (extProc) { try { extProc.kill(); } catch (e) {} extProc = null; }
  const path = require('path');
  const ps1 = path.join(__dirname, 'tools', 'stop.ps1');
  if (!require('fs').existsSync(ps1)) return;
  const child = require('child_process').spawn('powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Path', file || '',
     '-KillOrphans', killOrphans ? '1' : '0'],
    { windowsHide: true });
  child.on('error', () => {});
  if (killOrphans) {
    setTimeout(killOurPowerPoint, 2500);
    setTimeout(killOurPowerPoint, 5000);
  }
}

/* ---------- 演讲者模式：把幻灯片放到另一块屏 ---------- */
let projWin = null;
let lastProjImg = null;

function displayList() {
  const all = screen.getAllDisplays();
  const prim = screen.getPrimaryDisplay();
  return { count: all.length, list: all.map((d) => ({ id: d.id, w: d.bounds.width, h: d.bounds.height, primary: d.id === prim.id })) };
}

// 物理显示器数量（镜像模式下系统只报 1 块，但物理上接了 2 块）
function physicalMonitorCount() {
  try {
    const out = require('child_process').execFileSync('powershell',
      ['-NoProfile', '-Command',
       '(Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBasicDisplayParams | Measure-Object).Count'],
      { windowsHide: true, timeout: 10000 }).toString();
    return parseInt(out.trim(), 10) || 0;
  } catch (e) { return 0; }
}

// 常驻行为：接了第二块屏但系统是「复制」时，自动切到扩展
ipcMain.handle('display:ensureExtend', async (e, force) => {
  const before = screen.getAllDisplays().length;
  if (before >= 2) return { ok: true, changed: false, count: before };
  if (!force && Date.now() - lastExtendAt < 60000) {
    return { ok: false, reason: 'throttled', count: before };
  }
  lastExtendAt = Date.now();
  const phys = physicalMonitorCount();
  if (phys < 2 && !force) return { ok: false, reason: 'single', count: before, physical: phys };
  try {
    dlog('ensureExtend: run DisplaySwitch /extend (before=' + before + ', physical=' + phys + ')');
    require('child_process').execFileSync('DisplaySwitch.exe', ['/extend'], { windowsHide: true });
  } catch (err) {
    return { ok: false, reason: 'exec', error: String(err.message || err), count: before };
  }
  await new Promise((r) => setTimeout(r, 2000));
  const after = screen.getAllDisplays().length;
  return { ok: true, changed: after > before, count: after, physical: phys };
});

// 一键切到「扩展」模式（等价于 Win+P → 扩展）
// 导出诊断信息：显示器配置、切换记录、系统/Office 版本
/* ---------- 手机提词：局域网小网页，手机上看倒计时和讲稿 ---------- */
let companionServer = null;
let companionPort = 8756;
let companionState = { page: 1, total: 1, title: '', text: '', pageRemain: 0, totalRemain: 0, running: false };

function lanIP() {
  try {
    const os = require('os');
    const list = os.networkInterfaces();
    for (const k of Object.keys(list)) {
      for (const it of list[k] || []) {
        if (it.family === 'IPv4' && !it.internal) return it.address;
      }
    }
  } catch (e) {}
  return '127.0.0.1';
}

const COMPANION_HTML = `<!DOCTYPE html><html lang="zh-CN"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"/>
<title>八分钟 · 提词</title>
<style>
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  body{margin:0;height:100vh;display:flex;flex-direction:column;background:#0B0F14;color:#E8EDF4;
       font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;overflow:hidden}
  header{display:flex;align-items:center;justify-content:space-between;padding:10px 16px;font-size:13px;color:#8A94A6}
  .big{font-size:76px;font-weight:800;line-height:1;text-align:center;letter-spacing:-3px;
       font-variant-numeric:tabular-nums;padding:6px 0 2px}
  .big.warn{color:#F2C14E}
  .big.bad{color:#FF6B6B}
  .sub{text-align:center;font-size:13px;color:#8A94A6;padding-bottom:8px}
  .bar{height:5px;background:rgba(255,255,255,.1);margin:0 16px;border-radius:3px;overflow:hidden}
  .bar i{display:block;height:100%;width:0;background:#3DDC97;transition:width .2s linear}
  .script{flex:1;overflow:auto;padding:16px;font-size:19px;line-height:1.65;white-space:pre-wrap;word-break:break-word}
  .h{font-size:14px;color:#3DDC97;margin-bottom:8px}
  .wake{padding:10px 16px;font-size:12px;color:#8A94A6;text-align:center}
  .off{color:#FF6B6B}
</style></head><body>
<header><span id="pg">— / —</span><span id="tot">总 —</span></header>
<div class="big" id="rem">--:--</div>
<div class="sub" id="lbl">本页剩余</div>
<div class="bar"><i id="fill"></i></div>
<div class="script" id="script"></div>
<div class="wake off" id="wake">未连接</div>
<script>
var S = { pageRemain: 0, totalRemain: 0, running: false, page: 1, total: 1 };
function fmt(s){ s = Math.round(Math.abs(s)); var m = Math.floor(s/60), x = s%60; return m + ':' + (x<10?'0':'') + x; }
function paint(){
  document.getElementById('pg').textContent = '第 ' + S.page + ' / ' + S.total + ' 页';
  document.getElementById('tot').textContent = '总 ' + (S.totalRemain<0?'+':'') + fmt(S.totalRemain);
  var r = document.getElementById('rem');
  r.textContent = (S.pageRemain<0?'+':'') + fmt(S.pageRemain);
  r.className = 'big' + (S.pageRemain<0?' bad':(S.pageRemain<10?' warn':''));
  document.getElementById('fill').style.width = Math.max(0, Math.min(100, 100 - S.pageRemain/Math.max(1,(S.budget||30))*100)) + '%';
  document.getElementById('script').innerHTML = (S.title?'<div class="h">'+esc(S.title)+'</div>':'') + esc(S.text||'');
  var w = document.getElementById('wake');
  w.textContent = S.running ? '已连接 · 保持本页打开' : '未在排练';
  w.className = 'wake' + (S.running?'':' off');
}
function esc(s){ return String(s||'').replace(/[&<>]/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;'}[c]; }); }
function poll(){
  fetch('/state').then(function(r){ return r.json(); }).then(function(d){
    S = d; paint(); setTimeout(poll, 600);
  }).catch(function(){ 
    var w = document.getElementById('wake'); w.textContent = '连接断开，正在重试…'; w.className='wake off';
    setTimeout(poll, 1500);
  });
}
paint(); poll();
</script></body></html>`;

ipcMain.on('companion:state', (e, s) => { if (s) companionState = s; });

ipcMain.handle('companion:start', async () => {
  if (companionServer) return { ok: true, url: 'http://' + lanIP() + ':' + companionPort, port: companionPort };
  const http = require('http');
  for (let p = companionPort; p < companionPort + 20; p++) {
    try {
      companionServer = http.createServer((req, res) => {
        if (req.url && req.url.indexOf('/state') === 0) {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
          res.end(JSON.stringify(companionState));
        } else {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(COMPANION_HTML);
        }
      });
      await new Promise((resolve, reject) => {
        companionServer.once('error', reject);
        companionServer.listen(p, '0.0.0.0', resolve);
      });
      companionPort = p;
      dlog('companion server on ' + p);
      return { ok: true, url: 'http://' + lanIP() + ':' + p, port: p, ip: lanIP() };
    } catch (err) {
      try { companionServer.close(); } catch (e2) {}
      companionServer = null;
    }
  }
  return { ok: false, error: '端口都被占用，起不了服务' };
});

ipcMain.handle('companion:stop', () => {
  if (companionServer) { try { companionServer.close(); } catch (e) {} companionServer = null; }
  return { ok: true };
});

// 报告导出 PDF（长报告不会被截断）
ipcMain.handle('report:exportPdf', async () => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return { ok: false, error: '窗口不存在' };
    const pdf = await mainWin.webContents.printToPDF({ printBackground: true, landscape: true, pageSize: 'A4' });
    const d = new Date();
    const pad = (n) => ('0' + n).slice(-2);
    const name = '八分钟-报告-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.pdf';
    const file = require('path').join(app.getPath('desktop'), name);
    require('fs').writeFileSync(file, pdf);
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

// 把报告区域截图存到桌面
ipcMain.handle('report:export', async (e, rect) => {
  try {
    if (!mainWin || mainWin.isDestroyed()) return { ok: false, error: '窗口不存在' };
    const r = rect && typeof rect.x === 'number'
      ? { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.w), height: Math.round(rect.h) }
      : undefined;
    const img = await mainWin.webContents.capturePage(r);
    const d = new Date();
    const pad = (n) => ('0' + n).slice(-2);
    const name = '八分钟-报告-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.png';
    const file = require('path').join(app.getPath('desktop'), name);
    require('fs').writeFileSync(file, img.toPNG());
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('diag:export', async () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const lines = [];
  lines.push('八分钟 诊断报告');
  lines.push('时间: ' + new Date().toLocaleString());
  lines.push('构建: ' + APP_BUILD);
  lines.push('系统: ' + os.type() + ' ' + os.release() + ' / ' + process.arch);
  lines.push('');
  lines.push('== Electron 看到的显示器 ==');
  screen.getAllDisplays().forEach((d) => {
    lines.push('  id=' + d.id + '  bounds=' + d.bounds.x + ',' + d.bounds.y + ' ' + d.bounds.width + 'x' + d.bounds.height +
               '  scale=' + d.scaleFactor + '  primary=' + (d.id === screen.getPrimaryDisplay().id));
  });
  try {
    const t = require('child_process').execFileSync('powershell', ['-NoProfile', '-Command',
      'Get-CimInstance -Namespace root\\wmi -ClassName WmiMonitorBasicDisplayParams | ForEach-Object { $_.InstanceName }'
    ], { windowsHide: true, timeout: 15000 }).toString();
    lines.push('');
    lines.push('== 物理显示器 (WMI) ==');
    lines.push(t.trim() || '(无)');
  } catch (e) {
    lines.push('WMI 查询失败: ' + e.message);
  }
  try {
    const log = require('path').join(os.tmpdir(), 'bm_display.log');
    lines.push('');
    lines.push('== 显示模式变化记录 ==');
    lines.push(fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '(还没有记录)');
  } catch (e) {}
  try {
    const log2 = require('path').join(os.tmpdir(), 'bm_show.log');
    lines.push('');
    lines.push('== 放映脚本记录 ==');
    lines.push(fs.existsSync(log2) ? fs.readFileSync(log2, 'utf8') : '(还没有记录)');
  } catch (e) {}
  const out = path.join(app.getPath('desktop'), '八分钟-诊断.txt');
  try {
    fs.writeFileSync(out, lines.join('\n'), 'utf8');
    return { ok: true, file: out };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('display:extend', async () => {
  try {
    dlog('manual: run DisplaySwitch /extend');
    const { execFile } = require('child_process');
    await new Promise((resolve) => {
      execFile('DisplaySwitch.exe', ['/extend'], { windowsHide: true }, () => resolve());
    });
    await new Promise((r) => setTimeout(r, 1500));
    return { ok: true, info: displayList() };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});

ipcMain.handle('displays:info', () => displayList());

ipcMain.handle('proj:open', (e, force) => {
  const all = screen.getAllDisplays();
  const prim = screen.getPrimaryDisplay();
  const target = all.filter((d) => d.id !== prim.id)[0];
  if (!target && !force) return { ok: false, error: '只检测到一块屏幕，演讲者模式需要投影仪或扩展屏' };
  const d = target || prim;

  if (projWin && !projWin.isDestroyed()) projWin.destroy();
  projWin = new BrowserWindow({
    x: d.bounds.x, y: d.bounds.y, width: d.bounds.width, height: d.bounds.height,
    frame: false, fullscreen: true, backgroundColor: '#000000',
    skipTaskbar: true, focusable: false, show: false,
    webPreferences: {
      preload: require('path').join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  projWin.loadFile(require('path').join(__dirname, 'renderer', 'proj.html'));
  projWin.webContents.on('did-finish-load', () => {
    if (lastProjImg && projWin && !projWin.isDestroyed()) projWin.webContents.send('proj:img', lastProjImg);
  });
  projWin.once('ready-to-show', () => { try { projWin.showInactive(); } catch (err) {} });
  projWin.on('closed', () => { projWin = null; });
  return { ok: true, two: all.length > 1, display: d.id };
});

ipcMain.on('proj:img', (e, p) => {
  lastProjImg = p;
  if (projWin && !projWin.isDestroyed()) projWin.webContents.send('proj:img', p);
});

ipcMain.on('proj:close', () => {
  if (projWin && !projWin.isDestroyed()) projWin.close();
  projWin = null;
});

ipcMain.handle('ppt:extShow', async (e, file, target) => {
  startPromptWatch();
  if (!file) return { ok: false, error: '没有 PPT 源文件路径（请重新导入 PPT）' };
  const path = require('path');
  const ps1 = path.join(__dirname, 'tools', 'show.ps1');
  if (!require('fs').existsSync(ps1)) return { ok: false, error: '缺少 tools/show.ps1' };

  // 只有确实存在旧放映时才预清理；否则会误关刚启动的新放映
  if (extProc) stopExternalShow(extFile, false);
  ppBefore = ppPids();
  const progIds = ['PowerPoint.Application', 'KWPP.Application', 'Kwpp.Application', 'Wpp.Application'];
  let lastErr = '';
  for (const pid of progIds) {
    const extra = [];
    if (target && typeof target.x === 'number' && typeof target.w === 'number') {
      extra.push('-ProjX', String(target.x), '-ProjY', String(target.y),
                 '-ProjW', String(target.w), '-ProjH', String(target.h));
    }
    const child = require('child_process').spawn('powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-Path', file, '-ProgId', pid].concat(extra),
      { windowsHide: true });
    extProc = child;
    extFile = file;
    let started = false;
    const onData = (buf) => {
      String(buf).split(/\r?\n/).forEach((line) => {
        line = line.trim();
        if (!line) return;
        if (line.startsWith('POS:')) {
          started = true;
          if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('ppt:pos', parseInt(line.slice(4), 10));
        } else if (line.startsWith('ERR:')) {
          lastErr = (lastErr ? lastErr + ' ｜ ' : '') + pid + ': ' + line.slice(4);
        } else if (line.startsWith('RECT:')) {
          const parts = line.slice(5).split(',').map(Number);
          if (parts.length === 4 && mainWin && !mainWin.isDestroyed()) {
            mainWin.webContents.send('ppt:rect', { x: parts[0], y: parts[1], w: parts[2], h: parts[3] });
          }
        } else if (line === 'END') {
          extProc = null;
          if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('ppt:end');
        }
      });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    // 最多等 12 秒看有没有开始放映
    const ok = await new Promise((resolve) => {
      const t = setTimeout(() => resolve(started), 12000);
      child.on('exit', () => { clearTimeout(t); resolve(started); });
      const iv = setInterval(() => {
        if (started) { clearInterval(iv); clearTimeout(t); resolve(true); }
      }, 200);
    });
    if (ok) return { ok: true, progId: pid };
    try { child.kill(); } catch (e2) {}
    extProc = null;
    if (!lastErr) lastErr = pid + ' 没能启动放映';
  }
  return { ok: false, error: lastErr || '没有找到 PowerPoint 或 WPS' };
});

ipcMain.on('ppt:extStop', () => { stopExternalShow(extFile, true); });

ipcMain.on('win:showMain', showMainWindow);

ipcMain.on('prompt:open', () => createPrompt());
// 关闭只是隐藏：计时继续，随时能叫回来
ipcMain.handle('prompt:isVisible', () => !!(promptWin && !promptWin.isDestroyed() && promptWin.isVisible()));

ipcMain.on('run:pause', () => {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('run:pauseToggle');
});

ipcMain.on('prompt:close', () => {
  if (promptWin && !promptWin.isDestroyed()) promptWin.hide();
  notifyPromptVisible();
  // 放映时浮窗被关掉，最容易「找不回来」，这里给一条系统通知说明怎么恢复
  try {
    if (Notification.isSupported()) {
      new Notification({
        title: '八分钟',
        body: '提词窗已隐藏。按 Ctrl+Alt+P 随时叫回来（放映中也能用）。',
        silent: true,
      }).show();
    }
  } catch (e) {}
});
ipcMain.on('prompt:toggle', () => {
  if (!promptWin || promptWin.isDestroyed()) { createPrompt(); return; }
  if (promptWin.isVisible()) { promptWin.hide(); }
  else { promptWin.showInactive(); promptWin.moveTop(); if (mainWin) mainWin.webContents.send('prompt:opened'); }
  notifyPromptVisible();
});
ipcMain.on('prompt:setVisible', (e, v) => {
  if (!promptWin || promptWin.isDestroyed()) return;
  if (v) promptWin.showInactive(); else promptWin.hide();
});
let lastPromptStyle = null;
ipcMain.on('prompt:style', (e, st) => {
  lastPromptStyle = st;
  if (!promptWin || promptWin.isDestroyed() || !st) return;
  try {
    if (typeof st.opacity === 'number') promptWin.setOpacity(Math.max(0.25, Math.min(1, st.opacity)));
    if (typeof st.x === 'number' && typeof st.y === 'number') {
      const d = screen.getPrimaryDisplay();
      const x = Math.max(d.workArea.x, Math.min(st.x, d.workArea.x + d.workArea.width - 120));
      const y = Math.max(d.workArea.y, Math.min(st.y, d.workArea.y + d.workArea.height - 60));
      promptWin.setPosition(x, y);
    }
    promptWin.webContents.send('prompt:theme', st);
  } catch (err) {}
});

ipcMain.on('prompt:sync', (e, data) => {
  if (promptWin && !promptWin.isDestroyed()) promptWin.webContents.send('prompt:data', data);
});
ipcMain.on('prompt:resize', (e, { w, h }) => {
  if (promptWin && !promptWin.isDestroyed()) promptWin.setSize(Math.round(w), Math.round(h));
});
ipcMain.handle('ai:chat', async (e, payload) => {
  const base = String(payload.apiBase || '').replace(/\/+$/, '');
  const body = {
    model: payload.model || 'deepseek-chat',
    messages: payload.messages,
    temperature: 0.3,
    max_tokens: 2000,
  };
  if (payload.json) body.response_format = { type: 'json_object' };
  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + payload.apiKey },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text();
    throw new Error('HTTP ' + res.status + ' ' + t.slice(0, 140));
  }
  const j = await res.json();
  const c = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!c) throw new Error('返回内容为空');
  return c;
});

async function importPptFile(file) {
  try {
    const data = pptx.summarize(file);
    const dir = path.join(app.getPath('userData'), 'slides', String(Date.now()));
    let images = [];
    try { images = await pptx.exportSlides(file, dir, 1600, 900); } catch (e) { images = []; }
    const slides = data.slides.map((s, i) => Object.assign({}, s, { image: images[i] || null }));
    return {
      ok: true, file, fileName: path.basename(file), count: data.count,
      slides, hasImages: images.length > 0, imageDir: dir,
    };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

ipcMain.handle('pptx:pick', async () => {
  const r = await dialog.showOpenDialog(mainWin, {
    title: '选择 PPT 文件',
    filters: [{ name: 'PowerPoint', extensions: ['pptx'] }],
    properties: ['openFile'],
  });
  if (r.canceled || !r.filePaths.length) return { canceled: true };
  return importPptFile(r.filePaths[0]);
});

// 按路径导入（拖拽 / 命令行 / 自动化测试用）
ipcMain.handle('pptx:openPath', async (e, file) => importPptFile(file));

// 放映不切系统全屏，只最大化窗口：
// Windows + 150% 缩放下退出全屏常导致 WebContents 还停在旧视口。
let wasMaximized = false;
ipcMain.on('win:fullscreen', (e, v) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  if (v) {
    wasMaximized = mainWin.isMaximized();
    if (!wasMaximized) mainWin.maximize();
  } else if (!wasMaximized) {
    mainWin.unmaximize();
    // Windows + 150% 缩放：unmaximize 后 页面视口有时不跟着变小，
    // 表现为内容按大尺寸排版、只看到一部分。这里抖一下尺寸强制重排。
    setTimeout(() => {
      if (!mainWin || mainWin.isDestroyed()) return;
      const b = mainWin.getBounds();
      mainWin.setBounds({ x: b.x, y: b.y, width: b.width - 1, height: b.height });
      mainWin.setBounds(b);
      try { mainWin.webContents.invalidate(); } catch (e) {}
    }, 180);
    setTimeout(() => {
      if (!mainWin || mainWin.isDestroyed()) return;
      const b2 = mainWin.getBounds();
      mainWin.setBounds({ x: b2.x, y: b2.y, width: b2.width + 1, height: b2.height });
      mainWin.setBounds(b2);
      try { mainWin.webContents.invalidate(); } catch (e) {}
    }, 520);
  }
});

ipcMain.on('win:fit', (e, size) => {
  if (!mainWin || mainWin.isDestroyed()) return;
  const w = Math.max(900, Math.round(size && size.w ? size.w : 1100));
  const h = Math.max(560, Math.round(size && size.h ? size.h : 700));
  const [cw, ch] = mainWin.getContentSize();
  if (cw > w || ch > h) mainWin.setContentSize(Math.min(cw, w), Math.min(ch, h));
  // 缩完再挪到左上角，避免中心对齐后右侧仍超出屏幕
  const nb = mainWin.getBounds();
  mainWin.setBounds({ x: 40, y: 40, width: nb.width, height: nb.height });
});

// 结束排练后轻抖一下窗口，逼 DWM 重新合成（部分显卡会停在旧帧/黑帧）
ipcMain.on('win:nudge', () => {
  if (!mainWin || mainWin.isDestroyed()) return;
  const b = mainWin.getBounds();
  const poke = (dx) => {
    if (!mainWin || mainWin.isDestroyed()) return;
    mainWin.setBounds({ x: b.x, y: b.y, width: Math.max(600, b.width + dx), height: b.height });
  };
  poke(-1);
  setTimeout(() => poke(0), 120);
});

ipcMain.on('win:repaint', () => {
  // 只通知渲染层重排，不动窗口表面（invalidate 会触发整层重建）
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('shortcut', 'repaint');
});

const APP_BUILD = '2026-11-22-1130';
ipcMain.handle('app:info', () => ({ version: app.getVersion(), isPackaged: app.isPackaged, build: APP_BUILD }));
