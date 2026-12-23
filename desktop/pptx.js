// 读取 .pptx（本质是 zip + xml），取出每页标题与正文
const fs = require('fs');
const zlib = require('zlib');

function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  const min = Math.max(0, buf.length - 66000);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 pptx（zip 结构未找到）');

  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const files = new Map();
  let p = cdOffset;

  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');

    const lo = localOff;
    const lNameLen = buf.readUInt16LE(lo + 26);
    const lExtraLen = buf.readUInt16LE(lo + 28);
    const start = lo + 30 + lNameLen + lExtraLen;
    const data = buf.slice(start, start + compSize);

    try {
      files.set(name, method === 0 ? data : zlib.inflateRawSync(data));
    } catch (e) {
      /* 跳过损坏条目 */
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function textsOf(xml) {
  const out = [];
  const re = /<a:t>([\s\S]*?)<\/a:t>/g;
  let m;
  while ((m = re.exec(xml))) {
    const t = decodeXml(m[1]).replace(/\s+/g, ' ').trim();
    if (t) out.push(t);
  }
  return out;
}

function slideNumber(name) {
  const m = name.match(/slide(\d+)\.xml$/);
  return m ? parseInt(m[1], 10) : 0;
}

function parsePptx(file) {
  const files = readZip(file);

  const slides = [];
  files.forEach((buf, name) => {
    if (/^ppt\/slides\/slide\d+\.xml$/.test(name)) {
      slides.push({ n: slideNumber(name), name, xml: buf.toString('utf8') });
    }
  });
  if (!slides.length) throw new Error('这个 pptx 里没有找到幻灯片');
  slides.sort((a, b) => a.n - b.n);

  const notesMap = new Map();
  files.forEach((buf, name) => {
    const m = name.match(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/);
    if (m) notesMap.set(parseInt(m[1], 10), buf.toString('utf8'));
  });

  return slides.map((s, i) => {
    const all = textsOf(s.xml);

    // 1) 优先取「标题占位符」里的文字（大多数模板都有）
    let title = '';
    const shapes = s.xml.match(/<p:sp>[\s\S]*?<\/p:sp>/g) || [];
    for (const sp of shapes) {
      if (/<p:ph[^>]*type="(title|ctrTitle)"/.test(sp)) {
        const t = textsOf(sp).join(' ').trim();
        if (t) { title = t; break; }
      }
    }

    // 2) 没有标题占位符时退回启发式：跳过「01 问题」这类小标签
    let titleIdx = -1;
    if (!title && all.length) {
      titleIdx = 0;
      if (all.length > 1) {
        if (/^\d{1,2}[\s·、.]/.test(all[0])) titleIdx = 1;
      }
      title = all[titleIdx];
    }

    const body = all.filter((_, k) => k !== titleIdx).join(' ');
    if (!title) title = '第 ' + (i + 1) + ' 页';
    const noteXml = notesMap.get(s.n - 1) || notesMap.get(s.n);
    const notes = noteXml ? textsOf(noteXml).join(' ') : '';
    return { index: s.n, title, body, notes };
  });
}

function summarize(file) {
  const slides = parsePptx(file);
  return {
    count: slides.length,
    slides: slides.map((s) => ({
      index: s.index,
      title: s.title,
      body: s.body.slice(0, 400),
      notes: s.notes.slice(0, 400),
    })),
  };
}

function runExport(progId, pptxPath, outDir, w, h) {
  const { execFile } = require('child_process');
  const path = require('path');
  return new Promise((resolve) => {
    try { fs.mkdirSync(outDir, { recursive: true }); } catch (e) { return resolve([]); }
    const ps1 = path.join(outDir, 'export.ps1');
    const script = [
      'param([string]$P,[string]$O,[string]$Prog)',
      "$ErrorActionPreference='Stop'",
      '$app = New-Object -ComObject $Prog',
      '$pres = $app.Presentations.Open($P, $true, $false, $false)',
      '$n = $pres.Slides.Count',
      'for ($i=1; $i -le $n; $i++) { $pres.Slides.Item($i).Export((Join-Path $O ("s" + $i + ".png")), "PNG", ' + (w || 1600) + ', ' + (h || 900) + ') }',
      '$pres.Close()',
      '$app.Quit()',
    ].join('\r\n');
    fs.writeFileSync(ps1, '\ufeff' + script, 'utf8');

    execFile('powershell',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1, '-P', pptxPath, '-O', outDir, '-Prog', progId],
      { timeout: 180000 },
      () => {
        const files = [];
        for (let i = 1; i <= 999; i++) {
          const f = path.join(outDir, 's' + i + '.png');
          if (fs.existsSync(f)) files.push(f); else break;
        }
        resolve(files);
      });
  });
}

// 依次尝试 PowerPoint → WPS 演示，谁成功用谁
async function exportSlides(pptxPath, outDir, w, h) {
  const candidates = ['PowerPoint.Application', 'KWPP.Application', 'Wpp.Application'];
  for (const prog of candidates) {
    const dir = outDir + '_' + prog.split('.')[0];
    const files = await runExport(prog, pptxPath, dir, w, h);
    if (files.length) return files;
  }
  return [];
}

module.exports = { summarize, parsePptx, exportSlides, runExport };
