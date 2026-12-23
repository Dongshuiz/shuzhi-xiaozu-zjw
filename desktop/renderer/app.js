/* 八分钟 · 桌面版渲染进程 */
(function () {
  'use strict';

  var KEY = 'bm_desktop_v1';
  var DEFAULT = {
    script: { title: '未命名讲稿', pages: [], importedAt: 0 },
    settings: {
      targetSec: 480, wpmMode: 'auto', wpmManual: 240,
      fontSize: 26, scrollSpeed: 3,
      aiEnabled: false, apiBase: 'https://api.deepseek.com/v1',
      apiKey: '', model: 'deepseek-chat',
      prompt: { x: null, y: null, bg: '#0B0F14', fg: '#E5ECF6', accent: '#3DDC97', opacity: 1 },
      autoExtend: true
    },
    library: [],
    trash: [],
    activeFolder: '',
    activeDoc: '',
    sessions: []
  };

  /* 预览用 shim：在 Electron 里由 preload 注入真实的 desk */
  var desk = window.desk || {
    isDesktop: false,
    openPrompt: function () {},
    closePrompt: function () {},
    togglePrompt: function () {},
    syncPrompt: function () {},
    toggleClickThrough: function () {},
    onShortcut: function () {},
    onPromptClosed: function () {},
    onPromptOpened: function () {},
    setFullscreen: function () {},
    pptxPick: function () { return Promise.resolve({ canceled: true }); },
    setPromptVisible: function () {},
    onPromptData: function () {},
    onClickThrough: function () {}
  };

  var state = load();
  var view = 'stage';
  var run = null;
  var promptOn = false;

  /* ---------------- 基础 ---------------- */
  function ensureLib() {
    if (!Array.isArray(state.library)) state.library = [];
    if (!Array.isArray(state.trash)) state.trash = [];
    state._trashOpen = !!state._trashOpen;
    if (!state.library.length) {
      state.library.push({ id: 'f' + Date.now(), name: '默认文件夹', open: true, docs: [] });
    }
    var f = state.library.filter(function (x) { return x.id === state.activeFolder; })[0];
    if (!f) { state.activeFolder = state.library[0].id; }
  }

  function curFolder() {
    ensureLib();
    return state.library.filter(function (x) { return x.id === state.activeFolder; })[0] || state.library[0];
  }

  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT));
      var s = JSON.parse(raw);
      s.script = Object.assign({}, DEFAULT.script, s.script || {});
      s.settings = Object.assign({}, DEFAULT.settings, s.settings || {});
      s.sessions = Array.isArray(s.sessions) ? s.sessions : [];
      return s;
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULT)); }
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {} }

  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  function fmt(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function signed(sec) {
    var v = Math.round(sec), sign = v > 0 ? '+' : (v < 0 ? '−' : '±');
    return sign + fmt(Math.abs(v));
  }
  function toast(msg, err) {
    var t = $('#status');
    if (!t) return;
    t.textContent = msg;
    t.className = 'status' + (err ? ' err' : '');
    clearTimeout(t._t);
    t._t = setTimeout(function () { t.textContent = ''; }, 2600);
  }
  function now() { return performance.now(); }

  /* ---------------- 语速 ---------------- */
  function calibratedWpm() {
    // 只信「像样的一次排练」：至少 1 分钟、至少 200 字，且推算语速在合理区间
    var done = state.sessions.filter(function (s) {
      if (!s.totalSec || s.totalSec < 60 || !s.chars || s.chars < 200) return false;
      var w = s.chars / (s.totalSec / 60);
      return w >= 80 && w <= 400;
    });
    if (!done.length) return 0;
    var last = done.slice(0, 3), chars = 0, sec = 0;
    last.forEach(function (s) { chars += s.chars; sec += s.totalSec; });
    var wpm = Math.round(chars / (sec / 60));
    return Math.max(120, Math.min(360, wpm));
  }
  function currentWpm() {
    if (state.settings.wpmMode === 'manual') return state.settings.wpmManual;
    return calibratedWpm() || 240;
  }
  function budgetOf(p) {
    var c = p.text.replace(/\s/g, '').length;
    if (p.target > 0) return { chars: c, sec: p.target, manual: true };
    return { chars: c, sec: c / currentWpm() * 60, manual: false };
  }

  function defaultTarget() { return 30; }
  function totalChars() {
    return state.script.pages.reduce(function (a, p) { return a + p.text.replace(/\s/g, '').length; }, 0);
  }
  function totalBudget() { return totalChars() / currentWpm() * 60; }

  /* ---------------- 示例讲稿 ---------------- */
  var SAMPLE = [
    '各位老师上午好，我是第【X】组【姓名①】。我们这次做的作品叫「八分钟」，是一款面向在校学生的答辩提词与排练助手，解决的问题可以用一句话概括：让你在上台之前就知道，自己能不能在规定时间里讲完。',
    '先说选题的起点。我们三个人这学期都要参加课程答辩，第一次排练是二十页幻灯片、三千字讲稿，从头讲到尾用了十二分四十秒，讲到第十四页就被同学打断，说后面还有六页，你已经超时了。',
    '正式上台的时候更糟。讲到第六页，我突然想不起下一个要点，低头去翻手机里的讲稿，冷场了大概五秒钟，最后被老师提醒注意时间。那次之后我们才意识到，稿子写完了，不等于讲得完。',
    '我们随后访谈了十二位同学，发现大家用的是完全一样的土办法：手机秒表计时，讲稿打印在纸上，超时了靠同学在下面举手。三个环节是断开的，计时的人看不见稿，看稿的人记不住时间。',
    '所以这个产品只做一件事：把写稿、排练、上台这三段接起来。第一步是导入讲稿，系统按页切分，并根据你的语速算出每一页应该讲多少秒，把一篇三千字的文稿变成一张时间预算表。',
    '第二步是排练。点击开始之后，左上角是总倒计时，右上角是当前页的用时和这一页的预算，讲快了还是讲慢了，进度条的颜色会变，你不用低头看表，也知道自己有没有讲飞。',
    '第三步是复盘。排练一结束就自动生成报告：总时长、逐页用时、哪几页拖了节奏、哪一页超得最多，还会给出具体的减字建议，比如说这一页建议删掉八十个字，改完就能压回预算以内。',
    '第四步是上台。手机立在讲台边上，屏幕上只显示这一页的三个关键词，不显示全文。视线不用离开听众，声音也就不会变成朗读，这是它和普通提词器最大的区别。',
    '这一点是我们中期之后做出的最大调整。最初的设计是显示全文，但试用的反馈非常一致：盯着整段文字讲，语速会变平，听起来像在念稿，反而不像在讲。用户真正需要的是提示，不是提词。',
    '这里顺便说一下数据。系统会记录你每一次排练的真实用时，用得越多，它对你语速的估计就越准。第一次用平均值二百四十字，练两次之后就会换成你自己的数字，预算也就跟着变准了。',
    '技术上，前端是纯 HTML 加 JavaScript，数据全部存在手机本地，不上传服务器，断网也能跑。答辩教室的网络往往不可靠，任何一次加载失败都会毁掉一次演示，所以我们干脆不依赖网络。',
    '我们也没有把 AI 当成卖点。分页、计时、预警这些规则能解决的事情继续用规则；只有判断哪一段话属于哪一页、哪一句话可以删这类语义问题，才交给模型去做。',
    'AI 只在你准备讲稿的时候调用一次，生成关键词卡片和减字建议，结果保存成本地文件。真到答辩那天，它不联网也能用；接口出问题的时候，会自动退回本地的规则版本，功能不会崩。',
    '隐私上我们做了两个限制：只上传讲稿的纯文本，不上传幻灯片和录音；设置里还留了一个纯本地模式的开关，关掉之后所有处理都在手机上完成。',
    '最后说验证。我们找了十二个同学试用，其中六个人完整跑完了一次排练。有四个人的第二次排练，总时长偏差比第一次缩小了一半以上，这是我们判断产品真的有用的核心指标。',
    '当然它现在还很不完整。比如它还不会识别幻灯片里的图表，减字建议也偏机械，只会告诉你删多少字，不会告诉你删哪一句，这两点是我们下一步要做的。',
    '关于分工，三个人按界面、计时引擎和数据三条线切开，我负责产品与主界面，第二位同学负责窗口和交互，第三位同学负责计时、报告和本地存储，接口在第二周初就冻结了。',
    '关于进度，我们比原计划晚了两天。主要卡在悬浮窗的多设备适配上，这一块花的时间超出预期，最后我们砍掉了录音回放，把时间让给了关键词卡片。',
    '回过头看，这个项目最大的收获不是写了一个 App，而是学会了先问「谁在什么场景下会痛」，再决定写什么。我们最开始想做的是一个通用的提词器，那个方向大概率会死。',
    '以上就是我们的作品，谢谢各位老师。如果时间允许，我们现场演示一遍从导入到报告的全过程，大概需要一分钟，剩下的时间留给提问。'
  ];

  /* ---------------- 文本处理 ---------------- */
  function splitToPages(text) {
    text = (text || '').replace(/\r\n/g, '\n').trim();
    if (!text) return [];
    var pages = [];
    if (/^\s*---\s*$/m.test(text)) {
      pages = text.split(/^\s*---\s*$/m).map(function (t) { return t.trim(); }).filter(Boolean);
    } else {
      var paras = text.split(/\n\s*\n/).map(function (t) { return t.trim(); }).filter(Boolean);
      if (paras.length <= 1) paras = text.split(/\n/).map(function (t) { return t.trim(); }).filter(Boolean);
      var buf = '', limit = 150;
      paras.forEach(function (p) {
        if (buf && (buf + p).replace(/\s/g, '').length > limit) { pages.push(buf.trim()); buf = ''; }
        buf += (buf ? '\n\n' : '') + p;
      });
      if (buf.trim()) pages.push(buf.trim());
    }
    return pages.filter(function (t) { return t.trim().length > 0; }).map(function (t, i) {
      return { id: 'p' + Date.now() + '_' + i, text: t.trim(), kw: null, target: 0 };
    });
  }

  function ruleKeywords(text) {
    var parts = text.split(/[。！？；\n]/).map(function (s) { return s.trim(); }).filter(Boolean);
    var clauses = [];
    parts.forEach(function (p) {
      p.split(/[，、]/).forEach(function (c) {
        c = c.replace(/^[“”"'（(]+|[”"'）)]+$/g, '').trim();
        if (c.length >= 4 && c.length <= 16) clauses.push(c);
      });
    });
    var seen = {}, out = [];
    for (var i = 0; i < clauses.length && out.length < 3; i++) {
      if (seen[clauses[i]]) continue;
      seen[clauses[i]] = 1; out.push(clauses[i]);
    }
    while (out.length < 3) out.push('');
    var first = parts[1] || parts[0] || '';
    return { kw: out, opening: first.length > 26 ? first.slice(0, 26) + '…' : first };
  }

  /* ---------------- 渲染 ---------------- */
  function renderAll() {
    renderLib();
    renderSide();
    renderMeta();
    renderPane();
    var rb = $('#btnRun');
    if (rb) {
      rb.innerHTML = run ? '结束排练'
        : hasPics() ? '开始放映<span class="kbd">F</span>'
          : '开始排练<span class="kbd">Space</span>';
    }
    $$('#tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.view === view); });
  }

  function renderLib() {
    ensureLib();
    var box = $('#lib');
    if (!box) return;
    var f = curFolder();
    box.innerHTML = state.library.map(function (fd) {
      var open = fd.open ? true : false;
      var docs = (fd.docs || []).map(function (d) {
        var on = (state.activeDoc === d.id) ? ' on' : '';
        return '<div class="doc' + on + '" data-doc="' + d.id + '" data-folder="' + fd.id + '">' +
          '<span class="nm">' + esc(d.title || '未命名') + '</span>' +
          '<span class="x" data-del="' + d.id + '" data-folder="' + fd.id + '">✕</span></div>';
      }).join('');
      var renaming = (state._renameFolder === fd.id);
      var nameHtml = renaming
        ? '<input class="rename" data-rename-input="' + fd.id + '" value="' + esc(fd.name) + '">'
        : '<span class="nm" data-rename="' + fd.id + '">' + esc(fd.name) + '</span>';
      var tools = renaming ? ''
        : '<span class="ftool" data-rename-btn="' + fd.id + '" title="重命名">✎</span>' +
          '<span class="ftool del" data-del-folder="' + fd.id + '" title="删除文件夹">✕</span>';
      return '<div class="folder" data-folder-toggle="' + fd.id + '">' +
        '<span class="arw">' + (open ? '▾' : '▸') + '</span>' + nameHtml +
        '<span class="cnt">' + (fd.docs || []).length + '</span>' + tools + '</div>' +
        (open ? docs : '');
    }).join('') + renderTrash();
  }

  // 重命名输入框：回车保存，Esc 取消，失焦保存
  function bindRename() {
    // 双击文件夹名进入重命名（单击仍是折叠/展开）
    document.addEventListener('dblclick', function (e) {
      var n = e.target.closest && e.target.closest('[data-rename]');
      if (!n) return;
      e.preventDefault(); e.stopPropagation();
      state._renameFolder = n.getAttribute('data-rename');
      renderLib();
      var inp = document.querySelector('[data-rename-input]');
      if (inp) { inp.focus(); inp.select(); }
    }, true);
    document.addEventListener('keydown', function (e) {
      var inp = e.target.closest && e.target.closest('[data-rename-input]');
      if (!inp) return;
      if (e.key === 'Enter') { commitRename(inp); }
      else if (e.key === 'Escape') { state._renameFolder = ''; renderLib(); }
      e.stopPropagation();
    }, true);
    document.addEventListener('focusout', function (e) {
      var inp = e.target.closest && e.target.closest('[data-rename-input]');
      if (inp && state._renameFolder) commitRename(inp);
    }, true);
  }

  function commitRename(inp) {
    var id = inp.getAttribute('data-rename-input');
    var name = (inp.value || '').trim();
    var f = state.library.filter(function (x) { return x.id === id; })[0];
    state._renameFolder = '';
    if (f && name) { f.name = name; save(); }
    renderLib();
  }

  function libNewFolder() {
    ensureLib();
    var n = state.library.length + 1;
    var id = 'f' + Date.now();
    state.library.push({ id: id, name: '文件夹 ' + n, open: true, docs: [] });
    state.activeFolder = id;
    save(); renderLib();
    toast('已新建「文件夹 ' + n + '」');
  }

  // 把当前讲稿存入当前文件夹（同名覆盖，避免重复）
  function libCommit() {
    ensureLib();
    var pages = state.script.pages;
    if (!pages.length) return;
    var f = curFolder();
    f.docs = f.docs || [];
    var title = state.script.title || '未命名';
    var doc = f.docs.filter(function (d) { return d.id === state.activeDoc; })[0];
    if (doc) {
      doc.title = title; doc.pages = pages; doc.at = Date.now();
      doc.src = state.script.src || doc.src || '';
    } else {
      // 同一文件夹里已有同名文稿 → 覆盖它，而不是再堆一份
      var same = f.docs.filter(function (d) { return d.title === title; })[0];
      if (same) {
        same.pages = pages;
        same.at = Date.now();
        same.src = state.script.src || same.src || '';
        state.activeDoc = same.id;
      } else {
        var id = 'd' + Date.now();
        f.docs.push({ id: id, title: title, pages: pages, at: Date.now(), src: state.script.src || '' });
        state.activeDoc = id;
      }
    }
    f.open = true;
    save();
    renderLib();
  }

  // 把当前编辑的内容回写到文稿库（编辑、拆页、合并、删除后都要调）
  function syncCurrentDoc() {
    try {
      if (!state.activeDoc) return;
      ensureLib();
      for (var i = 0; i < state.library.length; i++) {
        var f = state.library[i];
        var docs = f.docs || [];
        for (var j = 0; j < docs.length; j++) {
          if (docs[j].id === state.activeDoc) {
            docs[j].title = state.script.title || docs[j].title;
            docs[j].pages = state.script.pages;
            docs[j].src = state.script.src || docs[j].src || '';
            docs[j].at = Date.now();
            save();
            return;
          }
        }
      }
    } catch (e) {}
  }

  function libOpen(folderId, docId) {
    flushEdits();
    ensureLib();
    var f = state.library.filter(function (x) { return x.id === folderId; })[0];
    if (!f) return;
    var d = (f.docs || []).filter(function (x) { return x.id === docId; })[0];
    if (!d) return;
    if (run) { toast('先结束当前排练', true); return; }
    state.activeFolder = folderId;
    state.activeDoc = docId;
    var src2 = d.src || '';
    if (!src2) {
      // 早期版本没存路径：从同名文稿里找一份补上
      state.library.forEach(function (f2) {
        (f2.docs || []).forEach(function (x2) {
          if (!src2 && x2.id !== d.id && x2.title === d.title && x2.src) src2 = x2.src;
        });
      });
      if (src2) { d.src = src2; }
    }
    state.script = { title: d.title, pages: d.pages, src: src2, importedAt: d.at || 0 };
    save(); renderAll();
    if (!d.src) toast('已打开「' + d.title + '」（这份文稿没记录 PPT 路径，重新导入一次才能用 Office 放映）');
    else toast('已打开「' + d.title + '」');
  }

  function trimTrash() {
    if (state.trash.length > 50) state.trash.length = 50;   // 最多留 50 条
  }

  function trashRestore(tid) {
    var i = state.trash.findIndex(function (x) { return x.id === tid; });
    if (i < 0) return;
    var it = state.trash[i];
    if (it.kind === 'folder') {
      state.library.push({ id: 'f' + Date.now(), name: it.name, open: true, docs: it.docs || [] });
      state.activeFolder = state.library[state.library.length - 1].id;
    } else {
      var f = state.library.filter(function (x) { return x.id === it.folderId; })[0] || curFolder();
      f.docs = f.docs || [];
      if (!f.docs.some(function (d) { return d.id === it.id; })) {
        f.docs.push({ id: it.id, title: it.title, pages: it.pages, at: it.at });
      }
      f.open = true;
      state.activeFolder = f.id;
    }
    state.trash.splice(i, 1);
    save(); renderAll();
    toast('已恢复「' + (it.title || it.name) + '」');
  }

  function trashPurge(tid) {
    var i = state.trash.findIndex(function (x) { return x.id === tid; });
    if (i < 0) return;
    var it = state.trash[i];
    if (!window.confirm('彻底删除「' + (it.title || it.name) + '」？删除后无法恢复。')) return;
    state.trash.splice(i, 1);
    save(); renderLib();
    toast('已彻底删除');
  }

  function trashEmpty() {
    if (!state.trash.length) return;
    if (!window.confirm('清空回收站？共 ' + state.trash.length + ' 项，删除后无法恢复。')) return;
    state.trash = [];
    save(); renderLib();
    toast('回收站已清空');
  }

  function renderTrash() {
    var n = (state.trash || []).length;
    var open = !!state._trashOpen;
    var head = '<div class="folder trash-head" data-trash-toggle="1">' +
      '<span class="arw">' + (open ? '▾' : '▸') + '</span>' +
      '<span class="nm">回收站</span><span class="cnt">' + n + '</span>' +
      (open && n ? '<span class="ftool del" data-trash-empty="1" title="清空回收站">清空</span>' : '') +
      '</div>';
    if (!open || !n) return head;
    var rows = state.trash.map(function (t) {
      var nm = t.kind === 'folder' ? (t.name + '（文件夹）') : t.title;
      var d = new Date(t.at);
      var when = (d.getMonth() + 1) + '/' + d.getDate();
      return '<div class="doc trash-row" data-trash-id="' + t.id + '">' +
        '<span class="nm" title="' + esc(nm) + '">' + esc(nm.slice(0, 12)) + '</span>' +
        '<span class="when">' + when + '</span>' +
        '<span class="ftool" data-restore="' + t.id + '" title="恢复">↩</span>' +
        '<span class="ftool del" data-purge="' + t.id + '" title="彻底删除">✕</span></div>';
    }).join('');
    return head + rows;
  }

  function libDeleteFolder(folderId) {
    ensureLib();
    var f = state.library.filter(function (x) { return x.id === folderId; })[0];
    if (!f) return;
    var n = (f.docs || []).length;
    var msg = n ? '把文件夹「' + f.name + '」和里面的 ' + n + ' 份文稿移到回收站？' : '把文件夹「' + f.name + '」移到回收站？';
    if (!window.confirm(msg)) return;
    state.trash.unshift({ id: 't' + Date.now(), kind: 'folder', name: f.name, docs: f.docs || [], at: Date.now() });
    trimTrash();
    state.library = state.library.filter(function (x) { return x.id !== folderId; });
    if (!state.library.length) {
      state.library.push({ id: 'f' + Date.now(), name: '默认文件夹', open: true, docs: [] });
    }
    if (state.activeFolder === folderId || !state.library.some(function (x) { return x.id === state.activeFolder; })) {
      state.activeFolder = state.library[0].id;
    }
    // 当前文稿被删掉的话，清空编辑区
    var stillThere = state.library.some(function (fd) {
      return (fd.docs || []).some(function (d) { return d.id === state.activeDoc; });
    });
    if (!stillThere) { state.activeDoc = ''; }
    save(); renderAll();
    toast('已删除文件夹「' + f.name + '」');
  }

  function libDelete(folderId, docId) {
    var f = state.library.filter(function (x) { return x.id === folderId; })[0];
    if (!f) return;
    var d = (f.docs || []).filter(function (x) { return x.id === docId; })[0];
    if (d && !window.confirm('把文稿「' + d.title + '」移到回收站？')) return;
    if (d) {
      state.trash.unshift({ id: d.id, kind: 'doc', title: d.title, pages: d.pages, at: Date.now(),
        folderId: folderId, folderName: f.name });
      trimTrash();
    }
    f.docs = (f.docs || []).filter(function (x) { return x.id !== docId; });
    if (state.activeDoc === docId) {
      state.activeDoc = '';
      state.script = { title: '', pages: [], importedAt: 0 };
      editIdx = -1;
    }
    save(); renderLib();
  }

  function renderSide() {
    var pages = state.script.pages;
    var sum = $('#sum');
    if (!pages.length) {
      sum.innerHTML = '<div class="big">—</div><div class="row"><span>还没导入讲稿</span></div>';
    } else {
      var tb = totalBudget(), target = state.settings.targetSec, d = tb - target;
      var chip = Math.abs(d) < 15 ? '<span class="chip ok">时长刚好</span>'
        : d > 0 ? '<span class="chip warn">超出 ' + fmt(d) + '</span>'
          : '<span class="chip">比目标少 ' + fmt(-d) + '</span>';
      sum.innerHTML = '<div class="big">' + fmt(tb) + '</div>' +
        '<div class="row"><span>' + pages.length + ' 页 · ' + totalChars() + ' 字</span>' + chip + '</div>';
    }

    $('#list').innerHTML = pages.length
      ? pages.map(function (p, i) {
        var b = budgetOf(p), active = (run && run.idx === i) ? ' active' : '';
        if (!run && editIdx === i) active += ' sel';
        var thumb = p.image ? '<img class="thumb" src="file:///' + p.image.replace(/\\/g, '/').replace(/^\//, '') + '">' : '';
        return '<div class="pg' + active + '" data-page="' + i + '">' +
          '<div class="n">' + (i + 1) + '</div>' + thumb +
          '<div class="t" title="' + esc(p.title || p.text.replace(/\n/g, ' ')) + '">' +
            esc((p.title || p.text.replace(/\n/g, ' ')).slice(0, 18)) + '</div>' +
          '<div class="m' + (p.target ? ' set' : '') + '">' + (p.target ? fmt(p.target) : '未设') + '</div></div>';
      }).join('')
      : '<div class="mini" style="padding:10px">导入之后，讲稿会按页列在这里。</div>';
  }

  function renderMeta() {
    $('#meta').innerHTML =
      '<span>目标 <b>' + fmt(state.settings.targetSec) + '</b></span>' +
      '<span>预计 <b>' + fmt(totalBudget()) + '</b></span>' +
      '<span>语速 <b>' + currentWpm() + '</b> 字/分</span>';
  }

  function renderPane() {
    var pane = $('#pane');
    if (view === 'report') { pane.innerHTML = reportHtml(); return; }
    if (!run && view === 'stage' && editIdx >= 0 && state.script.pages[editIdx]) {
      pane.innerHTML = editorHtml(editIdx);
      return;
    }
    pane.innerHTML = run ? runHtml() : idleHtml();
    if (run) { paintStrip(); }
  }

  // 用 PowerPoint / WPS 自己放映：动画、点击翻页都由它处理，我们只观察页码
  function startExternalShow() {
    var src = state.script.src;
    if (!src) { toast('这份文稿没有记录 PPT 路径，请重新导入一次', true); return; }
    if (!desk.extShow) { toast('当前环境不支持调用 Office', true); return; }
    if (!run) startRun();
    showIdx = 0; showOn = false;
    var sv = $('#show'); if (sv) sv.classList.add('hidden');
    promptOn = true;
    if (desk.openPrompt) { desk.openPrompt(); setTimeout(function () { applyPromptStyle(); syncPrompt(); }, 300); }
    toast('正在启动 PowerPoint 放映…');
    // 常驻行为：接了第二块屏但处于复制模式时，先自动切成扩展
    ensureExtended().then(function () {
      desk.extShow(src, projRect).then(function (r) {
        if (!r || !r.ok) {
          toast('调用失败：' + ((r && r.error) || '未知错误') + '，改用应用内放映', true);
          openShow();
          return;
        }
        extRunning = true;
        if (dispCount < 2) {
          toast('当前是复制模式：幕布会看到浮窗。按 Win+P 选「扩展」，或点顶栏那一行提示', true);
        } else {
          toast('放映中，浮窗在你这边，投影只显示幻灯片');
        }
      }).catch(function (e) {
        toast('调用失败：' + e.message, true);
        openShow();
      });
    });
  }

  // 放映前只做「确认」，不再主动改显示模式：
  // 在部分电脑上，放映前调用 DisplaySwitch 会把刚设好的扩展打断，退回「仅电脑屏幕」。
  // 自动切换只在程序启动时做一次；放映前如果发现还是单屏，就明确提示。
  function ensureExtended() {
    if (dispCount >= 2) return Promise.resolve(true);
    if (!desk.displaysInfo) return Promise.resolve(false);
    return desk.displaysInfo().then(function (d) {
      dispCount = (d && d.count) || 1;
      var others = ((d && d.list) || []).filter(function (x) { return !x.primary; });
      projRect = others.length ? { x: others[0].x || 0, y: others[0].y || 0, w: others[0].w, h: others[0].h } : null;
      if (dispCount >= 2) { renderAll(); return true; }
      return false;
    }).catch(function () { return false; });
  }

  function stopExternal() {
    if (!extRunning) return;
    extRunning = false;
    if (desk.extStop) desk.extStop();
    if (run) endRun(); else renderAll();
  }

  function hasPics() {
    return state.script.pages.some(function (p) { return !!p.image; });
  }

  // 把报告区域截图保存到桌面
  function exportReport() {
    if (!desk.exportReport) { toast('当前版本不支持导出', true); return; }
    var rep = document.querySelector('.rep');
    if (!rep) { toast('先看一份报告', true); return; }
    // 先回到顶部：滚动状态下 getBoundingClientRect 是视口坐标，会截错位置
    var sc = document.querySelector('.main');
    if (sc) sc.scrollTop = 0;
    window.scrollTo(0, 0);
    var r = rep.getBoundingClientRect();
    toast('正在导出…');
    desk.exportReport({ x: r.left, y: r.top, w: r.width, h: Math.min(r.height, window.innerHeight - r.top) })
      .then(function (res) {
        if (res && res.ok) toast('已保存到桌面：' + String(res.file || '').split('\\').pop());
        else toast('导出失败：' + ((res && res.error) || '未知错误'), true);
      }).catch(function (e) { toast('导出失败：' + e.message, true); });
  }

  // 导出 PDF：整份报告按 A4 横向排版，长报告不会被截断
  function exportReportPdf() {
    if (!desk.exportReportPdf) { toast('当前版本不支持', true); return; }
    toast('正在生成 PDF…');
    desk.exportReportPdf().then(function (res) {
      if (res && res.ok) toast('已保存到桌面：' + String(res.file || '').split('\\').pop());
      else toast('导出失败：' + ((res && res.error) || '未知错误'), true);
    }).catch(function (e) { toast('导出失败：' + e.message, true); });
  }

  function editorHtml(i) {
    var p = state.script.pages[i];
    var b = budgetOf(p);
    var rv = state.script.review || [];
    var mine = [];
    rv.forEach(function (it, k) { if ((it.page || 0) === i + 1) mine.push({ it: it, k: k }); });
    var rvBar = rv.length
      ? '<div class="rvbar">' +
        '<span class="mini">检查结果 ' + (curIssue >= 0 ? curIssue + 1 : '–') + ' / ' + rv.length + '</span>' +
        '<button class="btn ghost sm" data-act="prevIssue" title="上一处">‹</button>' +
        '<button class="btn ghost sm" data-act="nextIssue" title="下一处">›</button>' +
        '<span class="sp"></span>' +
        (mine.length
          ? '<span class="mini">本页 ' + mine.length + ' 处：</span>' +
            mine.map(function (m) {
              return '<button class="chipbtn" data-act="gotoIssue" data-i="' + m.k + '">' +
                esc(m.it.type || '问题') + ' · ' + esc((m.it.quote || '').slice(0, 14)) + '</button>';
            }).join('')
          : '<span class="mini">本页没问题</span>') +
        '<button class="btn ghost sm" data-act="reviewSaved">全部结果</button>' +
        '</div>'
      : '';
    return '' +
      '<div class="editor">' +
      '  <div class="eh">' +
      '    <button class="btn ghost sm" data-act="editBack">← 返回</button>' +
      '    <span class="et">第 ' + (i + 1) + ' / ' + state.script.pages.length + ' 页</span>' +
      '    <span class="chip">' + (p.text || '').length + ' 字 · 预算 ' + fmt(b.sec) + '</span>' +
      '    <span class="sp"></span>' +
      '    <button class="btn ghost sm" data-act="aiPage" data-i="' + i + '" title="按这一页的内容重写">AI 重写本页</button>' +
      '    <button class="btn ghost sm" data-act="splitPage" title="在光标处拆成两页">✂ 从光标拆页</button>' +
      '    <button class="btn ghost sm" data-act="mergePage" ' + (i >= state.script.pages.length - 1 ? 'disabled' : '') + ' title="和下一页合并">⤵ 合并下一页</button>' +
      '    <button class="btn ghost sm" data-act="delPage" title="删除这一页">✕ 删除本页</button>' +
      '    <button class="iconbtn" id="btnUndo" data-act="undoBtn" title="撤销（Ctrl+Z）"' + (undoStack.length ? '' : ' disabled') + '>↶</button>' +
      '    <button class="iconbtn" id="btnRedo" data-act="redoBtn" title="重做（Ctrl+Shift+Z）"' + (redoStack.length ? '' : ' disabled') + '>↷</button>' +
      '  </div>' +
      rvBar +
      '  <div class="erow">' +
      '    <label>标题</label>' +
      '    <input id="edTitle" type="text" value="' + esc(p.title || '') + '" placeholder="这一页的标题">' +
      '  </div>' +
      '  <div class="erow">' +
      '    <label>本页时长</label>' +
      '    <input id="edSec" type="number" min="5" max="900" step="5" value="' + Math.round(b.sec) + '">' +
      '    <span class="mini">秒（只影响这一页，改完立刻生效）</span>' +
      '  </div>' +
      '  <textarea id="edText" placeholder="这一页要说的话">' + esc(p.text || '') + '</textarea>' +
      '  <div class="ef">改完自动保存 · 光标放中间再点「拆页」就能切开</div>' +
      '</div>';
  }

  function editorInput() {
    if (editIdx < 0 || !state.script.pages[editIdx]) return;
    var p = state.script.pages[editIdx];
    var t = $('#edTitle'), s = $('#edSec'), x = $('#edText');
    if (t) p.title = t.value;
    if (s) {
      var v = parseInt(s.value, 10);
      if (!isNaN(v)) p.target = Math.max(5, Math.min(900, v));
    }
    if (x) p.text = x.value;
    debounceSave();
    debounceSyncDoc();
    refreshSideOnly();
  }

  var _syncT = 0;
  function debounceSyncDoc() {
    clearTimeout(_syncT);
    _syncT = setTimeout(function () { syncCurrentDoc(); }, 600);
  }

  // 立刻落盘（切换文稿、退出编辑前调用，避免防抖还没触发就丢了）
  function flushEdits() {
    try { clearTimeout(_saveT); } catch (e) {}
    try { clearTimeout(_syncT); } catch (e) {}
    try { save(); syncCurrentDoc(); } catch (e) {}
  }

  var _saveT = 0;
  function debounceSave() {
    clearTimeout(_saveT);
    _saveT = setTimeout(function () { save(); }, 400);
  }
  function refreshSideOnly() {
    renderSide();
    var chip = document.querySelector('.editor .chip');
    if (chip && editIdx >= 0) {
      var p = state.script.pages[editIdx];
      var b = budgetOf(p);
      chip.textContent = (p.text || '').length + ' 字 · 预算 ' + fmt(b.sec);
    }
  }

  /* ---------- 撤销栈（拆页 / 合并 / 删页 / 改文字） ---------- */
  var undoStack = [], redoStack = [], undoTimer = 0;
  var UNDO_MAX = 30;

  function snap(label) {
    try {
      undoStack.push({
        pages: JSON.parse(JSON.stringify(state.script.pages)),
        idx: editIdx,
        label: label || '编辑'
      });
      if (undoStack.length > UNDO_MAX) undoStack.shift();
      redoStack.length = 0;
      paintUndoBtns();
    } catch (e) {}
  }

  function restore(s) {
    state.script.pages = s.pages;
    editIdx = Math.max(-1, Math.min(s.idx, s.pages.length - 1));
    save(); syncCurrentDoc(); renderAll();
  }

  function undoStep() {
    if (!undoStack.length) { toast('没有可以撤销的操作', true); return; }
    var s = undoStack.pop();
    try {
      redoStack.push({ pages: JSON.parse(JSON.stringify(state.script.pages)), idx: editIdx, label: s.label });
    } catch (e) {}
    restore(s);
    paintUndoBtns();
    toast('已撤销：' + s.label);
    hideUndo();
  }

  function redoStep() {
    if (!redoStack.length) { toast('没有可以重做的操作', true); return; }
    var s = redoStack.pop();
    try {
      undoStack.push({ pages: JSON.parse(JSON.stringify(state.script.pages)), idx: editIdx, label: s.label });
    } catch (e) {}
    restore(s);
    paintUndoBtns();
    toast('已重做：' + s.label);
  }

  function paintUndoBtns() {
    var u = $('#btnUndo'), r = $('#btnRedo');
    if (u) u.disabled = !undoStack.length;
    if (r) r.disabled = !redoStack.length;
  }

  function showUndo(text) {
    var bar = $('#undoBar');
    if (!bar) return;
    bar.innerHTML = '<span>' + esc(text) + '</span><em>Ctrl+Z 撤销</em>';
    bar.classList.add('on');
    clearTimeout(undoTimer);
    undoTimer = setTimeout(hideUndo, 5000);
  }

  function hideUndo() {
    var bar = $('#undoBar');
    if (bar) bar.classList.remove('on');
    clearTimeout(undoTimer);
  }

  function splitPageAt() {
    if (editIdx < 0) return;
    snap('拆页');
    var p = state.script.pages[editIdx];
    var ta = $('#edText');
    var pos = ta ? ta.selectionStart : Math.floor((p.text || '').length / 2);
    var text = p.text || '';
    if (pos <= 0 || pos >= text.length) { toast('把光标放到要拆分的位置再点', true); return; }
    var left = text.slice(0, pos).replace(/\s+$/, '');
    var right = text.slice(pos).replace(/^\s+/, '');
    if (!right) { toast('光标后面没有内容了', true); return; }
    var totalChars = left.length + right.length;
    var keep = Math.max(5, Math.round(p.target * (left.length / totalChars)));
    p.text = left;
    p.target = keep;
    var np = {
      id: 'p' + Date.now(), title: (p.title || '第 ' + (editIdx + 1) + ' 页') + '（续）',
      text: right, kw: null, target: Math.max(5, (p.target + 0) || 30), image: p.image || null
    };
    np.target = Math.max(5, Math.round((budgetOf(p).sec + budgetOf(np).sec) / 2));
    state.script.pages.splice(editIdx + 1, 0, np);
    save(); syncCurrentDoc(); renderAll();
    toast('已拆成两页'); showUndo('已拆成两页');
  }

  function mergeWithNext() {
    if (editIdx < 0) return;
    snap('合并两页');
    var pages = state.script.pages;
    if (editIdx >= pages.length - 1) { toast('已经是最后一页', true); return; }
    var p = pages[editIdx], n = pages[editIdx + 1];
    p.text = ((p.text || '') + '\n\n' + (n.text || '')).trim();
    p.target = Math.max(5, Math.round((budgetOf(p).sec + budgetOf(n).sec)));
    if (!p.image && n.image) p.image = n.image;
    pages.splice(editIdx + 1, 1);
    save(); syncCurrentDoc(); renderAll();
    toast('已合并'); showUndo('已合并两页');
  }

  function deletePage() {
    if (editIdx < 0) return;
    if (state.script.pages.length <= 1) { toast('只剩一页，不能删', true); return; }
    if (!window.confirm('删除第 ' + (editIdx + 1) + ' 页？')) return;
    snap('删除第 ' + (editIdx + 1) + ' 页');
    state.script.pages.splice(editIdx, 1);
    editIdx = Math.max(0, editIdx - 1);
    save(); syncCurrentDoc(); renderAll();
    toast('已删除'); showUndo('已删除第 ' + (editIdx + 2) + ' 页');
  }

  function idleHtml() {
    if (!state.script.pages.length) {
      return '<div class="empty"><div class="big">◫</div><div class="t">选一份文稿开始</div>' +
        '<div>在左边「文稿库」里点一份打开，或导入新的讲稿 / PPT</div>' +
        '<div style="display:flex;gap:10px"><button class="btn primary" data-act="import">导入讲稿</button>' +
        '<button class="btn" data-act="sample">载入示例</button></div></div>';
    }
    var tb = totalBudget(), d = tb - state.settings.targetSec;
    return '' +
      '<div class="idle">' +
      '  <div class="card left">' +
      '    <div class="lbl">目标时长</div>' +
      '    <div class="clock" id="clock">' + fmt(state.settings.targetSec) + '</div>' +
      '    <div class="stepper"><button data-act="t-" >−</button><span>每次 30 秒</span><button data-act="t+">+</button></div>' +
      '    <button class="btn primary" style="padding:14px 40px;font-size:15px" data-act="' + (hasPics() ? 'show' : 'start') + '">' +
      (hasPics() ? '开始放映 <span class="kbd">F</span>' : '开始排练 <span class="kbd">Space</span>') + '</button>' +
      '  </div>' +
      '  <div class="card right">' +
      '    <div style="font-size:13px;color:var(--muted)">这份稿子</div>' +
      '    <div class="rows">' +
      '      <div class="r"><span>页数</span><b>' + state.script.pages.length + ' 页</b></div>' +
      '      <div class="r"><span>字数</span><b>' + totalChars() + ' 字</b></div>' +
      '      <div class="r"><span>按当前语速预计</span><b>' + fmt(tb) + '</b></div>' +
      '      <div class="r"><span>与目标之差</span><b style="color:' + (Math.abs(d) < 15 ? 'var(--accent)' : d > 0 ? 'var(--warn)' : 'var(--text)') + '">' + signed(d) + '</b></div>' +
      '    </div>' +
      '    <div class="row" style="gap:8px;margin-top:16px">' +
      '      <button class="btn ghost sm grow" data-act="bulkTarget">设定每页时长</button>' +
      '      <button class="btn ghost sm grow" data-act="aiGenScript" title="按每页 PPT 内容写口语讲稿">AI 生成讲稿</button>' +
      '      <button class="btn ghost sm grow" data-act="show">放映 PPT</button>' +
      (dispCount > 1 && hasPics() ? '      <button class="btn ghost sm grow" data-act="presenter" title="幻灯片放到投影仪，本机只看计时">演讲者放映</button>' : '') +
      (state.script.src ? '      <button class="btn ghost sm grow" data-act="extShow" title="用 PowerPoint/WPS 放映，动画完整">Office 放映</button>' : '') +
      '    </div>' +
      '    <div class="row" style="gap:8px;margin-top:8px">' +
      '      <button class="btn ghost sm grow" data-act="tele">全屏提词</button>' +
      '      <button class="btn ghost sm grow" data-act="aiReview" title="查重复、口头禅、术语、长句">通读检查</button>' +
      '      <button class="btn ghost sm grow" data-act="aiQA" title="按内容猜评委会问什么">预演提问</button>' +
      (state.script.review && state.script.review.length ? '      <button class="btn ghost sm grow" data-act="reviewSaved">查看检查</button>' : '') +
      (state.script.qa && state.script.qa.length ? '      <button class="btn ghost sm grow" data-act="qaSaved">查看问答</button>' : '') +
      '    </div>' +
      '    <div class="hintbox" style="margin-top:14px">放映时按 → 或空格翻页，每次翻页就结算上一页用时；' +
      '      右上角浮窗跟着翻页，显示倒计时和这一页的讲稿；Esc 结束放映，自动生成报告。</div>' +
      '    <div class="ks"><span>Space 开始 / 暂停</span><span>← → 翻页</span><span>Ctrl+Alt+P 提词窗</span></div>' +
      '  </div>' +
      '</div>';
  }

  function runHtml() {
    return '' +
      '<div class="run">' +
      '  <div class="left">' +
      '    <div class="timerbox" id="timerbox">' +
      '      <div class="lbl">本页剩余</div>' +
      '      <div class="t" id="remain">' + fmt(budgetOf(state.script.pages[0]).sec) + '</div>' +
      '      <div class="sub" id="psub">第 1 / ' + state.script.pages.length + ' 页</div>' +
      '      <div class="overwhy" id="overwhy"></div>' +
      '      <div class="strip" id="strip">' + state.script.pages.map(function () { return '<i></i>'; }).join('') + '</div>' +
      '      <div class="total" id="totalRemain">总剩余 ' + fmt(state.settings.targetSec) + '</div>' +
      '    </div>' +
      '    <div class="sidecard">' +
      '      <div class="k">本页</div>' +
      '      <div class="mini" id="pageInfo">' + pageInfoText(0) + '</div>' +
      '      <button class="btn ghost sm block" style="margin-top:14px" data-act="show">放映 PPT <span class="kbd">F</span></button>' +
      '      <div class="k" style="margin-top:16px">快捷键</div>' +
      '      <div class="mini">→ / 空格：下一页（结算本页用时）<br>Ctrl+Alt+← → 全局翻页（PPT 全屏也能用）<br>Esc 结束 · Ctrl+Alt+P 悬浮条</div>' +
      '    </div>' +
      '  </div>' +
      '  <div class="right">' +
      '    <div class="textcard"><p id="ptext">' + esc(state.script.pages[0].text) + '</p></div>' +
      '    <div class="ctl">' +
      '      <button class="btn" data-act="prev">← 上一页</button>' +
      '      <button class="btn" data-act="toggle" id="btnPause">暂停</button>' +
      '      <button class="btn" data-act="next">下一页 →</button>' +
      '      <button class="btn danger wide" data-act="end">结束并生成报告</button>' +
      '    </div>' +
      '  </div>' +
      '</div>';
  }

  // 当前文稿的排练记录（老数据没有 docId，则全部保留）
  function sessionsForDoc() {
    var all = state.sessions;
    if (!state.activeDoc) return all;
    // 只看属于这份文稿的记录；老数据（没有 docId）只在完全没有归属信息时才混用
    var mine = all.filter(function (s) { return s.docId === state.activeDoc; });
    if (mine.length) return mine;
    var anyTagged = all.some(function (s) { return s.docId; });
    if (anyTagged) return [];
    return all;
  }

  function reportHtml() {
    if (!sessionsForDoc().length) {
      return '<div class="empty"><div class="big">▤</div><div class="t">还没有排练记录</div>' +
        '<div>完成一次排练，这里会给出逐页用时和改进建议</div></div>';
    }
    var s = sessionsForDoc()[0];
    var d = s.totalSec - s.targetSec;
    var cls = Math.abs(d) <= 10 ? 'ok' : d > 0 ? 'warn' : '';
    var over = s.pages.map(function (p, i) {
      return { i: i, r: p.sec / (p.budget || 1), chars: p.chars, sec: p.sec, budget: p.budget };
    }).filter(function (p) { return p.r > 1.15; });

    var W = 620, H = 150, n = s.pages.length, gap = 3;
    var bw = Math.max(3, (W - gap * (n - 1)) / n);
    // 只按「实际讲过的页」定标尺，否则预算一大会把实际用时压成一条线
    var spoken = s.pages.filter(function (p) { return p.sec > 0; });
    var maxSec = Math.max.apply(null, spoken.map(function (p) { return Math.max(p.sec, p.budget * 0.6); }).concat([1]));
    var bars = '<div class="bars">' + s.pages.map(function (p) {
      if (!p.sec) return '<div class="bar none"></div>';
      var h = Math.max(4, (p.sec / maxSec) * 100);
      var r = p.sec / (p.budget || 1);
      var color = r > 1.5 ? '#FF6B6B' : r > 1.15 ? '#F2C14E' : '#3DDC97';
      var by = Math.min(96, (p.budget / maxSec) * 100);
      return '<div class="bar" style="height:' + h.toFixed(1) + '%;background:' + color + '">' +
        '<i style="bottom:' + by.toFixed(1) + '%"></i></div>';
    }).join('') + '</div>';

    var issues = over.length ? over.slice(0, 8).map(function (p) {
      var cut = Math.max(8, Math.round(p.chars * (1 - p.budget / Math.max(p.sec, 1))));
      return '<div class="issue"><div><b>第 ' + (p.i + 1) + ' 页</b><span class="s">超 ' + Math.round((p.r - 1) * 100) + '%</span></div>' +
        '<div style="display:flex;align-items:center;gap:10px"><span class="mini">建议删约 ' + cut + ' 字</span>' +
        (aiReady() ? '<button class="btn ghost" style="padding:5px 9px;font-size:12px" data-act="aiTrim" data-i="' + p.i + '">AI 删句</button>' : '') +
        '</div></div>';
    }).join('') : '<div class="mini">没有明显超时的页面，节奏控制得不错。</div>';

    var recent = state.sessions.slice(0, 5);
    var stable = '再排练一次，就能看到稳定性了。';
    if (recent.length >= 2) {
      var arr = recent.map(function (x) { return x.totalSec; });
      var range = Math.max.apply(null, arr) - Math.min.apply(null, arr);
      stable = '最近 ' + recent.length + ' 次在 ' + fmt(Math.min.apply(null, arr)) + ' – ' + fmt(Math.max.apply(null, arr)) +
        ' 之间，极差 ' + fmt(range) + '。' + (range < 20 ? '稳定性很好，可以上台了。' : '波动还偏大，建议再练两次。');
    }

    var hist = sessionsForDoc().slice(0, 8).map(function (x) {
      var dt = new Date(x.at);
      var t = (dt.getMonth() + 1) + '/' + dt.getDate() + ' ' + ('0' + dt.getHours()).slice(-2) + ':' + ('0' + dt.getMinutes()).slice(-2);
      var dd = x.totalSec - x.targetSec;
      return '<div class="hrow"><span class="t">' + t + '</span>' +
        '<span class="d">' + fmt(x.totalSec) + ' <span style="color:' + (Math.abs(dd) < 20 ? 'var(--accent)' : dd > 0 ? 'var(--warn)' : 'var(--dim)') + '">' + signed(dd) + '</span></span></div>';
    }).join('');

    // 多轮对比：同一文稿最近几次，每页超时的次数
    // 只和页数相同的记录比：改过稿子（页数变了）的旧记录没有可比性
    var rounds = sessionsForDoc().filter(function (x) { return x.pages.length === s.pages.length; }).slice(0, 5);
    var cmp = [];
    if (rounds.length >= 2) {
      var nPages = s.pages.length;
      for (var pi = 0; pi < nPages; pi++) {
        var secs = [], overN = 0, bud = 0;
        rounds.forEach(function (r2) {
          var pg = r2.pages[pi];
          if (!pg || !pg.budget) return;      // 没设预算的老记录不参与判定
          if (pg.sec > 0) secs.push(pg.sec);
          bud = bud || pg.budget;
          if (pg.sec > pg.budget * 1.15) overN++;
        });
        if (overN > 0) cmp.push({ i: pi, overN: overN, total: secs.length, secs: secs, budget: bud });
      }
      cmp.sort(function (x, y) { return y.overN - x.overN; });
    }
    var cmpHtml;
    if (rounds.length < 2) {
      cmpHtml = '<div class="mini">再排练一次，就能看出哪几页反复超时。</div>';
    } else if (!cmp.length) {
      cmpHtml = '<div class="mini">最近 ' + rounds.length + ' 次都没有明显超时的页，节奏很稳。</div>';
    } else {
      cmpHtml = cmp.slice(0, 5).map(function (c) {
        var list = c.secs.map(function (x) { return fmt(x); }).join(' → ');
        return '<div class="hrow"><span class="t">第 ' + (c.i + 1) + ' 页 · 预算 ' + fmt(c.budget) + '</span>' +
          '<span class="d">超时 ' + c.overN + '/' + c.total + ' 次　<span style="color:var(--dim)">' + list + '</span></span></div>';
      }).join('');
    }

    return '' +
      '<div class="rep">' +
      '<div class="repbar">' +
      '  <span class="mini">本次排练 · ' + new Date(s.at).toLocaleString('zh-CN', { hour12: false }) + '</span>' +
      '  <span class="sp"></span>' +
      '  <button class="btn ghost sm" data-act="exportReport">导出图片</button>' +
      '  <button class="btn ghost sm" data-act="exportPdf" title="长报告不截断">导出 PDF</button>' +
      '</div>' +
      '<div class="stats">' +
      '  <div class="stat"><div class="k">总时长</div><div class="v">' + fmt(s.totalSec) + '</div></div>' +
      '  <div class="stat"><div class="k">目标</div><div class="v">' + fmt(s.targetSec) + '</div></div>' +
      '  <div class="stat"><div class="k">偏差</div><div class="v ' + cls + '">' + signed(d) + '</div></div>' +
      '  <div class="stat"><div class="k">超时页</div><div class="v">' + over.length + '<span style="font-size:13px;color:var(--muted)"> / ' + spoken.length + ' 讲过的页</span></div></div>' +
      '</div>' +
      '<div class="grid2">' +
      '  <div class="card"><h3>逐页用时 <span style="font-weight:400;color:var(--dim);font-size:11px">柱=实际用时，白线=该页预算，淡灰=没讲到</span></h3>' +
      '    <div class="chart">' + bars + '</div>' +
      '    <div class="legend"><span><i style="background:#3DDC97"></i>正常</span><span><i style="background:#F2C14E"></i>超出 15%</span><span><i style="background:#FF6B6B"></i>超出 50%</span><span><i style="background:rgba(255,255,255,.45)"></i>该页预算</span><span><i style="background:rgba(255,255,255,.08)"></i>没讲到</span></div>' +
      '    <h3 style="margin-top:18px">稳定性</h3><div class="mini">' + stable + '</div>' +
      '  </div>' +
      '  <div class="card"><h3>需要处理</h3>' + issues +
      '    <h3 style="margin-top:18px">历史</h3>' + hist +
      '  </div>' +
      '</div>' +
      '<div class="card" style="margin-top:18px"><h3>多轮对比 <span style="font-weight:400;color:var(--dim);font-size:11px">同一份稿子最近 ' + Math.min(rounds.length, 5) + ' 次，反复超时的页</span></h3>' + cmpHtml + '</div>' +
      '</div>';
  }

  /* ---------------- 计时 ---------------- */
  function startRun() {
    if (!state.script.pages.length) { toast('先导入讲稿', true); return; }
    run = { target: state.settings.targetSec, idx: 0, startedAt: now(), pageAt: now(), secs: [], paused: false, pausedAt: 0, raf: 0 };
    view = 'stage';
    renderAll();
    tick();
    syncPrompt();
  }

  function goPage(i) {
    if (!run) return;
    var pages = state.script.pages;
    var idx = Math.max(0, Math.min(i, pages.length - 1));
    var t = now();
    run.secs[run.idx] = (t - run.pageAt) / 1000;
    run.idx = idx; run.pageAt = t; run._beeped = false;
    var el = $('#ptext');
    if (el) el.textContent = pages[idx].text;
    var tc = $('.textcard'); if (tc) tc.scrollTop = 0;
    var pi = $('#pageInfo'); if (pi) pi.textContent = pageInfoText(idx);
    paintStrip(); renderSide(); syncPrompt(); if (teleOn) paintTele(); if (showOn) { showIdx = idx; paintShow(); }
  }

  function pageInfoText(i) {
    var p = state.script.pages[i];
    if (!p) return '';
    var b = budgetOf(p);
    return b.chars + ' 字 · 预算 ' + fmt(b.sec) + '　（当前语速 ' + currentWpm() + ' 字/分）';
  }

  function paintStrip() {
    var strip = $('#strip');
    if (!strip || !run) return;
    var pages = state.script.pages;
    $$('i', strip).forEach(function (el, i) {
      el.className = '';
      if (i < run.idx) {
        var b = budgetOf(pages[i]).sec || 1;
        var r = (run.secs[i] || 0) / b;
        el.className = r > 1.5 ? 'bad' : r > 1.15 ? 'over' : 'done';
      } else if (i === run.idx) el.className = 'cur';
    });
  }

  function tick() {
    if (!run) return;
    if (run.paused) { run.raf = requestAnimationFrame(tick); return; }   // 暂停就彻底不动
    var t = now();
    var elapsed = (t - run.startedAt) / 1000;
    var totalRemain = run.target - elapsed;
    var pages = state.script.pages;
    var curPage = pages[run.idx] || pages[0];
    var target = budgetOf(curPage).sec || 30;
    var cur = (t - run.pageAt) / 1000;
    var pageRemain = target - cur;

    var box = $('#remain');
    if (box) {
      box.textContent = (pageRemain < 0 ? '+' : '') + fmt(Math.abs(pageRemain));
      box.className = 't' + (pageRemain < 0 ? ' danger' : pageRemain < Math.max(5, target * 0.25) ? ' warn' : '');
    }
    var tb = $('#timerbox');
    if (tb) tb.classList.toggle('exceed', pageRemain < 0);

    var sub = $('#psub');
    if (sub) sub.innerHTML = '第 ' + (run.idx + 1) + ' / ' + pages.length + ' 页　·　期望 ' + fmt(target) + '　·　已讲 ' + fmt(cur);

    var why = $('#overwhy');
    if (why) why.textContent = pageRemain < 0 ? '本页超时 ' + fmt(-pageRemain) : '';

    var tr = $('#totalRemain');
    if (tr) {
      tr.textContent = '总剩余 ' + (totalRemain < 0 ? '+' : '') + fmt(Math.abs(totalRemain));
      tr.className = 'total' + (totalRemain < 0 ? ' bad' : totalRemain < 60 ? ' warn' : '');
    }

    if (pageRemain < 0 && !run._beeped) {
      run._beeped = true;
      beep();
      toast('第 ' + (run.idx + 1) + ' 页超时');
    }

    run._lastSync = run._lastSync || 0;
    if (t - run._lastSync > 200) {
      run._lastSync = t; syncPrompt(totalRemain);
      if (teleOn) { var te = $('#teleTime'); if (te) te.textContent = (pageRemain < 0 ? '+' : '') + fmt(Math.abs(pageRemain)); }
      if (showOn) paintShow();
    }
    run.raf = requestAnimationFrame(tick);
  }

  /* 重新渲染当前视图。
     注意：这里绝不能把 #app 设成 display:none 再回来——
     Windows 上 Chromium 会因此丢掉左半边的图层，之后一直是黑的。 */
  function forceRepaint() {
    try {
      renderAll();
    } catch (e) {}
  }

  function beep() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      [0, 0.18].forEach(function (d) {
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.type = 'sine'; o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + d);
        g.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + d + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + d + 0.12);
        o.connect(g); g.connect(ctx.destination);
        o.start(ctx.currentTime + d); o.stop(ctx.currentTime + d + 0.14);
      });
      setTimeout(function () { ctx.close(); }, 600);
    } catch (e) {}
  }

  function togglePause() {
    if (!run) return;
    var btn = $('#btnPause');
    if (!run.paused) {
      run.paused = true; run.pausedAt = now();
      if (btn) btn.textContent = '继续';
      syncPrompt();                      // 立刻告诉浮窗：已暂停，别再走了
    } else {
      run.paused = false;
      var gap = now() - run.pausedAt;
      run.startedAt += gap; run.pageAt += gap;
      if (btn) btn.textContent = '暂停';
      syncPrompt();
    }
  }

  function endRun() {
    if (!run) return;
    var t = now();
    run.secs[run.idx] = (t - run.pageAt) / 1000;
    cancelAnimationFrame(run.raf);
    var total = (t - run.startedAt) / 1000;
    var rec = {
      at: Date.now(), targetSec: run.target, totalSec: Math.round(total),
      chars: totalChars(), wpm: Math.round(totalChars() / (total / 60)) || 240,
      pages: state.script.pages.map(function (p, i) {
        var b = budgetOf(p);
        return { chars: b.chars, budget: Math.round(b.sec), sec: Math.round(run.secs[i] || 0) };
      })
    };
    rec.docId = state.activeDoc || '';
    state.sessions.unshift(rec);
    if (state.sessions.length > 30) state.sessions.pop();
    save();
    run = null;
    view = 'report';
    renderAll();
    // 结束瞬间部分显卡会停在黑帧，抖一下窗口让 DWM 重新合成
    /* 抖动窗口实测无效且可能加重问题，先关闭 */
    // 排练结束就不需要悬浮计时了，主动关掉（之前这里反而会把它弹出来）
    // 如果外部放映还开着，先把它停掉
    if (extRunning) { extRunning = false; if (desk.extStop) desk.extStop(); }
    // 只隐藏浮窗，窗口保留；promptOn 保持 true，数据继续同步，随时能再叫出来
    if (promptOn) desk.closePrompt();
    // 若在放映中点了「结束排练」，放映层也要收掉，否则会留一屏冻结的画面
    if (showOn) { showOn = false; var sv = $('#show'); if (sv) sv.classList.add('hidden'); }
    var d = rec.totalSec - rec.targetSec;
    toast(d > 0 ? '完成，超出目标 ' + fmt(d) : '完成，在目标内，提前 ' + fmt(-d));
  }

  /* ---------------- 提词窗 ---------------- */
  function promptData(remain) {
    var idx = run ? run.idx : 0;
    var p = state.script.pages[idx] || { text: '', target: 0, kw: null };
    var b = budgetOf(p);
    // 暂停时按「按下暂停那一刻」算，浮窗上的数字才不会继续跳
    var ref = run ? (run.paused ? run.pausedAt : now()) : now();
    var cur = run ? (ref - run.pageAt) / 1000 : 0;
    var elapsed = run ? (ref - run.startedAt) / 1000 : 0;
    return {
      page: idx + 1,
      total: state.script.pages.length,
      title: p.title || '',
      text: (p.text || '').slice(0, 4000),   // 给足内容，浮窗里才滚得动
      pageTarget: Math.round(b.sec),
      pageRemain: Math.round(b.sec - cur),
      totalRemain: Math.round(remain == null ? (state.settings.targetSec - elapsed) : remain),
      running: !!run && !run.paused
    };
  }
  function syncPrompt(remain) {
    if (!desk || !promptOn) return;
    desk.syncPrompt(promptData(remain));
  }
  // 把用户选的颜色/透明度/位置同步给提词窗
  function applyPromptStyle() {
    if (!desk.setPromptStyle) return;
    var p = (state.settings.prompt = state.settings.prompt || {});
    desk.setPromptStyle({
      bg: p.bg || '#0B0F14', fg: p.fg || '#E5ECF6',
      accent: p.accent || '#3DDC97', opacity: (p.opacity || 1),
      x: (typeof p.x === 'number' ? p.x : null), y: (typeof p.y === 'number' ? p.y : null)
    });
  }

  function promptUpdate() {
    if (!desk) return;
    promptOn = true;
    desk.openPrompt();
    setTimeout(function () { applyPromptStyle(); syncPrompt(); }, 200);
    setTimeout(function () { applyPromptStyle(); syncPrompt(); }, 600);
  }

  /* ---------------- AI ---------------- */
  function aiReady() {
    var s = state.settings;
    return !!(s.aiEnabled && s.apiKey);
  }
  function aiChat(messages, json) {
    if (desk.chat) {
      return desk.chat({
        apiBase: state.settings.apiBase, apiKey: state.settings.apiKey,
        model: state.settings.model, messages: messages, json: !!json
      });
    }
    var base = (state.settings.apiBase || '').replace(/\/+$/, '');
    return fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + state.settings.apiKey },
      body: JSON.stringify(Object.assign({
        model: state.settings.model || 'deepseek-chat',
        messages: messages, temperature: 0.3, max_tokens: 2000
      }, json ? { response_format: { type: 'json_object' } } : {}))
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error('HTTP ' + r.status + ' ' + t.slice(0, 100)); });
      return r.json();
    }).then(function (j) {
      var c = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      if (!c) throw new Error('返回为空');
      return c;
    });
  }

  function genKeywords() {
    var pages = state.script.pages;
    if (!pages.length) { toast('先导入讲稿', true); return; }
    if (!aiReady()) {
      pages.forEach(function (p) { p.kw = ruleKeywords(p.text); });
      save(); toast('已用本地规则生成 ' + pages.length + ' 页要点卡'); promptOn && syncPrompt();
      return;
    }
    toast('AI 正在生成要点卡…');
    var payload = pages.map(function (p, i) { return { i: i + 1, t: p.text.slice(0, 400) }; });
    var sys = '你是答辩讲稿编辑。为每一页讲稿提炼 3 个关键词（每个 2-6 个汉字）和一句不超过 20 字的开场提示。' +
      '只输出 JSON：{"pages":[{"i":1,"kw":["","",""],"opening":""}]}';
    aiChat([{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(payload) }], true)
      .then(function (txt) {
        var j = JSON.parse(txt);
        (j.pages || []).forEach(function (item) {
          var p = pages[item.i - 1];
          if (p && item.kw) p.kw = { kw: item.kw.slice(0, 3), opening: item.opening || '' };
        });
        save(); toast('要点卡已更新'); promptOn && syncPrompt();
      })
      .catch(function (e) {
        pages.forEach(function (p) { p.kw = ruleKeywords(p.text); });
        save(); toast('AI 失败，已用本地规则：' + e.message, true);
      });
  }

  // 按每页 PPT 的内容，让 AI 写一段能直接照着讲的口语稿
  function aiGenScript(onlyIdx) {
    var pages = state.script.pages;
    if (!pages.length) { toast('先导入 PPT 或讲稿', true); return; }
    if (!aiReady()) { toast('请先启用 AI', true); openSettings('请先启用 AI：勾选「启用 AI」并填写 API Key，保存后再生成讲稿'); return; }

    var per = Math.max(40, Math.round(state.settings.targetSec / pages.length));
    var perChars = Math.max(40, Math.round(per * currentWpm() / 60));
    var scope = (typeof onlyIdx === 'number') ? [onlyIdx] : pages.map(function (_, i) { return i; });

    if (scope.length > 1 && !window.confirm(
      '根据这份 PPT 的 ' + pages.length + ' 页内容生成口语讲稿？\n' +
      '每页约 ' + fmt(per) + '（' + perChars + ' 字），会覆盖现有讲稿（可 Ctrl+Z 撤销）。')) return;

    snap('AI 生成讲稿');
    var backup = JSON.parse(JSON.stringify(state.script.pages));

    var chunks = [];
    for (var i = 0; i < scope.length; i += 4) chunks.push(scope.slice(i, i + 4));
    var got = {};
    var sys = '你是答辩讲稿写作助手。为每页 PPT 写一段可以直接照着讲的中文口语讲稿。要求：' +
      '1) 第一人称、口语化，像真人说话；2) 不要"大家好""接下来""首先/其次"这类套话；' +
      '3) 不要用页面标题开头；4) 字数贴近给定字数；5) 只输出 JSON：{"pages":[{"i":1,"text":"..."}]}';

    function fail(msg) {
      state.script.pages = backup;
      save(); syncCurrentDoc(); renderAll();
      toast('生成失败：' + msg, true);
    }

    function nextChunk() {
      if (!chunks.length) { apply(); return; }
      var chunk = chunks.shift();
      var payload = chunk.map(function (idx) {
        var p = pages[idx];
        return {
          i: idx + 1,
          title: p.title || '',
          body: (p.text || '').replace(/\s+/g, ' ').slice(0, 600),
          chars: perChars
        };
      });
      toast('AI 正在写讲稿…（还剩 ' + (chunks.length + 1) + ' 批）');
      aiChat([{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(payload) }], true)
        .then(function (txt) {
          var j;
          try { j = JSON.parse(txt); } catch (e) { fail('返回的不是合法 JSON'); return; }
          (j.pages || []).forEach(function (it) {
            if (it && it.text) got[it.i - 1] = String(it.text).trim();
          });
          nextChunk();
        })
        .catch(function (e) { fail(e.message); });
    }

    function apply() {
      var n = 0;
      Object.keys(got).forEach(function (k) {
        var idx = +k;
        if (pages[idx]) { pages[idx].text = got[k]; pages[idx].target = per; n++; }
      });
      if (!n) { fail('AI 没有返回内容'); return; }
      save(); syncCurrentDoc(); renderAll();
      toast('已生成 ' + n + ' 页讲稿，记得逐页改');
      showUndo('AI 重写了 ' + n + ' 页');
    }

    nextChunk();
  }

  // 通读检查：重复、口头禅、术语不一致、长句
  var reviewList = [];
  var curIssue = -1;

  // 上一处 / 下一处
  function stepIssue(d) {
    var rv = state.script.review || reviewList || [];
    if (!rv.length) { toast('还没有检查结果', true); return; }
    reviewList = rv;
    var k = curIssue < 0 ? (d > 0 ? 0 : rv.length - 1) : curIssue + d;
    k = Math.max(0, Math.min(k, rv.length - 1));
    gotoIssue(k);
  }

  function renderReviewModal(issues) {
    reviewList = issues || [];
    var box = reviewList.length
      ? '<div class="mini" style="margin-bottom:10px">共 ' + reviewList.length + ' 处 · 点任意一条可以跳到那一页、并选中对应原句</div>' +
        reviewList.map(function (it, k) {
          return '<button class="rv-item" data-act="gotoIssue" data-i="' + k + '">' +
            '<div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">' +
            '<b>第 ' + (it.page || k + 1) + ' 页</b>' +
            '<span class="chip">' + esc(it.type || '问题') + '</span>' +
            '<span class="mini">' + esc(it.fix || '') + '</span></div>' +
            '<div style="color:var(--muted);font-size:13px;line-height:1.7">' + esc(it.quote || '') + '</div>' +
            '</button>';
        }).join('')
      : '<div style="color:var(--accent)">没发现问题，讲稿挺干净。</div>';

    openModal('<h2>AI 通读检查</h2>' +
      '<div class="sub">结果会保留，下次点「查看检查」直接打开，不用重跑</div>' +
      '<div style="margin-top:12px;max-height:52vh;overflow:auto">' + box + '</div>' +
      '<div class="foot"><button class="btn ghost" data-m="close">关闭</button></div>', true, { sticky: true });
  }

  function aiReview(showSaved) {
    var pages = state.script.pages;
    if (!pages.length) { toast('先导入讲稿', true); return; }

    if (showSaved && state.script.review && state.script.review.length) {
      renderReviewModal(state.script.review);
      return;
    }

    if (!aiReady()) {
      toast('请先启用 AI', true);
      openSettings('请先启用 AI：勾选「启用 AI」并填写 API Key，保存后再点通读检查');
      return;
    }

    openModal('<h2>AI 通读检查</h2><div class="sub">正在读全文…</div>' +
      '<div id="revBox" class="mini" style="margin-top:12px">请稍等</div>' +
      '<div class="foot"><button class="btn ghost" data-m="close">关闭</button></div>', true, { sticky: true });

    var chunks = [];
    for (var i = 0; i < pages.length; i += 6) {
      chunks.push(pages.slice(i, i + 6).map(function (p, k) {
        return { i: i + k + 1, t: (p.text || '').slice(0, 700) };
      }));
    }
    var issues = [];
    var sys = '你是答辩讲稿审稿编辑。找出讲稿里影响「讲出来」的问题，四类：重复啰嗦、口头禅过多、术语前后不一致、句子太长念不顺。' +
      'quote 必须是原文里连续的一段话，不要改写、不要加省略。没问题的页不要硬凑。只输出 JSON：{"issues":[{"page":1,"type":"重复","quote":"原文片段","fix":"怎么改，20字以内"}]}';

    function step() {
      if (!chunks.length) { done(); return; }
      var payload = chunks.shift();
      var b = $('#revBox');
      if (b) b.textContent = '还剩 ' + (chunks.length + 1) + ' 批…';
      aiChat([{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify(payload) }], true)
        .then(function (txt) {
          try {
            var j = JSON.parse(txt);
            (j.issues || []).forEach(function (it) { if (it && it.page) issues.push(it); });
          } catch (e) {}
          step();
        })
        .catch(function (e) {
          var b2 = $('#revBox');
          if (b2) b2.innerHTML = '<span style="color:var(--danger)">出错：' + esc(e.message) + '</span>';
        });
    }

    function done() {
      issues.sort(function (x, y) { return (x.page || 0) - (y.page || 0); });
      state.script.review = issues;
      curIssue = -1;
      save(); debounceSyncDoc();
      renderReviewModal(issues);
      renderSide();
    }

    step();
  }

  // 从检查结果跳到那一页，并选中被点名的那句话
  function gotoIssue(k) {
    var rv = state.script.review || [];
    reviewList = rv.length ? rv : reviewList;
    var it = reviewList[k];
    if (!it) return;
    curIssue = k;
    closeModal();
    var idx = Math.max(0, Math.min((it.page || 1) - 1, state.script.pages.length - 1));
    editIdx = idx;
    view = 'stage';
    renderAll();
    setTimeout(function () {
      var ta = $('#edText');
      if (!ta) return;
      var quote = (it.quote || '').trim();
      var pos = quote ? ta.value.indexOf(quote) : -1;
      if (pos < 0 && quote.length > 6) pos = ta.value.indexOf(quote.slice(0, 6));
      ta.focus();
      if (pos >= 0) {
        var len = quote ? Math.min(quote.length, ta.value.length - pos) : 0;
        ta.setSelectionRange(pos, pos + len);
        var lh = parseFloat(getComputedStyle(ta).lineHeight) || 24;
        var line = ta.value.slice(0, pos).split('\n').length;
        ta.scrollTop = Math.max(0, line * lh - ta.clientHeight / 2);
      }
    }, 120);
  }

  // 预演提问：按 PPT 内容猜评委问题
  function aiQA(showSaved) {
    var pages = state.script.pages;
    if (!showSaved && !pages.length) { toast('先导入讲稿', true); return; }
    if (!aiReady()) { toast('请先启用 AI', true); openSettings('请先启用 AI：勾选「启用 AI」并填写 API Key，保存后再点预演提问'); return; }

    if (showSaved && state.script.qa && state.script.qa.length) { renderQA(state.script.qa); return; }

    openModal('<h2>AI 预演提问</h2><div class="sub">按这份 PPT 猜评委会问什么，正在生成…</div>' +
      '<div id="qaBox" class="mini" style="margin-top:12px">请稍等（约 20 秒）</div>' +
      '<div class="foot"><button class="btn ghost" data-m="close">关闭</button>' +
      '<button class="btn primary" data-act="copyQA">复制全部</button></div>', true, { sticky: true });

    var brief = pages.map(function (p, i) {
      var t = (p.text || '').replace(/\s+/g, ' ');
      return (i + 1) + '. ' + (p.title || '') + '：' + t.slice(0, 260);
    }).join('\n').slice(0, 6000);

    var sys = '你是答辩现场评委。根据这份答辩材料，提出 8 个最可能被问到的问题，覆盖：技术可行性、工作量与分工、创新点、数据来源、落地难点。' +
      '每个问题给一段 60-120 字的参考答案，口语、可直接说。只输出 JSON：{"qa":[{"q":"","a":"","why":"评委为什么问，12字以内"}]}';

    aiChat([{ role: 'system', content: sys }, { role: 'user', content: brief }], true)
      .then(function (txt) {
        var j = JSON.parse(txt);
        var list = (j.qa || []).filter(function (x) { return x && x.q; });
        if (!list.length) throw new Error('没有生成出问题');
        state.script.qa = list;
        save(); debounceSyncDoc();
        renderQA(list);
      })
      .catch(function (e) {
        var b = $('#qaBox');
        if (b) b.innerHTML = '<span style="color:var(--danger)">生成失败：' + esc(e.message) + '</span>';
      });
  }

  var qaBuf = '';
  function renderQA(list) {
    qaBuf = list.map(function (x, i) { return (i + 1) + '. ' + x.q + '\n' + x.a; }).join('\n\n');
    openModal('<h2>AI 预演提问</h2><div class="sub">共 ' + list.length + ' 个问题 · 点「复制全部」可以存下来背</div>' +
      '<div style="margin-top:12px;max-height:52vh;overflow:auto">' +
      list.map(function (x, i) {
        return '<div style="padding:12px 14px;margin-bottom:10px;border-radius:12px;background:var(--bg);border:1px solid var(--line)">' +
          '<div style="font-weight:600;margin-bottom:6px;line-height:1.6">' + (i + 1) + '. ' + esc(x.q) + '</div>' +
          (x.why ? '<div class="mini" style="margin-bottom:6px">' + esc(x.why) + '</div>' : '') +
          '<div style="color:var(--muted);font-size:13px;line-height:1.8">' + esc(x.a || '') + '</div>' +
          '</div>';
      }).join('') + '</div>' +
      '<div class="foot"><button class="btn ghost" data-m="close">关闭</button>' +
      '<button class="btn primary" data-act="copyQA">复制全部</button></div>', true, { sticky: true });
  }

  function aiTrim(i) {
    var p = state.script.pages[i];
    if (!p) return;
    if (!aiReady()) { toast('先在设置里开启 AI', true); return; }
    var b = budgetOf(p);
    openModal('<h2>AI 减字建议</h2><div class="sub">第 ' + (i + 1) + ' 页 · ' + b.chars + ' 字 · 预算 ' + fmt(b.sec) +
      '，建议压到 ' + Math.round(b.chars * 0.85) + ' 字</div><div id="trimBox" class="mini">正在请求…</div>');
    var sys = '你是答辩讲稿编辑。这一页讲稿需要压缩，请找出可以整句删掉的那一句，必须是原文里的连续完整句子。只输出 JSON：{"cut":"原句","why":"12 字以内理由"}';
    aiChat([{ role: 'system', content: sys }, { role: 'user', content: p.text + '\n\n目标字数：' + Math.round(b.chars * 0.85) }], true)
      .then(function (txt) {
        var j = JSON.parse(txt);
        var box = $('#trimBox');
        if (box) box.innerHTML = '<div class="mini" style="margin:10px 0 6px">建议删掉</div>' +
          '<div style="padding:14px;border-radius:10px;background:rgba(255,107,107,.1);color:#FFC9C9;line-height:1.8;user-select:text">' + esc(j.cut || '') + '</div>' +
          (j.why ? '<div class="mini" style="margin-top:10px">理由：' + esc(j.why) + '</div>' : '');
      })
      .catch(function (e) {
        var box = $('#trimBox');
        if (box) box.innerHTML = '<div style="color:var(--danger)">请求失败：' + esc(e.message) + '</div>';
      });
  }

  /* ---------------- 弹窗 ---------------- */
  function openModal(html, wide, opt) {
    opt = opt || {};
    var m = $('#modal');
    m.className = 'modal';
    m.innerHTML = '<div class="box' + (wide ? ' wide' : '') + '">' +
      '<button class="x" data-m="close" title="关闭">✕</button>' + html + '</div>';
    // opt.sticky = true 时，点空白处不关（AI 结果这类要留着慢慢看）
    m.onclick = opt.sticky ? null : function (e) { if (e.target === m) closeModal(); };
  }
  function closeModal() { $('#modal').className = 'modal hidden'; $('#modal').innerHTML = ''; }

  function openImport() {
    openModal('<h2>导入讲稿</h2><div class="sub">粘贴讲稿，一行 <b>---</b> 表示分页；不写分隔符就按约 150 字自动分页。</div>' +
      '<textarea id="rawText" rows="12" placeholder="粘贴答辩讲稿…"></textarea>' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button>' +
      '<button class="btn ghost" data-m="file">选择文件</button>' +
      '<button class="btn primary" data-m="parse">解析并生成</button></div>', true);
  }

  function openPageEditor(i) {
    var p = state.script.pages[i];
    if (!p) return;
    var b = budgetOf(p);
    openModal('<h2>第 ' + (i + 1) + ' 页</h2><div class="sub">' + b.chars + ' 字 · ' +
      (p.target ? '期望 ' + fmt(p.target) : '还没设期望时长') + '</div>' +
      '<label>这一页期望讲多久（秒；填 0 表示按字数自动估算）</label>' +
      '<input type="number" id="pageTarget" min="0" max="600" step="5" value="' + (p.target || 0) + '">' +
      '<textarea id="pageText" rows="8" style="margin-top:14px">' + esc(p.text) + '</textarea>' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button>' +
      '<button class="btn ghost" data-m="del" data-i="' + i + '">删除</button>' +
      '<button class="btn ghost" data-m="split" data-i="' + i + '">从中间拆开</button>' +
      '<button class="btn primary" data-m="savePage" data-i="' + i + '">保存</button></div>', true);
  }

  function openSettings(hint) {
    var st = state.settings, wpm = calibratedWpm();
    openModal('<h2>设置</h2>' +
      (hint ? '<div class="hintbox" style="border-color:rgba(61,220,151,.5);background:rgba(61,220,151,.1);color:var(--accent);margin-bottom:14px">' + esc(hint) + '</div>' : '') +
      '<div class="sub">所有数据保存在本机，不上传服务器。<span style="color:var(--dim)">（构建 ' + (buildTag || '') + '）</span></div>' +
      '<div class="frow"><div class="txt">语速<small>' + (wpm ? '自动校准：最近三次排练 ' + wpm + ' 字/分' : '排练一次后自动校准') + '</small></div>' +
      '<div style="text-align:right"><input type="range" id="wpmRange" min="160" max="340" step="5" value="' + (st.wpmMode === 'manual' ? st.wpmManual : (wpm || 240)) + '">' +
      '<div class="mini" id="wpmVal">' + (st.wpmMode === 'manual' ? st.wpmManual : (wpm || 240)) + ' 字/分</div></div></div>' +
      '<div class="frow"><div class="txt">提词字号<small>提词窗口的文字大小</small></div>' +
      '<div style="text-align:right"><input type="range" id="fontRange" min="18" max="40" step="1" value="' + st.fontSize + '">' +
      '<div class="mini" id="fontVal">' + st.fontSize + ' px</div></div></div>' +
      '<div class="frow"><div class="txt">排查问题<small>导出显示器 / 切换记录到桌面</small></div>' +
      '<div style="text-align:right"><button class="btn ghost" data-m="diagExport" style="padding:6px 10px;font-size:12px">导出诊断</button></div></div>' +
      '<div class="frow"><div class="txt">投影时自动切扩展<small>关闭后不会被程序改显示模式</small></div>' +
      '<label style="margin:0"><input type="checkbox" id="autoExtendOn" ' + (st.autoExtend === false ? '' : 'checked') + '></label></div>' +
      '<div class="frow"><div class="txt">显示模式<small>投影时选「扩展」，幕布才不会看到浮窗</small></div>' +
      '<div style="text-align:right"><button class="btn ghost" data-m="extendDisplay" style="padding:6px 10px;font-size:12px">一键切到扩展</button></div></div>' +
      '<div class="frow"><div class="txt">提词窗透明度<small>40% 更透，100% 不透明</small></div>' +
      '<div style="text-align:right"><input type="range" id="proOpacity" min="40" max="100" step="5" value="' + Math.round((st.prompt && st.prompt.opacity || 1) * 100) + '">' +
      '<div class="mini" id="proOpacityVal">' + Math.round((st.prompt && st.prompt.opacity || 1) * 100) + ' %</div></div></div>' +
      '<div class="frow"><div class="txt">提词窗背景色</div>' +
      '<div style="text-align:right"><input type="color" id="proBg" value="' + ((st.prompt && st.prompt.bg) || '#0B0F14') + '"></div></div>' +
      '<div class="frow"><div class="txt">提词窗文字色</div>' +
      '<div style="text-align:right"><input type="color" id="proFg" value="' + ((st.prompt && st.prompt.fg) || '#E5ECF6') + '"></div></div>' +
      '<div class="frow"><div class="txt">提词窗位置<small>直接拖动提词窗即可，位置会自动记住</small></div>' +
      '<div style="text-align:right"><button class="btn ghost" data-m="resetPos" style="padding:6px 10px;font-size:12px">重置到右上角</button></div></div>' +
      '<div class="frow"><div class="txt">启用 AI<small>准备阶段使用，答辩现场不需要联网</small></div>' +
      '<label style="margin:0"><input type="checkbox" id="aiOn" ' + (st.aiEnabled ? 'checked' : '') + '></label></div>' +
      '<label>接口地址</label><input type="text" id="apiBase" value="' + esc(st.apiBase) + '">' +
      '<label>模型</label><input type="text" id="apiModel" value="' + esc(st.model) + '">' +
      '<label>API Key</label><input type="password" id="apiKey" value="' + esc(st.apiKey) + '" placeholder="sk-...">' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button>' +
      '<button class="btn ghost" data-m="test">测试连接</button>' +
      '<button class="btn primary" data-m="saveSet">保存</button></div>');
  }

  function openBulk() {
    if (!state.script.pages.length) { toast('先导入讲稿', true); return; }
    var n = state.script.pages.length;
    openModal('<h2>设定每页期望时长</h2><div class="sub">现在 ' + n + ' 页，总目标 ' + fmt(state.settings.targetSec) + '</div>' +
      '<label>每页秒数</label><input type="number" id="bulkSec" min="5" max="600" step="5" value="' + defaultTarget() + '">' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button>' +
      '<button class="btn ghost" data-m="bulkAvg">按总目标平均（' + Math.round(state.settings.targetSec / n) + ' 秒/页）</button>' +
      '<button class="btn primary" data-m="bulkApply">全部设为这个值</button></div>');
  }

  /* ---------------- 导入 PPT ---------------- */
  var pendingPpt = null;

  function importPpt() {
    if (!desk.pptxPick) { toast('当前环境不支持读取 PPT', true); return; }
    toast('正在读取 PPT 并导出幻灯片，约 1–3 秒…');
    desk.pptxPick().then(function (res) {
      if (!res || res.canceled) return;
      if (!res.ok) { toast('读取失败：' + res.error, true); return; }
      if (!res.hasImages) toast('没导到幻灯片图片（需要 PowerPoint 或 WPS 演示），仍可按文字分页与计时', true);
      openPptSheet(res);
    }).catch(function (e) { toast('读取失败：' + e.message, true); });
  }

  function openPptSheet(res) {
    pendingPpt = res;
    var has = state.script.pages.length > 0;
    var list = res.slides.slice(0, 6).map(function (s) {
      return '<div class="hrow"><span class="t" style="width:34px">' + s.index + '</span>' +
        '<span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(s.title) + '</span></div>';
    }).join('');
    openModal('<h2>检测到 ' + res.count + ' 页</h2>' +
      '<div class="sub">' + esc(res.fileName) + (res.count > 6 ? '（只列前 6 页）' : '') + '</div>' + list +
      (has
        ? '<div class="sub" style="margin-top:16px">用这份 PPT 切分当前讲稿：</div>' +
          '<button class="btn primary block" data-m="pptTitle">按每页标题切分（推荐）</button>' +
          '<button class="btn ghost block" style="margin-top:8px" data-m="pptEven">只按页数平均切分</button>'
        : '<div class="sub" style="margin-top:16px">还没有讲稿，可以直接用 PPT 上的文字：</div>') +
      '<button class="btn ghost block" style="margin-top:8px" data-m="pptText">用 PPT 每页文字当讲稿</button>' +
      '<div class="row" style="gap:10px;margin-top:14px;align-items:center">' +
      '  <span class="mini">只导入第</span><input type="number" id="pptFrom" min="1" max="' + res.count + '" value="1" style="width:70px">' +
      '  <span class="mini">到</span><input type="number" id="pptTo" min="1" max="' + res.count + '" value="' + res.count + '" style="width:70px">' +
      '  <span class="mini">页</span>' +
      '</div>' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button></div>');
  }

  function parasOf(text) {
    return text.split(/\n{2,}/).map(function (t) { return t.trim(); }).filter(Boolean);
  }

  function chunkEven(paras, n) {
    var groups = [], base = Math.floor(paras.length / n), extra = paras.length % n, p = 0;
    for (var i = 0; i < n; i++) {
      var take = base + (i < extra ? 1 : 0);
      groups.push(paras.slice(p, p + take));
      p += take;
    }
    return groups;
  }

  function segmentByTitles(paras, titles) {
    var n = titles.length;
    if (paras.length < n) return chunkEven(paras, n);
    var bounds = [0];
    for (var t = 1; t < n; t++) {
      var target = Math.round(paras.length * t / n);
      var lo = Math.max(bounds[bounds.length - 1] + 1, target - 3);
      var hi = Math.min(paras.length - 1, target + 3);
      var best = target, bestScore = -1;
      for (var i = lo; i <= hi; i++) {
        var sc = scoreTitle(paras[i], titles[t] || '');
        if (sc > bestScore) { bestScore = sc; best = i; }
      }
      bounds.push(best);
    }
    bounds.push(paras.length);
    var out = [];
    for (var k = 0; k < n; k++) out.push(paras.slice(bounds[k], bounds[k + 1]));
    return out;
  }

  function applyPpt(kind) {
    var res = pendingPpt;
    if (!res) return;

    var srcFile = res.file || '';
    var from = parseInt(($('#pptFrom') || {}).value, 10) || 1;
    var to = parseInt(($('#pptTo') || {}).value, 10) || res.count;
    from = Math.max(1, Math.min(from, res.count));
    to = Math.max(from, Math.min(to, res.count));
    var slides = res.slides.slice(from - 1, to);
    // 文件名要在 res 被覆盖前取出，否则文稿会全部叫「讲稿」
    var srcName = res.fileName || res.file || '';
    srcName = String(srcName).split(/[\\/]/).pop() || '讲稿';
    res = { count: slides.length, slides: slides };

    var titles = res.slides.map(function (s) { return s.title; });
    var pages = [];

    if (kind === 'pptText') {
      pages = res.slides.map(function (s, i) {
        return { id: 'p' + Date.now() + i, title: s.title, text: (s.body || s.notes || s.title), kw: null, target: 0, image: s.image || null };
      });
    } else {
      var text = state.script.pages.map(function (p) { return p.text; }).join('\n\n');
      var paras = parasOf(text);
      if (!paras.length) { toast('讲稿是空的', true); return; }
      var groups = kind === 'pptEven' ? chunkEven(paras, res.count) : segmentByTitles(paras, titles);
      pages = groups.map(function (g, i) {
        var s = res.slides[i] || {};
        var t = g.join('\n\n').trim();
        // 讲稿段落少于页数时，某些分组是空的；用这一页 PPT 上的文字补上，
        // 保证页数一定等于 PPT 的页数。
        if (!t) t = (s.body || s.notes || s.title || ('第 ' + (i + 1) + ' 页'));
        return { id: 'p' + Date.now() + i, title: titles[i] || ('第 ' + (i + 1) + ' 页'), text: t, kw: null, target: 0, image: s.image || null };
      });
    }

    // 不再丢弃空页：页数必须与 PPT 一致
    if (!pages.length) { toast('没有分出来内容', true); return; }
    var per = Math.max(5, Math.round(state.settings.targetSec / pages.length));
    pages.forEach(function (p) { p.target = per; });
    state.script.pages = pages;
    // 每次导入都用文件名当标题，避免多个文稿同名
    state.script.title = srcName.replace(/\.(pptx|ppt|md|txt)$/i, '');
    state.script.src = srcFile || state.script.src || '';
    state.activeDoc = '';        // 新导入 = 新文稿
    save(); libCommit(); closeModal(); renderAll();
    toast('已切成 ' + pages.length + ' 页，每页 ' + fmt(per));
  }

  /* ---------------- 放映 ---------------- */
  var showOn = false, showIdx = 0, wasPromptOn = false, extRunning = false, projOn = false, dispCount = 1, projRect = null, buildTag = '', editIdx = -1;

  function openShow() {
    var pages = state.script.pages;
    if (!pages.length) { toast('先导入讲稿或 PPT', true); return; }

    // 放映就是开始排练：没在排练就先开一轮
    if (!run) startRun();

    // 没有幻灯片图片时（导出失败）说清楚，别让人以为程序坏了
    if (!hasPics()) {
      toast('这份文稿没有幻灯片图片，只能按文字提词；请重新导入一次 PPT，或用「Office 放映」', true);
    }
    startShowCommon();
  }

  // 演讲者模式：幻灯片送到另一块屏，自己这块只看计时和讲稿
  function openPresenterShow() {
    var pages = state.script.pages;
    if (!pages.length) { toast('先导入讲稿或 PPT', true); return; }
    if (!desk.projOpen) { toast('当前版本不支持演讲者模式', true); return; }

    desk.projOpen().then(function (r) {
      if (!r || !r.ok) { toast((r && r.error) || '无法打开投影窗口', true); return; }
      if (!run) startRun();
      projOn = true;
      startShowCommon();
      paintShow();
      toast(r.two ? '演讲者模式：观众看投影，你这边看计时' : '演讲者模式（单屏预览）');
    }).catch(function (e) { toast('失败：' + e.message, true); });
  }

  function startShowCommon() {
    showIdx = run ? run.idx : 0;
    showOn = true;
    wasPromptOn = promptOn;
    if (!projOn) $('#show').classList.remove('hidden');

    // 自动带上悬浮提词窗（倒计时 + 本页讲稿）
    promptOn = true;
    if (desk.openPrompt) {
      desk.openPrompt();
      setTimeout(function () { applyPromptStyle(); syncPrompt(); }, 200);
      setTimeout(function () { applyPromptStyle(); syncPrompt(); }, 700);
    }
    paintShow();
    syncPrompt();
  }

  function closeShow() {
    showOn = false;
    $('#show').classList.add('hidden');
    if (projOn) { projOn = false; if (desk.projClose) desk.projClose(); }
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () {}); }

    // 放映结束 = 排练结束：直接结算并跳到报告
    if (run) endRun();
    if (promptOn) { desk.closePrompt(); }
  }

  // 点击放映画面翻页：左侧 1/3 = 上一页，其余 = 下一页
  document.addEventListener('click', function (e) {
    if (!showOn) return;
    var el = e.target;
    if (el.closest('.show-bar') || el.closest('.show-corner')) return;   // 控件区不触发
    var w = window.innerWidth;
    if (e.clientX < w / 3) showGo(showIdx - 1);
    else showGo(showIdx + 1);
  });

  function paintShow() {
    var pages = state.script.pages;
    var p = pages[showIdx];
    if (!p) return;
    if (projOn) {
      if (desk.projImg) desk.projImg(p.image || null);
    }

    var img = $('#showImg');
    var txt = $('#showText');
    if (projOn) {
      /* 演讲者模式：主窗口不显示画面，只留计时与讲稿 */
    } else if (p.image) {
      img.src = 'file:///' + p.image.replace(/\\/g, '/').replace(/^\//, '');
      img.style.display = 'block';
      txt.classList.add('hidden');
    } else {
      img.removeAttribute('src');
      img.style.display = 'none';
      txt.classList.remove('hidden');
      txt.innerHTML = '<div class="st">' + esc(p.title || ('第 ' + (showIdx + 1) + ' 页')) + '</div>' +
        '<div class="sb">' + esc(p.text || '') + '</div>';
    }

    $('#showPage').textContent = (showIdx + 1) + ' / ' + pages.length;
    // 只在用户没在输入时同步页码，否则每 200ms 会把刚输入的数字冲掉
    var jumpEl = $('#showJump');
    if (jumpEl && document.activeElement !== jumpEl) jumpEl.value = showIdx + 1;
    var t = budgetOf(p).sec || 30;
    var left = t - (run && run.idx === showIdx ? (now() - run.pageAt) / 1000 : 0);
    var el = $('#showRemain');
    el.textContent = (left < 0 ? '+' : '') + fmt(left);
    el.style.color = left < 0 ? '#FF6B6B' : left < t * 0.25 ? '#F2C14E' : '#fff';
  }

  function showGo(i) {
    var pages = state.script.pages;
    i = Math.max(0, Math.min(i, pages.length - 1));
    if (run) goPage(i);      // 结算上一页用时、推进到这一页
    showIdx = i;
    paintShow();
    syncPrompt();
    var pages = state.script.pages;
    showIdx = Math.max(0, Math.min(pages.length - 1, i));
    if (run) { goPage(showIdx); }
    paintShow();
  }

  function openOutline() {
    if (!state.script.pages.length) { toast('先导入讲稿', true); return; }
    openModal('<h2>按 PPT 大纲分页</h2><div class="sub">每行一个标题，顺序和 PPT 一致。系统会在讲稿里找与标题最接近的段落作为分页点。</div>' +
      '<textarea id="outlineText" rows="9" placeholder="封面与选题背景&#10;现有方案的不足&#10;产品演示&#10;技术实现&#10;总结"></textarea>' +
      '<div class="foot"><button class="btn ghost" data-m="close">取消</button>' +
      '<button class="btn primary" data-m="align">按这些标题切分</button></div>');
  }

  function alignPages(titles) {
    var paras = state.script.pages.map(function (p) { return p.text; }).join('\n\n')
      .split(/\n{2,}/).map(function (t) { return t.trim(); }).filter(Boolean);
    if (paras.length < titles.length) { toast('段落太少，切不成 ' + titles.length + ' 页', true); return; }
    var bounds = [0];
    for (var t = 1; t < titles.length; t++) {
      var target = Math.round(paras.length * t / titles.length);
      var lo = Math.max(bounds[bounds.length - 1] + 1, target - 2);
      var hi = Math.min(paras.length - 1, target + 2);
      var best = target, bestScore = -1;
      for (var i = lo; i <= hi; i++) {
        var sc = scoreTitle(paras[i], titles[t]);
        if (sc > bestScore) { bestScore = sc; best = i; }
      }
      bounds.push(best);
    }
    bounds.push(paras.length);
    var out = [];
    for (var k = 0; k < titles.length; k++) {
      var seg = paras.slice(bounds[k], bounds[k + 1]);
      if (!seg.length) continue;
      out.push({ id: 'p' + Date.now() + k, text: seg.join('\n\n'), kw: null, title: titles[k] });
    }
    state.script.pages = out;
    save(); closeModal(); renderAll(); toast('已按 ' + out.length + ' 个标题切分');
  }
  function scoreTitle(para, title) {
    var head = para.slice(0, 26), set = {}, i, n = 0;
    for (i = 0; i < title.length - 1; i++) set[title.substr(i, 2)] = 1;
    for (i = 0; i < head.length - 1; i++) if (set[head.substr(i, 2)]) n++;
    return n;
  }

  function exportData() {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
    a.download = 'bafen-' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    toast('已导出');
  }

  /* ---------------- 事件 ---------------- */
  document.addEventListener('click', function (e) {
    var tab = e.target.closest('#tabs button');
    if (tab) { view = tab.dataset.view; renderAll(); return; }

    var pg = e.target.closest('.pg');
    if (pg) {
      var idx2 = +pg.dataset.page;
      if (run) { goPage(idx2); }
      else { editIdx = idx2; view = 'stage'; renderAll(); }   // 直接进逐页编辑器
      return;
    }

    var m = e.target.closest('[data-m]');
    if (m) { handleModal(m.dataset.m, m.dataset.i); return; }

    var b = e.target.closest('[data-act]');
    if (b) handleAct(b.dataset.act, b.dataset.i);
  });

  function handleAct(act) {
    switch (act) {
      case 'import': openImport(); break;
      case 'sample': loadSample(); break;
      case 't-': setTarget(state.settings.targetSec - 30); break;
      case 't+': setTarget(state.settings.targetSec + 30); break;
      case 'start': startRun(); break;
      case 'prev': goPage(run.idx - 1); break;
      case 'next': goPage(run.idx + 1); break;
      case 'toggle': togglePause(); break;
      case 'end': endRun(); break;
      case 'aiTrim': aiTrim(+arguments[1]); break;
      case 'bulkTarget': openBulk(); break;
      case 'tele': openTele(); break;
      case 'show': openShow(); break;
    }
  }

  function handleModal(kind, i) {
    if (kind === 'close') { closeModal(); return; }
    if (kind === 'parse') {
      var txt = ($('#rawText') || {}).value || '';
      var pages = splitToPages(txt);
      if (!pages.length) { toast('没识别到内容', true); return; }
      state.script.pages = pages; save(); closeModal(); renderAll();
      toast('已生成 ' + pages.length + ' 页');
    }
    if (kind === 'file') { closeModal(); $('#fileIn').click(); }
    if (kind === 'savePage') {
      var v = ($('#pageText') || {}).value || '';
      var tv = parseInt(($('#pageTarget') || {}).value, 10);
      if (v.trim()) state.script.pages[+i].text = v.trim();
      state.script.pages[+i].target = isNaN(tv) ? 0 : Math.max(0, Math.min(600, tv));
      save(); closeModal(); renderAll(); syncPrompt();
    }
    if (kind === 'del') { state.script.pages.splice(+i, 1); save(); closeModal(); renderAll(); }
    if (kind === 'split') {
      var t = ($('#pageText') || {}).value || '';
      var mid = Math.floor(t.length / 2);
      var cut = t.indexOf('，', mid); if (cut < 0) cut = mid;
      state.script.pages.splice(+i, 1,
        { id: 'p' + Date.now() + 'a', text: t.slice(0, cut + 1).trim(), kw: null },
        { id: 'p' + Date.now() + 'b', text: t.slice(cut + 1).trim(), kw: null });
      save(); closeModal(); renderAll(); toast('已拆成两页');
    }
    if (kind === 'bulkApply' || kind === 'bulkAvg') {
      var sec = kind === 'bulkAvg'
        ? Math.max(5, Math.round(state.settings.targetSec / state.script.pages.length))
        : (parseInt(($('#bulkSec') || {}).value, 10) || 30);
      state.script.pages.forEach(function (p) { p.target = Math.max(0, Math.min(600, sec)); });
      save(); closeModal(); renderAll();
      toast('每页 ' + fmt(sec) + '，合计 ' + fmt(sec * state.script.pages.length));
      return;
    }
    if (kind === 'pptTitle' || kind === 'pptEven' || kind === 'pptText') { applyPpt(kind); return; }
    if (kind === 'align') {
      var raw = ($('#outlineText') || {}).value || '';
      var titles = raw.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
      if (titles.length < 2) { toast('至少写两行标题', true); return; }
      alignPages(titles);
    }
    if (kind === 'saveSet') {
      state.settings.wpmMode = 'manual';
      state.settings.wpmManual = +($('#wpmRange') || {}).value || 240;
      state.settings.fontSize = +($('#fontRange') || {}).value || 26;
      state.settings.aiEnabled = !!($('#aiOn') || {}).checked;
      state.settings.apiBase = ($('#apiBase') || {}).value || '';
      state.settings.model = ($('#apiModel') || {}).value || '';
      state.settings.apiKey = ($('#apiKey') || {}).value || '';
      state.settings.autoExtend = !!($('#autoExtendOn') || {}).checked;
      var pr = (state.settings.prompt = state.settings.prompt || {});
      pr.opacity = (+(($('#proOpacity') || {}).value || 100)) / 100;
      pr.bg = ($('#proBg') || {}).value || pr.bg;
      pr.fg = ($('#proFg') || {}).value || pr.fg;
      save(); closeModal(); renderAll(); toast('已保存');
      applyPromptStyle();
      promptOn && syncPrompt();
    }
    if (kind === 'diagExport') {
      if (!desk.diagExport) { toast('当前版本不支持', true); return; }
      toast('正在导出诊断…');
      desk.diagExport().then(function (r) {
        toast(r && r.ok ? ('已导出到桌面：' + (r.file || '').split('\\').pop()) : ('导出失败：' + ((r && r.error) || '')), !(r && r.ok));
      }).catch(function (e) { toast('导出失败：' + e.message, true); });
      return;
    }
    if (kind === 'extendDisplay') {
      if (!desk.extendDisplay) { toast('当前版本不支持', true); return; }
      if (!dispCount || dispCount < 2) {
        // 允许尝试，但提示需要先接上投影
      }
      toast('正在切换到扩展模式…');
      desk.extendDisplay().then(function (r) {
        if (r && r.ok && r.info) {
          dispCount = r.info.count || 1;
          var others = (r.info.list || []).filter(function (x) { return !x.primary; });
          projRect = others.length ? { x: others[0].x || 0, y: others[0].y || 0, w: others[0].w, h: others[0].h } : null;
          renderAll();
          toast(dispCount >= 2 ? '已切换到扩展模式（检测到 ' + dispCount + ' 块屏）' : '仍是单屏：请确认投影仪已连接并开机');
        } else {
          toast('切换失败：' + ((r && r.error) || '未知错误'), true);
        }
      }).catch(function (e) { toast('切换失败：' + e.message, true); });
      return;
    }
    if (kind === 'resetPos') {
      var pp = (state.settings.prompt = state.settings.prompt || {});
      pp.x = null; pp.y = null;
      save(); applyPromptStyle(); toast('位置已重置到右上角');
      return;
    }
    if (kind === 'test') {
      state.settings.apiBase = ($('#apiBase') || {}).value || '';
      state.settings.model = ($('#apiModel') || {}).value || '';
      state.settings.apiKey = ($('#apiKey') || {}).value || '';
      save();
      if (!state.settings.apiKey) { toast('先填 API Key', true); return; }
      toast('测试中…');
      aiChat([{ role: 'user', content: '回复两个字：正常' }])
        .then(function (t) { toast('连接正常：' + t.slice(0, 20)); })
        .catch(function (e) { toast('失败：' + e.message, true); });
    }
  }

  function setTarget(sec) {
    sec = Math.max(60, Math.min(3600, sec));
    state.settings.targetSec = sec; save();
    if (run) run.target = sec;
    renderAll();
  }

  function loadSample() {
    state.script.pages = splitToPages(SAMPLE.join('\n\n---\n\n'));
    state.script.title = '示例：八分钟的答辩';
    save(); renderAll(); toast('示例已载入，' + state.script.pages.length + ' 页');
  }

  $('#btnImport').onclick = openImport;
  $('#btnPpt').onclick = importPpt;
  document.addEventListener('click', function (e) {
    var extBtn = e.target.closest && e.target.closest('[data-act="extShow"]');
    if (extBtn) { startExternalShow(); return; }
    var prBtn = e.target.closest && e.target.closest('[data-act="presenter"]');
    if (prBtn) { openPresenterShow(); return; }
    var act = e.target.closest && e.target.closest('[data-act]');
    if (act) {
      var a2 = act.getAttribute('data-act');
      if (a2 === 'aiGenScript') { aiGenScript(); return; }
      if (a2 === 'aiReview') { aiReview(false); return; }
      if (a2 === 'reviewSaved') { aiReview(true); return; }
      if (a2 === 'gotoIssue') { gotoIssue(parseInt(act.getAttribute('data-i'), 10)); return; }
      if (a2 === 'prevIssue') { stepIssue(-1); return; }
      if (a2 === 'nextIssue') { stepIssue(1); return; }
      if (a2 === 'aiQA') { aiQA(false); return; }
      if (a2 === 'qaSaved') { aiQA(true); return; }
      if (a2 === 'copyQA') {
        if (!qaBuf) return;
        if (navigator.clipboard) navigator.clipboard.writeText(qaBuf).then(function () { toast('已复制 ' + (qaBuf.split('\n\n').length) + ' 个问答'); });
        return;
      }
      if (a2 === 'aiPage') { aiGenScript(parseInt(act.getAttribute('data-i'), 10)); return; }
      if (a2 === 'undoPage' || a2 === 'undoBtn') { undoStep(); return; }
      if (a2 === 'redoBtn') { redoStep(); return; }
      if (a2 === 'exportReport') { exportReport(); return; }
      if (a2 === 'exportPdf') { exportReportPdf(); return; }
      if (a2 === 'editBack') { flushEdits(); editIdx = -1; renderAll(); return; }
      if (a2 === 'splitPage') { splitPageAt(); return; }
      if (a2 === 'mergePage') { mergeWithNext(); return; }
      if (a2 === 'delPage') { deletePage(); return; }
    }
    if (e.target.closest && e.target.closest('[data-page]')) {
      var pgIdx = parseInt(e.target.closest('[data-page]').getAttribute('data-page'), 10);
      if (typeof pgIdx === 'number' && !isNaN(pgIdx)) {
        if (run) { goPage(pgIdx); return; }
        editIdx = pgIdx; renderAll(); return;
      }
    }
    if (e.target.id === 'scPrev') { showGo(showIdx - 1); return; }
    if (e.target.id === 'scNext') { showGo(showIdx + 1); return; }
    if (e.target.id === 'scPrompt') { if (desk.togglePrompt) desk.togglePrompt(); return; }
    if (e.target.id === 'showExit') { closeShow(); return; }
    var emptyT = e.target.closest && e.target.closest('[data-trash-empty]');
    if (emptyT) { e.stopPropagation(); trashEmpty(); return; }
    var resT = e.target.closest && e.target.closest('[data-restore]');
    if (resT) { e.stopPropagation(); trashRestore(resT.getAttribute('data-restore')); return; }
    var purT = e.target.closest && e.target.closest('[data-purge]');
    if (purT) { e.stopPropagation(); trashPurge(purT.getAttribute('data-purge')); return; }
    var tHead = e.target.closest && e.target.closest('[data-trash-toggle]');
    if (tHead) { state._trashOpen = !state._trashOpen; save(); renderLib(); return; }
    var delFolder = e.target.closest && e.target.closest('[data-del-folder]');
    if (delFolder) {
      e.stopPropagation();
      libDeleteFolder(delFolder.getAttribute('data-del-folder'));
      return;
    }
    var renBtn = e.target.closest && e.target.closest('[data-rename-btn]');
    if (renBtn) {
      e.stopPropagation();
      state._renameFolder = renBtn.getAttribute('data-rename-btn');
      renderLib();
      var in0 = document.querySelector('[data-rename-input]');
      if (in0) { in0.focus(); in0.select(); }
      return;
    }
    var del = e.target.closest('[data-del]');
    if (del) { e.stopPropagation(); libDelete(del.getAttribute('data-folder'), del.getAttribute('data-del')); return; }
    var doc = e.target.closest('[data-doc]');
    if (doc) { libOpen(doc.getAttribute('data-folder'), doc.getAttribute('data-doc')); return; }
    var fol = e.target.closest('[data-folder-toggle]');
    if (fol) {
      var fid = fol.getAttribute('data-folder-toggle');
      var f = state.library.filter(function (x) { return x.id === fid; })[0];
      if (f) { f.open = !f.open; save(); renderLib(); }
      return;
    }
    if (e.target.id === 'btnNewFolder') { libNewFolder(); return; }
    if (e.target.id === 'showFull') {
      if (document.fullscreenElement) document.exitFullscreen().catch(function () {});
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () {});
      return;
    }
    if (e.target.id === 'showGo') {
      var jp = $('#showJump');
      var v = parseInt((jp || {}).value, 10);
      if (!isNaN(v)) { showGo(v - 1); if (jp) jp.blur(); }   // 跳完失焦，之后翻页能正常同步数字
    }
  });
  $('#btnSettings').onclick = openSettings;
  function paintPromptBtn(v) {
    var b = $('#btnPrompt');
    if (!b) return;
    b.innerHTML = '提词窗 <span class="kbd">' + (v ? '开' : '关') + '</span>';
    b.classList.toggle('on', !!v);
  }

  $('#btnPrompt').onclick = function () {
    if (desk.togglePrompt) {
      desk.togglePrompt();
      setTimeout(function () {
        if (desk.promptVisible) desk.promptVisible().then(paintPromptBtn).catch(function () {});
      }, 300);
      return;
    }
    promptUpdate();
  };
  $('#btnRun').onclick = function () {
    if (run) { endRun(); return; }
    // 有幻灯片就「放映 + 排练」一步到位，否则只在窗口内排练
    if (hasPics()) openShow(); else startRun();
  };

  $('#fileIn').onchange = function (e) {
    var f = e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      var pages = splitToPages(String(r.result || ''));
      if (!pages.length) { toast('文件是空的', true); return; }
      state.script.pages = pages; save(); closeModal(); renderAll();
      toast('已导入 ' + pages.length + ' 页');
    };
    r.readAsText(f, 'utf-8');
  };

  document.addEventListener('keydown', function (e) {
    var tag = (e.target.tagName || '').toLowerCase();
    var inField = (tag === 'textarea' || tag === 'input');
    var mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ' && !inField) {
      e.preventDefault();
      if (e.shiftKey) redoStep(); else undoStep();
      return;
    }
    if (mod && e.code === 'KeyY' && !inField) { e.preventDefault(); redoStep(); return; }
    if (tag === 'textarea' || tag === 'input') return;
    if (e.code === 'F5') { e.preventDefault(); forceRepaint(); toast('已重绘'); return; }
    if (e.code === 'KeyF' && !showOn) { e.preventDefault(); openShow(); return; }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!run) startRun(); else togglePause();
    }
    if (showOn) {
      if (e.code === 'Escape') { closeShow(); return; }
      if (e.code === 'ArrowRight' || e.code === 'PageDown') { e.preventDefault(); showGo(showIdx + 1); return; }
      if (e.code === 'ArrowLeft' || e.code === 'PageUp') { e.preventDefault(); showGo(showIdx - 1); return; }
    }
    if (e.code === 'ArrowRight' || e.code === 'PageDown') { e.preventDefault(); run ? goPage(run.idx + 1) : null; }
    if (e.code === 'ArrowLeft' || e.code === 'PageUp') { e.preventDefault(); run ? goPage(run.idx - 1) : null; }
    if (e.code === 'Escape') { if (teleOn) { closeTele(); return; } if (run) endRun(); }
  });

  (function bindJump() {
    var inp = document.getElementById('showJump');
    if (!inp) return;
    inp.addEventListener('focus', function () { setTimeout(function () { inp.select(); }, 0); });
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation();
        var v = parseInt(inp.value, 10);
        if (!isNaN(v)) { showGo(v - 1); inp.blur(); }
      } else if (e.key === 'Escape') {
        e.preventDefault(); inp.blur();
      }
      e.stopPropagation();     // 别让数字键触发全局快捷键
    });
  })();

  if (desk) {
    desk.onShortcut(function (k) {
      if (k === 'next') { run ? goPage(run.idx + 1) : null; }
      if (k === 'prev') { run ? goPage(run.idx - 1) : null; }
      if (k === 'toggle') { run ? togglePause() : startRun(); }
      if (k === 'tele') { teleOn ? closeTele() : openTele(); }
    });
    desk.onPptPos(function (n) {
      if (!run || !n) return;
      // 只在页码真的变了才推进，否则每 300ms 都会重置本页计时
      if (run.idx === n - 1) return;
      showIdx = n - 1;
      goPage(n - 1);
    });
    // 放映窗口落在哪块屏：双屏时如果还在主屏，说明 PowerPoint 没启用演示者视图
    desk.onPptRect && desk.onPptRect(function (r) {
      if (!r) return;
      if (dispCount < 2) {
        toast('放映在主屏（当前是复制模式）。按 Win+P 选「扩展」，投影就只看幻灯片', true);
        return;
      }
      if (projRect && r.x < projRect.x + projRect.w && r.x + r.w > projRect.x) {
        // 落在投影那块屏，正常
        return;
      }
      toast('放映还在本机屏：请在 PowerPoint 里打开「幻灯片放映 → 使用演示者视图」，幻灯片就会走投影', true);
    });
    desk.onPptEnd(function () {
      if (!extRunning) return;
      extRunning = false;
      if (run) endRun();
    });
    desk.onPromptClosed(function () { promptOn = false; });
    desk.onPromptOpened(function () { promptOn = true; paintPromptBtn(true); syncPrompt(); });
    desk.onRunPauseToggle && desk.onRunPauseToggle(function () {
      if (run) togglePause();
      else toast('还没开始排练', true);
    });
    desk.onPromptVisible && desk.onPromptVisible(function (v) { paintPromptBtn(v); });
  }

  function seed() {
    if (!state.script.pages.length) {
      state.script.pages = splitToPages(SAMPLE.join('\n\n---\n\n'));
      state.script.title = '示例：八分钟的答辩';
    }
    if (!state.sessions.length) {
      [1, 0].forEach(function (k, n) {
        var mul = n === 0 ? 1.14 : 1.03;
        state.sessions.push({
          at: Date.now() - (n === 0 ? 26 : 2) * 3600e3,
          targetSec: 480,
          totalSec: Math.round(totalChars() / 240 * 60 * mul),
          chars: totalChars(), wpm: 240,
          pages: state.script.pages.map(function (p) {
            var b = budgetOf(p);
            return { chars: b.chars, budget: Math.round(b.sec), sec: Math.round(b.sec * mul * (0.82 + Math.random() * 0.45)) };
          })
        });
      });
      state.sessions.sort(function (a, b) { return b.at - a.at; });
    }
    save();
  }

  /* ---------------- 全屏提词（应用内，稳定可见） ---------------- */
  var teleOn = false, teleMode = 'kw';
  var KW = function (p) { return p.kw || ruleKeywords(p.text); };

  function openTele() {
    if (!state.script.pages.length) { toast('先导入讲稿', true); return; }
    teleOn = true;
    $('#tele').classList.remove('hidden');
    if (desk.setFullscreen) desk.setFullscreen(true);
    paintTele();
    if (run) { toast('提词已开启，Space 暂停，← → 翻页'); }
  }
  function closeTele() {
    teleOn = false;
    $('#tele').classList.add('hidden');
    if (desk.setFullscreen) desk.setFullscreen(false);
  }
  function paintTele() {
    var idx = run ? run.idx : 0;
    var p = state.script.pages[idx];
    if (!p) return;
    $('#telePage').textContent = (idx + 1) + ' / ' + state.script.pages.length;
    var kw = KW(p);
    if (teleMode === 'kw') {
      $('#teleBody').innerHTML = '<div class="tele-kw">' +
        kw.kw.filter(Boolean).map(function (k) { return '<span>' + esc(k) + '</span>'; }).join('') +
        '</div>' + (kw.opening ? '<div class="tele-open">' + esc(kw.opening) + '</div>' : '');
    } else {
      $('#teleBody').innerHTML = '<div class="tele-full">' + esc(p.text) + '</div>';
    }
  }

  document.addEventListener('click', function (e) {
    if (e.target.id === 'teleClose') { closeTele(); return; }
    if (e.target.id === 'teleMode') {
      teleMode = teleMode === 'kw' ? 'full' : 'kw';
      e.target.textContent = teleMode === 'kw' ? '关键词' : '全文';
      paintTele();
    }
  });

  /* 窗口尺寸变化后重排（退出全屏时 Windows 给的视口不总是对的） */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      renderAll();
      if (showOn) paintShow();
    }, 160);
  });

  /* 启动时按渲染层的真实宽度校正窗口（避免 DPI 缩放导致窗口比屏幕宽） */
  function fitToScreen() {
    try {
      if (!desk.fitWindow) return;
      var dpr = window.devicePixelRatio || 1;
      var availW = (window.screen && screen.availWidth) ? screen.availWidth : window.innerWidth;
      var availH = (window.screen && screen.availHeight) ? screen.availHeight : window.innerHeight;
      // high-DPI 下 availW 可能是物理像素，而 innerWidth 是 CSS 像素，换算后再比较
      var maxW = Math.floor(availW / dpr * 0.94);
      var maxH = Math.floor(availH / dpr * 0.90);
      if (window.innerWidth > maxW || window.innerHeight > maxH) {
        desk.fitWindow({ w: Math.min(window.innerWidth, maxW), h: Math.min(window.innerHeight, maxH) });
      }
    } catch (e) {}
  }

  function bindRanges() {
    document.addEventListener('input', function (e) {
      if (e.target.id === 'proOpacity') {
        var v = $('#proOpacityVal'); if (v) v.textContent = e.target.value + ' %';
        state.settings.prompt = state.settings.prompt || {};
        state.settings.prompt.opacity = (+e.target.value) / 100;
        applyPromptStyle();
      }
      if (e.target.id === 'proBg' || e.target.id === 'proFg') {
        state.settings.prompt = state.settings.prompt || {};
        state.settings.prompt[e.target.id === 'proBg' ? 'bg' : 'fg'] = e.target.value;
        applyPromptStyle();
      }
      if (e.target.id === 'wpmRange') { var w = $('#wpmVal'); if (w) w.textContent = e.target.value + ' 字/分'; }
      if (e.target.id === 'fontRange') { var f = $('#fontVal'); if (f) f.textContent = e.target.value + ' px'; }
    });
  }

  function bindPromptMoved() {
    if (!desk.onPromptMoved) return;
    var t = 0;
    desk.onPromptMoved(function (d) {
      if (!d) return;
      state.settings.prompt = state.settings.prompt || {};
      state.settings.prompt.x = d.x;
      state.settings.prompt.y = d.y;
      clearTimeout(t);
      t = setTimeout(function () { save(); }, 400);
    });
  }

  /* 启动 */
  if (new URLSearchParams(location.search).get('seed') === '1') seed();

  // 启动时清空「当前编辑的文稿」，不带出上次的页预览。
  // 文稿本身都留在文稿库里，点一下就能加载回来。
  (function startBlank() {
    try {
      state.script = { title: '', pages: [], importedAt: 0 };
      state.activeDoc = '';
      save();
    } catch (e) {}
  })();

  renderAll();
  function refreshDisplays() {
    if (!desk.displaysInfo) return;
    desk.displaysInfo().then(function (d) {
      dispCount = (d && d.count) || 1;
      var others = ((d && d.list) || []).filter(function (x) { return !x.primary; });
      projRect = others.length ? { x: others[0].x || 0, y: others[0].y || 0, w: others[0].w, h: others[0].h } : null;
      renderAll();
    }).catch(function () {});
  }
  refreshDisplays();
  if (desk.promptVisible) desk.promptVisible().then(paintPromptBtn).catch(function () {});
  if (desk && desk.appInfo) {
    desk.appInfo().then(function (i) { buildTag = (i && i.build) || ''; }).catch(function () {});
  }
  document.addEventListener('focusin', function (e) {
    if (e.target.id === 'edTitle' || e.target.id === 'edSec' || e.target.id === 'edText') {
      if (!e.target._snapped) { snap('修改' + (e.target.id === 'edTitle' ? '标题' : e.target.id === 'edSec' ? '时长' : '正文')); e.target._snapped = true; }
    }
  });
  document.addEventListener('focusout', function (e) {
    if (e.target._snapped) e.target._snapped = false;
  });
  document.addEventListener('input', function (e) {
    if (e.target.id === 'edTitle' || e.target.id === 'edSec' || e.target.id === 'edText') editorInput();
  });
  bindPromptMoved();
  bindRanges();
  bindRename();
  window.__bm = {
    setView: function (v) { view = v; renderAll(); }, state: function () { return state; }, startRun: startRun, endRun: endRun, goPage: goPage, view: function (v) { view = v; renderAll(); }, openSettings: openSettings, openModal: openModal, openPptSheet: openPptSheet, setPendingPpt: function (r) { pendingPpt = r; } };
})();
