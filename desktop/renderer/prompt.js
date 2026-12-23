(function () {
  'use strict';

  var $ = function (id) { return document.getElementById(id); };

  function fmt(sec) {
    sec = Math.round(Math.abs(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  function esc(s) {
    return String(s || '').replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // 本地倒计时状态：收到数据时重置，之后浮窗自己每 200ms 走一格
  var T = { pageDeadline: 0, totalDeadline: 0, target: 30, running: false, page: 0, total: 0 };

  function tickLocal() {
    if (!T.running) return;
    var now = Date.now();
    var rem = Math.round((T.pageDeadline - now) / 1000);
    var tot = Math.round((T.totalDeadline - now) / 1000);
    paint(rem, tot, T.target, T.page, T.total);
  }

  function paint(rem, tot, target, page, total) {
    if (page) $('page').textContent = '第 ' + page + ' / ' + total + ' 页';
    var big = $('remain');
    big.textContent = (rem < 0 ? '+' : '') + fmt(rem);
    big.className = 'big' + (rem < 0 ? ' bad' : rem < Math.max(5, target * 0.25) ? ' warn' : '');
    var t = $('total');
    t.textContent = '总 ' + (tot < 0 ? '+' : '') + fmt(tot);
    t.className = 'total' + (tot < 0 ? ' bad' : '');
    var ratio = 1 - rem / Math.max(1, target);
    var fill = $('fill');
    fill.style.width = Math.max(0, Math.min(100, ratio * 100)) + '%';
    fill.className = rem < 0 ? 'bad' : rem < Math.max(5, target * 0.25) ? 'warn' : '';
    $('win').style.background = rem < 0 ? '#1A0F12' : 'var(--pcard)';
  }

  function render(d) {
    if (!d) return;
    var now = Date.now();
    T.target = Math.max(1, d.pageTarget || 30);
    T.page = d.page; T.total = d.total;
    T.running = !!d.running;
    T.pageDeadline = now + (d.pageRemain || 0) * 1000;
    T.totalDeadline = now + (d.totalRemain || 0) * 1000;
    paint(d.pageRemain, d.totalRemain, T.target, d.page, d.total);

    // 本页讲稿
    var sc = $('script');
    if (sc) {
      var t = (d.text || '').trim();
      var title = (d.title || '').trim();
      var html = (title ? '<div class="h">' + esc(title) + '</div>' : '') +
        '<div class="b">' + esc(t) + '</div>';
      // 内容没变就别重排，否则滚动位置会被重置
      if (sc._last !== html) {
        var keep = sc.scrollTop;
        sc.innerHTML = html;
        sc._last = html;
        sc.scrollTop = keep;
      }
    }

    // 暂停键：暂停时变成 ▶，倒计时同时变灰
    var pb = $('pause');
    if (pb) {
      pb.textContent = T.running ? '⏸' : '▶';
      pb.style.background = T.running ? 'rgba(255,255,255,.14)' : 'rgba(242,193,78,.28)';
    }
    var big = $('remain');
    if (big) big.style.opacity = T.running ? '1' : '.45';
  }

  setInterval(tickLocal, 100);

  $('pause').onclick = function () {
    if (window.desk.togglePause) window.desk.togglePause();
  };
  $('main').onclick = function () { if (window.desk.showMain) window.desk.showMain(); };
  $('close').onclick = function () { window.desk.closePrompt(); };
  document.addEventListener('keydown', function (e) {
    if (e.code === 'Space' || e.code === 'KeyP') {
      e.preventDefault();
      if (window.desk.togglePause) window.desk.togglePause();
    }
  });

  if (window.desk) {
    window.desk.onPromptData(render);
    if (window.desk.onPromptTheme) {
      window.desk.onPromptTheme(function (t) {
        if (!t) return;
        var r = document.documentElement.style;
        if (t.bg) { r.setProperty('--pbg', t.bg); r.setProperty('--pcard', t.bg); }
        if (t.fg) r.setProperty('--pfg', t.fg);
        if (t.accent) { r.setProperty('--ok', t.accent); }
      });
    }
  }

  // 拖拽交给系统（-webkit-app-region: drag），
  // 自己算 screenX 在 150% 缩放下会漂移，甚至把窗口越拖越大。
})();
