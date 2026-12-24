(()=>{
if (window.__diagLog) window.__diagLog('✓ Stage 3: main IIFE started');
/* ===== helpers ===== */
const $ = s => document.querySelector(s);
const MARKS_PREFIX = 'marks_';

// Умное чтение файла: определяет кодировку по BOM (UTF-16 LE/BE, UTF-8)
async function readFileSmart(file){
  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE)
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF)
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF)
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  // Эвристика: много нулевых байтов на чётных позициях → UTF-16 LE без BOM
  let zeros = 0; const lim = Math.min(buf.length, 400);
  for (let i = 1; i < lim; i += 2) if (buf[i] === 0) zeros++;
  if (zeros > lim / 4) return new TextDecoder('utf-16le').decode(buf);
  return new TextDecoder('utf-8').decode(buf);
}

// Разбить строку на поля. Разделитель: таб → ';' → 2+ пробела → запятая.
// Для таб/';' пустые поля СОХРАНЯЮТСЯ (позиция колонки важна в многоканальных файлах).
// Запятая внутри числа (десятичная, рус. локаль) → точка.
function splitFields(line){
  let sep, keepEmpty = false;
  if (line.indexOf('\t') !== -1){ sep = '\t'; keepEmpty = true; }
  else if (line.indexOf(';') !== -1){ sep = ';'; keepEmpty = true; }
  else if (/\S\s{2,}\S/.test(line) || /\s/.test(line.trim())) sep = /\s+/;
  else if (line.indexOf(',') !== -1) sep = ',';
  else sep = /\s+/;
  const usingComma = (sep === ',');
  let parts = line.split(sep).map(s=>{
    s = s.trim();
    if (!usingComma && s) s = s.replace(',', '.');
    return s;
  });
  if (!keepEmpty) parts = parts.filter(s=>s.length);
  return parts;
}

// Поле → число; пустое поле → NaN (важно: Number('') в JS даёт 0!)
function fieldNum(s){ return (s === '' || s == null) ? NaN : Number(s); }

// Возвращает массив трейсов: [{suffix, x, y}]. Многоканальные файлы → несколько трейсов.
function parseTxtMulti(text){
  const lines = text.replace(/\uFEFF/g,'').split(/\r?\n/);
  const rows = [];
  let maxW = 0;
  for (const raw of lines){
    if (!raw.trim()) continue;
    const f = splitFields(raw);
    if (!f.length) continue;
    const nums = f.map(fieldNum);
    // строка данных: первое поле — конечное число
    if (Number.isFinite(nums[0])){
      rows.push(nums);
      if (nums.length > maxW) maxW = nums.length;
    }
  }
  if (!rows.length) return [];
  // ширина формата = максимальная (короткие каналы в конце файла дают пустые поля,
  // но позиции сохранены, поэтому maxW корректно отражает число колонок)
  const W = maxW;

  // 1 колонка → только Y (X = индексы)
  if (W === 1){
    const y = rows.map(r=>r[0]).filter(Number.isFinite);
    return [{ suffix:'', x: y.map((_,i)=>i), y }];
  }
  // 2..3 колонки → один трейс (X=col0, Y=col1)
  if (W < 4){
    const x=[], y=[];
    for (const r of rows) if (Number.isFinite(r[0]) && Number.isFinite(r[1])){ x.push(r[0]); y.push(r[1]); }
    return [{ suffix:'', x, y }];
  }
  // >=4 чётное → пары колонок (многоканальный экспорт). Каждая пара независимо.
  const pairs = Math.floor(W / 2);
  const traces = [];
  for (let p = 0; p < pairs; p++){
    const xi = 2*p, yi = 2*p+1, x=[], y=[];
    for (const r of rows){
      const xv = r[xi], yv = r[yi];
      if (Number.isFinite(xv) && Number.isFinite(yv)){ x.push(xv); y.push(yv); }
    }
    if (x.length){
      const lo = Math.round(Math.min(...x)), hi = Math.round(Math.max(...x));
      traces.push({ suffix: pairs>1 ? `_${lo}-${hi}нм` : '', x, y });
    }
  }
  return traces.length ? traces : [{ suffix:'', x:[], y:[] }];
}

// Совместимость со старым кодом: вернуть первый трейс
function parseTxt(text){
  const t = parseTxtMulti(text);
  return t.length ? { x: t[0].x, y: t[0].y } : { x: [], y: [] };
}

function movingAverage(y, w){
  if (w <= 1) return y.slice();
  const out = new Array(y.length), k = w|0; let acc = 0;
  for (let i=0;i<y.length;i++){
    acc += y[i];
    if (i>=k) acc -= y[i-k];
    out[i] = acc / (i<k-1? i+1: k);
  }
  return out;
}
/* Ширина на половине высоты, с линейной вставкой на краях.

   Раньше в двух местах бралось расстояние между крайними ОТСЧЁТАМИ выше
   половины. У линии шириной в три-четыре пикселя такая ширина квантуется
   шагом шкалы: в отчёте выходило либо 0.148, либо 0.296 нм — ровно один и
   ровно два пикселя, — и это печаталось с тремя знаками как измерение.
   Разницы между разрешённой линией и неразрешённой по такому числу не видно,
   а по ней в том числе решается, можно ли доверять форме.

   Заодно ширина систематически занижалась: крайние отсчёты лежат ВНУТРИ
   контура, выше половины, а не на самом уровне половины.

   Место пересечения половины ищем вставкой между соседними отсчётами.
   Истинной ширины у линии из трёх точек это не даёт — её там взять неоткуда, —
   но ступеньку и смещение вниз убирает.

   ampOf(i) — высота над фоном в отсчёте i. */
function fwhmAt(xs, ampOf, iL, iR, iPeak){
  const half = ampOf(iPeak) * 0.5;
  if (!(half > 0)) return null;

  const cross = (dir, stop) => {
    for (let i = iPeak; dir < 0 ? i > stop : i < stop; i += dir){
      const a1 = ampOf(i + dir);
      if (a1 >= half) continue;
      const a0 = ampOf(i);
      const f = a0 > a1 ? (a0 - half) / (a0 - a1) : 0;
      return xs[i] + f * (xs[i + dir] - xs[i]);
    }
    return null;   // контур не опустился до половины внутри выделения
  };

  const xa = cross(-1, iL), xb = cross(+1, iR);
  return (xa != null && xb != null) ? Math.abs(xb - xa) : null;
}

function estFWHM(y, idx){
  const half=y[idx]/2; let L=idx,R=idx;
  while(L>0 && y[L]>half)L--;
  while(R<y.length-1 && y[R]>half)R++;
  return Math.max(1,R-L);
}
function findNearestMinimum(y, start, dir, maxStep){
  let i=start,best=start;
  for(let step=0;step<maxStep;step++){
    const j=i+dir; if(j<=1||j>=y.length-2)break;
    if(y[j-1]>=y[j]&&y[j]<=y[j+1])return j;
    i=j; if(y[i]<y[best])best=i;
  }
  return best;
}
function linearFit(mu,E){
  const n=mu.length, m=a=>a.reduce((s,v)=>s+v,0)/n;
  const mMu=m(mu), mE=m(E); let num=0,den=0;
  for(let i=0;i<n;i++){ num+=(mu[i]-mMu)*(E[i]-mE); den+=(mu[i]-mMu)**2; }
  const a=num/den, b=mE-a*mMu; return {a,b};
}
function linearBackgroundInROI(ds, L, R){
  const y = ds.yEff ?? ds.y;
  const w = Math.max(5, Math.round(0.08*(R-L)));
  const xs=[],ys=[];
  for (let i=L; i<=Math.min(R, L+w); i++){ xs.push(i); ys.push(y[i]); }
  for (let i=Math.max(L, R-w); i<=R; i++){ xs.push(i); ys.push(y[i]); }
  const n=xs.length; let Sx=0,Sy=0,Sxx=0,Sxy=0;
  for(let i=0;i<n;i++){ Sx+=xs[i]; Sy+=ys[i]; Sxx+=xs[i]*xs[i]; Sxy+=xs[i]*ys[i]; }
  const denom=n*Sxx-Sx*Sx||1; const p1=(n*Sxy-Sx*Sy)/denom; const p0=(Sy-p1*Sx)/n;
  return x=>p0+p1*x;
}
function centroidInROI(ds, L, R){
  const y = ds.yEff ?? ds.y; const b = linearBackgroundInROI(ds, L, R);
  let S=0,Sx=0;
  for(let i=L;i<=R;i++){ const yy=y[i]-b(i); if(yy>0){S+=yy; Sx+=i*yy;} }
  return S>0? Sx/S : (L+R)/2;
}
function kurtosisInROI(ds, L, R){
  const y = ds.yEff ?? ds.y; const b = linearBackgroundInROI(ds, L, R);
  const peakCh = centroidInROI(ds, L, R);
  let totalWeight = 0, m2 = 0, m4 = 0;
  for (let i = L; i <= R; i++) {
    const intensity = Math.max(0, y[i] - b(i));
    if (intensity > 0) totalWeight += intensity;
  }
  if (totalWeight === 0) return 0;
  for (let i = L; i <= R; i++) {
    const intensity = Math.max(0, y[i] - b(i));
    if (intensity > 0) {
      const d = i - peakCh; const w = intensity / totalWeight;
      m2 += w * d * d; m4 += w * d * d * d * d;
    }
  }
  return m2 > 0 ? (m4 / (m2 * m2) - 3) : 0;
}
function asymmetryInROI(ds, L, R, peakCh) {
  const y = ds.yEff ?? ds.y; const b = linearBackgroundInROI(ds, L, R);
  let sumL = 0, sumR = 0;
  for (let i = L; i <= peakCh; i++) { const yy = y[i] - b(i); if (yy > 0) sumL += yy; }
  for (let i = peakCh + 1; i <= R; i++) { const yy = y[i] - b(i); if (yy > 0) sumR += yy; }
  return sumL > 0 ? sumR / sumL : 0;
}
function debounce(fn, ms){ let t; return (...a)=>{ clearTimeout(t); t=setTimeout(()=>fn(...a), ms); }; }

/* Плавный зум правой кнопкой: тянем по горизонтали — меняется масштаб
   по длине волны, по вертикали — по интенсивности. Штатное выделение
   рамкой неудобно тем, что отъехать назад им нельзя: приходится жать
   «домой» и наводиться заново.

   График бывает из нескольких панелей с общей осью длин волн — так
   устроена подгонка, где под спектром идут остатки. Растягиваем ту
   панель, в которой началось движение: потянуть за спектр и увидеть,
   как поехали остатки, было бы неожиданно. */
function enableSmoothRightZoom(gd) {
  let isZoom = false; let startX = 0, startY = 0; let x0 = 0, x1 = 1, y0 = 0, y1 = 1;
  let yName = 'yaxis';
  /* Мышь шлёт движения чаще кадров, а перерисовка графика с метками и
     линиями занимает 10–20 мс: применять масштаб на каждое движение —
     очередь перерисовок и рывки. Берём последнее положение раз в кадр. */
  let pendingZoom = null, zoomRaf = 0;
  const applyZoom = () => { zoomRaf = 0; if (pendingZoom){ const p = pendingZoom; pendingZoom = null; Plotly.relayout(gd, p); } };

  const rangeOf = (ax) => (ax && (ax.range || ax._range)) || null;

  /* Ось под курсором. Ищем по пикселям: у каждой оси Plotly держит
     _offset (верхний край) и _length (высоту). */
  function yAxisAt(fl, clientY) {
    const names = Object.keys(fl).filter((k) => /^yaxis\d*$/.test(k) && rangeOf(fl[k]));
    const py = clientY - gd.getBoundingClientRect().top;
    for (const n of names) {
      const ya = fl[n];
      if (!(ya._length > 0)) continue;
      if (py >= ya._offset && py <= ya._offset + ya._length) return n;
    }
    return names[0] || null;
  }

  function onMouseDown(ev) {
    if (ev.button !== 2) return;
    ev.preventDefault(); ev.stopPropagation();
    const fl = gd._fullLayout; if (!fl) return;
    const xr = rangeOf(fl.xaxis);
    const n = yAxisAt(fl, ev.clientY);
    const yr = n ? rangeOf(fl[n]) : null;
    if (!xr || !yr) return;
    isZoom = true; startX = ev.clientX; startY = ev.clientY;
    x0 = xr[0]; x1 = xr[1]; y0 = yr[0]; y1 = yr[1]; yName = n;
  }
  function onMouseMove(ev) {
    if (!isZoom) return;
    ev.preventDefault(); ev.stopPropagation();
    const dx = ev.clientX - startX; const dy = ev.clientY - startY;
    const kx = Math.exp(-dx / 200); const ky = Math.exp( dy / 200);
    const cx  = (x0 + x1) / 2; const cy  = (y0 + y1) / 2;
    const hw0 = (x1 - x0) / 2; const hh0 = (y1 - y0) / 2;
    pendingZoom = {
      'xaxis.range': [cx - hw0 * kx, cx + hw0 * kx],
      'xaxis.autorange': false,
      [yName + '.range']: [cy - hh0 * ky, cy + hh0 * ky],
      [yName + '.autorange']: false,
    };
    if (!zoomRaf) zoomRaf = requestAnimationFrame(applyZoom);
  }
  function onMouseUp(ev) {
    if (!isZoom) return;
    if (ev.button === 2) { ev.preventDefault(); ev.stopPropagation(); }
    isZoom = false;
  }
  gd.addEventListener('mousedown', onMouseDown, { capture: true });
  window.addEventListener('mousemove', onMouseMove, { capture: true });
  window.addEventListener('mouseup', onMouseUp, { capture: true });
  gd.addEventListener('contextmenu', ev=>{ev.preventDefault();ev.stopPropagation();}, { capture: true });
}

/* ===== перетаскивание границ меток =====

   Разметку легко сдвинуть случайным кликом мимо цели, а от границ полосы
   зависит площадь и вся сравнительная таблица. Поэтому по умолчанию метки
   закреплены, и правка мышью включается замком над спектром. */
let marksLocked = localStorage.getItem('marksLock') !== '0';
let markDrag = null;

function setMarksLocked(v){
  marksLocked = !!v;
  localStorage.setItem('marksLock', marksLocked ? '1' : '0');
  const btn = $('#marksLock');
  if (!btn) return;
  btn.setAttribute('aria-pressed', marksLocked ? 'true' : 'false');
  btn.title = marksLocked
    ? 'Метки закреплены. Разблокируйте, чтобы двигать границы полос прямо на графике'
    : 'Метки можно двигать: наведитесь на границу полосы и тяните. Заблокируйте, чтобы не сдвинуть случайно';
  const use = btn.querySelector('use');
  if (use) use.setAttribute('href', marksLocked ? '#ic-lock' : '#ic-unlock');
  const txt = $('#marksLockText');
  if (txt) txt.textContent = marksLocked ? 'Метки закреплены' : 'Метки открыты';
  if (marksLocked){ markDrag = null; $('#plot')?.classList.remove('rig-plot--grab'); }
}

/* Ближайшая к курсору граница метки. Ищем в пикселях, а не в нанометрах:
   на растянутом графике допуск в нанометрах даёт мёртвую зону, на сжатом —
   ловит соседнюю метку. */
function markEdgeAt(gd, clientX){
  const fl = gd && gd._fullLayout;
  const xa = fl && fl.xaxis;
  if (!xa || typeof xa.d2p !== 'function') return null;
  const left = gd.getBoundingClientRect().left + (xa._offset ?? fl._size?.l ?? 0);
  const px = clientX - left;

  let best = null, bestD = 7;   // пикселей
  for (const m of lineMarks){
    if (!m.visible || !Number.isFinite(m.x1)) continue;
    const edges = (m.type === 'molecular' && Number.isFinite(m.x2)) ? ['x1', 'x2'] : ['x1'];
    for (const w of edges){
      const d = Math.abs(xa.d2p(Number(m[w])) - px);
      if (d < bestD){ bestD = d; best = { id: m.id, which: w }; }
    }
  }
  return best;
}

function enableMarkDragging(gd){
  const xAt = (clientX) => {
    const fl = gd._fullLayout, xa = fl && fl.xaxis;
    if (!xa) return null;
    const left = gd.getBoundingClientRect().left + (xa._offset ?? fl._size?.l ?? 0);
    return xa.p2d(clientX - left);
  };

  gd.addEventListener('mousedown', (ev) => {
    if (marksLocked || currentMode !== 'lines' || ev.button !== 0) return;
    const hit = markEdgeAt(gd, ev.clientX);
    if (!hit) return;
    // Перехватываем до Plotly, иначе начнётся выделение зумом
    ev.preventDefault(); ev.stopPropagation();
    markDrag = hit;
  }, { capture: true });

  let raf = 0;
  window.addEventListener('mousemove', (ev) => {
    if (!markDrag){
      // Подсказка курсором: под ним граница, которую можно тянуть
      if (!marksLocked && currentMode === 'lines'){
        const over = gd.contains(ev.target) && markEdgeAt(gd, ev.clientX);
        gd.classList.toggle('rig-plot--grab', !!over);
      }
      return;
    }
    ev.preventDefault(); ev.stopPropagation();
    const m = lineMarks.find(x => x.id === markDrag.id);
    const v = xAt(ev.clientX);
    if (!m || v == null) return;
    m[markDrag.which] = v;
    // Границы могли поменяться местами — база строится по краям, порядок важен
    if (m.type === 'molecular' && Number.isFinite(m.x2) && m.x1 > m.x2){
      const t = m.x1; m.x1 = m.x2; m.x2 = t;
      markDrag.which = markDrag.which === 'x1' ? 'x2' : 'x1';
    }
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; updateMarksOnly(); });
  }, { capture: true });

  window.addEventListener('mouseup', () => {
    if (!markDrag) return;
    markDrag = null;
    // Пересчёт площадей и долей — только по окончании, а не на каждом кадре
    drawLineMarksTable();
  }, { capture: true });
}

/* ===== файловое хранилище (локальная папка вместо сервера) ===== */
async function apiList(){
  const r = await window.api.list();
  return { files: r.files || [], folders: r.folders || [] };
}
async function apiGet(name){ return await window.api.get(name, { subtractDark: raw8SubtractDark() }); }

/* .raw8 и .rwd8 — один контейнер AvaSoft 8, читает их один и тот же код.
   Держим шаблоны в одном месте: раньше проверка расширения была
   переписана в шести местах, и добавление формата их рассинхронизировало. */
const SPECTRUM_RE = /\.(txt|raw8|rwd8|xlsx)$/i;
const AVANTES_RE  = /\.(raw8|rwd8)$/i;
/* .xlsx — книга Excel (выгрузка AvaSoft или чужого прибора): бинарный файл,
   разбирается в главном процессе (spectrum-xlsx.js) в текст из двух колонок. */
const XLSX_RE     = /\.xlsx$/i;

// Вычитать ли тёмновой ток при чтении бинарных файлов Avantes
function raw8SubtractDark(){ const el = $('#raw8Dark'); return !!(el && el.checked); }
async function apiUpload(files, folder){
  const saved = [];
  for (const f of Array.from(files)){
    if (!SPECTRUM_RE.test(f.name)) continue;
    let payload;
    if (AVANTES_RE.test(f.name) || XLSX_RE.test(f.name)){
      // Бинарные форматы (Avantes, книга Excel) — копируем байт в байт
      payload = new Uint8Array(await f.arrayBuffer());
    } else {
      // Текст читаем с определением кодировки, в папку кладём как UTF-8
      payload = await readFileSmart(f);
    }
    const res = await window.api.save(folder || '', f.name, payload);
    if (res && res.saved) saved.push(res.saved);
  }
  return { saved };
}
async function apiMove(file, toFolder, kind){ return await window.api.move(file, toFolder, kind || 'file'); }
async function apiDeleteFile(name){ return await window.api.remove(name); }
async function apiPresets(){ return (await window.api.presets()).items || []; }
async function apiPresetGet(label){ return await window.api.presetGet(label); }
async function apiPresetSave(label, entries){ return await window.api.presetSave(label, entries); }
async function apiPresetDelete(label){ return await window.api.presetDelete(label); }

/* ===== state ===== */
let dataSets = [];
let peaks  = [];
// Метки линий: та же палитра Okabe–Ito, различимая при дальтонизме.
// Соседние цвета в ряду не должны сливаться — красный и зелёный подряд были ошибкой.
const markColors = ['#D55E00','#0072B2','#009E73','#CC79A7','#8a6d3b','#7d3c8f','#56B4E9','#525f66','#b3261e','#1b5e20'];
let _clickBoundCh=false,_clickBoundE=false;
let calib=null, energyCursorX=null;
let serverIndex=[], serverCache=Object.create(null);
let bgName=null, bgK=1.0;

let currentMode = 'lines';
let ratioRange = null;
let transRange = null;

/* ----- линии (новый режим) ----- */
let lineMarks = [];
let lineSubMode = 'atomic';
let pendingMolecular = null;
let calibFromMarks = null; // {perDs:[{dsName, segCalibs:[{segment, pairs, calib}]}]}
let currentMarksLabel = null; // имя загруженной разметки на сервере

/* ===== оформление графика ===== */
// Цвета читаются берутся из темы, чтобы график жил в том же мире, что интерфейс
function cssVar(name, fallback){
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

// Палитра Okabe–Ito: различима при протанопии и дейтеранопии
const colors = ['#0072B2','#D55E00','#009E73','#CC79A7','#56B4E9','#8a6d3b','#7d3c8f','#525f66'];

function plotTheme(){
  return {
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor:  'rgba(0,0,0,0)',
    font: { family: 'IBM Plex Sans, system-ui, sans-serif', size: 12, color: cssVar('--ink-2', '#4a5761') },
    xaxis: {
      gridcolor: cssVar('--rule-2', '#dde4e8'),
      zerolinecolor: cssVar('--rule', '#ccd5da'),
      linecolor: cssVar('--rule-strong', '#7a8891'),
      tickfont: { family: 'JetBrains Mono, monospace', size: 11 },
      ticks: 'outside', ticklen: 4, tickcolor: cssVar('--rule-strong', '#7a8891'),
    },
    yaxis: {
      gridcolor: cssVar('--rule-2', '#dde4e8'),
      zerolinecolor: cssVar('--rule', '#ccd5da'),
      linecolor: cssVar('--rule-strong', '#7a8891'),
      tickfont: { family: 'JetBrains Mono, monospace', size: 11 },
      ticks: 'outside', ticklen: 4, tickcolor: cssVar('--rule-strong', '#7a8891'),
    },
  };
}

function baseLayout(rev){
  const t = plotTheme();
  return {
    /* Сверху место под три яруса подписей меток.
       Снизу 56, а не 48: у «λ, нм» есть выносной элемент, и при 48 его
       нижняя часть срезалась краем области построения. */
    margin: { l: 66, r: 18, t: 56, b: 56 },
    paper_bgcolor: t.paper_bgcolor,
    plot_bgcolor: t.plot_bgcolor,
    font: t.font,
    xaxis: { ...t.xaxis, title: { text: '', standoff: 10 } },
    yaxis: { ...t.yaxis, title: { text: '', standoff: 10 } },
    // Легенду заменяют слоты над графиком: длинные пути файлов
    // отнимали у спектра до двух третей ширины
    showlegend: false,
    hovermode: 'closest',
    hoverlabel: { bgcolor: cssVar('--panel', '#fff'), bordercolor: cssVar('--rule-strong', '#7a8891'),
                  font: { family: 'IBM Plex Sans, system-ui, sans-serif', size: 12, color: cssVar('--ink', '#16212a') } },
    uirevision: rev,
    shapes: [], annotations: [],
    dragmode: 'pan',
  };
}

const layoutCh = baseLayout('keepCh');
const layoutE  = baseLayout('keepE');
layoutE.xaxis.title = { text: 'Энергия, кэВ', standoff: 10 };
layoutE.xaxis.rangemode = 'tozero';
layoutE.yaxis.rangemode = 'tozero';

/* ===== единицы шкалы X =====
   Файл может содержать длины волн или номера каналов. Подпись оси — контракт
   о единицах: пока шкала не откалибрована, физические расчёты неприменимы,
   и это должно быть видно, а не подразумеваться. */
function detectUnit(x){
  if (!x || x.length < 8) return 'index';
  const first = x[0], last = x[x.length - 1];
  if (!Number.isFinite(first) || !Number.isFinite(last)) return 'index';

  // Номера каналов идут от нуля с шагом ровно единица
  const step = (last - first) / (x.length - 1);
  const looksLikeIndex = Math.abs(first) < 1e-9 && Math.abs(step - 1) < 1e-9;
  if (looksLikeIndex) return 'index';

  // Длины волн: оптический диапазон, дробный шаг
  if (first > 100 && last < 1300 && step > 0 && step < 5) return 'nm';
  return 'index';
}

function datasetUnit(ds){
  if (!ds) return 'index';
  if (!ds._unit) ds._unit = detectUnit(ds.xOrig || ds.x);
  return ds._unit;
}

// Единицы всех открытых спектров; 'mixed', если они разные
function currentUnit(){
  const open = dataSets.filter(d => d.isVisible !== false);
  if (!open.length) return null;
  const units = [...new Set(open.map(datasetUnit))];
  return units.length === 1 ? units[0] : 'mixed';
}

const UNIT_TITLE = {
  nm:    'λ, нм',
  index: 'Канал (шкала не откалибрована)',
  mixed: 'Шкалы спектров различаются',
};

function updateUnitContext(){
  const u = currentUnit();
  const el = $('#ctxUnits');
  if (!el) return;
  if (!u){ el.textContent = '—'; el.className = ''; return; }
  el.textContent = u === 'nm' ? 'нанометры' : u === 'index' ? 'каналы, не калибровано' : 'разные единицы';
  el.className = u === 'nm' ? '' : 'status--warn';
}

/* ===== проводник по рабочей папке =====

   Раньше список был плоским: все файлы всех папок сразу и полными путями.
   На сотне спектров он занимал экран целиком и оставлял графику полосу
   внизу. Теперь это проводник: в папку заходят, из папки выходят,
   файл переносят перетаскиванием. Любое действие идёт одновременно
   на диск и в Google Drive — то есть видно и в проводнике Windows. */

let browseDir = '';    // текущая папка, '' — корень рабочей папки
let folderIndex = [];  // [{path, where}] — в том числе пустые папки
let fbQuery = '';      // поиск идёт сразу по всем папкам
let fbNewFolder = false; // в списке открыта строка ввода имени новой папки
let fbNewName = '';      // введённое имя переживает перерисовку списка

const dirOf  = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const baseOf = (p) => (p.includes('/') ? p.slice(p.lastIndexOf('/') + 1) : p);
const inSub  = (p, dir) => dir === '' || p === dir || p.startsWith(dir + '/');

function fmtSize(b){
  if (b == null) return '';
  if (b < 1024) return b + ' Б';
  if (b < 1024 * 1024) return Math.round(b / 1024) + ' КБ';
  return (b / 1048576).toFixed(1).replace('.', ',') + ' МБ';
}

/* Подпапки текущей папки. Собираем и из списка папок, и из путей файлов:
   папка может быть только в облаке, а может — только на диске. */
function fbSubfolders(dir){
  const seen = new Map();
  const add = (p) => {
    if (!p || p === dir || !inSub(p, dir)) return;
    const name = (dir ? p.slice(dir.length + 1) : p).split('/')[0];
    const full = dir ? dir + '/' + name : name;
    if (!seen.has(full)) seen.set(full, { path: full, name });
  };
  folderIndex.forEach(f => add(f.path));
  serverIndex.forEach(f => add(dirOf(f.name)));

  for (const row of seen.values()){
    // Счёт по всему поддереву — как в свойствах папки в проводнике
    row.files = serverIndex.filter(f => inSub(dirOf(f.name), row.path)).length;
    const rec = folderIndex.find(f => f.path === row.path);
    row.where = rec ? rec.where : 'local';
    /* «Пусто» и «нет спектров» — разные вещи. В папке могут лежать отчёты
       или что-то ещё, чего в списке спектров не видно; удалить такую
       папку нельзя, и обещать удаление крестиком незачем. */
    row.empty = rec ? !!rec.empty : false;
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

const fbFilesIn = (dir) => serverIndex.filter(f => dirOf(f.name) === dir);

/* compact — только значок: на плитке папки рядом со счётчиком
   «13 спектров» подпись уже не помещается и вылезала за рамку */
function whereBadge(where, cached, compact){
  const t = (cls, icon, label, title) =>
    `<span class="badge ${cls}" title="${title}">` +
    `<svg class="i"><use href="#${icon}"/></svg>` +
    (compact ? `<span class="vh">${label}</span>` : label) + `</span>`;

  if (where === 'cloud') return cached
    ? t('badge--cloud', 'ic-cloud-check', 'кэш', 'Только в облаке, копия скачана')
    : t('badge--cloud', 'ic-cloud', 'облако', 'Только в облаке, скачается при открытии');
  if (where === 'both')  return t('badge--synced', 'ic-cloud-check', 'синхр.', 'На диске и в облаке');
  if (where === 'local') return t('badge--local', 'ic-disk', 'диск', 'Только на диске, в облако не загружен');
  return '';
}

function fbRenderCrumbs(){
  const parts = browseDir ? browseDir.split('/') : [];
  let acc = '';
  let html = `<button class="crumb fb-drop" data-nav="" data-drop=""${browseDir ? '' : ' aria-current="page"'}>${escHtml(workDirName)}</button>`;
  for (const p of parts){
    acc = acc ? acc + '/' + p : p;
    const last = acc === browseDir;
    html += `<span class="crumb__sep" aria-hidden="true"><svg class="i i--sm"><use href="#ic-chevron"/></svg></span>` +
      `<button class="crumb fb-drop" data-nav="${escHtml(acc)}" data-drop="${escHtml(acc)}"${last ? ' aria-current="page"' : ''}>${escHtml(p)}</button>`;
  }
  $('#fbCrumbs').innerHTML = html;
  $('#fbUp').disabled = !browseDir;
  $('#fbTargetName').textContent = browseDir ? baseOf(browseDir) : 'корень';
  $('#fbTargetName').title = browseDir || 'корень рабочей папки';
}

function fbRenderFolders(){
  const box = $('#fbFolders');
  if (fbQuery){ box.innerHTML = ''; box.hidden = true; return; }
  box.hidden = false;

  const rows = fbSubfolders(browseDir);
  if (!rows.length && !fbNewFolder){ box.innerHTML = ''; return; }

  box.innerHTML = (fbNewFolder ? fbNewFolderRow() : '') + rows.map(r => `
    <div class="fb-folder fb-drop" draggable="true" data-kind="folder" data-path="${escHtml(r.path)}" data-drop="${escHtml(r.path)}">
      <button class="fb-folder__open" data-nav="${escHtml(r.path)}" title="Открыть «${escHtml(r.path)}»">
        <svg class="fb-folder__ic" viewBox="0 0 16 16" aria-hidden="true"><use href="#ic-folder"/></svg>
        <span class="fb-folder__name">${escHtml(r.name)}</span>
        <span class="fb-folder__meta">
          <span class="fb-folder__count">${r.files ? r.files + ' спектр' + plural(r.files, '', 'а', 'ов') : (r.empty ? 'пусто' : 'нет спектров')}</span>
          ${whereBadge(r.where, false, true)}
        </span>
      </button>
      <button class="fb-folder__del danger" data-rmdir="${escHtml(r.path)}" title="Удалить папку со всем, что внутри" aria-label="Удалить папку ${escHtml(r.name)}"><svg class="i"><use href="#ic-x"/></svg></button>
    </div>`).join('');

  if (fbNewFolder) fbBindNewFolder(box);
}

/* ---- создание папки прямо в списке ----
   Electron не поддерживает window.prompt — вызов просто выбрасывает ошибку,
   из-за чего кнопка раньше молчала. Имя спрашиваем строкой в самом списке,
   как в проводнике: Enter создаёт, Esc отменяет. */

function fbNewFolderRow(){
  const where = browseDir ? `внутри «${browseDir}»` : 'в корне рабочей папки';
  return `
    <div class="fb-folder fb-folder--new">
      <svg class="fb-folder__ic" viewBox="0 0 16 16" aria-hidden="true"><use href="#ic-folder"/></svg>
      <span class="fb-folder__newbody">
        <input id="fbNewName" class="fb-folder__input" type="text" autocomplete="off" spellcheck="false"
               maxlength="80" placeholder="Имя новой папки" value="${escHtml(fbNewName)}"
               aria-label="Имя новой папки ${escHtml(where)}">
        <span id="fbNewErr" class="fb-folder__err" role="status" aria-live="polite">${escHtml(where)}</span>
      </span>
      <button class="fb-folder__newok" data-newfolder="ok">Создать</button>
      <button class="fb-folder__del" data-newfolder="cancel" title="Отмена (Esc)" aria-label="Отменить создание папки"><svg class="i"><use href="#ic-x"/></svg></button>
    </div>`;
}

function fbBindNewFolder(box){
  const input = box.querySelector('#fbNewName');
  if (!input) return;
  input.addEventListener('input', () => { fbNewName = input.value; });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter'){ e.preventDefault(); fbCreateFolder(input.value); }
    else if (e.key === 'Escape'){ e.preventDefault(); fbCloseNewFolder(); }
  });
  box.querySelector('[data-newfolder="ok"]').addEventListener('click', () => fbCreateFolder(input.value));
  box.querySelector('[data-newfolder="cancel"]').addEventListener('click', fbCloseNewFolder);
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
}

function fbCloseNewFolder(){
  if (!fbNewFolder) return;
  fbNewFolder = false;
  fbNewName = '';
  fbRenderFolders();
}

/* Electron оборачивает ошибку main-процесса:
   «Error invoking remote method 'spectra:mkdir': Error: Папка … уже есть».
   Пользователю нужен только сам текст. */
function ipcErrorText(err){
  let t = err && err.message ? String(err.message) : '';
  const mark = "': ";
  if (t.startsWith('Error invoking remote method')){
    const i = t.indexOf(mark);
    if (i > 0) t = t.slice(i + mark.length);
  }
  if (t.startsWith('Error: ')) t = t.slice(7);
  return t.trim();
}

/* Вопрос перед удалением папки называет, что именно исчезнет: «пусто» и
   «тридцать спектров и отчёт» — решения разной цены, и принимать второе
   вслепую человек не должен. Отменить удаление нечем: корзины нет. */
function fbRmdirQuestion(path, info){
  const parts = [];
  if (info.spectra) parts.push(info.spectra + ' спектр' + plural(info.spectra, '', 'а', 'ов'));
  if (info.onlyCloud) parts.push(info.onlyCloud + ' только в облаке');
  if (info.other) parts.push(info.other + ' друг' + plural(info.other, 'ой файл', 'их файла', 'их файлов'));
  if (info.dirs) parts.push(info.dirs + ' вложенн' + plural(info.dirs, 'ая папка', 'ые папки', 'ых папок'));

  if (!parts.length) return `Удалить пустую папку «${path}»?`;
  return `Удалить папку «${path}»?

Внутри: ${parts.join(', ')}.
Исчезнет и с диска, и из облака. Отменить нельзя.`;
}

function fbNewFolderError(text){
  const err = $('#fbNewErr');
  if (err){ err.textContent = text; err.classList.add('is-bad'); }
  $('#fbNewName')?.focus();
}

/* Enter и кнопка «Создать» ведут к одному вызову: без этого замка два
   быстрых нажатия отправляли два запроса, и второй падал ошибкой «папка
   уже есть» — о папке, которую сам же и создал первый. */
let fbCreating = false;

async function fbCreateFolder(raw){
  if (fbCreating) return;
  const name = String(raw || '').trim();
  if (!name) return fbNewFolderError('Введите имя папки');
  // те же ограничения, что и в main.js, но ответ виден сразу
  if (/[\\/:*?"<>|]/.test(name)) return fbNewFolderError('Нельзя использовать \\ / : * ? " < > |');

  fbCreating = true;
  try{
    const r = await window.api.mkdir(browseDir, name);
    fbNewFolder = false;
    fbNewName = '';
    await buildServerList();
    fbGoto(r.folder);
    /* Папка есть на диске — про облако говорим отдельно и в будущем
       времени: выгрузка туда только началась. */
    $('#srvUploadMsg').textContent = `Папка «${baseOf(r.folder)}» создана — перетащите сюда файлы` +
      (r.cloud === 'идёт' ? '. В Drive добавляется' : '');
  }catch(err){
    fbNewFolderError(ipcErrorText(err) || 'Не удалось создать папку');
  }finally{
    fbCreating = false;
  }
}

// 1 спектр, 2 спектра, 5 спектров
function plural(n, one, few, many){
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

function fbRenderFiles(){
  const box = $('#srvList');
  const q = fbQuery.toLowerCase();
  const rows = q
    ? serverIndex.filter(f => f.name.toLowerCase().includes(q)).slice(0, 300)
    : fbFilesIn(browseDir);

  if (!rows.length){
    box.innerHTML = q
      ? `<div class="empty"><svg class="i"><use href="#ic-search"/></svg><div>Ни одного спектра с «${escHtml(fbQuery)}» в имени.</div></div>`
      : (fbSubfolders(browseDir).length
          ? `<div class="empty empty--slim"><div>В этой папке только вложенные папки.</div></div>`
          : `<div class="empty"><svg class="i"><use href="#ic-folder-open"/></svg><div>Папка пуста.<br>Скопируйте сюда файлы кнопкой ниже или перетащите их из проводника.</div></div>`);
    return;
  }

  box.innerHTML = rows.map(f => {
    const short = baseOf(f.name);
    const open = dataSets.some(d => d.name === f.name);
    return `<div class="fb-row${open ? ' is-open' : ''}" draggable="true" data-kind="file" data-path="${escHtml(f.name)}">
      <input type="checkbox" class="srv-check" data-name="${escHtml(f.name)}"${open ? ' checked' : ''} aria-label="Открыть ${escHtml(short)}">
      <span class="fb-row__name" title="${escHtml(f.name)}">${escHtml(short)}</span>
      ${q && dirOf(f.name) ? `<span class="fb-row__dir" title="Папка">${escHtml(dirOf(f.name))}</span>` : ''}
      <span class="fb-row__size">${fmtSize(f.size)}</span>
      ${whereBadge(f.where, f.cached)}
      ${notePaths.has(f.name) ? `<span class="badge badge--note" title="Есть заметка"><svg class="i"><use href="#ic-note"/></svg></span>` : ''}
      <span class="fb-row__act">
        <button class="btnLoad" data-name="${escHtml(f.name)}" title="Скачать в кэш заранее" aria-label="Скачать ${escHtml(short)} в кэш"><svg class="i"><use href="#ic-cloud-down"/></svg></button>
        <button class="btnDelFile danger" data-name="${escHtml(f.name)}" title="Удалить файл" aria-label="Удалить ${escHtml(short)}"><svg class="i"><use href="#ic-x"/></svg></button>
      </span>
    </div>`;
  }).join('');
}

/* Спектр фона выбирается из папки, открытой в списке файлов, а не из всей
   рабочей папки: файлов там бывают десятки тысяч, и выбрать из такого
   списка нельзя. Уже выбранный фон из другой папки остаётся в списке. */
const BG_NAME_RE = /(^|[^a-zа-яё])(bg|bkg|bkgnd|background|noise|dark|фон|темнов|тёмнов)/i;
function bgFillSelect(){
  const sel = $('#bgSelect');
  if (!sel) return;
  const names = fbFilesIn(browseDir).map(f => f.name);
  if (bgName && !names.includes(bgName)) names.unshift(bgName);
  sel.innerHTML = `<option value="">${names.length ? '— фон не выбран —' : '— в этой папке нет спектров —'}</option>` +
    names.map(n => `<option value="${escHtml(n)}" title="${escHtml(n)}">${escHtml(dirOf(n) === browseDir ? baseOf(n) : n)}</option>`).join('');
  sel.value = bgName || '';
}

function fbRender(){
  fbRenderCrumbs();
  fbRenderFolders();
  fbRenderFiles();
  bgFillSelect();

  const here = fbFilesIn(browseDir).length;
  $('#srvInfo').textContent = fbQuery
    ? `Найдено: ${serverIndex.filter(f => f.name.toLowerCase().includes(fbQuery.toLowerCase())).length} из ${serverIndex.length}`
    : `Здесь: ${here} · всего: ${serverIndex.length}`;
}

function fbGoto(dir){
  browseDir = dir || '';
  fbRender();
}

async function buildServerList(){
  $('#srvList').textContent = 'Загрузка...';
  try{
    const listed = await apiList();
    serverIndex = listed.files;
    folderIndex = listed.folders;

    // Папку могли удалить снаружи, пока приложение открыто
    if (browseDir && !folderIndex.some(f => f.path === browseDir)
                  && !serverIndex.some(f => inSub(dirOf(f.name), browseDir))){
      browseDir = '';
    }

    await noteRefreshList();
    noteFillSelect();
    fbRender();

    bgFillSelect();
    const autoBG = fbFilesIn(browseDir).find(f => BG_NAME_RE.test(baseOf(f.name)));
    if (autoBG && !bgName){
      bgName=autoBG.name; bgFillSelect();
      if ($('#useBg').checked) await ensureServerCached(bgName);
    }

    if (window.__diagLog) window.__diagLog('✓ Stage 5: server list OK, файлов: ' + serverIndex.length);

  }catch(e){
    if (window.__diagLog) window.__diagLog('✗ Stage 5 FAILED (сервер): ' + (e && e.message ? e.message : e), '#c00');
    $('#srvList').innerHTML = `<div class="empty"><svg class="i"><use href="#ic-alert"/></svg><div>Не удалось прочитать список файлов.<br>${escHtml(String(e && e.message || e))}</div></div>`;
  }
}

/* ---- действия проводника (одна привязка на контейнер) ---- */

const fbBox = $('#fbrowse');

fbBox.addEventListener('click', async (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav){ fbGoto(nav.getAttribute('data-nav')); return; }

  const rm = e.target.closest('[data-rmdir]');
  if (rm){
    const p = rm.getAttribute('data-rmdir');
    let info;
    try{ info = await window.api.folderInfo(p); }
    catch(err){ alert(ipcErrorText(err) || 'Не удалось заглянуть в папку'); return; }
    if (!confirm(fbRmdirQuestion(p, info))) return;

    try{
      await window.api.rmdir(p);
      /* Спектры из удалённой папки держать открытыми нельзя: файлов
         больше нет, и любое обращение к ним упрётся в пустоту. */
      const inside = p + '/';
      const open = dataSets.filter(ds => ds.name.startsWith(inside)).map(ds => ds.name);
      open.forEach(removeDatasetByName);
      for (const n of Object.keys(serverCache)) if (n.startsWith(inside)) delete serverCache[n];
      if (bgName && bgName.startsWith(inside)){ bgName = null; $('#bgSelect').value = ''; }

      await buildServerList();
      await applyBackgroundIfAny();
      if (open.length) redraw();
      $('#srvUploadMsg').textContent = `Папка «${baseOf(p)}» удалена`;
    }catch(err){ alert(ipcErrorText(err) || 'Не удалось удалить папку'); }
    return;
  }

  const load = e.target.closest('.btnLoad');
  if (load){
    const name = load.getAttribute('data-name');
    load.disabled = true;
    try{ await ensureServerCached(name); await buildServerList(); }
    catch(err){ alert('Не удалось скачать файл: ' + (err && err.message || err)); }
    finally{ load.disabled = false; }
    return;
  }

  const del = e.target.closest('.btnDelFile');
  if (del){
    const name = del.getAttribute('data-name');
    if (!confirm(`Удалить файл «${name}»? Он исчезнет и с диска, и из облака.`)) return;
    try{
      await apiDeleteFile(name);
      removeDatasetByName(name);
      delete serverCache[name];
      if (bgName === name){ bgName = null; $('#bgSelect').value=''; }
      await buildServerList();
      await applyBackgroundIfAny();
      redraw();
    }catch(err){ alert('Не удалось удалить файл: ' + (err && err.message || err)); }
  }
});

fbBox.addEventListener('change', async (e) => {
  const chk = e.target.closest('.srv-check');
  if (!chk) return;
  const name = chk.getAttribute('data-name');
  if (chk.checked){
    await addServerDataset(name);
    // Заметка выбранного спектра открывается сама; вручную можно взять любую другую
    $('#noteFile').value = name;
    await noteLoad(name);
  } else {
    removeDatasetByName(name);
  }
  chk.closest('.fb-row')?.classList.toggle('is-open', chk.checked);
  await applyBackgroundIfAny();
  redraw();
});

$('#fbUp').addEventListener('click', () => fbGoto(dirOf(browseDir)));

$('#fbFilter').addEventListener('input', (e) => {
  fbQuery = e.target.value.trim();
  fbRender();
});

$('#fbNewFolder').addEventListener('click', () => {
  // Поиск скрывает список папок — строке ввода тогда негде появиться
  if (fbQuery){ fbQuery = ''; $('#fbFilter').value = ''; fbRender(); }
  if (fbNewFolder){ $('#fbNewName')?.focus(); return; }
  fbNewFolder = true;
  fbNewName = '';
  fbRenderFolders();
});

/* ---- панель источника сворачивается, когда спектр открыт ----
   Файловый список нужен, пока спектр выбирают; после этого экран
   принадлежит графику. Ручное решение пользователя запоминается
   и больше не переопределяется. */

const srcFold = $('#srcFold');
let srcFoldAuto = false;
let srcFoldManual = localStorage.getItem('srcFold') !== null;
if (srcFoldManual) srcFold.open = localStorage.getItem('srcFold') === 'open';

srcFold.addEventListener('toggle', () => {
  if (srcFoldAuto) {
    srcFoldAuto = false;
  } else {
    srcFoldManual = true;
    try { localStorage.setItem('srcFold', srcFold.open ? 'open' : 'closed'); } catch {}
  }
  // Plotly считает размер по контейнеру — после сворачивания нужен пересчёт
  const gd = $('#plot');
  if (window.Plotly && gd && gd.data) Plotly.Plots.resize(gd);
});

function autoFoldSource(){
  if (srcFoldManual) return;
  const want = dataSets.length === 0;
  if (srcFold.open === want) return;
  srcFoldAuto = true;
  srcFold.open = want;
}

// Backspace — на уровень выше, если фокус не в поле ввода
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Backspace' || !browseDir) return;
  const t = e.target;
  if (t && (t.matches('input, textarea, select') || t.isContentEditable)) return;
  e.preventDefault();
  fbGoto(dirOf(browseDir));
});

/* ---- перетаскивание ---- */

let fbDragging = null; // {kind, path}

fbBox.addEventListener('dragstart', (e) => {
  const src = e.target.closest('[data-kind]');
  if (!src) return;
  fbDragging = { kind: src.getAttribute('data-kind'), path: src.getAttribute('data-path') };
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', fbDragging.path);
  src.classList.add('is-dragging');
});

fbBox.addEventListener('dragend', (e) => {
  fbDragging = null;
  e.target.closest('[data-kind]')?.classList.remove('is-dragging');
  fbBox.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
});

/* Перенос запрещён, если это то же самое место или папка внутрь себя —
   подсветку в таких случаях не показываем, чтобы не обещать невозможного */
function canDrop(dest){
  if (!fbDragging) return true; // файлы из проводника Windows
  const { kind, path: p } = fbDragging;
  if (dirOf(p) === dest) return false;
  if (kind === 'folder' && (dest === p || dest.startsWith(p + '/'))) return false;
  return true;
}

fbBox.addEventListener('dragover', (e) => {
  const zone = e.target.closest('.fb-drop');
  const dest = zone ? zone.getAttribute('data-drop') : browseDir;
  if (!canDrop(dest)) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = fbDragging ? 'move' : 'copy';
  const mark = zone || fbBox;
  if (!mark.classList.contains('is-drop-target')){
    fbBox.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
    mark.classList.add('is-drop-target');
  }
});

fbBox.addEventListener('dragleave', (e) => {
  if (e.target === fbBox || !fbBox.contains(e.relatedTarget)){
    fbBox.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
    fbBox.classList.remove('is-drop-target');
  }
});

fbBox.addEventListener('drop', async (e) => {
  e.preventDefault();
  fbBox.querySelectorAll('.is-drop-target').forEach(el => el.classList.remove('is-drop-target'));
  fbBox.classList.remove('is-drop-target');

  const zone = e.target.closest('.fb-drop');
  const dest = zone ? zone.getAttribute('data-drop') : browseDir;

  // Файлы, притащенные из проводника Windows, копируем в текущую папку
  const dropped = e.dataTransfer.files;
  if (dropped && dropped.length){
    $('#srvUploadMsg').textContent = 'Копирование…';
    try{
      const res = await apiUpload(dropped, dest);
      $('#srvUploadMsg').textContent = res.saved.length ? `Скопировано: ${res.saved.length}` : 'Подходящих файлов нет';
      await buildServerList();
    }catch(err){ $('#srvUploadMsg').textContent = 'Ошибка копирования'; }
    return;
  }

  if (!fbDragging || !canDrop(dest)) return;
  const { kind, path: p } = fbDragging;
  fbDragging = null;

  try{
    const r = await apiMove(p, dest, kind);
    /* Открытый спектр не должен закрываться из-за переезда. У папки
       меняются пути всех спектров внутри, а не один: без этого открытый
       спектр остаётся под старым именем, галочка в списке с него слетает,
       и программа считает его открытым и закрытым разом. */
    let renamed = false;
    if (r.moved){
      const inside = p + '/';
      const remap = (n) => n === p ? r.moved : (n.startsWith(inside) ? r.moved + n.slice(p.length) : n);
      for (const ds of dataSets){
        const nn = remap(ds.name);
        if (nn !== ds.name){ ds.name = nn; renamed = true; }
      }
      for (const n of Object.keys(serverCache)){
        const nn = remap(n);
        if (nn !== n){ serverCache[nn] = serverCache[n]; delete serverCache[n]; }
      }
      if (bgName) bgName = remap(bgName);
    }
    await buildServerList();
    // Имя спектра стоит в подписи к кривой — рисунок надо обновить
    if (renamed) redraw();
    /* Переезд по диску мгновенен, в Drive — фоном. Говорим об этом прямо:
       иначе пауза перед сменой пометки «где лежит» читается как сбой. */
    $('#srvUploadMsg').textContent =
      `${kind === 'folder' ? 'Папка' : 'Файл'} «${baseOf(p)}» переехал${kind === 'folder' ? 'а' : ''} в «${dest ? baseOf(dest) : workDirName}»` +
      (r.cloud === 'идёт' ? '. В Drive переносится' : '');
  }catch(err){
    alert(err && err.message ? err.message : 'Не удалось перенести');
  }
});

/* Диск отвечает сразу, Drive догоняет фоном. Когда догнал — перерисовываем
   список: у файла или папки меняется пометка «где лежит». Говорим только о
   неудаче: удачу человек и так видит по пометке. */
if (window.api && window.api.onCloudDone){
  let cloudRedraw = null;
  window.api.onCloudDone((r) => {
    if (!r.ok) $('#srvUploadMsg').textContent = `${r.what}: не вышло — ${r.error}. На диске всё на месте`;
    /* Перечитываем список, только когда от этого что-то изменится: после
       удавшегося переноса или удаления он уже верен, а сборка его — это
       полсекунды работы. Об этом говорит сам ответ. */
    if (!r.refresh) return;
    // Перетащить могут несколько штук подряд — перерисовываем один раз
    clearTimeout(cloudRedraw);
    cloudRedraw = setTimeout(() => { buildServerList(); }, 400);
  });
}

async function ensureServerCached(name){
  if (serverCache[name]) return;
  const js = await apiGet(name);
  if (Array.isArray(js.x) || Array.isArray(js.y)) {
    serverCache[name] = { x: js.x ? Float64Array.from(js.x) : null, y: Float64Array.from(js.y || []), meta: js.meta || null };
  } else {
    serverCache[name] = { x: null, y: Float64Array.from(js.data || []), meta: js.meta || null };
  }
}

async function addServerDataset(name){
  await ensureServerCached(name);
  if (dataSets.some(d => d.name === name)) return;
  const cache = serverCache[name];
  const y = Array.from(cache.y);

  // Не всякий .txt рядом со спектрами — спектр: бывают README и описания
  if (!y.length){
    $('#srvInfo').textContent = `В «${name}» нет числовых данных — это не спектр`;
    const chk = document.querySelector(`.srv-check[data-name="${CSS.escape(name)}"]`);
    if (chk) chk.checked = false;
    return;
  }

  let x = (cache.x && cache.x.length === y.length) ? Array.from(cache.x) : Array.from({ length: y.length }, (_, i) => i);

  const ds = { name, x, xOrig: x.slice(), xRaw: x.slice(), y, isVisible: true, showE: true, meta: cache.meta || null };
  dataSets.push(ds);
  /* Поправка шкалы, снятая по лампе этого прибора, прикладывается сразу:
     она свойство спектрометра, а не отдельного файла. Что она приложена,
     видно в панели «Аппаратная функция». */
  maybeApplyDeviceCalib(ds);
  maybeApplyResponse(ds);
  deviceInfoRender();
}

function removeDatasetByName(name){
  const idx = dataSets.findIndex(d=>d.name===name);
  if (idx<0) return;
  dataSets.splice(idx,1);
  for (let i=peaks.length-1;i>=0;i--) if (peaks[i].ds===idx) peaks.splice(i,1);
  peaks.forEach(p=>{ if (p.ds>idx) p.ds--; });
  deviceInfoRender();
}

async function applyBackgroundIfAny(){
  const want = $('#useBg').checked && !!($('#bgSelect').value);
  bgName = $('#bgSelect').value || null;
  bgK = Number(($('#bgK').value || '1').replace(',', '.')) || 1.0;
  if (want && !serverCache[bgName]) { try { await ensureServerCached(bgName); } catch {} }
  const bg = (want && serverCache[bgName]) ? serverCache[bgName].y : null;

  dataSets.forEach(ds => {
    const baseX = ds.xOrig || ds.x;
    const y = ds.y;
    if (bg) {
      const n = Math.min(y.length, bg.length, baseX.length);
      const out = new Array(n);
      for (let i = 0; i < n; i++) {
        /* Фон — сырой спектр того же прибора: если сам спектр поделён на
           чувствительность, фон делится на тот же множитель. */
        const v = y[i] - bgK * bg[i] / ((ds.respFactor && ds.respFactor[i]) || 1);
        out[i] = Number.isFinite(v) ? v : 0;
      }
      ds.yEff = out; ds.x = baseX.slice(0, n);
    } else {
      const n = Math.min(y.length, baseX.length);
      ds.yEff = null; ds.x = baseX.slice(0, n);
    }
  });
}

$('#btnSrvUpload').addEventListener('click', async ()=>{
  const f = $('#srvUpload').files;
  if (!f || !f.length){ $('#srvUploadMsg').textContent='Выберите .txt, .xlsx, .raw8 или .rwd8'; return; }
  $('#srvUploadMsg').textContent='Копирование…';
  try{
    // Копируем в ту папку, что открыта в проводнике приложения
    const res = await apiUpload(f, browseDir);
    $('#srvUploadMsg').textContent = res.saved.length ? `Скопировано: ${res.saved.length}` : 'Подходящих файлов нет';
    await buildServerList();
  }catch(e){
    $('#srvUploadMsg').textContent='Ошибка копирования';
  }
});

/* ===== UI binds ===== */

/* Панели показываются только в своём режиме. Раньше энергетический график
   и его переключатели занимали 480 пикселей во всех режимах, включая тот,
   где энергетической шкалы не существует. */
function applyModeVisibility(){
  const isLines  = currentMode === 'lines';
  const isPeaks  = currentMode === 'peaks';
  const isRatio  = currentMode === 'ratio' || currentMode === 'transmission';

  const show = (sel, on) => { const el = $(sel); if (el) el.style.display = on ? '' : 'none'; };

  show('#linesPanel', isLines);
  show('#refPanel', isLines);
  show('#peaksBlock', isPeaks);
  show('#roiPresets', isPeaks);
  show('#ratioPanel', isRatio);
  // Энергетическая шкала осмысленна только после калибровки в режиме пиков
  show('#energyToggles', isPeaks && !!calib);

  /* Ввод под графиком принадлежит режиму. «Пик в канале» в режиме линий
     оставался видимым и молча ничего не делал — самый заметный контрол
     рядом со спектром был мёртвым. Теперь на его месте стоит то, что
     в этом режиме и нужно: метка на заданной длине волны. */
  show('#peakEntry', isPeaks);
  show('#markEntry', isLines);
}

$('#modeSel').addEventListener('change', () => {
  currentMode = $('#modeSel').value;
  ratioRange = null; transRange = null; pendingMolecular = null;

  applyModeVisibility();

  if (currentMode === 'ratio')      $('#ratioInfo').textContent = 'Режим отношения: кликните две точки на графике.';
  else if (currentMode === 'transmission') $('#ratioInfo').textContent = 'Режим пропускания: включите ровно 2 спектра.';
  else if (currentMode === 'peaks') $('#ratioInfo').textContent = 'Режим пиков / ROI.';

  redraw();
});

$('#srvRefresh').addEventListener('click', buildServerList);

/* ===== папка со спектрами ===== */
let workDirName = 'Спектры';   // корневая метка в хлебных крошках проводника

async function showDirPath(){
  try{
    const { dir } = await window.api.getDir();
    const el = $('#dirPath');
    workDirName = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
    el.textContent = workDirName;
    el.title = dir;   // полный путь в подсказке, в шапке только последний сегмент
    if ($('#fbCrumbs')) fbRenderCrumbs();
  }catch(e){ $('#dirPath').textContent = '—'; }
}
async function chooseDir(){
  try{
    const res = await window.api.chooseDir();
    if (res.canceled) return;
    // Папка сменилась — прежние данные из старой папки больше не актуальны
    serverCache = Object.create(null);
    bgName = null; $('#bgSelect').value = '';
    browseDir = ''; fbQuery = ''; $('#fbFilter').value = '';
    await showDirPath();
    await buildServerList();
    await refreshPresetSelect();
    await refreshMarksSelect();
  }catch(e){ alert('Не удалось сменить папку'); }
}
$('#dirChoose').addEventListener('click', chooseDir);
$('#dirOpen').addEventListener('click', ()=> window.api.openDir());
if (window.api.onChooseDir) window.api.onChooseDir(chooseDir);

/* ===== Заметки к спектрам ===== */

let notePaths = new Set();     // у каких файлов есть заметка — для пометок в списке
let noteCurrent = null;        // какой файл сейчас открыт в поле заметки

async function noteRefreshList(){
  try{
    const r = await window.notes.list();
    notePaths = new Set(r.paths || []);
  }catch{ notePaths = new Set(); }
}

// Заполняем выбор файлов; сохраняем текущий, если он ещё в списке
function noteFillSelect(){
  const sel = $('#noteFile');
  const prev = sel.value;
  const opts = serverIndex.map(f =>
    `<option value="${f.name}">${notePaths.has(f.name) ? '📝 ' : ''}${f.name}</option>`
  ).join('');
  sel.innerHTML = '<option value="">— выберите спектр —</option>' + opts;
  if (prev && serverIndex.some(f => f.name === prev)) sel.value = prev;
}

async function noteLoad(filePath){
  const ta = $('#noteText');
  const msg = $('#noteMsg');
  noteCurrent = filePath || null;

  if (!filePath){
    ta.value = '';
    ta.disabled = true;
    msg.textContent = '';
    return;
  }
  ta.disabled = false;
  try{
    const r = await window.notes.get(filePath);
    ta.value = r.text || '';
    msg.textContent = r.updated ? 'изменено ' + new Date(r.updated).toLocaleString('ru') : 'заметки нет';
    msg.style.color = 'var(--ink-3)';
  }catch(e){
    ta.value = '';
    msg.textContent = 'не удалось прочитать заметку';
    msg.style.color = 'var(--danger)';
  }
}

const noteSave = debounce(async ()=>{
  if (!noteCurrent) return;
  const msg = $('#noteMsg');
  const text = $('#noteText').value;
  try{
    const r = await window.notes.set(noteCurrent, text);
    if (text.trim()) notePaths.add(noteCurrent); else notePaths.delete(noteCurrent);
    msg.style.color = r.syncWarning ? '#b8860b' : '#0a7';
    msg.textContent = r.syncWarning ? 'сохранено локально, облако: ' + r.syncWarning : 'сохранено';
    noteFillSelect();
    $('#noteFile').value = noteCurrent;
  }catch(e){
    msg.style.color = 'var(--danger)';
    msg.textContent = 'ошибка сохранения';
  }
}, 700);

$('#noteFile').addEventListener('change', e => noteLoad(e.target.value));
$('#noteText').addEventListener('input', ()=>{
  $('#noteMsg').style.color = 'var(--ink-3)';
  $('#noteMsg').textContent = 'печатаю…';
  noteSave();
});

/* ===== Google Drive ===== */

function gdBytes(n){
  if (!n) return '0';
  const u = ['Б','КБ','МБ','ГБ'];
  let i = 0, v = n;
  while (v >= 1024 && i < u.length-1){ v /= 1024; i++; }
  return v.toFixed(i ? 1 : 0) + ' ' + u[i];
}

async function gdRefreshStatus(){
  const el = $('#gdStatus');
  let st;
  try { st = await window.gdrive.status(); }
  catch(e){ el.textContent = 'недоступно'; return; }

  const signed = st.signedIn;
  $('#gdSignIn').style.display  = signed ? 'none' : '';
  $('#gdSignOut').style.display = signed ? '' : 'none';
  $('#gdSync').style.display    = signed ? '' : 'none';
  /* Кнопка добавления папки видна всегда: копия в рабочую папку идёт
     и без входа в Google, а выгрузка просто не начнётся — о чём она и
     скажет. Прятать действие, которое работает, незачем. */
  $('#gdClearCache').style.display = signed ? '' : 'none';

  if (!st.hasCredentials){
    el.style.color = 'var(--danger)';
    el.textContent = 'облако не настроено в этой версии программы';
    $('#gdSignIn').disabled = true;
    return;
  }
  $('#gdSignIn').disabled = false;

  if (!signed){
    el.style.color = 'var(--ink-3)';
    el.textContent = 'не подключён';
    return;
  }

  el.style.color = 'var(--ink-3)';
  const parts = [];
  if (st.user) parts.push(st.user);
  parts.push(`файлов в облаке: ${st.files}`);
  if (st.cacheCount) parts.push(`кэш: ${st.cacheCount} (${gdBytes(st.cacheBytes)})`);
  if (st.syncedAt) parts.push('обновлено ' + new Date(st.syncedAt).toLocaleString('ru'));
  if (st.warning) parts.push('⚠ ' + st.warning);
  el.textContent = parts.join(' · ');
}

$('#gdSignIn').addEventListener('click', async ()=>{
  const el = $('#gdStatus');
  el.style.color = 'var(--ink-3)';
  el.textContent = 'откройте браузер и подтвердите доступ…';
  const r = await window.gdrive.signIn();
  if (!r.ok){
    el.style.color = 'var(--danger)';
    el.textContent = r.error;
    return;
  }
  await gdRefreshStatus();
  await buildServerList();
});

$('#gdSignOut').addEventListener('click', async ()=>{
  if (!confirm('Отключить Google Drive? Скачанные файлы останутся в кэше.')) return;
  await window.gdrive.signOut();
  serverCache = Object.create(null);
  await gdRefreshStatus();
  await buildServerList();
});

/* Перечень Drive идёт страницами по тысяче файлов и занимает секунды.
   Кнопка возвращается сразу, ход и конец приходят событиями — иначе
   нажатие выглядит как повисшее окно. */
$('#gdSync').addEventListener('click', async ()=>{
  const el = $('#gdStatus');
  const r = await window.gdrive.sync();
  if (!r.ok){ el.style.color = 'var(--danger)'; el.textContent = r.error; return; }
  el.style.color = 'var(--ink-2)';
  el.textContent = r.started ? 'обновление списка…' : 'обновление уже идёт';
});

if (window.gdrive && window.gdrive.onListProgress){
  window.gdrive.onListProgress(p => {
    $('#gdStatus').textContent = `обновление списка: найдено ${p.count}`;
  });
}

if (window.gdrive && window.gdrive.onSyncDone){
  window.gdrive.onSyncDone(async (r) => {
    const el = $('#gdStatus');
    if (!r.ok){ el.style.color = 'var(--danger)'; el.textContent = r.error; return; }
    await buildServerList();
    await gdRefreshStatus();
  });
}

/* Добавление папки. Ответ приходит сразу после копии на диск —
   выгрузка в Drive к этому времени только началась и идёт в фоне, о ней
   сообщат onProgress и onUploadDone. Поэтому здесь говорим про копию, а
   не про облако: обещать «загружено», пока ничего не загружено, нельзя. */
$('#gdUpload').addEventListener('click', async ()=>{
  const prog = $('#gdProgress');
  prog.textContent = 'выбор папки…';
  const r = await window.gdrive.uploadFolder();
  if (r.canceled){ prog.textContent = ''; return; }
  if (!r.ok){ prog.style.color = 'var(--danger)'; prog.textContent = r.error; return; }

  prog.style.color = 'var(--ink-2)';
  const parts = [];
  if (r.inside) parts.push('папка уже в рабочей');
  else parts.push(`в рабочую папку «${r.folder}»: ${r.copied} ${plural(r.copied, 'файл', 'файла', 'файлов')}`);
  if (r.skipped) parts.push(`уже было: ${r.skipped}`);
  if (r.other) parts.push(`не спектры, пропущено: ${r.other}`);
  if (r.errors && r.errors.length) parts.push(`ошибок: ${r.errors.length}`);
  parts.push(r.upload === 'идёт' ? 'выгрузка в Drive пошла' : 'в Drive не выгружается: ' + r.upload);
  prog.textContent = parts.join(', ');

  // Файлы уже на диске — показываем их, не дожидаясь облака
  await buildServerList();
  await gdRefreshStatus();
});

$('#gdClearCache').addEventListener('click', async ()=>{
  if (!confirm('Удалить локальные копии облачных файлов? Они скачаются заново при открытии.')) return;
  await window.gdrive.clearCache();
  serverCache = Object.create(null);
  await gdRefreshStatus();
});

if (window.gdrive && window.gdrive.onProgress){
  window.gdrive.onProgress(p => {
    $('#gdProgress').textContent = `Выгрузка в Drive: ${p.done} из ${p.total}` +
      (p.current && p.current.path ? ` — ${p.current.path}` : '');
  });
}
/* Фоновая выгрузка закончилась — говорим чем, и обновляем список: у файлов
   меняется пометка «где лежит», а её человек как раз и проверяет. */
if (window.gdrive && window.gdrive.onUploadDone){
  window.gdrive.onUploadDone(async (r) => {
    const prog = $('#gdProgress');
    if (!r.ok){
      prog.style.color = 'var(--danger)';
      prog.textContent = 'Выгрузка в Drive не удалась: ' + r.error;
      return;
    }
    prog.style.color = 'var(--ink-2)';
    const parts = [`Выгружено в Drive: ${r.uploaded}`];
    if (r.skipped) parts.push(`уже было: ${r.skipped}`);
    if (r.errors && r.errors.length) parts.push(`ошибок: ${r.errors.length}`);
    prog.textContent = parts.join(', ');
    await gdRefreshStatus();
    await buildServerList();
  });
}
// Смена режима тёмнового тока: кэш и уже открытые файлы Avantes надо перечитать
$('#raw8Dark').addEventListener('change', async ()=>{
  const raw8Names = Object.keys(serverCache).filter(n => AVANTES_RE.test(n));
  raw8Names.forEach(n => { delete serverCache[n]; });
  const open = dataSets.filter(d => AVANTES_RE.test(d.name)).map(d => d.name);
  open.forEach(removeDatasetByName);
  for (const n of open){ try { await addServerDataset(n); } catch {} }
  await applyBackgroundIfAny();
  redraw();
});

$('#useBg').addEventListener('change', async ()=>{
  const on=$('#useBg').checked; $('#bgSelect').disabled=!on; $('#bgK').disabled=!on;
  await applyBackgroundIfAny(); redraw();
});
$('#bgSelect').addEventListener('change', async (e)=>{ bgName=e.target.value||null; await applyBackgroundIfAny(); redraw(); });
$('#bgK').addEventListener('input', debounce(async ()=>{ await applyBackgroundIfAny(); redraw(); },150));

$('#fInput').addEventListener('change', async (e)=>{
  for (const f of e.target.files){
    const baseName = f.name;

    // Бинарный формат Avantes — разбирается в главном процессе
    if (AVANTES_RE.test(baseName)){
      try{
        const bytes = new Uint8Array(await f.arrayBuffer());
        const r = await window.api.parseRaw8(bytes, { subtractDark: raw8SubtractDark(), name: baseName });
        if (!r.ok){ alert(`${baseName}: ${r.error}`); continue; }
        if (dataSets.some(d => d.name === baseName)) continue;
        const ds = { name: baseName, x: r.x, xOrig: r.x.slice(), xRaw: r.x.slice(), y: r.y,
                     isVisible: true, showE: true, meta: r.meta };
        dataSets.push(ds);
        maybeApplyDeviceCalib(ds);
        maybeApplyResponse(ds);
        deviceInfoRender();
      }catch(err){ alert(`Не удалось прочитать ${baseName}`); }
      continue;
    }

    let text, xmeta = null;
    if (XLSX_RE.test(baseName)){
      try {
        const r = await window.api.parseXlsx(new Uint8Array(await f.arrayBuffer()));
        if (!r.ok){ alert(`${baseName}: ${r.error}`); continue; }
        text = r.text; xmeta = r.meta || null;
      } catch(err){ alert(`Не удалось прочитать ${baseName}`); continue; }
    } else {
      try { text = await readFileSmart(f); }
      catch(err){ alert(`Не удалось прочитать ${baseName}`); continue; }
    }
    if (xmeta){
      /* Книга — один спектр; серийный номер из шапки AvaSoft даёт прибор,
         а с ним поправку шкалы и чувствительность, как у .raw8. */
      const tr = parseTxtMulti(text)[0];
      if (!tr || !tr.y.length){ alert(`В ${baseName} нет чисел`); continue; }
      if (dataSets.some(d => d.name === baseName)) continue;
      const ds = { name: baseName, x: tr.x, xOrig: tr.x.slice(), xRaw: tr.x.slice(), y: tr.y,
                   isVisible: true, showE: true, meta: xmeta };
      dataSets.push(ds);
      if (xmeta.spectrometer){ maybeApplyDeviceCalib(ds); maybeApplyResponse(ds); deviceInfoRender(); }
      continue;
    }
    const traces = parseTxtMulti(text);
    if (!traces.length || !traces.some(t=>t.y.length)){ alert(`В ${baseName} нет чисел`); continue; }
    for (const tr of traces){
      const name = baseName.replace(/\.txt$/i,'') + (tr.suffix||'') + '.txt';
      if (dataSets.some(d => d.name === name)) continue;
      if (!tr.y.length) continue;
      const xArr = (tr.x.length === tr.y.length && tr.x.length > 0)
        ? tr.x : Array.from({length: tr.y.length}, (_, i) => i);
      dataSets.push({ name, x: xArr, xOrig: xArr.slice(), y: tr.y, isVisible: true, showE: true });
    }
  }
  await applyBackgroundIfAny(); redraw();
});

$('#smoothW').addEventListener('input', debounce(redraw,150));
$('#snapMin').addEventListener('change', redraw);
$('#clearBtn').addEventListener('click', ()=>{
  // В режиме анализа линий на графике стоят метки, а не пики —
  // кнопка убирает то, что пользователь реально видит.
  const hadPeaks = peaks.length > 0;
  const hadMarks = lineMarks.length > 0;

  if (!hadPeaks && !hadMarks){
    $('#fInfo').textContent = 'Нечего очищать';
    return;
  }

  if (currentMode === 'lines' && hadMarks){
    if (!confirm(`Удалить все метки (${lineMarks.length})? Сохранённая разметка не тронется, отменить можно по Ctrl+Z.`)) return;
    snapshotMarks('удаление всех меток');
    lineMarks = []; marksDirty = true; calibFromMarks = null; $('#lmCalibInfo').textContent = '';
    currentMarksLabel = null; $('#marksLabel').value = '';
    updateMarksOnly();   // метки живут в layout.shapes, redraw их не чистит
    drawLineMarksTable();
  }

  peaks.length=0; calib=null; energyCursorX=null; ratioRange=null; transRange=null;
  $('#ratioInfo').textContent = currentMode === 'ratio' ? 'Режим отношения: кликните две точки.' : 'Режим пиков / ROI.';
  redraw();
});
$('#addPeak').addEventListener('click', ()=>{
  const ch = Number($('#manualCh').value);
  if (!Number.isFinite(ch)) return;
  addPeakForAll(Math.round(ch));
});

/* Метка по числу — единственный путь к основному действию без мыши, и
   заодно единственный способ попасть точно: прицелиться курсором в 588.995
   на графике шириной в пятьсот нанометров нельзя. */
function addMarkAtLambda(){
  const inp = $('#manualLambda');
  const v = Number(String(inp.value).replace(',', '.'));
  const hint = $('#linesHint');
  if (!Number.isFinite(v) || v <= 0){ hint.textContent = 'Укажите длину волны числом.'; inp.focus(); return; }

  const ds = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  if (!ds){ hint.textContent = 'Сначала откройте спектр.'; return; }

  const lo = ds.x[0], hi = ds.x[ds.x.length - 1];
  if (v < lo || v > hi){
    hint.textContent = `${v} вне диапазона спектра (${lo.toFixed(1)}–${hi.toFixed(1)}).`;
    inp.focus();
    return;
  }

  if (lineSubMode === 'molecular' && !pendingMolecular){
    pendingMolecular = { ds_name: ds.name, x1: v };
    hint.textContent = `Молекулярная: первая граница ${v}. Введите вторую и нажмите «Поставить».`;
    updateMarksOnly();
  } else if (lineSubMode === 'molecular'){
    const x1 = Math.min(pendingMolecular.x1, v), x2 = Math.max(pendingMolecular.x1, v);
    pendingMolecular = null;
    addLineMark({ type:'molecular', ds_name: ds.name, x1, x2 });
    hint.textContent = `Полоса добавлена: [${x1.toFixed(2)}; ${x2.toFixed(2)}].`;
  } else {
    addLineMark({ type:'atomic', ds_name: ds.name, x1: v });
    hint.textContent = `Метка добавлена: x = ${v}.`;
  }
  inp.value = '';
  inp.focus();
}

$('#addMarkAt').addEventListener('click', addMarkAtLambda);
$('#manualLambda').addEventListener('keydown', (e)=>{
  if (e.key === 'Enter'){ e.preventDefault(); addMarkAtLambda(); }
});
$('#logY').addEventListener('change', redraw);

/* ===== Lines (анализ линий) ===== */
$('#lineSubMode').addEventListener('change', ()=>{
  lineSubMode = $('#lineSubMode').value;
  pendingMolecular = null;
  $('#linesHint').textContent = (lineSubMode === 'atomic')
    ? 'Кликните по графику, чтобы поставить вертикальную метку.'
    : 'Кликните две точки, чтобы выделить молекулярный диапазон.';
});

$('#lmSpread').addEventListener('click', spreadMarksToAll);
$('#lmShowAll').addEventListener('click', ()=>{ lineMarks.forEach(m=>m.visible=true); updateMarksOnly(); drawLineMarksTable(); });
$('#lmHideAll').addEventListener('click', ()=>{ lineMarks.forEach(m=>m.visible=false); updateMarksOnly(); drawLineMarksTable(); });
$('#lmClearAll').addEventListener('click', ()=>{
  if(!lineMarks.length) return;
  // Тот же текст, что у кнопки очистки над графиком: одно действие — одна формулировка
  if(!confirm(`Удалить все метки (${lineMarks.length})? Сохранённая разметка не тронется, отменить можно по Ctrl+Z.`)) return;
  snapshotMarks('удаление всех меток');
  lineMarks = []; marksDirty = true; calibFromMarks = null; $('#lmCalibInfo').textContent = '';
  currentMarksLabel = null; $('#marksLabel').value = '';
  updateMarksOnly();
  drawLineMarksTable();
});

$('#lmUndo').addEventListener('click', undoMarks);

/* Ctrl+Z ловим на всём окне, но не отбираем его у полей ввода:
   в поле «Заметки» отмена должна вернуть текст, а не разметку. */
document.addEventListener('keydown', (e) => {
  if (!(e.key === 'z' || e.key === 'Z' || e.key === 'я' || e.key === 'Я')) return;
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  if (undoMarks()) e.preventDefault();
});

/* Перенос меток текущего спектра на остальные открытые.

   Отождествление делают один раз, а измеряют на каждом спектре серии:
   именно так сравнивают по высоте факела, по току, по давлению. */
function spreadMarksToAll(){
  const msg = $('#lmSpreadMsg');
  const src = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  if (!src){ msg.textContent = 'Не открыт ни один спектр'; return; }

  const targets = dataSets.filter(d => d !== src);
  if (!targets.length){ msg.textContent = 'Открыт только один спектр — переносить некуда'; return; }

  const own = lineMarks.filter(m => m.ds_name === src.name && Number.isFinite(m.x1));
  if (!own.length){ msg.textContent = `У спектра «${reportShort(src.name)}» нет меток`; return; }

  snapshotMarks('перенос меток на все спектры');
  marksDirty = true;
  let copied = 0, outside = 0, already = 0;
  for (const to of targets){
    const lo = to.x[0], hi = to.x[to.x.length - 1];
    for (const m of own){
      if (m.x1 < lo || m.x1 > hi){ outside++; continue; }
      if (lineMarks.some(o => o.ds_name === to.name && o.element === m.element &&
                              Math.abs(Number(o.x1) - Number(m.x1)) < 0.005)){ already++; continue; }
      addLineMark({ ...m, id: undefined, ds_name: to.name, color: m.color });
      copied++;
    }
  }

  updateMarksOnly();
  drawLineMarksTable();
  msg.textContent = `Перенесено ${copied} на ${targets.length} спектр(ов)` +
    (already ? `, уже было ${already}` : '') +
    (outside ? `, вне диапазона ${outside}` : '');
}

/* Справочная длина волны из текста источника — запасной путь, когда модель
   не заполнила поле. Берём число, похожее на длину волны и стоящее не дальше
   5 нм от наблюдаемой: «Aki=6.4e6» и «с. 227» под это не подходят. */
function refFromSource(src, observed){
  let best = null;
  for (const m of String(src).matchAll(/\b(\d{2,4}[.,]\d{1,4})\b/g)){
    const v = Number(m[1].replace(',', '.'));
    if (!Number.isFinite(v)) continue;
    if (Math.abs(v - observed) > 5) continue;
    if (best == null || Math.abs(v - observed) < Math.abs(best - observed)) best = v;
  }
  return best;
}

function addLineMark(opts){
  const id = 'm_' + Date.now().toString(36) + Math.random().toString(36).slice(2,5);
  const color = markColors[lineMarks.length % markColors.length];
  const m = {
    id,
    type: opts.type,
    ds_name: opts.ds_name || (dataSets[0]?.name || ''),
    x1: opts.x1,
    x2: opts.x2 ?? null,
    element: opts.element || '',
    lambda_real: opts.lambda_real || '',
    notes: opts.notes || '',
    visible: opts.visible !== false,
    color: opts.color || color
  };
  lineMarks.push(m);
  marksDirty = true;

  /* Отрисовка не должна рушить учёт. Метка уже в списке, и если перерисовка
     упадёт, вызывающий обязан всё равно узнать её идентификатор — иначе
     метка остаётся на спектре навсегда: clear_marks удаляет только те,
     чьи id он запомнил, а запомнить их он не успевает. Именно так ошибка
     в рисовании обернулась неудаляемыми метками. Сбой показываем в консоли,
     но состояние данных сохраняем целым. */
  try {
    updateMarksOnly();
    drawLineMarksTable();
  } catch (e) {
    console.error('Метка добавлена, но перерисовать её не удалось:', e);
  }
  return m;
}

function removeLineMark(id){
  const i = lineMarks.findIndex(m=>m.id===id);
  if (i>=0){
    snapshotMarks('удаление метки');
    lineMarks.splice(i,1);
    marksDirty = true;
    updateMarksOnly();
    drawLineMarksTable();
  }
}

/* ===== отмена разрушительных операций =====

   Разметка из десятков линий — часы работы, и подтверждение её не спасает:
   на пятидесятой метке «да» нажимается не глядя. Поэтому у каждой операции,
   стирающей разметку целиком, есть путь назад.

   Храним снимки, а не обратные операции. Метка — простой объект, снимок
   стоит копейки, а обратную операцию для «загрузить чужую разметку»
   пришлось бы выводить отдельно, и она всё равно свелась бы к снимку. */
const UNDO_DEPTH = 10;
let marksUndo = [];
let marksDirty = false;      // есть ли несохранённые изменения

function snapshotMarks(what){
  marksUndo.push({
    what,
    marks: lineMarks.map(m => ({ ...m })),
    label: currentMarksLabel,
    dirty: marksDirty,
  });
  if (marksUndo.length > UNDO_DEPTH) marksUndo.shift();
  updateUndoUI();
}

function undoMarks(){
  const s = marksUndo.pop();
  if (!s) return false;
  lineMarks = s.marks;
  currentMarksLabel = s.label;
  marksDirty = s.dirty;
  const lbl = $('#marksLabel');
  if (lbl) lbl.value = s.label || '';
  calibFromMarks = null;
  $('#lmCalibInfo').textContent = '';
  updateMarksOnly();
  drawLineMarksTable();
  updateUndoUI();
  const msg = $('#lmSpreadMsg');
  if (msg){
    msg.textContent = `Отменено: ${s.what}. Меток: ${lineMarks.length}`;
    msg.className = 'status status--ok';
    setTimeout(() => { msg.textContent = ''; msg.className = 'status'; }, 4000);
  }
  return true;
}

function updateUndoUI(){
  const b = $('#lmUndo');
  if (!b) return;
  b.disabled = !marksUndo.length;
  b.title = marksUndo.length
    ? `Вернуть разметку до операции «${marksUndo[marksUndo.length-1].what}» (Ctrl+Z). Шагов назад: ${marksUndo.length}`
    : 'Отменять нечего';
}

/* Спрашиваем только когда есть что терять: подтверждение на пустом месте
   обесценивает подтверждение там, где оно нужно. */
function confirmLoseMarks(action){
  if (!lineMarks.length || !marksDirty) return true;
  return confirm(
    `${action}\n\n` +
    `Несохранённых меток: ${lineMarks.length}. ` +
    (currentMarksLabel
      ? `Текущая разметка «${currentMarksLabel}» изменена и не сохранена.`
      : 'Эта разметка ещё ни разу не сохранялась.') +
    `\n\nОтменить действие можно будет по Ctrl+Z.`
  );
}

/* ---- Интенсивность меток и сортировка ---- */
let marksSortMode = 'wavelength';   // 'wavelength' | 'intensity' | 'element' | 'lambda_real' | 'type'
let marksSortDir  = 1;               // 1 = по возрастанию, -1 = по убыванию

function findIndexNearX(xs, target){
  if (!xs || !xs.length || !Number.isFinite(target)) return -1;
  let lo = 0, hi = xs.length - 1;
  if (target <= xs[lo]) return lo;
  if (target >= xs[hi]) return hi;
  while (hi - lo > 1){
    const m = (lo + hi) >> 1;
    if (xs[m] < target) lo = m; else hi = m;
  }
  return Math.abs(xs[lo] - target) < Math.abs(xs[hi] - target) ? lo : hi;
}

function computeMarkIntensity(mark){
  // Подходящий датасет: сначала по ds_name, потом первый видимый
  let ds = mark.ds_name ? dataSets.find(d => d.name === mark.ds_name && d.isVisible) : null;
  if (!ds) ds = dataSets.find(d => d.isVisible);
  if (!ds) return 0;

  const xs = ds.x;
  const ys = ds.ySmooth || ds.yEff || ds.y;
  if (!xs || !ys || xs.length < 4) return 0;

  if (mark.type === 'atomic'){
    if (!Number.isFinite(mark.x1)) return 0;
    const halfWin = 0.5; // нм
    const ic = findIndexNearX(xs, mark.x1);
    if (ic < 0) return 0;
    let L = ic, R = ic;
    while (L > 0 && (mark.x1 - xs[L - 1]) <= halfWin) L--;
    while (R < xs.length - 1 && (xs[R + 1] - mark.x1) <= halfWin) R++;
    if (R - L < 3){
      // окно очень узкое — просто превышение над средним краёв
      return Math.max(0, ys[ic] - 0.5*(ys[Math.max(0,ic-1)] + ys[Math.min(xs.length-1, ic+1)]));
    }
    // Линейный фон через крайние 20% точек с каждой стороны
    const w = Math.max(1, Math.floor((R - L) * 0.2));
    let Sx=0, Sy=0, Sxx=0, Sxy=0, n=0;
    for (let i = L; i <= L + w; i++){ Sx += i; Sy += ys[i]; Sxx += i*i; Sxy += i*ys[i]; n++; }
    for (let i = R - w; i <= R; i++){ Sx += i; Sy += ys[i]; Sxx += i*i; Sxy += i*ys[i]; n++; }
    const det = n*Sxx - Sx*Sx || 1;
    const slope = (n*Sxy - Sx*Sy) / det;
    const intercept = (Sy - slope*Sx) / n;
    // Площадь линии (трапеции, нм·counts) — нужна для Больцман-плота
    const aOf = (i) => ys[i] - (slope*i + intercept);
    let area = 0, maxAbove = 0, peakX = xs[L], iPeak = L;
    for (let i = L; i < R; i++){
      const x0=xs[i], x1=xs[i+1];
      const a0 = aOf(i), a1 = aOf(i+1);
      // высоты считаем по индексной базе (как и раньше), площадь — по реальной шкале X
      area += 0.5 * (Math.max(0,a0) + Math.max(0,a1)) * (x1 - x0);
      if (a0 > maxAbove){ maxAbove = a0; peakX = x0; iPeak = i; }
    }
    {
      const aR = aOf(R);
      if (aR > maxAbove){ maxAbove = aR; peakX = xs[R]; iPeak = R; }
    }
    mark._area = Math.max(0, area);
    mark._peakAbove = Math.max(0, maxAbove);
    mark._peakX = peakX;
    mark._fwhm = maxAbove > 0 ? fwhmAt(xs, aOf, L, R, iPeak) : null;
    /* У меток автопоиска площадь — подгонкой контура, заданного при поиске
       (bzLineFit): сумма в окне у слабых линий забирает соседей. */
    mark._areaFit = null;
    if (mark.bz && mark.bz.fitW > 0){
      const f = bzLineFit(xs, ys, mark.x1, mark.bz.fitW, mark.bz.fitEta || 0, apparNoise(ys));
      mark._areaFit = f.ok ? f.area : null;
    }
    return maxAbove;
  } else if (mark.type === 'molecular'){
    if (!Number.isFinite(mark.x1) || !Number.isFinite(mark.x2)) return 0;
    const iL = findIndexNearX(xs, Math.min(mark.x1, mark.x2));
    const iR = findIndexNearX(xs, Math.max(mark.x1, mark.x2));
    if (iL < 0 || iR < 0 || iR <= iL) return 0;
    /* База строится по опорным окнам СНАРУЖИ выделения, по нижнему квартилю.

       Раньше брались крайние 10 % точек ВНУТРИ полосы, и это давало нули.
       Полоса с деградацией в фиолетовую сторону отмечается «от хвоста до
       канта», то есть кант оказывается ровно на границе выделения. Опорная
       точка попадала на вершину канта, прямая проходила поверх всей полосы,
       и интеграл (y − база) обнулялся. В отчёте у CN — самой сильной полосы
       спектра — стояла площадь 0 на всех трёх спектрах.

       Снаружи лежит подложка, ради которой база и нужна. Уровень берём
       по нижнему квартилю окна, а не по среднему: соседняя линия, попавшая
       в опорное окно, тогда не задирает базу. Окно не уже 2 нм — на узком
       окне у крутого канта оценка снова уезжает. */
    const step = (xs[xs.length-1] - xs[0]) / (xs.length - 1) || 1;
    const w = Math.max(8, Math.round(2 / Math.abs(step)), Math.round((iR - iL) * 0.15));

    const anchor = (from, to) => {
      const v = [];
      for (let i = Math.max(0, from); i <= Math.min(xs.length - 1, to); i++) v.push(ys[i]);
      if (!v.length) return null;
      v.sort((a, b) => a - b);
      return {
        y: v[Math.floor(v.length * 0.25)],
        x: (xs[Math.max(0, from)] + xs[Math.min(xs.length - 1, to)]) / 2,
      };
    };

    const aL = iL > 0 ? anchor(iL - w, iL - 1) : null;
    const aR = iR < xs.length - 1 ? anchor(iR + 1, iR + w) : null;

    let slope, intercept;
    if (aL && aR && aR.x !== aL.x){
      slope = (aR.y - aL.y) / (aR.x - aL.x);
      intercept = aL.y - slope * aL.x;
    } else {
      // Полоса у самого края спектра: опереться можно только на одну сторону
      const only = aL || aR;
      slope = 0;
      intercept = only ? only.y : 0;
    }
    const bg = (X)=> slope*X + intercept;
    // Интеграл (y - bg) методом трапеций по реальной шкале X (нм·counts)
    const aOf = (i) => ys[i] - bg(xs[i]);
    let area = 0, peakAbove = 0, peakX = xs[iL], iPeak = iL;
    for (let i = iL; i < iR; i++){
      const x0=xs[i], x1=xs[i+1];
      const a0 = aOf(i), a1 = aOf(i+1);
      area += 0.5 * (a0 + a1) * (x1 - x0);
      if (a0 > peakAbove){ peakAbove = a0; peakX = x0; iPeak = i; }
    }
    {
      const aR = aOf(iR);
      if (aR > peakAbove){ peakAbove = aR; peakX = xs[iR]; iPeak = iR; }
    }
    mark._area = Math.max(0, area);                       // нм·counts (интеграл над базой)
    mark._peakAbove = Math.max(0, peakAbove);              // амплитуда пика над базой
    mark._peakX = peakX;
    mark._fwhm = peakAbove > 0 ? fwhmAt(xs, aOf, iL, iR, iPeak) : null;
    mark._bgSlope = slope; mark._bgIntercept = intercept;
    // Для молекулярных меток "интенсивность" = интеграл (нм·counts)
    return mark._area;
  }
  return 0;
}

function recomputeMarkIntensities(){
  if (!lineMarks.length) return;
  let maxAbs = 0;
  lineMarks.forEach(m => {
    m._iAbs = computeMarkIntensity(m);
    if (m._iAbs > maxAbs) maxAbs = m._iAbs;
  });
  lineMarks.forEach(m => {
    m._iRel = maxAbs > 0 ? m._iAbs / maxAbs : 0;
  });
}

function getSortedMarkIndices(){
  const idxs = lineMarks.map((_, i) => i);
  const cmpNum = (a, b) => (a||0) - (b||0);
  const cmpStr = (a, b) => String(a||'').localeCompare(String(b||''), undefined, {numeric:true, sensitivity:'base'});
  idxs.sort((ia, ib) => {
    const a = lineMarks[ia], b = lineMarks[ib];
    let r = 0;
    switch (marksSortMode){
      case 'wavelength':   r = cmpNum(a.x1, b.x1); break;
      case 'intensity':    r = cmpNum(a._iAbs, b._iAbs); break;
      case 'element':      r = cmpStr(a.element, b.element); break;
      case 'lambda_real':  r = cmpNum(parseFloat(String(a.lambda_real).replace(',','.')), parseFloat(String(b.lambda_real).replace(',','.'))); break;
      case 'type':         r = cmpStr(a.type, b.type); break;
      default:             r = cmpNum(a.x1, b.x1);
    }
    return marksSortDir * r;
  });
  return idxs;
}

/* Раньше жила на window: обработчик задавался строкой onclick= внутри
   innerHTML, и достать её иначе было неоткуда. Теперь клик ловится
   делегированием, и глобальная переменная не нужна. */
function sortMarksBy(mode){
  if (marksSortMode === mode) marksSortDir = -marksSortDir;
  else { marksSortMode = mode; marksSortDir = (mode === 'intensity') ? -1 : 1; }
  drawLineMarksTable();
}

/* ===== OVERLAY: табличные канты молекулярных систем и атомные группы ===== */
const OVERLAYS = {
  // Молекулярные системы
  /* NO γ сверены с Пирсом–Гейдоном (с. 237–238) 12.10.2026: полосы
     двухкантовые, здесь один кант из пары. Было 232.83 «(1,2)» (такого канта
     в книге нет), 252.46 «(1,4)» (это (2,5)), 263.34 «(1,5)», 271.06 и 283.53. */
  no_gamma: { name:'NO γ (A→X)', color:'#9c27b0', kind:'mol', lines:[
    {label:'(1,0)', lambda:215.49}, {label:'(0,0)', lambda:226.94},
    {label:'(0,1)', lambda:236.33}, {label:'(0,2)', lambda:247.09}, {label:'(2,5)', lambda:252.36},
    {label:'(0,3)', lambda:258.72}, {label:'(1,5)', lambda:267.14}, {label:'(0,4)', lambda:271.32},
    {label:'(0,5)', lambda:284.98}
  ]},
  oh_ax: { name:'OH (A→X)', color:'#1976d2', kind:'mol', lines:[
    {label:'(1,0)', lambda:281.13}, {label:'(0,0)', lambda:306.36},
    {label:'(1,1)', lambda:312.22}, {label:'(2,2)', lambda:318.55}
  ]},
  nh_ax: { name:'NH (A→X)', color:'#388e3c', kind:'mol', lines:[
    {label:'(1,0)', lambda:304.5}, {label:'(0,0)', lambda:336.0}, {label:'(1,1)', lambda:337.0}
  ]},
  n2_sps: { name:'N₂ SPS (C→B)', color:'#d84315', kind:'mol', lines:[
    {label:'(2,0)', lambda:297.68}, {label:'(2,1)', lambda:313.60}, {label:'(1,0)', lambda:315.93},
    {label:'(0,0)', lambda:337.13}, {label:'(2,3)', lambda:350.05}, {label:'(1,2)', lambda:353.67},
    {label:'(0,1)', lambda:357.69}, {label:'(2,4)', lambda:371.05}, {label:'(1,3)', lambda:375.54},
    {label:'(0,2)', lambda:380.49}, {label:'(1,4)', lambda:399.84}, {label:'(0,3)', lambda:405.94},
    {label:'(1,5)', lambda:426.97}, {label:'(0,4)', lambda:434.36}, {label:'(0,5)', lambda:466.73}   // (0,5) — по Пирсу, с. 219 (было 464.74 — рядом полоса (4,10), 464.94)
  ]},
  n2p_fns: { name:'N₂⁺ FNS (B→X)', color:'#00838f', kind:'mol', lines:[
    {label:'(1,0)', lambda:358.21}, {label:'(0,0)', lambda:391.44},
    {label:'(0,1)', lambda:427.81}, {label:'(0,2)', lambda:470.92}, {label:'(0,3)', lambda:522.81}
  ]},
  cn_violet: { name:'CN violet (B→X)', color:'#5e35b1', kind:'mol', lines:[
    {label:'(1,0)', lambda:359.04}, {label:'(4,4)', lambda:385.09}, {label:'(3,3)', lambda:385.47},   // (4,4) — по Пирсу, с. 104 (было 384.78)
    {label:'(2,2)', lambda:386.19}, {label:'(1,1)', lambda:387.14}, {label:'(0,0)', lambda:388.34},
    {label:'(2,3)', lambda:418.10}, {label:'(1,2)', lambda:419.72}, {label:'(0,1)', lambda:421.60}
  ]},
  /* CN red — по Пирсу, с. 103 (Davis, Phillips 1963), сверено со сканом
     12.10.2026; у (2,0) — главный кант R₂. Прежние значения 542.0 … 818.8
     были сдвинуты на ~30 нм и источника не имели. */
  cn_red: { name:'CN red (A→X)', color:'#c62828', kind:'mol', lines:[
    {label:'(6,0)', lambda:512.96}, {label:'(5,0)', lambda:560.69},
    {label:'(4,0)', lambda:619.20}, {label:'(3,0)', lambda:692.58}, {label:'(2,0)', lambda:787.27}
  ]},
  c2_swan: { name:'C₂ Swan (d→a)', color:'#2e7d32', kind:'mol', lines:[
    {label:'(2,1)', lambda:471.52}, {label:'(1,0)', lambda:473.71},
    {label:'(3,3)', lambda:507.06}, {label:'(2,2)', lambda:509.75}, {label:'(1,1)', lambda:512.93},   // (3,3) в книге нет — кант по списку massiveOES (контур при 300 K), было 506.99
    {label:'(0,0)', lambda:516.52}, {label:'(1,2)', lambda:558.55}, {label:'(0,1)', lambda:563.55}
  ]},
  ch_ax: { name:'CH (A→X / B→X)', color:'#6a1b9a', kind:'mol', lines:[
    {label:'CH B-X (0,0)', lambda:388.9}, {label:'CH A-X (0,0)', lambda:431.42}
  ]},

  // Атомные группы
  /* Аргон. Список пополнен из NIST ASD (Ar I, воздушные длины волн,
     A ≥ 5·10⁵ с⁻¹, 350–930 нм, тесные пары слиты). Прежний короткий
     список «главных» линий не покрывал переходы с высоких уровней,
     и в спектре СВЧ-факела оставался неподписанным весь участок
     540–580 нм: 549.6, 555.9, 560.7, 565.1, 574.0 нм — все Ar I. */
  ar_i: { name:'Ar', color:'#e65100', kind:'atom', lines:[
    {label:'357.23', lambda:357.230}, {label:'360.65', lambda:360.652}, {label:'364.98', lambda:364.983}, {label:'383.47', lambda:383.468},
    {label:'415.86', lambda:415.859}, {label:'418.19', lambda:418.188}, {label:'419.10', lambda:419.103}, {label:'419.83', lambda:419.832},
    {label:'420.07', lambda:420.067}, {label:'425.94', lambda:425.936}, {label:'427.22', lambda:427.217}, {label:'433.36', lambda:433.356},
    {label:'451.07', lambda:451.073}, {label:'476.87', lambda:476.867}, {label:'487.63', lambda:487.626}, {label:'488.79', lambda:488.795},
    {label:'489.47', lambda:489.469}, {label:'505.65', lambda:505.653}, {label:'515.14', lambda:515.139}, {label:'516.23', lambda:516.229},
    {label:'518.77', lambda:518.775}, {label:'519.41', lambda:519.405}, {label:'522.13', lambda:522.127}, {label:'525.28', lambda:525.279},
    {label:'542.14', lambda:542.135}, {label:'549.21', lambda:549.208}, {label:'549.59', lambda:549.587}, {label:'555.87', lambda:555.870},
    {label:'557.25', lambda:557.254}, {label:'560.67', lambda:560.673}, {label:'565.07', lambda:565.070}, {label:'570.09', lambda:570.087},
    {label:'573.95', lambda:573.952}, {label:'583.43', lambda:583.426}, {label:'588.26', lambda:588.262}, {label:'588.86', lambda:588.858},
    {label:'591.21', lambda:591.208}, {label:'592.88', lambda:592.881}, {label:'597.16', lambda:597.160}, {label:'602.51', lambda:602.515},
    {label:'603.21', lambda:603.213}, {label:'604.32', lambda:604.322}, {label:'609.88', lambda:609.880}, {label:'610.56', lambda:610.563},
    {label:'614.54', lambda:614.544}, {label:'615.52', lambda:615.524}, {label:'617.02', lambda:617.017}, {label:'617.31', lambda:617.310},
    {label:'621.59', lambda:621.594}, {label:'629.69', lambda:629.687}, {label:'630.77', lambda:630.766}, {label:'636.49', lambda:636.489},
    {label:'641.63', lambda:641.631}, {label:'666.07', lambda:666.068}, {label:'675.28', lambda:675.283}, {label:'687.13', lambda:687.129},
    {label:'693.77', lambda:693.766}, {label:'696.54', lambda:696.543}, {label:'699.22', lambda:699.221}, {label:'703.03', lambda:703.025},
    {label:'706.72', lambda:706.722}, {label:'706.87', lambda:706.874}, {label:'712.58', lambda:712.582}, {label:'714.70', lambda:714.704},
    {label:'715.88', lambda:715.884}, {label:'720.70', lambda:720.698}, {label:'727.29', lambda:727.294}, {label:'731.17', lambda:731.172},
    {label:'731.60', lambda:731.601}, {label:'735.08', lambda:735.081}, {label:'735.33', lambda:735.329}, {label:'737.21', lambda:737.212},
    {label:'738.40', lambda:738.398}, {label:'739.30', lambda:739.298}, {label:'743.54', lambda:743.537}, {label:'750.39', lambda:750.387},
    {label:'751.47', lambda:751.465}, {label:'763.51', lambda:763.511}, {label:'772.42', lambda:772.421}, {label:'789.11', lambda:789.107},
    {label:'794.82', lambda:794.818}, {label:'800.62', lambda:800.616}, {label:'801.48', lambda:801.479}, {label:'804.61', lambda:804.612},
    {label:'805.33', lambda:805.331}, {label:'810.37', lambda:810.369}, {label:'811.53', lambda:811.531}, {label:'826.45', lambda:826.452},
    {label:'840.82', lambda:840.821}, {label:'842.46', lambda:842.465}, {label:'852.14', lambda:852.144}, {label:'860.58', lambda:860.578},
    {label:'862.05', lambda:862.046}, {label:'866.79', lambda:866.794}, {label:'876.17', lambda:876.169}, {label:'907.54', lambda:907.539},
    {label:'912.30', lambda:912.297}, {label:'919.46', lambda:919.464}, {label:'922.45', lambda:922.450}, {label:'929.15', lambda:929.153}
  ]},
  ar_ii: { name:'Ar⁺', color:'#bf360c', kind:'atom', lines:[
    {label:'434.81', lambda:434.806}, {label:'454.50', lambda:454.505}, {label:'457.94', lambda:457.935},
    {label:'460.96', lambda:460.957}, {label:'472.69', lambda:472.687}, {label:'476.49', lambda:476.486},
    {label:'480.60', lambda:480.602}, {label:'487.99', lambda:487.986}, {label:'488.00', lambda:488.000}
  ]},
  h_balmer: { name:'H, серия Бальмера', color:'#0d47a1', kind:'atom', lines:[
    {label:'Hε', lambda:397.007}, {label:'Hδ', lambda:410.174}, {label:'Hγ', lambda:434.047},
    {label:'Hβ', lambda:486.135}, {label:'Hα', lambda:656.279}
  ]},
  na_d: { name:'Na', color:'#f9a825', kind:'atom', lines:[
    {label:'Na 330.2', lambda:330.237}, {label:'Na 330.3', lambda:330.298},
    {label:'Na 568.3', lambda:568.266}, {label:'Na 568.8', lambda:568.821},
    {label:'Na D2', lambda:588.995}, {label:'Na D1', lambda:589.592},
    {label:'Na 615.4', lambda:615.423}, {label:'Na 616.0', lambda:615.972}
  ]},
  o_i: { name:'O', color:'#1565c0', kind:'atom', lines:[
    {label:'O 615.7', lambda:615.668}, {label:'O 645.4', lambda:645.36},
    {label:'O 700.2', lambda:700.19},
    {label:'O 777.2', lambda:777.194}, {label:'O 777.4', lambda:777.417}, {label:'O 777.5', lambda:777.539},
    {label:'O 844.6', lambda:844.636}, {label:'O 926.6', lambda:926.598}
  ]},
  n_i: { name:'N', color:'#33691e', kind:'atom', lines:[
    {label:'N 742.36', lambda:742.364}, {label:'N 744.23', lambda:744.230}, {label:'N 746.83', lambda:746.831},
    {label:'N 818.49', lambda:818.487}, {label:'N 821.63', lambda:821.634}, {label:'N 868.34', lambda:868.340}
  ]},
  he_i: { name:'He', color:'#ad1457', kind:'atom', lines:[
    {label:'He 388.9', lambda:388.865}, {label:'He 447.1', lambda:447.148}, {label:'He 471.3', lambda:471.314},
    {label:'He 492.2', lambda:492.193}, {label:'He 501.6', lambda:501.568}, {label:'He 587.6', lambda:587.562},
    {label:'He 667.8', lambda:667.815}, {label:'He 706.5', lambda:706.519}, {label:'He 728.1', lambda:728.135}
  ]},
  cu_i: { name:'Cu', color:'#b71c1c', kind:'atom', lines:[
    {label:'Cu 324.8', lambda:324.754}, {label:'Cu 327.4', lambda:327.396},
    {label:'Cu 510.6', lambda:510.554}, {label:'Cu 515.3', lambda:515.324}, {label:'Cu 521.8', lambda:521.820}
  ]},
  hg_i: { name:'Hg (лампы)', color:'#37474f', kind:'atom', lines:[
    {label:'Hg 253.7', lambda:253.652}, {label:'Hg 296.7', lambda:296.728}, {label:'Hg 313.2', lambda:313.155},
    {label:'Hg 365.0', lambda:365.015}, {label:'Hg 404.7', lambda:404.656}, {label:'Hg 435.8', lambda:435.833},
    {label:'Hg 546.1', lambda:546.074}, {label:'Hg 577.0', lambda:576.960}, {label:'Hg 579.1', lambda:579.066}
  ]}
};

const overlayEnabled = {};
Object.keys(OVERLAYS).forEach(k => overlayEnabled[k] = false);
let overlayHideLabels = false;

function buildOverlayUI(){
  const grid = $('#overlayGrid');
  if (!grid) return;
  let html = '';
  Object.entries(OVERLAYS).forEach(([id, ov]) => {
    const dot = `<span style="display:inline-block;width:10px;height:10px;background:${ov.color};border-radius:50%;margin-right:4px;vertical-align:middle"></span>`;
    html += `<label style="white-space:nowrap;cursor:pointer">
      <input type="checkbox" data-ov-id="${id}" ${overlayEnabled[id]?'checked':''}>
      ${dot}${ov.name} <span style="color:#888;font-size:11px">(${ov.lines.length})</span>
    </label>`;
  });
  grid.innerHTML = html;
  grid.onchange = (ev) => {
    const t = ev.target;
    const id = t.dataset?.ovId;
    if (!id) return;
    overlayEnabled[id] = !!t.checked;
    updateMarksOnly();
  };
}

function buildOverlayShapesAndAnnotations(){
  const shapes = [], annotations = [];
  // Чтобы подписи разных групп не перекрывались, разводим их по уровням y в paper-координатах
  let levelIdx = 0;
  const levels = [1.00, 1.035, 1.07, 1.105, 1.14];
  Object.entries(OVERLAYS).forEach(([id, ov]) => {
    if (!overlayEnabled[id]) return;
    const yLabel = levels[levelIdx % levels.length];
    levelIdx++;
    const dash = (ov.kind === 'mol') ? 'dash' : 'dot';
    const w = (ov.kind === 'mol') ? 1 : 1;
    ov.lines.forEach(line => {
      if (!Number.isFinite(line.lambda)) return;
      shapes.push({
        type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: line.lambda, x1: line.lambda, y0: 0, y1: 1,
        line:{ width: w, color: ov.color, dash }
      });
      if (!overlayHideLabels){
        annotations.push({
          x: line.lambda, y: yLabel, xref:'x', yref:'paper',
          xanchor:'left', yanchor:'bottom',
          showarrow:false, text: ` ${line.label}`,
          font:{ size:10, color: ov.color }
        });
      }
    });
  });
  const st = buildStarLayerShapes();
  shapes.push(...st.shapes);
  annotations.push(...st.annotations);
  return { shapes, annotations };
}

/* ===== Режим «Звёзды» =====

   Отдельный режим программы для занятий по спектрам звёзд. Вместо рабочей
   папки — свои спектры (Солнце TSIS-1 и звёзды Пиклза из
   data/Звёзды/для-программы), вместо отчёта и пакетного анализа — линии
   элементов и температура по кривой Планка. Открытые спектры и метки у
   каждого режима свои: переключение прячет спектры плазмы и возвращает
   их обратно, ничего не закрывая.

   В основной версии режим скрыт: переключателя нет, сохранённый с прошлого
   раза выбор «Звёзд» не действует. Включается ключом запуска --stars
   (npm run stars). */
const STARS_ENABLED = !!(window.starLines && window.starLines.enabled);
let appMode = 'plasma';
const appStash = { plasma: null, stars: null };
let refPanelHome = null;   // где панель справочников стоит в «Плазме»
const APP_SUB = {
  plasma: 'оптическая эмиссионная спектроскопия плазмы',
  stars: 'спектры Солнца и звёзд: состав и температура',
};
const starsActive = () => appMode === 'stars';

function setAppMode(mode){
  mode = mode === 'stars' && STARS_ENABLED ? 'stars' : 'plasma';
  if (mode !== appMode){
    appStash[appMode] = {
      dataSets: dataSets.splice(0), peaks: peaks.splice(0),
      lineMarks, label: currentMarksLabel, undo: marksUndo, dirty: marksDirty,
      nist: { elements: $('#nistElements').value, tol: $('#nistTol').value },
    };
    /* В «Звёздах» в поле NIST сразу стоят элементы звёздных атмосфер и
       узкий допуск: метка стоит в дне впадины, и ±0.3 нм плазменного
       режима набрали бы десятки чужих линий. Свои значения у каждого
       режима сохраняются при переключении. */
    const st = appStash[mode] || { dataSets: [], peaks: [], lineMarks: [], label: null, undo: [], dirty: false,
      nist: mode === 'stars' ? { elements: NIST_STAR_ELEMENTS, tol: String(NIST_STAR_TOL) } : null };
    appStash[mode] = null;
    dataSets.push(...st.dataSets);
    peaks.push(...st.peaks);
    lineMarks = st.lineMarks; currentMarksLabel = st.label; marksUndo = st.undo; marksDirty = st.dirty;
    if (st.nist){ $('#nistElements').value = st.nist.elements; $('#nistTol').value = st.nist.tol; }
    $('#nistResults').innerHTML = ''; $('#nistMsg').textContent = '';
    pendingMolecular = null; calibFromMarks = null;
    appMode = mode;
  }
  /* Справочники в «Звёздах» — сразу под линиями и температурой: ответ на
     щелчок по впадине должен быть виден, не прокручивая окно. */
  const ref = $('#refPanel');
  if (ref){
    if (!refPanelHome) refPanelHome = { parent: ref.parentNode, next: ref.nextSibling };
    if (mode === 'stars') $('#starsTools').after(ref);
    else refPanelHome.parent.insertBefore(ref, refPanelHome.next);
  }
  document.body.dataset.app = mode;
  try { localStorage.setItem('appMode', mode); } catch {}
  document.querySelectorAll('[data-app-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.appMode === mode)));
  const sub = $('#appSub'); if (sub) sub.textContent = APP_SUB[mode];
  /* Линии и метки рисуются только в режиме анализа линий — в «Звёздах»
     другого и не нужно, поэтому выбор режима графика там спрятан. */
  if (mode === 'stars' && currentMode !== 'lines'){
    $('#modeSel').value = 'lines'; currentMode = 'lines'; ratioRange = null; transRange = null;
  }
  /* Щелчок в «Звёздах» засчитывается в любом месте графика, а не только в
     20 пикселях от кривой: над впадиной кривой рядом нет — она внизу. */
  layoutCh.hoverdistance = mode === 'stars' ? 2000 : 20;   // −1 («без предела») scattergl не понимает
  applyModeVisibility();
  const lbl = $('#marksLabel'); if (lbl) lbl.value = currentMarksLabel || '';
  drawSlots(); drawLineMarksTable(); updateUndoUI(); deviceInfoRender();
  if (mode === 'plasma') fbRenderFiles();
  redraw();
  updateMarksOnly();
  Plotly.relayout('plot', { 'xaxis.autorange': true, 'yaxis.autorange': true });
  if (mode === 'stars') starsEnter();
}

/* ----- список спектров ----- */

const starsUi = { items: null };

/* «04 A0V, 9600 K.txt» → имя набора «A0V, 9600 K», подпись «A0V». */
function starItemInfo(it){
  const rest = it.file.replace(/^\d+\s+/, '').replace(/\.txt$/i, '');
  const sun = /^Солнце/.test(rest);
  return { name: rest, title: sun ? 'Солнце' : rest.split(',')[0], kind: sun ? 'sun' : 'star' };
}

async function starsEnter(){
  await starLayerLoad();
  buildStarLayerUI();
  if (!starsUi.items){
    const msg = $('#starsListMsg');
    let res;
    try { res = await window.starLines.list(); } catch (e) { res = { ok: false, error: String(e.message || e) }; }
    if (!res || !res.ok){ if (msg) msg.textContent = 'Спектры не прочитались: ' + (res && res.error || 'нет ответа'); return; }
    starsUi.items = res.items;
    if (msg) msg.textContent = '';
  }
  starsRenderList();
  /* С пустым графиком начинать незачем: первым открывается Солнце. */
  if (!dataSets.length && starsUi.items.length) await starsToggle(starsUi.items[0].file);
}

function starsRenderList(){
  const host = $('#starsList');
  if (!host || !starsUi.items) return;
  host.innerHTML = starsUi.items.map(it => {
    const inf = starItemInfo(it);
    const open = dataSets.some(d => d.name === inf.name);
    const t = it.teff ? `<span class="stars-t">${fmtTemp(it.teff, true)} K</span>` : '';
    return `<button type="button" data-star-file="${escHtml(it.file)}" aria-pressed="${open}"
      title="${escHtml(inf.name)}${it.teff ? `: эффективная температура ${fmtTemp(it.teff, true)} K` : ''}">${escHtml(inf.title)} ${t}</button>`;
  }).join('');
  const ans = $('#starsAnswer');
  if (ans) ans.hidden = !dataSets.some(d => d.riddle);
}

async function starsToggle(file){
  const it = (starsUi.items || []).find(i => i.file === file);
  if (!it) return;
  const inf = starItemInfo(it);
  let added = false;
  if (dataSets.some(d => d.name === inf.name)){
    removeDatasetByName(inf.name);
  } else {
    const res = await window.starLines.read(file);
    if (!res || !res.ok){ $('#starsListMsg').textContent = `${inf.title}: ${res && res.error || 'не прочитался'}`; return; }
    const tr = parseTxtMulti(res.text)[0];
    if (!tr || !tr.y.length){ $('#starsListMsg').textContent = `${inf.title}: в файле нет чисел`; return; }
    dataSets.push({ name: inf.name, x: tr.x, xOrig: tr.x.slice(), y: tr.y, isVisible: true, showE: true,
                    starTeff: it.teff, starKind: inf.kind, starTitle: inf.title });
    /* Только что открытый спектр — тот, о котором сейчас спросят «какая
       у него температура»: он и становится выбранным для кривой Планка. */
    bb.dsName = inf.name;
    added = true;
  }
  starsRenderList();
  if (added && bb.show) bbRunFit(false); else redraw();
  if (dataSets.length === 1) Plotly.relayout('plot', { 'xaxis.autorange': true, 'yaxis.autorange': true });
}

/* ----- «Угадай звезду» -----

   Последняя загадка практики: звезда открывается под именем «Загадка», без
   класса и без температуры по каталогу (кривая Планка подбирается, но
   эффективную температуру не называет), а кнопка «Ответ» раскрывает её.
   Звезда выбирается случайно среди закрытых, кроме Солнца. */
const RIDDLE_NAME = 'Загадка';

async function starsRiddle(){
  const msg = $('#starsRiddleMsg');
  const old = dataSets.find(d => d.riddle);
  if (old) removeDatasetByName(old.name);
  const pool = (starsUi.items || []).filter(it => starItemInfo(it).kind === 'star' && !dataSets.some(d => d.name === starItemInfo(it).name)
    && !(old && old.riddle.file === it.file));
  if (!pool.length){ msg.textContent = 'Все звёзды уже открыты — закройте какие-нибудь'; redraw(); return; }
  const it = pool[Math.floor(Math.random() * pool.length)];
  const res = await window.starLines.read(it.file);
  const tr = res && res.ok ? parseTxtMulti(res.text)[0] : null;
  if (!tr || !tr.y.length){ msg.textContent = 'Спектр не прочитался'; return; }
  const inf = starItemInfo(it);
  dataSets.push({ name: RIDDLE_NAME, x: tr.x, xOrig: tr.x.slice(), y: tr.y, isVisible: true, showE: true,
                  starTeff: null, starKind: 'star', starTitle: RIDDLE_NAME,
                  riddle: { file: it.file, name: inf.name, title: inf.title, teff: it.teff } });
  bb.dsName = RIDDLE_NAME;
  msg.textContent = 'Какого класса эта звезда? Подсказки — линии водорода, полосы TiO, максимум кривой Планка.';
  starsRenderList();
  if (bb.show) bbRunFit(false); else redraw();
  Plotly.relayout('plot', { 'xaxis.autorange': true, 'yaxis.autorange': true });
}

function starsRiddleAnswer(){
  const ds = dataSets.find(d => d.riddle);
  if (!ds) return;
  const r = ds.riddle;
  delete ds.riddle;
  ds.name = r.name; ds.starTitle = r.title; ds.starTeff = r.teff;
  if (bb.dsName === RIDDLE_NAME) bb.dsName = r.name;
  $('#starsRiddleMsg').textContent = `Это ${r.title}${r.teff ? `, эффективная температура ${fmtTemp(r.teff, true)} K` : ''}.`;
  starsRenderList();
  if (bb.show) bbRunFit(false); else redraw();
}

/* 5636 → «5 640» (до 10 K), 39811 → «39 800». Точнее подбор и не даёт. */
function fmtTemp(T, exact){
  const r = exact ? Math.round(T) : T >= 10000 ? Math.round(T / 100) * 100 : Math.round(T / 10) * 10;
  return r.toLocaleString('ru-RU');
}

/* Подпись оси Y: у Солнца — настоящие единицы, у звёзд — относительный поток. */
function starsYTitle(){
  const kinds = new Set(dataSets.filter(d => d.isVisible !== false).map(d => d.starKind));
  if (kinds.size === 1 && kinds.has('sun')) return 'Облучённость, Вт/(м²·нм)';
  if (kinds.size === 1 && kinds.has('star')) return 'Поток, отн. ед.';
  return 'Поток излучения (Солнце — Вт/(м²·нм), звёзды — отн. ед.)';
}

/* ===== Линии Солнца и звёзд =====

   На спектре Солнца тысячи тёмных линий, и угадать по одной длине волны,
   чья она, нельзя: в ±0.05 нм от любой точки найдётся десяток линий
   разных элементов из NIST. Так и ошибается опознание по базе: в атласе
   BASS2000 оно отдаёт железу Hδ, самую широкую линию на участке
   (Pietrow 2026, arXiv:2602.20101). Чья линия — решают по
   тому, какие линии при температуре Солнца должны быть сильными, и по
   тому, стоят ли на своих местах остальные линии того же элемента.

   Эту работу для Солнца сделали Мур, Миннарт и Хаутгаст (NBS Monograph 61,
   1966): около 24 тысяч линий, у трёх четвертей — элемент. Слой берёт
   выверенную оцифровку их таблицы (lines/solar-moore1966.json, сборка —
   scripts/stars/build-solar-lines.js): по линии на 0.05 нм, 4954 линии
   337–733 нм (дальше оцифровка не идёт, хотя в книге — до 877 нм),
   у каждой — эквивалентная ширина.

   Линии идут через весь график, как метки: так впадина и её линия видны
   на одной вертикали, двигать график вверх-вниз, чтобы их сопоставить,
   не нужно. Сила линии — в толщине и густоте цвета.

   Показывать все линии окна нельзя: на всём диапазоне их тысячи, и
   Plotly с тысячами фигур перестаёт двигаться за мышью. Поэтому в окне
   отбираются сильнейшие — по эквивалентной ширине, — а подписываются те
   из них, чьи подписи не налезают друг на друга. При увеличении в окно
   попадает меньше линий, и подписанными оказываются все.

   Для холодных звёзд класса M добавлены канты полос TiO
   (lines/band-heads.json, Пирс–Гейдон): в таблице Солнца их нет. */
const STAR_GROUPS = [
  { id: 'H',     name: 'H',               color: '#d62728', re: /^H I$/ },
  { id: 'Na',    name: 'Na',              color: '#e67e22', re: /^Na / },
  { id: 'Mg',    name: 'Mg',              color: '#2ca02c', re: /^Mg / },
  { id: 'Ca',    name: 'Ca',              color: '#9467bd', re: /^Ca / },
  { id: 'Fe',    name: 'Fe',              color: '#1f77b4', re: /^Fe / },
  { id: 'Ti',    name: 'Ti',              color: '#0f9fb0', re: /^Ti / },
  { id: 'Cr',    name: 'Cr',              color: '#8c564b', re: /^Cr / },
  { id: 'Ni',    name: 'Ni',              color: '#d4579f', re: /^Ni / },
  { id: 'other', name: 'другие атомы',    color: '#7f7f7f', re: / [IVX]+$/ },
  { id: 'mol',   name: 'CN, CH, C₂, MgH', color: '#9a8f00', re: /./ },
  { id: 'tio',   name: 'TiO, канты',      color: '#b03060', re: null },
];
const STAR_MAX_LINES = 160;    // линий в окне не больше — дальше и не разобрать, и Plotly тормозит
const STAR_MAX_LABELS = 60;
const STAR_LABEL_GAP_PX = 13;  // подписи повёрнуты, им нужна высота строки

const starLayer = {
  on: false,
  lines: null,     // [{lam, w, sp, fr, g}] по возрастанию λ
  tio: null,       // [{lam, band, sys}]
  source: '',
  groups: Object.fromEntries(STAR_GROUPS.map(g => [g.id, g.id !== 'tio'])),
  key: '',         // окно и размер, для которых слой нарисован
  count: 0,        // сколько фигур слоя нарисовано
  timer: null,
};

function starGroupOf(sp){
  for (const g of STAR_GROUPS) if (g.re && g.re.test(sp)) return g.id;
  return 'mol';
}

async function starLayerLoad(){
  if (starLayer.lines) return true;
  const msg = $('#starMsg');
  if (msg) msg.textContent = 'Загрузка таблицы…';
  let res;
  try { res = await window.starLines.get(); } catch (e) { res = { ok: false, error: String(e.message || e) }; }
  if (!res || !res.ok){
    if (msg) msg.textContent = 'Таблица линий не прочиталась: ' + (res && res.error || 'нет ответа');
    return false;
  }
  starLayer.source = res.source || '';
  starLayer.physics = res.physics || null;
  starLayer.lines = res.lines.map(([lam, w, sp, fr]) => ({ lam, w, sp, fr, g: starGroupOf(sp) }));
  starLayer.tio = [];
  for (const s of res.tio || []) for (const [lam, band] of s.heads) starLayer.tio.push({ lam, band, sys: s.name });
  starLayer.tio.sort((a, b) => a.lam - b.lam);
  if (msg) msg.textContent = '';
  return true;
}

/* Галочки элементов видны всегда, и при выключенном слое тоже: элементы
   выбирают заранее, а включают одним щелчком. */
function buildStarLayerUI(){
  const host = $('#starGroups');
  if (!host || !starLayer.lines) return;
  const count = {};
  for (const l of starLayer.lines) count[l.g] = (count[l.g] || 0) + 1;
  count.tio = starLayer.tio.length;
  host.innerHTML = STAR_GROUPS.map(g => {
    const dot = `<span style="display:inline-block;width:10px;height:10px;background:${g.color};border-radius:50%;margin-right:4px;vertical-align:middle"></span>`;
    return `<label style="white-space:nowrap;cursor:pointer">
      <input type="checkbox" data-star-g="${g.id}" ${starLayer.groups[g.id] ? 'checked' : ''}>
      ${dot}${g.name} <span style="color:#888;font-size:11px">(${count[g.id] || 0})</span>
    </label>`;
  }).join('');
}

/* Название линии для подписи: «Fe I», «Na I D2», «Hα». */
function starLineName(l){
  if (l.band != null) return 'TiO';
  if (l.sp === 'H I' && l.fr) return l.fr;
  return l.fr ? `${l.sp} ${l.fr}` : l.sp;
}

/* Видимое окно по x и размер области построения в пикселях. До первой
   отрисовки окна ещё нет — тогда берём протяжённость открытых спектров. */
function starLayerView(){
  const gd = document.getElementById('plot');
  const fl = gd && gd._fullLayout;
  let lo, hi;
  const r = fl && fl.xaxis && fl.xaxis.range;
  if (r && Number.isFinite(+r[0]) && Number.isFinite(+r[1]) && dataSets.some(d => d.isVisible !== false)){
    lo = Math.min(+r[0], +r[1]); hi = Math.max(+r[0], +r[1]);
  } else {
    lo = Infinity; hi = -Infinity;
    for (const d of dataSets){
      if (d.isVisible === false || !d.x || !d.x.length) continue;
      lo = Math.min(lo, d.x[0], d.x[d.x.length - 1]); hi = Math.max(hi, d.x[0], d.x[d.x.length - 1]);
    }
  }
  const w = (fl && fl._size && fl._size.w) || 900;
  const h = (fl && fl._size && fl._size.h) || 420;
  return { lo, hi, w, h };
}

function starLayerKey(v){
  const groups = STAR_GROUPS.filter(g => starLayer.groups[g.id]).map(g => g.id).join(',');
  return `${v.lo.toPrecision(9)}|${v.hi.toPrecision(9)}|${v.w}|${v.h}|${starLayer.on}|${groups}|${overlayHideLabels}|${bb.show}|${bb.T}|${bb.dsName}`;
}

/* Индекс первой линии с λ ≥ x (список отсортирован). */
function starLowerBound(arr, x){
  let a = 0, b = arr.length;
  while (a < b){ const m = (a + b) >> 1; if (arr[m].lam < x) a = m + 1; else b = m; }
  return a;
}

function buildStarLayerShapes(){
  const shapes = [], annotations = [];
  if (!starsActive()) return { shapes, annotations };
  const msg = $('#starMsg');
  const v = starLayerView();
  starLayer.key = starLayerKey(v);
  starLayer.count = 0;
  if (currentUnit() !== 'nm' || !(v.hi > v.lo)){
    if (msg) msg.textContent = starLayer.on && dataSets.length ? 'нужна шкала в нанометрах' : '';
    return { shapes, annotations };
  }

  if (starLayer.on && starLayer.lines){
    const nmPerPx = (v.hi - v.lo) / v.w;
    const cand = [];
    for (let i = starLowerBound(starLayer.lines, v.lo); i < starLayer.lines.length; i++){
      const l = starLayer.lines[i];
      if (l.lam > v.hi) break;
      if (starLayer.groups[l.g]) cand.push(l);
    }
    const nAtoms = cand.length;
    if (starLayer.groups.tio){
      for (let i = starLowerBound(starLayer.tio, v.lo); i < starLayer.tio.length && starLayer.tio[i].lam <= v.hi; i++) cand.push(starLayer.tio[i]);
    }
    /* Канты TiO ширины не имеют; ставим их в ряд с сильными линиями —
       у M-звёзд это самые заметные провалы спектра. */
    const strength = (l) => (l.band != null ? 500 : (l.w ?? 0.5));
    cand.sort((a, b) => strength(b) - strength(a));
    /* Окно делится на STAR_MAX_LINES равных участков, и в каждом берётся
       сильнейшая линия. Просто «160 сильнейших» не годится: на всём
       диапазоне они все уходят в синюю часть, где сильных линий больше
       всего, сливаются там в сплошную полосу, а красная часть остаётся
       пустой, будто линий там нет. При увеличении линий меньше, чем
       участков, и показываются все. */
    const shown = [];
    const binNm = (v.hi - v.lo) / STAR_MAX_LINES;
    const taken = new Uint8Array(STAR_MAX_LINES);
    for (const l of cand){
      const k = Math.min(STAR_MAX_LINES - 1, Math.max(0, Math.floor((l.lam - v.lo) / binNm)));
      if (taken[k]) continue;
      taken[k] = 1;
      shown.push(l);
    }

    const zoomed = v.hi - v.lo <= 3;
    const labelled = [];
    const color = (l) => (STAR_GROUPS.find(g => g.id === (l.band != null ? 'tio' : l.g)) || STAR_GROUPS[0]).color;
    const bg = cssVar('--panel', '#ffffff');
    for (const l of shown){
      /* Сила — по логарифму ширины, от 1 мÅ до 3 Å: слабая линия тонкая
         и бледная, сильная (Mg b, Na D, H) — толстая и густая. */
      const s = Math.min(1, Math.max(0, Math.log10(Math.max(1, strength(l))) / Math.log10(3000)));
      const c = color(l);
      shapes.push({
        name: 'star-line', type: 'line', layer: 'below', captureevents: false, xref: 'x', yref: 'paper',
        x0: l.lam, x1: l.lam, y0: 0, y1: 1, opacity: 0.3 + 0.6 * s,
        line: { width: s > 0.8 ? 2.2 : s > 0.55 ? 1.5 : 1, color: c, dash: l.band != null ? 'dash' : 'solid' },
      });
      if (overlayHideLabels || labelled.length >= STAR_MAX_LABELS) continue;
      const px = (l.lam - v.lo) / nmPerPx;
      if (labelled.some(q => Math.abs(q - px) < STAR_LABEL_GAP_PX)) continue;
      labelled.push(px);
      const name = l.band != null ? `TiO (${l.band})` : starLineName(l);
      annotations.push({
        x: l.lam, y: 1 - 3 / v.h, xref: 'x', yref: 'paper',
        xanchor: 'center', yanchor: 'top', textangle: -90, showarrow: false,
        text: zoomed ? `${name} ${l.lam.toFixed(3)}` : name,
        font: { size: 10, color: c }, bgcolor: bg, opacity: 0.9, borderpad: 1,
      });
    }
    if (msg){
      const n = nAtoms;
      msg.textContent = n > shown.length
        ? `в окне ${n} линий из таблицы, показаны ${shown.length} — сильнейшая на каждые ${binNm < 1 ? binNm.toFixed(2) : binNm.toFixed(1)} нм; растяните участок`
        : `в окне ${n} ${plural(n, 'линия', 'линии', 'линий')} из таблицы`;
    }
  } else if (msg) msg.textContent = '';

  /* Максимум кривой Планка — закон Вина. */
  const pk = bbPeak();
  if (pk && pk.lam >= v.lo && pk.lam <= v.hi){
    shapes.push({ name: 'star-line', type: 'line', layer: 'above', captureevents: false, xref: 'x', yref: 'paper',
      x0: pk.lam, x1: pk.lam, y0: 0, y1: 1, line: { width: 1.5, color: BB_COLOR, dash: 'dot' } });
    annotations.push({ x: pk.lam, y: 0.02, xref: 'x', yref: 'paper', xanchor: 'left', yanchor: 'bottom', showarrow: false,
      text: ` λ<sub>max</sub> = ${pk.lam.toFixed(0)} нм`, font: { size: 12, color: BB_COLOR }, bgcolor: cssVar('--panel', '#ffffff'), opacity: 0.9 });
  }

  starLayer.count = shapes.length;
  return { shapes, annotations };
}

/* Окно сдвинули или растянули — пересобрать слой. Правый-кнопочный
   масштаб шлёт relayout на каждое движение мыши, поэтому не чаще раза
   в 120 мс; и только если окно правда другое, иначе собственный relayout
   слоя зациклил бы перерисовку. Второй случай — redraw(): он собирает
   фигуры заново без слоя, и линии пропадают при том же окне. */
function scheduleStarLayer(){
  if (!starsActive() || currentMode !== 'lines' || starLayer.timer) return;
  starLayer.timer = setTimeout(() => {
    starLayer.timer = null;
    if (!starsActive() || currentMode !== 'lines') return;
    const gd = document.getElementById('plot');
    const present = !starLayer.count || ((gd && gd.layout && gd.layout.shapes) || []).some(s => s.name === 'star-line');
    if (present && starLayerKey(starLayerView()) === starLayer.key) return;
    updateMarksOnly();
  }, 120);
}

/* Ближайшая к x линия таблицы — для подсказки при щелчке по впадине.
   Из линий в пределах трёх пикселей берётся самая сильная: щёлкают по
   заметной впадине, а при мелком масштабе в три пикселя попадает много
   слабых соседей. */
function starNearest(x){
  if (!starsActive() || !starLayer.on || !starLayer.lines) return null;
  const v = starLayerView();
  const tol = Math.max(0.006, 3 * (v.hi - v.lo) / v.w);
  let best = null;
  for (let i = starLowerBound(starLayer.lines, x - tol); i < starLayer.lines.length && starLayer.lines[i].lam <= x + tol; i++){
    const l = starLayer.lines[i];
    if (!best || (l.w ?? 0) > (best.w ?? 0)) best = l;
  }
  return best ? { line: best, tol } : { line: null, tol };
}

/* ===== Опознание линий звезды по NIST =====

   NIST отдаёт все линии перечисленных элементов в окрестности λ, но его
   интенсивности сняты в лабораторных источниках и с силой линии в звезде
   не связаны: у триплета магния 518.36 нм первой по ним выходила Cu II,
   у H и K кальция — V I. В «Звёздах» кандидаты упорядочиваются по тому,
   насколько сильной линия должна быть в атмосфере звезды (ЛТР, слабая
   линия): обилие элемента × доля нужного иона × g·f × exp(−E_нижн/kT) /
   статсумма. Данные — lines/stellar-physics.json (обилия Асплунда и др.
   2009, энергии ионизации и уровни NIST; сборка —
   scripts/stars/build-stellar-physics.js).

   Проверка на Солнце против таблицы Мура (09.10.2026): 150 случайных линий
   380–700 нм с W ≥ 20 мÅ, допуск ±0.02 нм — первый кандидат совпал с
   отождествлением Мура в 133 случаях (89 %), первый «по яркости NIST» —
   в 84 (56 %); из 28 сильных линий (Mg b, Na D, водород, H и K, Fe I b3…)
   — все 28. Остальные промахи — бленды и линии, которых в NIST нет.
   Типичная lg gf = −1.5, σ штрафа за отступ = треть допуска и насыщение
   (starCog) выбраны на той же выборке: другие варианты давали на 1–8 меньше.

   Давление газа принято одним для всех звёзд — 10⁵ дин/см² (допущение);
   по нему и ионизации всех элементов таблицы находится давление
   электронов, а от него — доля нейтральных атомов и ионов. Температура —
   эффективная температура звезды, на спектре которой стоит метка. */
const NIST_STAR_ELEMENTS = 'H; He; C; N; O; Na; Mg; Al; Si; K; Ca; Sc; Ti; V; Cr; Mn; Fe; Co; Ni; Cu; Zn; Sr; Y; Ba';
const NIST_STAR_TOL = 0.02;
const STAR_PG = 1e5;                 // давление газа, дин/см² — одно для всех звёзд
const HC_EV_NM_STAR = 1239.841984;
const ROMAN_N = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

function physLogU(phys, el, s, T){
  const g = phys.T, u = el.logU[s];
  if (T <= g[0]) return u[0];
  if (T >= g[g.length - 1]) return u[u.length - 1];
  let k = 1; while (g[k] < T) k++;
  const t = (T - g[k - 1]) / (g[k] - g[k - 1]);
  return u[k - 1] + t * (u[k] - u[k - 1]);
}

/* Доли стадий I, II, III по уравнению Саха:
   lg(N₊/N) = lg(U₊/U) − 0.1761 + 2.5 lg T − θχ − lg Pₑ,  θ = 5040/T. */
function sahaFractions(phys, el, T, logPe){
  const th = 5040 / T, r = [1];
  for (let s = 0; s < 2; s++){
    if (el.chi[s] == null || r[s] === 0){ r.push(0); continue; }
    const lr = physLogU(phys, el, s + 1, T) - physLogU(phys, el, s, T) - 0.1761 + 2.5 * Math.log10(T) - th * el.chi[s] - logPe;
    r.push(r[s] * Math.pow(10, Math.min(300, lr)));
  }
  const sum = r[0] + r[1] + r[2];
  return r.map(v => v / sum);
}

/* Давление электронов при заданных T и давлении газа: электроны дают все
   элементы таблицы по своим долям ионов, Pₑ/P_g = X/(1+X), X = Σ aₑₗ·x̄ₑₗ. */
function starLogPe(phys, T){
  const els = Object.values(phys.elements);
  const tot = els.reduce((s, e) => s + Math.pow(10, e.logEps - 12), 0);
  let lo = -10, hi = Math.log10(STAR_PG);
  for (let it = 0; it < 70; it++){
    const mid = (lo + hi) / 2;
    let X = 0;
    for (const e of els){ const f = sahaFractions(phys, e, T, mid); X += Math.pow(10, e.logEps - 12) / tot * (f[1] + 2 * f[2]); }
    const target = Math.log10(STAR_PG * X / (1 + X));
    if (mid > target) hi = mid; else lo = mid;
  }
  return (lo + hi) / 2;
}

/* lg ожидаемой силы линии в звезде (слабая линия, ЛТР):
   lg ε + lg(Nₛ/N) − lg Uₛ + lg gf + lg λ − θ·E_нижн.

   У многих линий в NIST нет вероятности перехода — только лабораторная
   яркость, с силой в звезде не связанная. Выбрасывать их нельзя: среди
   них бывает и правильный ответ (так у Ca I 634.37 и десятков линий Fe I).
   Для них берётся типичная сила перехода lg gf = −1.5, а если нет и
   энергии верхнего уровня — ещё и типичный нижний уровень 3 эВ; такая
   оценка помечается (estimated), и сравнивается она уже по элементу,
   стадии ионизации и нижнему уровню.
   null — не атом из таблицы элементов (молекула, неизвестный символ). */
const STAR_TYPICAL_LOGGF = -1.5, STAR_TYPICAL_EI = 3;
function starLineLogStrength(phys, c, T, logPe){
  const m = String(c.spectrum || '').match(/^([A-Z][a-z]?)\s+([IVX]+)$/);
  if (!m) return null;
  const el = phys.elements[m[1]], stage = ROMAN_N[m[2]];
  if (!el || !stage) return null;
  if (stage > 3) return { logS: -Infinity, estimated: false };   // в фотосфере таких ионов нет
  const f = sahaFractions(phys, el, T, logPe)[stage - 1];
  if (!(f > 0)) return { logS: -Infinity, estimated: false };
  const lam = c.wl;
  let Ei = c.Ek != null ? c.Ek - HC_EV_NM_STAR / lam : null;
  if (Ei != null && Ei < -0.05) Ei = null;
  /* Типичный нижний уровень годится только для нейтральных атомов: у ионов
     видимые линии начинаются высоко (у Na II — выше 30 эВ), и оценка
     «3 эВ» вытащила бы их наверх. */
  if (Ei == null && stage > 1) return null;
  const haveGf = c.Aki > 0 && c.gk > 0 && Ei != null;
  const logGf = haveGf ? Math.log10(1.4992e-14 * lam * lam * c.gk * c.Aki) : STAR_TYPICAL_LOGGF;
  const ei = Ei != null ? Math.max(0, Ei) : STAR_TYPICAL_EI;
  return {
    logS: el.logEps + Math.log10(f) - physLogU(phys, el, stage - 1, T) + logGf + Math.log10(lam) - (5040 / T) * ei,
    estimated: !haveGf, Ei: Ei != null ? Math.max(0, Ei) : null, logGf: haveGf ? logGf : null,
  };
}

/* Кривая роста. Сила выше считается для слабой линии, а сильная линия
   насыщается: её эквивалентная ширина растёт куда медленнее. По таблице
   Мура (105 линий выборки с известной gf) lg W растёт от lg S с наклоном
   0.29, начиная примерно с lg S = 2 (W ≈ 40 мÅ). Без этого сжатия две
   сильные линии рядом сравнивались бы по разнице в силе, которой в
   спектре нет, — и Fe I b3 516.89 проигрывала Fe II 516.90, хотя у Мура
   она вчетверо шире. */
const STAR_COG_X0 = 2, STAR_COG_SLOPE = 0.3;
const starCog = (L) => Math.min(L, STAR_COG_X0) + STAR_COG_SLOPE * Math.max(0, L - STAR_COG_X0);

/* Порядок: ожидаемая ширина линии (по кривой роста) минус штраф за отступ
   от искомой λ (гауссов, σ = треть допуска). Линии без оценки силы — в
   конце, по близости. */
function starRankCandidates(phys, cands, lam, tol, T){
  const logPe = starLogPe(phys, T);
  const sig = Math.max(0.005, tol / 3);
  for (const c of cands){
    const s = starLineLogStrength(phys, c, T, logPe);
    c.starLogS = s && Number.isFinite(s.logS) ? starCog(s.logS) : (s ? -Infinity : null);
    c.starEstimated = !!(s && s.estimated);
    c.starEi = s ? s.Ei : null;
    c.starLogGf = s ? s.logGf : null;
    c.starScore = Number.isFinite(c.starLogS) ? c.starLogS - 0.2171 * Math.pow((c.wl - lam) / sig, 2) : -Infinity;
  }
  const best = Math.max(...cands.map(c => Number.isFinite(c.starLogS) ? c.starLogS : -Infinity));
  for (const c of cands) c.starRel = Number.isFinite(c.starLogS) && Number.isFinite(best) ? Math.pow(10, c.starLogS - best) : null;
  cands.sort((a, b) => (b.starScore - a.starScore) || (Math.abs(a.wl - lam) - Math.abs(b.wl - lam)));
  return { logPe, T };
}

/* Метка — в дно впадины: минимум спектра в трёх пикселях от щелчка
   (или в трёх отсчётах, если отсчёты реже пикселей). */
function starSnapToMinimum(ds, x){
  const xs = ds.x, ys = ds.yEff ?? ds.y, n = xs.length;
  if (!n) return x;
  const v = starLayerView();
  const step = Math.abs(xs[n - 1] - xs[0]) / Math.max(1, n - 1);
  const win = Math.max(3 * (v.hi - v.lo) / v.w, 3 * step);
  let best = -1;
  for (let i = 0; i < n; i++){
    if (Math.abs(xs[i] - x) > win) continue;
    if (best < 0 || ys[i] < ys[best]) best = i;
  }
  return best < 0 ? x : xs[best];
}

/* Температура для опознания: у спектра последней метки, иначе у спектра
   кривой Планка, иначе у Солнца. */
function starIdTemperature(){
  const m = lineMarks[lineMarks.length - 1];
  const cand = [m && dataSets.find(d => d.name === m.ds_name), bbDataset(), dataSets.find(d => d.starTeff)];
  for (const d of cand) if (d && d.starTeff) return { T: d.starTeff, from: d.starTitle || d.name };
  return { T: 5772, from: 'Солнце (своего T у спектра нет)' };
}

/* Линия таблицы Мура рядом с λ — для сравнения с ответом NIST. */
function starNearestAt(lam, tol){
  if (!starLayer.lines) return null;
  let best = null;
  for (let i = starLowerBound(starLayer.lines, lam - tol); i < starLayer.lines.length && starLayer.lines[i].lam <= lam + tol; i++){
    const l = starLayer.lines[i];
    if (!best || (l.w ?? 0) > (best.w ?? 0)) best = l;
  }
  return best;
}

function starMooreNote(l){
  return l
    ? `<p class="hint">Для сравнения — таблица линий Солнца (Мур и др., 1966): <b>${escHtml(starLineName(l))} ${l.lam.toFixed(3)} нм</b>${l.w != null ? `, W = ${l.w} мÅ` : ''}. Для Солнца она надёжнее любого расчёта: линии там опознаны по всему спектру сразу.</p>`
    : '';
}

/* Относительная сила: 1 — у сильнейшего кандидата. */
function fmtRel(r){
  if (r == null) return '—';
  if (r >= 0.095) return r.toFixed(2).replace(/\.?0+$/, '');
  if (r >= 0.001) return r.toPrecision(1);
  return '&lt; 0.001';
}

function starNistTable(res, list){
  const s = res.star;
  const rows = list.slice(0, 40).map((c, i) => {
    const d = c.delta >= 0 ? `+${c.delta.toFixed(3)}` : c.delta.toFixed(3);
    const rel = c.starRel != null ? fmtRel(c.starRel) + (c.starEstimated ? '*' : '') : '—';
    return `<tr${i === 0 ? ' class="best" title="Наиболее вероятный кандидат"' : ''}>
      <td>${escHtml(c.spectrum || '—')}${i === 0 ? ' ◄' : ''}</td>
      <td class="num r">${c.wl.toFixed(3)}</td>
      <td class="num r${Math.abs(c.delta) < 0.01 ? ' status--ok' : ''}">${d}</td>
      <td class="num r">${rel}</td>
      <td class="num r">${c.starEi != null ? c.starEi.toFixed(2) : '—'}</td>
      <td class="num r">${c.starLogGf != null ? c.starLogGf.toFixed(2) : '—'}</td>
      <td class="num r">${c.intens ? escHtml(c.intens) : '—'}</td>
    </tr>`;
  }).join('');
  return `<div class="tbl-wrap"><table class="tbl">
    <thead><tr>
      <th>Спектр</th>
      <th class="r">λ, нм</th>
      <th class="r" title="Отклонение от искомой длины волны">Δ, нм</th>
      <th class="r" title="Ожидаемая эквивалентная ширина линии в спектре звезды; 1 — у сильнейшего кандидата. Звёздочка — у линии в NIST нет вероятности перехода, взята типичная">сила в звезде</th>
      <th class="r" title="Энергия нижнего уровня: чем выше, тем меньше атомов на нём при температуре звезды">E нижн, эВ</th>
      <th class="r" title="Логарифм силы осциллятора g·f по A_ki из NIST">lg gf</th>
      <th class="r" title="Относительная интенсивность в лабораторном источнике по NIST — для звезды не мерило">I лаб.</th>
    </tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Порядок — по ожидаемой силе линии в атмосфере звезды при T = ${fmtTemp(s.T, true)} K (${escHtml(s.from)}):
      обилие элемента (Асплунд и др., 2009) × доля иона по уравнению Саха × g·f × exp(−E<sub>нижн</sub>/kT) / статсумма,
      с насыщением сильных линий (кривая роста) и поправкой на отступ от искомой длины волны. Лабораторная яркость NIST здесь не учитывается: у линии поглощения в звезде
      сила другая. * — у линии в NIST нет вероятности перехода, взята типичная (lg gf = ${STAR_TYPICAL_LOGGF}).${
      list.length > 40 ? ` Показано 40 из ${list.length}.` : ''}</p>${starMooreNote(s.moore)}`;
}

/* ===== Температура по абсолютно чёрному телу =====

   Кривая Планка B_λ(T) ∝ λ⁻⁵ / (exp(hc/λkT) − 1) подбирается к спектру
   по двум числам — температуре и множителю (расстояние до звезды и
   единицы потока неизвестны, поэтому сравнивается только форма).

   Подбирается не по всем точкам, а по верхней огибающей: максимуму в
   каждом участке шириной 5 нм (или 10 шагов спектра, если шаг крупнее).
   Линии поглощения тянут спектр вниз, и по всем точкам кривая вышла бы
   холоднее. Сравнение — в логарифмах: так синий край, где потока втрое
   меньше, весит столько же, сколько красный. Участок выбирается (bbRange):
   по умолчанию видимый свет, 380–750 нм, — без бальмеровского скачка
   горячих звёзд и задавленного ультрафиолета холодных.

   Звезда — не абсолютно чёрное тело, и подобранная температура с
   эффективной совпадает лишь примерно: у Солнца ближе, у горячих звёзд
   максимум излучения уходит в ультрафиолет, и по видимому свету — по
   пологому хвосту — температура определяется грубо; у холодных полосы TiO
   вырезают целые участки. Это и стоит показывать на занятии. */
const C2_NM_K = 1.438776877e7;     // hc/k, нм·К
const WIEN_NM_K = 2.897771955e6;   // постоянная закона смещения Вина, нм·К
const BB_T_MIN = 1500, BB_T_MAX = 80000;
const BB_COLOR = '#e4572e';
const bb = { dsName: null, T: null, fitT: null, fitAtEdge: false, show: false, lnS: 0 };

const planckShape = (lam, T) => Math.pow(lam, -5) / Math.expm1(C2_NM_K / (lam * T));

function bbDataset(){
  return dataSets.find(d => d.name === bb.dsName && d.isVisible !== false) || null;
}

/* Участок подбора. «Видимый свет» — 380–750 нм: так у холодных звёзд
   ультрафиолет, задавленный линиями металлов, не уводит температуру вниз
   (M5III: 3 400 K при эффективной 3 420). «Видимый и ближний ИК» —
   380–1000 нм. «Весь спектр» — с ультрафиолетом: у горячих звёзд только
   там виден максимум (B0V при эффективной 28 200 K: по видимому свету
   подбор упирается в край перебора, по 380–1000 нм — 47 400, по всему
   спектру — 35 700). «Участок на графике» — то окно, что на экране. */
function bbRange(ds){
  const n = ds.x.length;
  const xmin = Math.min(ds.x[0], ds.x[n - 1]), xmax = Math.max(ds.x[0], ds.x[n - 1]);
  const mode = $('#bbRange')?.value || 'vis';
  if (mode === 'all') return { lo: xmin, hi: xmax, mode };
  if (mode === 'view'){ const v = starLayerView(); return { lo: Math.max(xmin, v.lo), hi: Math.min(xmax, v.hi), mode }; }
  return { lo: Math.max(380, xmin), hi: Math.min(mode === 'visir' ? 1000 : 750, xmax), mode };
}

function bbEnvelope(ds){
  const x = ds.x, y = ds.yEff ?? ds.y, n = x.length;
  if (n < 10) return [];
  const xmin = Math.min(x[0], x[n - 1]), xmax0 = Math.max(x[0], x[n - 1]);
  const { lo, hi: xmax } = bbRange(ds);
  /* Участок 5 нм — у узкого окна «на графике» мельче, чтобы точек набралось. */
  const bin = Math.max(Math.min(5, (xmax - lo) / 30), 10 * (xmax0 - xmin) / (n - 1));
  const pts = [];
  let cur = null, best = null;
  for (let i = 0; i < n; i++){
    if (!(x[i] >= lo && x[i] <= xmax) || !(y[i] > 0)) continue;
    const k = Math.floor((x[i] - lo) / bin);
    if (k !== cur){ if (best) pts.push(best); cur = k; best = { x: x[i], y: y[i] }; }
    else if (y[i] > best.y) best = { x: x[i], y: y[i] };
  }
  if (best) pts.push(best);
  return pts;
}

/* Средний квадрат отклонения в логарифмах при лучшем множителе. */
function bbChi(pts, T){
  let m = 0;
  const r = pts.map(p => { const v = Math.log(p.y) - Math.log(planckShape(p.x, T)); m += v; return v; });
  m /= r.length;
  let c = 0;
  for (const v of r) c += (v - m) ** 2;
  return { chi: c / r.length, lnS: m };
}

function bbFit(pts){
  const N = 400, a = Math.log(BB_T_MIN), b = Math.log(BB_T_MAX);
  const Tk = (i) => Math.exp(a + (b - a) * i / N);
  let bi = 0, bc = Infinity;
  for (let i = 0; i <= N; i++){ const c = bbChi(pts, Tk(i)).chi; if (c < bc){ bc = c; bi = i; } }
  let lo = Tk(Math.max(0, bi - 1)), hi = Tk(Math.min(N, bi + 1));
  for (let k = 0; k < 60; k++){
    const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
    if (bbChi(pts, m1).chi < bbChi(pts, m2).chi) hi = m2; else lo = m1;
  }
  const T = (lo + hi) / 2;
  return { T, ...bbChi(pts, T), atEdge: bi === 0 || bi === N };
}

function bbPeak(){
  if (!bb.show || !bb.T || !bbDataset()) return null;
  return { lam: WIEN_NM_K / bb.T };
}

function bbPlanckTrace(){
  const ds = bbDataset();
  if (!starsActive() || !bb.show || !bb.T || !ds) return null;
  const n = ds.x.length;
  const lo = Math.min(ds.x[0], ds.x[n - 1]), hi = Math.max(ds.x[0], ds.x[n - 1]);
  const s = Math.exp(bb.lnS), x = [], y = [];
  for (let i = 0; i <= 400; i++){ const l = lo + (hi - lo) * i / 400; x.push(l); y.push(s * planckShape(l, bb.T)); }
  return { type: 'scatter', x, y, mode: 'lines', hoverinfo: 'skip', uid: 'bb-planck',
           name: `АЧТ, ${fmtTemp(bb.T)} K`, line: { width: 2.5, color: BB_COLOR, dash: 'dash' } };
}

/* Температура задана — множитель подбирается к ней, чтобы кривая легла
   на спектр по высоте, и пишется, где у неё максимум. */
function bbApplyT(T, fromFit){
  const ds = bbDataset();
  if (!ds) return;
  bb.T = Math.min(BB_T_MAX, Math.max(BB_T_MIN, T));
  const pts = bbEnvelope(ds);
  if (pts.length < 3){ $('#bbMsg').textContent = 'Для кривой Планка на выбранном участке слишком мало точек.'; return; }
  bb.lnS = bbChi(pts, bb.T).lnS;
  $('#bbT').value = Math.round(bb.T);
  $('#bbSlider').value = Math.round(1000 * Math.log(bb.T / 2000) / Math.log(25));
  bbMessage(ds, fromFit);
}

function bbMessage(ds, fromFit){
  const T = bb.T, lam = WIEN_NM_K / T;
  const n = ds.x.length, xmin = Math.min(ds.x[0], ds.x[n - 1]);
  const parts = [];
  const rg = bbRange(ds);
  if (fromFit) parts.push(`Лучше всего на спектр (участок ${rg.lo.toFixed(0)}–${rg.hi.toFixed(0)} нм) ложится кривая Планка с T ≈ ${fmtTemp(T)} K.`);
  else parts.push(`T = ${fmtTemp(T)} K${bb.fitT ? ` (подобранная — ${fmtTemp(bb.fitT)} K)` : ''}.`);
  parts.push(`Максимум её излучения — на ${lam.toFixed(0)} нм (закон Вина: λ_max = 2.898·10⁶ нм·K / T).`);
  if (fromFit && ds.starTeff){
    const d = (bb.fitT - ds.starTeff) / ds.starTeff;
    parts.push(`Эффективная температура ${ds.starKind === 'sun' ? 'Солнца' : 'звезды'} по каталогу — ${fmtTemp(ds.starTeff, true)} K (${d >= 0 ? '+' : '−'}${Math.abs(100 * d).toFixed(0)} %).`);
  }
  if (lam < xmin) parts.push(`Максимум лежит в ультрафиолете, левее края спектра (${xmin.toFixed(0)} нм): видна только пологая часть кривой, и температура по ней определяется грубо.`);
  else if (fromFit && lam < rg.lo) parts.push(`Максимум левее участка подбора: в строке «участок» выберите «весь спектр», чтобы ультрафиолет вошёл в подбор.`);
  if (fromFit && bb.fitAtEdge) parts.push(`Подбор упёрся в край перебора (${fmtTemp(BB_T_MIN, true)}–${fmtTemp(BB_T_MAX, true)} K) — кривая Планка на этот спектр не ложится.`);
  else if (fromFit && ds.starTeff && Math.abs(bb.fitT - ds.starTeff) / ds.starTeff > 0.1)
    parts.push('Звезда — не абсолютно чёрное тело: линии, полосы и скачки поглощения уводят подобранную температуру от эффективной.');
  $('#bbMsg').textContent = parts.join(' ');
}

function bbRunFit(scrollMsg){
  const ds = bbDataset();
  if (!ds){ $('#bbMsg').textContent = 'Откройте спектр и выберите его в списке.'; return; }
  const pts = bbEnvelope(ds);
  if (pts.length < 3){ $('#bbMsg').textContent = 'Для кривой Планка на выбранном участке слишком мало точек.'; return; }
  const r = bbFit(pts);
  bb.fitT = r.T; bb.fitAtEdge = r.atEdge;
  bb.show = true; $('#bbShow').checked = true;
  bbApplyT(r.T, true);
  redraw();
  if (scrollMsg) $('#bbMsg').scrollIntoView({ block: 'nearest' });
}

/* Ползунок двигают непрерывно: кривую обновляем на месте, не пересобирая
   весь график (у Солнца в нём 200 тысяч точек). */
function bbLiveUpdate(){
  const gd = document.getElementById('plot');
  const idx = (gd.data || []).findIndex(t => t.uid === 'bb-planck');
  const tr = bbPlanckTrace();
  if (idx < 0 || !tr){ redraw(); return; }
  Plotly.restyle(gd, { y: [tr.y], name: [tr.name] }, [idx]);
  scheduleStarLayer();
}

function bbFillDatasets(){
  const sel = $('#bbDs');
  if (!sel) return;
  const vis = dataSets.filter(d => d.isVisible !== false);
  if (!vis.some(d => d.name === bb.dsName)){
    bb.dsName = vis.length ? vis[vis.length - 1].name : null;
    /* Спектр с кривой закрыли — кривая переходит на оставшийся, а её
       множитель подобран к прежнему: пересчитать, иначе она встанет
       не на своей высоте. Отложенно — мы сейчас внутри redraw(). */
    if (bb.show && bb.dsName) setTimeout(() => bbRunFit(false), 0);
  }
  sel.innerHTML = vis.map(d => `<option value="${escHtml(d.name)}"${d.name === bb.dsName ? ' selected' : ''}>${escHtml(d.starTitle || d.name)}</option>`).join('');
  sel.disabled = !vis.length;
}

function initStarsMode(){
  document.querySelectorAll('[data-app-mode]').forEach(b => b.addEventListener('click', () => setAppMode(b.dataset.appMode)));
  $('#starsRiddle').addEventListener('click', starsRiddle);
  $('#starsAnswer').addEventListener('click', starsRiddleAnswer);
  $('#starsList').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-star-file]');
    if (b) starsToggle(b.dataset.starFile);
  });

  const on = $('#starOn');
  on.addEventListener('change', async () => {
    starLayer.on = !!on.checked;
    if (starLayer.on && !(await starLayerLoad())){ starLayer.on = false; on.checked = false; }
    updateMarksOnly();
  });
  /* Галочка элемента при выключенном слое его и включает: выбрали
     элемент — значит, хотят видеть его линии. */
  $('#starGroups').addEventListener('change', (ev) => {
    const id = ev.target?.dataset?.starG;
    if (!id) return;
    starLayer.groups[id] = !!ev.target.checked;
    if (ev.target.checked && !starLayer.on){ starLayer.on = true; on.checked = true; }
    updateMarksOnly();
  });

  $('#bbFit').addEventListener('click', () => bbRunFit(true));
  $('#bbDs').addEventListener('change', (ev) => {
    bb.dsName = ev.target.value;
    if (bb.show) bbRunFit(false);
  });
  $('#bbRange').addEventListener('change', () => { if (bb.show) bbRunFit(false); });
  $('#bbShow').addEventListener('change', (ev) => {
    bb.show = !!ev.target.checked;
    if (bb.show && !bb.T){ bbRunFit(false); return; }
    redraw();
  });
  const setT = (T) => {
    if (!bbDataset()){ $('#bbMsg').textContent = 'Откройте спектр и выберите его в списке.'; return; }
    bb.show = true; $('#bbShow').checked = true;
    const had = (document.getElementById('plot').data || []).some(t => t.uid === 'bb-planck');
    bbApplyT(T, false);
    if (had) bbLiveUpdate(); else redraw();
  };
  $('#bbSlider').addEventListener('input', (ev) => setT(2000 * Math.pow(25, ev.target.value / 1000)));
  $('#bbT').addEventListener('change', (ev) => { const T = bzNumber(ev.target.value); if (T > 0) setT(T); });

  let saved = 'plasma';
  try { saved = localStorage.getItem('appMode') || 'plasma'; } catch {}
  document.body.dataset.app = 'plasma';
  if (!STARS_ENABLED) return;
  document.body.dataset.stars = '';
  if (saved === 'stars') setAppMode('stars');
}

/* ===== BOLTZMANN PLOT: Te (атомы) и Tвращ/Tкол (молекулы) ===== */
const KB_EV = 8.617333262e-5;   // эВ/К
const HC_EV_NM = 1239.841984;   // эВ·нм (E[эВ] = 1239.842 / λ[нм])

// Параметры уровней хранятся прямо в метке: mark.bz = {Aki, g, Eup_cm | Eup_eV, q, S, Evib_cm, Erot_cm, use}
function bzGetMarkValue(m){
  // Берём площадь или амплитуду в зависимости от тумблера
  const useArea = $('#bzUseArea').checked;
  /* Метка с заданным контуром — площадь только подгонкой: если контур не
     лёг, точки нет, а не площадь по окну вперемешку с подогнанными. */
  if (m.type === 'atomic' && m.bz && m.bz.fitW > 0) return useArea ? (m._areaFit || 0) : (m._peakAbove || 0);
  if (m.type === 'atomic')   return useArea ? (m._area||0) : (m._peakAbove||0);
  if (m.type === 'molecular')return useArea ? (m._area||0) : (m._peakAbove||0);
  return 0;
}

function bzNumber(v){
  if (v == null) return NaN;
  const s = String(v).trim().replace(',', '.');
  if (!s) return NaN;
  return Number(s);
}

/* Энергия верхнего уровня метки в эВ, из любого из двух полей */
function bzEnergyEv(m){
  const ev = bzNumber(m.bz && m.bz.Eup_eV);
  if (Number.isFinite(ev)) return ev;
  const cm = bzNumber(m.bz && (m.bz.Eup_cm ?? m.bz.E_cm));
  return Number.isFinite(cm) ? cm * 1.239841984e-4 : NaN;
}

/* Какой излучатель взять в график, если человек ещё не выбирал сам.

   Больцман-плот имеет смысл только внутри ОДНОЙ системы уровней: наклон
   ln(I/gA) от E_up — это распределение по уровням одного атома. Включать
   подряд аргон, кислород и водород нельзя, а раньше включались все метки.

   Из кандидатов берём тот, у кого ошибка наклона выйдет меньше. Она падает
   как σ/(размах·√n), поэтому и оцениваем размах × √числа линий: две линии
   через два электронвольта дают более надёжный наклон, чем восемь в пределах
   четырёх десятых. */
function bzAutoSelect(marks, mode){
  const touched = marks.some(m => m.bz && m.bz.userSet);
  const groups = new Map();
  for (const m of marks){
    const key = (m.element || '').trim() || '—';
    const E = bzEnergyEv(m);
    if (!Number.isFinite(E)) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ m, E });
  }

  let best = null;
  for (const [key, list] of groups){
    if (list.length < 2) continue;
    const Es = list.map(o => o.E);
    const span = Math.max(...Es) - Math.min(...Es);
    const score = span * Math.sqrt(list.length);
    if (!best || score > best.score) best = { key, list, span, score };
  }

  // Выбор человека уважаем: авто-подбор только пока он не трогал галочки
  if (best && !touched){
    for (const m of marks){
      if (!m.bz.userSet) m.bz.use = ((m.element || '').trim() || '—') === best.key;
    }
  }

  if (!best) return null;
  const used = marks.filter(m => m.bz.use !== false);
  return {
    species: best.key,
    span: best.span,
    count: best.list.length,
    mixed: new Set(used.map(m => (m.element || '').trim())).size > 1,
    touched,
  };
}

function bzDrawParamTable(){
  const mode = $('#bzMode').value;
  const host = $('#bzParamTable');
  recomputeMarkIntensities();
  const rows = lineMarks
    .map((m, idx) => ({m, idx}))
    .filter(o => mode === 'atomic' ? o.m.type === 'atomic' : o.m.type === 'molecular');
  if (!rows.length){
    host.innerHTML = `<div class="hint">Нет ${mode==='atomic'?'атомарных':'молекулярных'} меток. Поставьте метки нужного типа на линии/полосы.</div>`;
    return;
  }
  m_ensureBz(rows.map(r=>r.m));
  const auto = bzAutoSelect(rows.map(r => r.m), mode);
  let head, cols;
  if (mode === 'atomic'){
    head = `<th>Исп.</th><th>Элемент/линия</th><th>λ_real, нм</th><th>I (изм.)</th>
            <th title="Вероятность перехода Aki, с⁻¹ (из NIST)">A_ki</th>
            <th title="Статвес верхнего уровня g_k = 2J+1 (из NIST)">g_k</th>
            <th title="Энергия верхнего уровня. Введите в см⁻¹ ИЛИ эВ (любую одну колонку)">E_up, см⁻¹</th>
            <th>E_up, эВ</th>
            <th title="Время экспозиции (Int.time) канала этой линии, мс. Интенсивность делится на него перед логарифмом. Заполняйте, если линии из каналов с разной экспозицией (УФ/синий/красный). Пусто или 0 = не нормировать.">Эксп., мс</th>`;
  } else {
    head = `<th>Исп.</th><th>Полоса</th><th>λ, нм</th><th>I (изм.)</th>
            <th title="Фактор Франка-Кондона q(v',v'') — табличный">q</th>
            <th title="Вращ. фактор Хёнля-Лондона S (для вращ. линий; для колеб. оставьте 1)">S</th>
            <th title="Колебательная: энергия E_vib(v') в см⁻¹. Вращательная: E_rot(J) в см⁻¹">E (см⁻¹)</th>
            <th title="Время экспозиции (Int.time) канала этой полосы, мс. Интенсивность делится на него перед логарифмом. Заполняйте, если полосы из каналов с разной экспозицией. Пусто или 0 = не нормировать.">Эксп., мс</th>`;
  }
  let html = `<div class="tbl-wrap"><table class="tbl">
    <thead><tr>${head}</tr></thead><tbody>`;
  rows.forEach(({m, idx}) => {
    const bz = m.bz;
    const val = bzGetMarkValue(m);
    const lam = m.lambda_real || m.x1 || '';
    const inp = (key, ph='') => `<input data-bz-idx="${idx}" data-bz-key="${key}" value="${bz[key]??''}" placeholder="${ph}" aria-label="${ph || key} для ${escHtml(m.element||'метки')}" style="width:90px">`;
    if (mode === 'atomic'){
      /* Рядом с выбранной линией стоял сопоставимый конкурент — предупреждаем
         прямо в строке: подменённый верхний уровень переворачивает наклон,
         а по самой таблице этого не видно. */
      const rival = bz._rival
        ? ` <span class="status status--warn" title="Рядом ${bz._rival.wl} нм, A=${Number(bz._rival.Aki).toExponential(1)}${
            Number.isFinite(bz._rival.Ek) ? `, E_up=${bz._rival.Ek.toFixed(2)} эВ` : ''
          }. Проверьте, та ли линия — уровни у них разные">⚠ соседка</span>`
        : '';
      html += `<tr>
        <td class="c"><input type="checkbox" data-bz-idx="${idx}" data-bz-key="use" ${bz.use!==false?'checked':''} aria-label="Использовать ${escHtml(m.element||'метку')} ${lam} в графике"></td>
        <td>${escHtml(m.element||'—')}${rival}</td>
        <td class="num r">${lam}</td>
        <td class="num r">${val? val.toPrecision(4):'—'}</td>
        <td>${inp('Aki','напр. 8.5e6')}</td>
        <td>${inp('g','2J+1')}</td>
        <td>${inp('Eup_cm','см⁻¹')}</td>
        <td>${inp('Eup_eV','эВ')}</td>
        <td>${inp('expMs','мс')}</td>
      </tr>`;
    } else {
      html += `<tr>
        <td class="c"><input type="checkbox" data-bz-idx="${idx}" data-bz-key="use" ${bz.use!==false?'checked':''} aria-label="Использовать ${escHtml(m.element||'метку')} ${lam} в графике"></td>
        <td>${escHtml(m.element||'—')}</td>
        <td class="num r">${lam}</td>
        <td class="num r">${val? val.toPrecision(4):'—'}</td>
        <td>${inp('q','1')}</td>
        <td>${inp('S','1')}</td>
        <td>${inp('E_cm','см⁻¹')}</td>
        <td>${inp('expMs','мс')}</td>
      </tr>`;
    }
  });
  html += `</tbody></table></div>`;
  host.innerHTML = html;

  /* Что именно выбрано и почему — словами. Молчаливый автовыбор хуже
     ручного: человек не знает, что за него решили. */
  const hint = $('#bzHint');
  if (hint){
    if (!auto){
      hint.textContent = 'Заполните энергию верхнего уровня хотя бы у двух линий одного излучателя.';
      hint.className = 'hint';
    } else {
      const parts = [];
      parts.push(auto.touched
        ? `Выбор ваш: ${auto.mixed ? 'включены разные излучатели' : 'один излучатель'}.`
        : `Выбран ${auto.species}: ${auto.count} линий, размах энергий ${auto.span.toFixed(2)} эВ — по этой группе наклон выйдет надёжнее всего. Галочки можно переставить.`);
      if (auto.mixed){
        parts.push('Наклон осмыслен только внутри ОДНОГО излучателя: у разных атомов свои системы уровней, и общей прямой у них нет.');
      }
      if (auto.span < 1){
        parts.push(`Размах энергий всего ${auto.span.toFixed(2)} эВ. На таком плече наклон определяется разбросом точек, а не температурой — нужны линии с уровнями, разнесёнными хотя бы на электронвольт.`);
      }
      hint.textContent = parts.join(' ');
      hint.className = (auto.mixed || auto.span < 1) ? 'hint status--warn' : 'hint';
    }
  }
  host.querySelectorAll('input[data-bz-idx]').forEach(el=>{
    el.addEventListener('change', (ev)=>{
      const t = ev.target;
      const i = +t.dataset.bzIdx, k = t.dataset.bzKey;
      const m = lineMarks[i]; if (!m) return;
      m_ensureBz([m]);
      m.bz[k] = (t.type === 'checkbox') ? t.checked : t.value;
      // Тронул галочку — дальше решает он, автовыбор больше не вмешивается
      if (k === 'use') m.bz.userSet = true;
    });
  });
}

/* Экспозицию не надо спрашивать у человека: метка знает свой спектр, а
   спектр знает своё время накопления. Ради этого столбец и существует —
   свести линии из каналов, снятых по-разному. Проставляем сами, но не
   затираем то, что человек вписал руками. */
function m_ensureBz(arr){
  arr.forEach(m => {
    if (!m.bz) m.bz = { use:true };
    if (m.bz.expMs === undefined || m.bz.expMs === ''){
      const ds = dataSets.find(d => d.name === m.ds_name);
      const t = ds && ds.meta ? ds.meta.intTimeMs : null;
      if (Number(t) > 0) m.bz.expMs = String(t);
    }
  });
}

/* ===== Аппаратная функция прибора ===== */
/* Измеряется по узкой изолированной линии: её наблюдаемая ширина и есть
   аппаратная функция, если собственная ширина линии много меньше.
   Ширина зависит от длины волны, поэтому копим несколько измерений. */

let apparMeasurements = [];   // [{lambda, fwhm, shape, w10w50, ds}]

try {
  const saved = localStorage.getItem('apparMeasurements');
  if (saved) apparMeasurements = JSON.parse(saved) || [];
} catch { apparMeasurements = []; }

function apparSave(){
  try { localStorage.setItem('apparMeasurements', JSON.stringify(apparMeasurements)); } catch {}
  /* Профиль прибора на диске — не копия «на всякий случай», а то, ради
     чего измерение делалось: на другом спектре того же спектрометра и на
     другом компьютере ширина должна найтись сама. */
  apparSyncProfiles();
}

/* Ширина на заданной доле высоты, с линейной интерполяцией между отсчётами */
function widthAtFraction(xs, ys, iPeak, base, frac){
  const level = base + (ys[iPeak] - base) * frac;

  let L = iPeak;
  while (L > 0 && ys[L] > level) L--;
  if (ys[L] > level) return null;                   // склон не пересёк уровень
  const tL = (level - ys[L]) / ((ys[L+1] - ys[L]) || 1);
  const xL = xs[L] + tL * (xs[L+1] - xs[L]);

  let R = iPeak;
  while (R < ys.length - 1 && ys[R] > level) R++;
  if (ys[R] > level) return null;
  const tR = (level - ys[R]) / ((ys[R-1] - ys[R]) || 1);
  const xR = xs[R] + tR * (xs[R-1] - xs[R]);

  return Math.abs(xR - xL);
}

/* Измерение линии вблизи заданной длины волны */
function measureLineProfile(ds, xTarget){
  const xs = ds.x, ys = ds.y;
  if (!xs || !ys || ys.length < 5) return { error: 'В наборе слишком мало точек' };

  const i0 = findIndexNearX(xs, xTarget);
  if (i0 == null || i0 < 0) return { error: 'Длина волны вне диапазона спектра' };

  // Локальный максимум рядом с меткой
  const win = 12;
  let iPeak = i0;
  for (let i = Math.max(0, i0 - win); i <= Math.min(ys.length - 1, i0 + win); i++){
    if (ys[i] > ys[iPeak]) iPeak = i;
  }

  // Фон — по минимумам склонов слева и справа
  const iL = findNearestMinimum(ys, iPeak, -1, 60);
  const iR = findNearestMinimum(ys, iPeak, +1, 60);
  const base = Math.min(ys[iL], ys[iR]);
  const amp = ys[iPeak] - base;
  if (!(amp > 0)) return { error: 'Под меткой нет выраженного пика' };

  const fwhm = widthAtFraction(xs, ys, iPeak, base, 0.5);
  if (fwhm == null || !(fwhm > 0)) return { error: 'Не удалось измерить ширину: линия срезана или сливается с соседней' };

  const w10 = widthAtFraction(xs, ys, iPeak, base, 0.1);
  const ratio = w10 != null && fwhm > 0 ? w10 / fwhm : null;

  /* Кант полосы легко принять за линию, и тогда «аппаратная функция»
     получается вдвое шире настоящей. У канта склоны разные: с одной
     стороны линии сгущаются полого, с другой обрыв за пару отсчётов.
     Настоящая линия симметрична. Меряем полуширины по отдельности. */
  const half = base + (ys[iPeak] - base) * 0.5;
  const side = (dir) => {
    let i = iPeak;
    while (i > 0 && i < ys.length - 1 && ys[i] > half) i += dir;
    if (ys[i] > half) return null;
    const prev = i - dir;
    const t = (half - ys[i]) / ((ys[prev] - ys[i]) || 1);
    return Math.abs(xs[i] + t * (xs[prev] - xs[i]) - xs[iPeak]);
  };
  const sL = side(-1), sR = side(+1);
  const asym = (sL != null && sR != null && fwhm > 0)
    ? Math.abs(sL - sR) / fwhm
    : null;

  /* Насыщение. Срезанная вершина расширяет линию во столько раз, что
     измерение теряет всякий смысл: на лампе линия ртути 253.65 нм при
     упоре в предел АЦП дала 0.456 нм вместо 0.09. Признак один на всю
     программу — см. looksClipped. Раньше здесь стояла своя копия проверки
     с постоянным допуском, и на линии DualV 398.4 нм с вычтенным тёмновым
     током она срез уже не видела. */
  const yc = clipView(ds, ys);
  const ceiling = Math.max(...yc);
  const saturated = looksClipped(yc, iPeak, ceiling, apparNoise(yc));
  /* Даже несрезанная, самая яркая линия спектра плоха для измерения:
     у неё крылья рассеянного света. На лампе линия 253.65 нм без всякого
     насыщения дала 0.147 нм вместо 0.09 — половинный уровень от огромной
     амплитуды попал уже на крылья, а не на сам контур. */
  const brightest = !saturated && yc[iPeak] >= ceiling * 0.98;

  const step = Math.abs((xs[Math.min(xs.length-1, iPeak+1)] - xs[iPeak]) || 1);
  const pts = fwhm / step;

  // Отношение ширин на 1/10 и 1/2 высоты различает форму контура:
  // гауссов даёт 1.82, лоренцев 3.0
  let shape = 'неопределённая';
  if (ratio != null){
    if (ratio < 2.1) shape = 'гауссова';
    else if (ratio > 2.6) shape = 'лоренцева';
    else shape = 'фойгтова';
  }
  /* У границ отношение решает мелочь — прежде всего оценка подложки, от
     которой отсчитываются оба уровня. На линиях одной лампы отношения
     легли в 2.06–2.38, то есть по обе стороны порога 2.1, и соседние
     строки таблицы получали разные названия при одном и том же приборе.
     Поэтому пограничные случаи помечаем, а не выдаём за определённые. */
  const shapeBorderline = ratio != null && (Math.abs(ratio - 2.1) < 0.25 || Math.abs(ratio - 2.6) < 0.25);

  return {
    lambda: xs[iPeak],
    fwhm,
    w10,
    ratio,
    shape,
    amp,
    base,
    asym,
    shapeBorderline,
    saturated,
    brightest,
    /* Кант отличается от линии разной крутизной склонов, но сравнивать их
       можно только на достаточно частой сетке. Проверено на модели:
       идеально симметричный гауссиан, снятый при 2–3 отсчётах на ширину,
       показывает мнимую асимметрию до 40 % — просто оттого, где именно
       легли пиксели относительно вершины. Поэтому при редкой сетке
       признак не выносим вовсе, иначе он срабатывает на настоящих линиях
       (так и вышло на линиях ртути 253.7 и 296.8 нм). */
    looksLikeHead: asym != null && pts >= 4 && asym > 0.25,
    asymUnreliable: asym != null && pts < 4,
    /* Измерение по редкой сетке систематически завышено: интегрирование
       по пикселю плюс интерполяция между отсчётами. Замерено на модели —
       +14 % при 0.080 нм, +8 % при 0.107 нм. Поправку даём отдельным
       числом, а не втихую: она модельная, в основе гауссов контур. */
    fwhmCorrected: pts > 0 && pts < 5 ? fwhm / (1 + 0.30 / pts) : fwhm,
    points: Math.round(pts),
  };
}

/* ===== Автопоиск линий для аппаратной функции =====

   Меряя по одной метке, человек делает две ошибки: берёт самые заметные
   линии (а они как раз в насыщении или с крыльями рассеяния) и не
   проверяет, нет ли рядом соседки. Автопоиск обходит спектр целиком
   и применяет к каждой линии те же отбраковки, что и ручное измерение,
   плюс проверку на изоляцию — по всем найденным пикам, а не по таблице:
   слиться линия может и с той, которой в таблице нет. */

/* Шум по вторым разностям: у белого шума σ(y[i−1] − 2y[i] + y[i+1]) = σ√6.
   Считаем кусками и берём медиану — на куске с линией оценка завышена,
   медиана их отбрасывает. */
function apparNoise(ys){
  const est = [];
  const chunk = 25;
  for (let a = 1; a < ys.length - 1; a += chunk){
    const b = Math.min(ys.length - 1, a + chunk);
    let s2 = 0, c = 0;
    for (let i = a; i < b; i++){ const d = ys[i-1] - 2*ys[i] + ys[i+1]; s2 += d*d; c++; }
    if (c >= 8) est.push(Math.sqrt(s2 / c / 6));
  }
  if (!est.length) return null;
  est.sort((a, b) => a - b);
  return est[est.length >> 1] || null;
}

/* Кандидаты в линии: локальные максимумы, выступающие над местным фоном
   заметно выше шума. Порог в сигмах, а не в долях максимума: слабая линия
   в чистом спектре меряется лучше сильной в грязном. */
function apparPeakCandidates(xs, ys, noise, minSigma = 12){
  const out = [];
  for (let i = 2; i < ys.length - 2; i++){
    if (!(ys[i] > ys[i-1] && ys[i] >= ys[i+1])) continue;
    const iL = findNearestMinimum(ys, i, -1, 60);
    const iR = findNearestMinimum(ys, i, +1, 60);
    const base = Math.min(ys[iL], ys[iR]);
    const amp = ys[i] - base;
    if (!(amp > minSigma * noise)) continue;
    out.push({ i, lambda: xs[i], amp });
  }
  return out;
}

/* Опознание лампы.

   Это не украшение, а защита. Без него кнопка, нажатая на спектре факела,
   молча запишет полтора десятка «измерений аппаратной функции» по линиям
   плазмы — а они уширены сами по себе, и прямая FWHM(λ) после этого лжёт.
   Проверено: на EVA_fakel_-4mm автопоиск находит 13 годных по всем прочим
   признакам линий, и ни одна из них не годится.

   Опознаём по трём условиям сразу, потому что каждое поодиночке обманывает:

     - совпало не меньше двух линий — одна совпадает случайно;
     - нашлась хотя бы половина табличных линий, попадающих в диапазон, —
       лампа показывает все свои линии, а у чужого спектра совпадут одна-две;
     - сдвиги совпавших линий согласованы — у настоящей лампы это общий
       сдвиг шкалы, у случайных совпадений разброс.

   Заодно получаем проверку шкалы: общий сдвиг виден числом. */
function apparIdentifyLamp(peaks, xs, tolNm = 0.4){
  const lo = Math.min(xs[0], xs[xs.length-1]);
  const hi = Math.max(xs[0], xs[xs.length-1]);

  const tryOne = (key) => {
    const ov = OVERLAYS[key];
    if (!ov || !ov.lines) return null;
    // край диапазона отбрасываем: линия у самого края обрезана
    const inRange = ov.lines.filter(r => r.lambda > lo + 1 && r.lambda < hi - 1);
    if (!inRange.length) return null;

    const offs = [];
    for (const r of inRange){
      let best = null, bestD = tolNm;
      for (const p of peaks){
        const d = Math.abs(p.lambda - r.lambda);
        if (d < bestD){ bestD = d; best = p; }
      }
      if (best) offs.push(best.lambda - r.lambda);
    }
    if (!offs.length) return null;
    offs.sort((a, b) => a - b);
    const shift = offs[offs.length >> 1];
    const spread = offs[offs.length - 1] - offs[0];
    return {
      key, name: ov.name, matched: offs.length, inRange: inRange.length,
      shift, spread,
      ok: offs.length >= 2 && offs.length >= inRange.length * 0.5 && spread < 0.15,
    };
  };

  const all = ['hg_i', 'ar_i'].map(tryOne).filter(Boolean);
  if (!all.length) return { ok: false, matched: 0, shift: null };
  all.sort((a, b) => (b.ok - a.ok) || (b.matched - a.matched));
  return all[0];
}

/* Полный проход по спектру. Возвращает годные измерения и — отдельно —
   отбракованные с причиной: молчаливая отбраковка выглядит как будто
   линии в спектре нет. */
function apparAutoScan(ds, { minSigma = 12, isolation = 5 } = {}){
  const xs = ds.x, ys = ds.y;
  if (!xs || !ys || ys.length < 32) return { error: 'В наборе слишком мало точек' };

  const noise = apparNoise(ys);
  if (!(noise > 0)) return { error: 'Не удалось оценить шум спектра' };

  const cand = apparPeakCandidates(xs, ys, noise, minSigma);
  if (!cand.length) return { error: 'Линий над шумом не нашлось. Это спектр лампы?' };

  const lamp = apparIdentifyLamp(cand, xs);

  const good = [], bad = [];
  const seen = [];
  for (const c of cand){
    const r = measureLineProfile(ds, c.lambda);
    if (r.error){ bad.push({ lambda: c.lambda, why: r.error }); continue; }

    /* Соседние кандидаты часто сходятся к одному и тому же максимуму:
       measureLineProfile сама подтягивается к локальному пику. */
    if (seen.some((v) => Math.abs(v - r.lambda) < 1e-6)) continue;
    seen.push(r.lambda);

    /* Изоляция — по расстоянию до ближайшего ДРУГОГО пика, в ширинах
       самой линии. В нанометрах порог не годится: на краю диапазона
       линии у́же, чем в середине. */
    let near = Infinity;
    for (const o of cand){
      const d = Math.abs(o.lambda - r.lambda);
      if (d > 1e-6 && d < near) near = d;
    }

    const why =
      r.saturated ? 'вершина срезана (насыщение)'
      : r.brightest ? 'самая яркая линия — крылья рассеяния завышают ширину'
      /* Меньше двух отсчётов на ширину — мерить нечего. Два-три оставляем:
         ручное измерение их принимает, в таблице они помечены «грубо»,
         и на DualUV с шагом 0.042 нм линии лампы дают ровно столько.
         Отбраковывать их здесь значило бы, что на этом приборе кнопка
         не находит вообще ничего. */
      : r.points < 2 ? `на ширину ${r.points} отсч. — мерить нечего`
      : r.looksLikeHead ? 'склоны разной крутизны — похоже на кант полосы'
      : near < isolation * r.fwhm ? `соседняя линия в ${near.toFixed(3)} нм (${(near / r.fwhm).toFixed(1)} ширины)`
      : null;

    if (why) bad.push({ lambda: r.lambda, why });
    else good.push(r);
  }

  /* Выброс по ширине среди отобранных — почти всегда слипшийся дублет,
     который прошёл проверку изоляции потому, что вторая линия слаба.
     Медиана устойчива, поэтому сравниваем с ней. */
  if (good.length >= 4){
    const w = good.map((r) => r.fwhm).sort((a, b) => a - b);
    const med = w[w.length >> 1];
    for (let i = good.length - 1; i >= 0; i--){
      if (good[i].fwhm > med * 1.6){
        bad.push({ lambda: good[i].lambda, why: `ширина ${good[i].fwhm.toFixed(3)} нм против медианных ${med.toFixed(3)} — вероятно дублет` });
        good.splice(i, 1);
      }
    }
  }

  return { good, bad, noise, lamp, total: cand.length };
}

/* Что показывать в таблице измерений.

   Измерения копятся годами и по разным приборам, а нужны почти всегда
   только те, что относятся к открытому спектру: видеть чужие двадцать
   строк, чтобы найти свои три, — работа впустую. На расчёты фильтр не
   влияет никак: и подгонка FWHM(λ), и профиль прибора и раньше брали
   только измерения своего спектрометра, тут менялась одна выдача.

   '' — прибор открытого спектра (по умолчанию: подстраивается само),
   '*' — все приборы, иначе серийный номер. */
const APPAR_DEV_KEY = 'apparFilterDev';
let apparFilterDev = (() => {
  try { return localStorage.getItem(APPAR_DEV_KEY) ?? ''; } catch(e){ return ''; }
})();
let apparFilterDs = '*';

const APPAR_NO_DEV = 'прибор не записан';
const apparDevOf = (m) => m.device || APPAR_NO_DEV;

/* Прибор, на который смотрит человек: у видимого спектра, иначе у любого
   открытого. Пока спектров нет, фильтровать не по чему — показываем всё. */
function apparCurrentDevice(){
  const ds = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  return ds ? deviceOf(ds) : null;
}

function apparVisibleMeasurements(){
  const all = apparMeasurements.map((m, i) => ({ m, i }));
  let dev = apparFilterDev;
  if (dev === '') dev = apparCurrentDevice() || '*';
  let out = dev === '*' ? all : all.filter(o => apparDevOf(o.m) === dev);
  if (apparFilterDs !== '*') out = out.filter(o => (o.m.ds || '') === apparFilterDs);
  return { rows: out, dev, total: all.length };
}

function apparDrawTable(){
  const host = $('#apparTable');
  if (!apparMeasurements.length){ host.innerHTML = ''; return; }

  const view = apparVisibleMeasurements();

  /* Мало отсчётов на линию — измерение грубое, и это надо видеть, не наводя
     курсор. Цвет здесь не единственный носитель: рядом стоит слово. */
  const rows = view.rows.map(({ m, i }) => `<tr>
    <td class="num r">${m.lambda.toFixed(2)}</td>
    <td class="num r">${m.fwhm.toFixed(3)}</td>
    <td class="num r">${m.points == null ? '—' : m.points < 3
      ? `<span class="status status--warn" title="Линия покрыта менее чем 3 отсчётами — измерение грубое">${m.points} · грубо</span>`
      : m.points}</td>
    <td>${escHtml(m.shape)}${m.shapeBorderline ? ' <span class="hint" title="Отношение ширин на 1/10 и 1/2 высоты близко к границе между формами — название неустойчиво">≈</span>' : ''}${m.looksLikeHead
      ? ' <span class="status status--warn" title="Склоны разной крутизны — похоже на кант полосы, а не на линию. Ширина завышена">кант?</span>'
      : ''}</td>
    <td class="hint">${escHtml(m.ds || '')}${m.device ? '<br>' + escHtml(m.device) : ''}${m.source ? '<br>' + escHtml(m.source) : ''}</td>
    <td><button class="quiet" data-appar-del="${i}" aria-label="Удалить измерение ${m.lambda.toFixed(2)} нм" title="Удалить измерение">×</button></td>
  </tr>`).join('');

  /* Зависимость FWHM(λ) — по каждому прибору отдельно.

     Общая прямая по всем измерениям была ошибкой: спектрометры серии
     разные, и сведённые вместе они дают наклон, отражающий разницу между
     приборами, а не ход по длине волны. */
  const byDev = new Map();
  for (const { m } of view.rows){
    const key = apparDevOf(m);
    if (!byDev.has(key)) byDev.set(key, []);
    byDev.get(key).push(m);
  }

  const fit = [...byDev.entries()].map(([dev, list]) => {
    const range = list.length
      ? `${Math.min(...list.map(m=>m.lambda)).toFixed(0)}–${Math.max(...list.map(m=>m.lambda)).toFixed(0)} нм`
      : '';
    const line = apparLine(list);
    const title = dev === APPAR_NO_DEV ? dev : deviceTitle(dev);
    if (!line){
      return `<p class="hint" style="margin-top:var(--s-2)"><b>${escHtml(title)}</b>:
        одно измерение, ${list[0].fwhm.toFixed(3)} нм на ${list[0].lambda.toFixed(1)} нм.
        Для зависимости нужно хотя бы два в разных участках.</p>`;
    }
    const spread = Math.max(...list.map(m=>m.fwhm)) - Math.min(...list.map(m=>m.fwhm));
    return `<p class="hint" style="margin-top:var(--s-2)"><b>${escHtml(title)}</b>:
      FWHM(λ) = ${line.a.toFixed(4)} ${line.b>=0?'+':'−'} ${Math.abs(line.b).toExponential(3)}·λ нм
      по ${line.n} измерениям в ${range}, среднее ${line.mean.toFixed(3)} нм, разброс ${spread.toFixed(3)} нм.
      За пределами этого участка не экстраполируется.</p>`;
  }).join('');

  const mixed = byDev.size > 1
    ? `<p class="hint" style="margin-top:var(--s-2)">Показаны измерения с ${byDev.size} приборов.
       Они не сводятся в одну зависимость: у спектрометров разные решётки и разное разрешение.
       При расчёте берутся только измерения того прибора, которым снят спектр.</p>`
    : '';

  /* --- чем фильтруем --- */
  const devs = [...new Set(apparMeasurements.map(apparDevOf))].sort();
  const cur = apparCurrentDevice();
  const curLabel = cur ? deviceTitle(cur) : 'спектр не открыт';
  const devOpt = (v, text, sel) => `<option value="${escHtml(v)}"${sel ? ' selected' : ''}>${escHtml(text)}</option>`;
  const devSel = `<select id="apparFilterDev" title="Измерения других спектрометров прячутся: они всё равно не участвуют в расчёте для этого спектра">
      ${devOpt('', `прибора открытого спектра — ${curLabel}`, apparFilterDev === '')}
      ${devOpt('*', `все приборы (${apparMeasurements.length})`, apparFilterDev === '*')}
      ${devs.map(d => devOpt(d, `${d === APPAR_NO_DEV ? d : deviceTitle(d)} (${apparMeasurements.filter(m => apparDevOf(m) === d).length})`, apparFilterDev === d)).join('')}
    </select>`;

  /* Список спектров — только внутри выбранного прибора: предлагать файлы,
     которых в таблице всё равно уже нет, значит предлагать пустой выбор. */
  const inDev = apparFilterDev === '*'
    ? apparMeasurements
    : apparMeasurements.filter(m => apparDevOf(m) === (apparFilterDev === '' ? (cur || '\0') : apparFilterDev));
  const dsList = [...new Set(inDev.map(m => m.ds || ''))].filter(Boolean).sort();
  if (apparFilterDs !== '*' && !dsList.includes(apparFilterDs)) apparFilterDs = '*';
  const dsSel = dsList.length > 1
    ? `<label for="apparFilterDs">спектр</label>
       <select id="apparFilterDs">
         ${devOpt('*', `любой (${dsList.length})`, apparFilterDs === '*')}
         ${dsList.map(d => devOpt(d, d, apparFilterDs === d)).join('')}
       </select>`
    : '';

  const hidden = view.total - view.rows.length;
  const note = hidden > 0
    ? `<span class="hint">скрыто ${hidden} — сняты на других приборах или спектрах</span>`
    : '';

  const bar = `<div class="row" style="margin-bottom:var(--s-2)">
      <label for="apparFilterDev">показывать измерения</label>${devSel}${dsSel}${note}
    </div>`;

  const empty = view.rows.length
    ? ''
    : `<p class="hint">Для этого прибора измерений пока нет. Переключите список на «все приборы», чтобы увидеть остальные ${view.total}.</p>`;

  host.innerHTML = bar + (view.rows.length ? `<div class="tbl-wrap"><table class="tbl">
    <thead><tr>
      <th class="r">λ, нм</th>
      <th class="r">FWHM, нм</th>
      <th class="r" title="Сколько отсчётов приходится на ширину линии">точек</th>
      <th>форма</th>
      <th>спектр и прибор</th>
      <th><span class="vh">Удалить</span></th>
    </tr></thead><tbody>${rows}</tbody></table></div>` : '') + empty + fit + mixed;

  const dv = $('#apparFilterDev');
  if (dv) dv.addEventListener('change', () => {
    apparFilterDev = dv.value;
    apparFilterDs = '*';                 // прибор сменился — старый файл к нему не относится
    try { localStorage.setItem(APPAR_DEV_KEY, apparFilterDev); } catch(e){}
    apparDrawTable();
  });
  const dsv = $('#apparFilterDs');
  if (dsv) dsv.addEventListener('change', () => { apparFilterDs = dsv.value; apparDrawTable(); });

  host.querySelectorAll('[data-appar-del]').forEach(b => {
    b.addEventListener('click', ()=>{
      apparMeasurements.splice(Number(b.dataset.apparDel), 1);
      apparSave(); apparDrawTable();
    });
  });
}

$('#apparMeasure').addEventListener('click', ()=>{
  const msg = $('#apparMsg');
  const lam = lastMarkLambda();
  if (lam == null){ msg.textContent = 'Поставьте метку на узкую изолированную линию'; return; }

  const mark = lineMarks[lineMarks.length - 1];
  const ds = dataSets.find(d => d.name === mark.ds_name) || dataSets[0];
  if (!ds){ msg.textContent = 'Нет загруженного спектра'; return; }

  const r = measureLineProfile(ds, lam);
  if (r.error){ msg.textContent = r.error; return; }

  /* Насыщенную линию не записываем вовсе: её ширина не имеет отношения
     к прибору, а в таблице она выглядит как полноценное измерение и
     портит всю зависимость. */
  if (r.saturated){
    msg.textContent = `λ=${r.lambda.toFixed(2)} нм: вершина срезана (насыщение). ` +
      `Ширина ${r.fwhm.toFixed(3)} нм завышена и не записана — снимите лампу с меньшей экспозицией ` +
      'или возьмите более слабую линию.';
    msg.className = 'status status--error';
    return;
  }

  apparMeasurements.push({
    lambda: r.lambda, fwhm: r.fwhm, shape: r.shape,
    ratio: r.ratio, points: r.points, ds: ds.name.split('/').pop(),
    /* Прибор запоминаем вместе с измерением. Без этого ширины разных
       спектрометров сводились в одну прямую FWHM(λ), и «зависимость от
       длины волны» получалась из разницы между приборами: DualUV с шагом
       0.042 нм и 80V с шагом 0.150 нм давали формулу, экстраполяция
       которой на полосу OH завышала ширину вдвое. */
    device: (ds.meta && ds.meta.spectrometer) || null,
    /* Дата съёмки того спектра, по которому измерена ширина. Аппаратная
       функция уходит со временем так же, как и шкала, и без даты набор
       измерений нельзя отнести ни к какой эпохе. */
    date: (ds.meta && ds.meta.date) || null,
    asym: r.asym,
    looksLikeHead: r.looksLikeHead,
    fwhmCorrected: r.fwhmCorrected,
    shapeBorderline: r.shapeBorderline,
    ratio: r.ratio,
  });
  apparMeasurements.sort((a,b)=>a.lambda-b.lambda);
  apparSave();
  apparDrawTable();

  $('#apparFwhm').value = r.fwhm.toFixed(3);
  if ($('#apparShape').value === 'auto') { /* форма берётся из измерения */ }
  /* «Последнее измерение» в начале — не украшение: без этих слов строка
     читается как вывод по всей таблице, и разные формы у соседних строк
     выглядят противоречием. */
  msg.textContent = `Последнее измерение — λ=${r.lambda.toFixed(2)} нм: FWHM ${r.fwhm.toFixed(3)} нм, ${r.shape}`
    + (r.brightest ? ' — самая яркая линия спектра, ширина завышена крыльями рассеяния: возьмите послабее' : '')
    + (r.fwhmCorrected < r.fwhm * 0.99
        ? ` (с поправкой на редкую сетку ${r.fwhmCorrected.toFixed(3)} нм)`
        : '')
    + (r.points < 3 ? ' — мало отсчётов на линию, измерение грубое' : '')
    + (r.looksLikeHead
        ? ' — склоны разной крутизны, похоже на КАНТ полосы, а не линию: ширина завышена'
        : '');
  if (r.looksLikeHead || r.brightest) msg.className = 'status status--warn';
  else msg.className = 'status';
});

$('#apparAuto').addEventListener('click', ()=>{
  const msg = $('#apparMsg');
  const ds = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  if (!ds){ msg.textContent = 'Нет загруженного спектра'; msg.className = 'status status--error'; return; }

  const r = apparAutoScan(ds);
  if (r.error){ msg.textContent = r.error; msg.className = 'status status--error'; return; }

  /* Пока лампа не опознана — ничего не записываем. Показать найденное
     полезно (вдруг лампа есть, а таблица линий её не знает), но молча
     занести линии факела в аппаратную функцию нельзя. */
  if (!r.lamp || !r.lamp.ok){
    const found = r.good.length
      ? ' Узких изолированных линий нашлось ' + r.good.length + ': ' +
        r.good.slice(0, 6).map(g => g.lambda.toFixed(1)).join(', ') +
        (r.good.length > 6 ? ' и др.' : '') + '.'
      : '';
    msg.innerHTML = 'Это не похоже на спектр калибровочной лампы' +
      (r.lamp && r.lamp.matched
        ? ' (с таблицей ' + escHtml(r.lamp.name) + ' совпало ' + r.lamp.matched + ' из ' + r.lamp.inRange + ')'
        : '') +
      ', поэтому ничего не записано: линии плазмы уширены сами по себе, ' +
      'и аппаратная функция по ним будет завышена.' + found +
      ' Если линия всё же узкая и изолированная — поставьте метку и нажмите «Измерить по метке».';
    msg.className = 'status status--warn';
    return;
  }

  const device = (ds.meta && ds.meta.spectrometer) || null;
  /* Уже измеренное не дублируем: человек мог поставить метку руками,
     и две строки на одну линию портят прямую FWHM(λ) вдвое сильнее,
     чем одна плохая. */
  const already = (lam) => apparMeasurements.some(
    (m) => m.device === device && Math.abs(m.lambda - lam) < 0.05);

  let added = 0, dup = 0;
  for (const m of r.good){
    if (already(m.lambda)){ dup++; continue; }
    apparMeasurements.push({
      lambda: m.lambda, fwhm: m.fwhm, shape: m.shape,
      ratio: m.ratio, points: m.points, ds: ds.name.split('/').pop(),
      device,
      date: (ds.meta && ds.meta.date) || null,
      asym: m.asym, looksLikeHead: m.looksLikeHead,
      fwhmCorrected: m.fwhmCorrected, shapeBorderline: m.shapeBorderline,
      source: 'автопоиск',
    });
    added++;
  }
  apparMeasurements.sort((a,b)=>a.lambda-b.lambda);

  /* Профиль прибора: подпись берём из имени файла лампы — человек уже
     дописал туда «DualUV» или «EVA», и это единственное место, где
     понятное имя спектрометра вообще есть. Дальше apparSave сам положит
     измерения в spectrometers/<номер>.json. */
  const prof = deviceProfileEnsure(device, ds);
  if (prof) prof.lamp = { name: r.lamp.name, file: ds.name, date: new Date().toISOString() };

  apparSave();
  apparDrawTable();
  deviceInfoRender();

  const lamp = `лампа опознана как ${r.lamp.name}: совпало ${r.lamp.matched} из ${r.lamp.inRange} табличных линий` +
    (Math.abs(r.lamp.shift) > 0.05
      ? `, шкала сдвинута на ${r.lamp.shift >= 0 ? '+' : '−'}${Math.abs(r.lamp.shift).toFixed(2)} нм — нажмите «Калибровать по лампе»`
      : '');

  /* Причины отбраковки показываем свёрнутым списком: без них «нашёл 14,
     взял 4» читается как сбой, а это как раз правильная работа. */
  const why = r.bad.length
    ? '<details style="margin-top:var(--s-2)"><summary class="hint">отсеяно ' + r.bad.length +
      ' — почему</summary><ul class="hint" style="margin:var(--s-1) 0 0 var(--s-3)">' +
      r.bad.sort((a,b)=>a.lambda-b.lambda)
           .map(b => '<li>' + b.lambda.toFixed(2) + ' нм — ' + escHtml(b.why) + '</li>').join('') +
      '</ul></details>'
    : '';

  const saved = device
    ? ` Записано в профиль прибора ${escHtml(deviceTitle(device))} — на других его спектрах ширина возьмётся отсюда сама.`
    : ' Серийный номер прибора в файле не записан, поэтому измерения остались только в этом окне.';

  msg.innerHTML = `Пиков над шумом ${r.total}, годных ${r.good.length}, добавлено ${added}` +
    (dup ? `, уже было ${dup}` : '') + '. ' + lamp + '.' + saved + why;
  msg.className = added ? 'status' : 'status status--warn';
});

$('#apparClear').addEventListener('click', ()=>{
  /* Измерения теперь лежат и в профилях приборов на диске, поэтому кнопка
     стирает больше, чем видно на экране, — об этом надо сказать прямо. */
  if (apparMeasurements.length && !confirm(
      'Удалить все измерения аппаратной функции?\n\n' +
      'Из профилей приборов они тоже уйдут. Калибровка шкалы по лампе останется.')) return;
  apparMeasurements = [];
  apparSave(); apparDrawTable(); deviceInfoRender();
  $('#apparMsg').textContent = '';
});

/* Ширина аппаратной функции на нужной длине волны:
   по измерениям, если они есть, иначе — из поля ввода */
/* Прямая FWHM(λ) по набору измерений одного прибора. */
function apparLine(list){
  const n = list.length;
  if (n < 2) return null;
  let Sx=0, Sy=0, Sxx=0, Sxy=0;
  for (const m of list){ Sx+=m.lambda; Sy+=m.fwhm; Sxx+=m.lambda*m.lambda; Sxy+=m.lambda*m.fwhm; }
  const det = n*Sxx - Sx*Sx;
  if (!(Math.abs(det) > 1e-9)) return null;
  const b = (n*Sxy - Sx*Sy)/det;
  const a = (Sy - b*Sx)/n;
  /* Разброс измерений вокруг прямой. Он и есть та неопределённость
     ширины, которую видно по самим измерениям: назначать её числом
     «процентов от ширины» нельзя — тогда систематическая погрешность
     температуры получается свойством того, кто это число выбрал. */
  let ss = 0;
  for (const m of list) ss += (m.fwhm - (a + b*m.lambda))**2;
  const rms = n > 2 ? Math.sqrt(ss/(n-2)) : Math.sqrt(ss/n);
  return { a, b, n, mean: Sy/n, rms };
}

/* Ширина аппаратной функции на нужной длине волны.

   Считается ТОЛЬКО по измерениям того прибора, которым снят спектр.
   Разные спектрометры серии — разные приборы с разными решётками, и общей
   зависимости FWHM(λ) у них нет: сведённые вместе, они дают ложную прямую,
   а её экстраполяция промахивается вдвое. Если для нужного прибора
   измерений нет, честнее вернуть ручное значение, чем чужое. */
/* Чего мы не знаем про аппаратную функцию — по её собственным измерениям.

   Нужно для оценки того, во сколько градусов обходится это незнание
   (см. instrumentSystematics в synth.js). Границы вариаций берутся
   отсюда, а не из кода: измерена ширина по десятку линий — вариации
   узкие и вклад мал; не измерена вовсе — вклад велик, и это честный
   ответ, а не придирка.

   Формы в таблице записаны по-русски и определяются по отношению ширин
   на 1/10 и 1/2 высоты. Способ грубый, у границ название неустойчиво —
   такие строки помечены shapeBorderline, и тогда в набор идут обе
   соседние формы. */
function apparProfileUncertainty(lambda, device, fallbackWidth){
  const own = device ? apparMeasurements.filter(m => m.device === device) : apparMeasurements.slice();
  const width = apparWidthAt(lambda, device) || (fallbackWidth > 0 ? fallbackWidth : null);
  const code = (name) => name === 'лоренцева' ? 'lorentz'
    : name === 'фойгтова' ? 'voigt'
    : name === 'гауссова' ? 'gauss' : null;

  if (!own.length){
    /* Профиль не измерен вовсе: и ширина, и форма — догадка. Это как раз
       тот случай, когда оценка нужнее всего, поэтому молчать нельзя;
       но и точности здесь нет — вариации берутся с запасом, и об этом
       сказано в source. */
    return width > 0
      ? { fwhmSigma: Number((width*0.1).toFixed(4)), shapes: ['gauss','voigt'],
          source: 'аппаратная функция не измерена — вариации взяты с запасом (10 % ширины, обе формы)' }
      : null;
  }

  const shapes = new Set();
  let borderline = false;
  for (const m of own){
    const c = code(m.shape);
    if (c) shapes.add(c);
    if (!c || m.shapeBorderline) borderline = true;
  }
  /* Форма в программе определяется по отношению ширин на 1/10 и 1/2
     высоты — способ грубый, у границ название неустойчиво, и по одному
     измерению считать форму установленной нельзя. Уверенной её признаём
     только когда три и больше измерений назвали одну и ту же форму и ни
     одно не оказалось пограничным; иначе в набор идёт и соседняя. */
  if (own.length < 3 || borderline || shapes.size > 1){
    shapes.add('voigt');
    if (shapes.has('lorentz')) shapes.add('lorentz'); else shapes.add('gauss');
  }

  const line = own.length >= 2 ? apparLine(own) : null;
  const sigma = line && line.rms > 0
    ? Math.max(line.rms, 0.002)
    : (width > 0 ? width*0.05 : 0.005);

  return {
    fwhmSigma: Number(sigma.toFixed(4)),
    shapes: [...shapes].slice(0, 3),
    source: (own.length >= 2
      ? `${own.length} измерений аппаратной функции, разброс вокруг зависимости FWHM(λ) ${sigma.toFixed(3)} нм`
      : 'одно измерение аппаратной функции — разброс неизвестен, взято 5 % ширины')
      + (own.length < 3 || borderline || shapes.size > 1
          ? '; форма не установлена надёжно, считаем обе'
          : '; форма подтверждена измерениями'),
  };
}

function apparWidthAt(lambda, device){
  const own = device
    ? apparMeasurements.filter(m => m.device === device)
    : apparMeasurements;

  const line = apparLine(own);
  /* Экстраполяция за пределы измеренного участка ненадёжна, а прямая по
     двум точкам может уйти в отрицательные значения. Держим результат
     в границах измеренного разброса. */
  if (line){
    const v = line.a + line.b * lambda;
    const lo = Math.min(...own.map(m => m.fwhm)) * 0.5;
    const hi = Math.max(...own.map(m => m.fwhm)) * 2;
    return Math.min(hi, Math.max(lo, v));
  }
  if (own.length === 1) return own[0].fwhm;

  const manual = bzNumber($('#apparFwhm').value);
  return Number.isFinite(manual) && manual > 0 ? manual : null;
}

/* Название прибора, которым снят спектр. */
function deviceOf(ds){
  return (ds && ds.meta && ds.meta.spectrometer) || null;
}

/* ===== Профиль спектрометра =====

   И аппаратная функция, и поправка шкалы — свойства прибора, а не файла.
   Измерив их однажды по калибровочной лампе, держать их надо под рукой на
   любом спектре с того же спектрометра и на любом компьютере, а не только
   в памяти этого окна. Поэтому профиль лежит в папке со спектрами
   (`spectrometers/<серийный номер>.json`) и уезжает вместе с ней.

   Прибор узнаётся по серийному номеру из заголовка .rwd8, а не по имени
   файла: имя человек меняет, номер — нет. Понятная подпись (DualUV, EVA)
   берётся из имени файла лампы и хранится в профиле рядом с номером —
   в таблице «2109527U2» не говорит ничего, «DualUV» говорит всё. */

let deviceProfiles = new Map();   // серийный номер -> профиль
let deviceProfilesReady = false;  // до чтения профилей ничего не перезаписываем

/* Подпись прибора из имени файла лампы: «1-220-380_DualUV.RWD8» → DualUV.
   Берём только хвост из латиницы, начинающийся с буквы: у обычных спектров
   в хвосте стоит «-20mm» или «0mm», и подписью прибора это быть не может. */
function guessDeviceLabel(name){
  const stem = String(name || '').split('/').pop().replace(/\.[^.]+$/, '');
  const tail = stem.split('_').pop();
  return /^[A-Za-z][A-Za-z0-9+-]{1,15}$/.test(tail) ? tail : null;
}

/* Как прибор называется в интерфейсе: с подписью, если она известна. */
function deviceTitle(id){
  if (!id) return 'прибор не записан';
  const p = deviceProfiles.get(id);
  return p && p.label ? `${p.label} · ${id}` : id;
}

/* Профиль под запись. ds нужен только чтобы взять подпись из имени файла. */
function deviceProfileEnsure(id, ds){
  if (!id) return null;
  let p = deviceProfiles.get(id);
  if (!p){ p = { id, label: null, fwhm: [], calib: null, lamp: null }; deviceProfiles.set(id, p); }
  if (!p.label && ds) p.label = guessDeviceLabel(ds.name);
  return p;
}

/* Одно и то же измерение должно давать один и тот же текст файла: профили
   лежат в папке со спектрами, а она под присмотром git, и переписанный
   без нужды файл — это лишний коммит на каждом запуске. Поэтому тело
   профиля собирается всегда одинаково, а запись идёт только при отличии. */
const apparFwhmEntry = (m) => ({
  lambda: m.lambda, fwhm: m.fwhm, shape: m.shape, points: m.points, ratio: m.ratio,
  asym: m.asym, looksLikeHead: m.looksLikeHead, fwhmCorrected: m.fwhmCorrected,
  shapeBorderline: m.shapeBorderline, ds: m.ds, source: m.source, date: m.date || null,
});
/* Что уходит в файл профиля.

   Списки с эпохами обязаны быть здесь, и это не формальность: профиль
   переписывается целиком после любого изменения таблицы измерений, и
   поле, забытое в этой строке, молча исчезает с диска. Так чуть не
   пропали и поправки шкалы по эпохам, и наборы аппаратной функции —
   их пишут скрипты, а стирало бы окно, ничего об этом не сказав. */
const deviceBody = (p, fwhm) => ({
  id: p.id, label: p.label || null, fwhm,
  calib: p.calib || null, calibs: p.calibs || undefined,
  fwhmSets: p.fwhmSets || undefined,
  lamp: p.lamp || null,
});

/* Записать профили на диск. Вызывается из apparSave, то есть после любого
   изменения таблицы измерений — отдельной кнопки «сохранить» нет и не надо. */
function apparSyncProfiles(){
  if (!deviceProfilesReady || !window.api || !window.api.deviceSave) return;

  const ids = new Set(deviceProfiles.keys());
  for (const m of apparMeasurements) if (m.device) ids.add(m.device);

  for (const id of ids){
    const p = deviceProfileEnsure(id, null);
    const fwhm = apparMeasurements.filter(m => m.device === id).map(apparFwhmEntry);
    const body = deviceBody(p, fwhm);
    const json = JSON.stringify(body);
    if (p._json === json) continue;          // ничего не изменилось — файл не трогаем

    p.fwhm = fwhm;
    p._json = json;

    /* Пустой профиль на диске только сбивает с толку: если не осталось ни
       измерений, ни калибровки, файл убираем. */
    if (!fwhm.length && !p.calib){
      deviceProfiles.delete(id);
      Promise.resolve(window.api.deviceDelete(id)).catch(()=>{});
    } else {
      Promise.resolve(window.api.deviceSave({ ...body, updated: new Date().toISOString() })).catch(()=>{});
    }
  }
}

/* Чтение профилей при запуске. Измерения из профиля подмешиваем к тем,
   что уже лежат в окне: одно и то же измерение, сделанное на этой машине
   и приехавшее из папки, не должно удвоиться и перекосить прямую FWHM(λ). */
async function deviceProfilesLoad(){
  if (!window.api || !window.api.deviceList){ deviceProfilesReady = true; return; }
  try {
    const res = await window.api.deviceList();
    for (const p of (res && res.items) || []){
      if (!p || !p.id) continue;
      const prof = { label: null, fwhm: [], calib: null, lamp: null, ...p };
      // то, что уже лежит на диске: пока оно не изменилось, файл не переписываем
      prof._json = JSON.stringify(deviceBody(prof, (prof.fwhm || []).map(apparFwhmEntry)));
      deviceProfiles.set(p.id, prof);
    }
  } catch {}
  deviceProfilesReady = true;

  let merged = 0;
  for (const p of deviceProfiles.values()){
    for (const m of p.fwhm || []){
      if (!Number.isFinite(m.lambda) || !Number.isFinite(m.fwhm)) continue;
      const dup = apparMeasurements.find(v => v.device === p.id && Math.abs(v.lambda - m.lambda) < 0.05);
      if (dup){
        /* То же измерение уже лежит в таблице окна — но таблица живёт в
           localStorage и могла сохраниться раньше, чем у измерений появились
           новые поля. Так 13.09.2026 копии без даты съёмки лампы перезаписали
           профили DualUV и EVA: у измерений 2024 года стёрлась дата, а по ней
           выводится эпоха набора, и чужая эпоха превращалась в «неизвестную».
           Поэтому пустые поля локальной копии дополняются из профиля;
           заполненные не трогаются — таблица окна главнее. */
        for (const [k, val] of Object.entries(m)) if (dup[k] == null && val != null) dup[k] = val;
        continue;
      }
      apparMeasurements.push({ ...m, device: p.id });
      merged++;
    }
  }
  if (merged) apparMeasurements.sort((a, b) => a.lambda - b.lambda);
  apparSave();
  apparDrawTable();

  // Спектры могли открыться раньше, чем прочитались профили
  let touched = false;
  for (const ds of dataSets) if (maybeApplyDeviceCalib(ds)) touched = true;
  deviceInfoRender();
  if (touched){ await applyBackgroundIfAny(); redraw(); }
}

/* ===== Калибровка шкалы по линиям лампы =====

   Спектрометр со временем уходит: шкала сдвигается на десятые доли
   нанометра, а иногда и растягивается. На линиях лампы это видно прямо —
   они стоят там, где им положено, и разница между «где» и «где положено»
   и есть поправка. Ставить ради этого метки руками не нужно: линии лампы
   программа уже нашла для аппаратной функции. */

/* Полный список линий того же элемента — только для проверки на слипание,
   на графике он не показывается.

   Короткие списки в OVERLAYS отвечают на вопрос «что подписать», и судить
   по ним об одиночестве линии нельзя: соседа там может просто не быть.
   Ровно так и вышло с ртутью 313.155 — рядом стоит 313.184, при ширине
   прибора 0.11 нм они видны как одна линия, её центр лежит между ними,
   и калибровка по ней тянула прямую λ(x) в сторону на 0.016 нм.

   Соседа ищем только среди линий ТОГО ЖЕ элемента, и это не лень.
   Ar-Hg лампа светит обоими сразу, и формально в 0.03 нм от ртути 365.015
   стоит Ar I 364.983 — но в такой лампе аргон в ультрафиолете почти не
   горит, и данные это подтверждают: на DualUV пара 365.0 ложится точно
   на прямую, проведённую по 253.7 и 296.7, с остатком 0.005 нм. Считать
   её слипшейся значило бы выбросить хорошую линию из четырёх.

   Чего проверка поэтому не увидит: яркую линию другого элемента вплотную
   к нашей. Различить такой случай можно было бы по относительным
   интенсивностям, а их в списках нет.

   Вторая оговорка — в списке Ar I из NIST тесные пары местами уже слиты
   в одну запись, и второй линии в списке просто нет. На калибровку они
   влияют так же; найдётся ещё такая — её надо будет разнести обратно. */
const HG_I_ALL = [
  253.652, 265.204, 265.368, 275.278, 280.352, 289.360, 292.541, 296.728,
  302.150, 312.567, 313.155, 313.184, 334.148, 365.015, 365.484, 366.288,
  366.328, 404.656, 407.783, 435.833, 546.074, 576.960, 579.066,
];

const lampNeighbourCache = new Map();
function lampNeighbourLines(key){
  if (lampNeighbourCache.has(key)) return lampNeighbourCache.get(key);
  let out;
  if (key === 'hg_i'){
    out = HG_I_ALL.slice();
  } else {
    out = [];
    for (const k of ['ar_i', 'ar_ii']){
      const ov = OVERLAYS[k];
      if (ov && ov.lines) for (const r of ov.lines) out.push(r.lambda);
    }
  }
  out.sort((a, b) => a - b);
  lampNeighbourCache.set(key, out);
  return out;
}

/* Ширина линии прямо здесь: для проверки на слипание нужен масштаб
   «на сколько прибор размазывает», а таблица измерений к моменту
   калибровки может быть ещё пуста. */
function lineWidthAt(xs, ys, i){
  const iL = findNearestMinimum(ys, i, -1, 60);
  const iR = findNearestMinimum(ys, i, +1, 60);
  return widthAtFraction(xs, ys, i, Math.min(ys[iL], ys[iR]), 0.5);
}

/* Положение вершины точнее шага сетки: парабола по трём верхним отсчётам.
   Без этого калибровать нечем — сам максимум округлён до шага (0.04 нм на
   DualUV, 0.11 нм на EVA), а поправку ищем как раз такого порядка. */
function peakVertex(xs, ys, i){
  if (i < 1 || i > ys.length - 2) return xs[i];
  const den = ys[i-1] - 2*ys[i] + ys[i+1];
  if (!(Math.abs(den) > 1e-12)) return xs[i];
  const d = 0.5 * (ys[i-1] - ys[i+1]) / den;      // сдвиг вершины в долях шага
  if (!(Math.abs(d) <= 1)) return xs[i];
  return xs[i] + d * (xs[i+1] - xs[i-1]) / 2;
}

/* Найти линии лампы и сопоставить их с таблицей.
   Меряем всегда по СЫРОЙ шкале из файла (xRaw), а не по уже исправленной:
   иначе повторное нажатие накладывало бы поправку на поправку. */
/* Срезана ли вершина.

   Сравнивать отсчёты на равенство нельзя, и это стоило неверной калибровки.
   В сыром файле у сорванной линии стоит подряд 65080, 65080, 65080 — равны
   буквально. Но вычитание тёмнового тока у каждого пикселя своё, и те же
   отсчёты становятся 64755, 64754, 64756: равенства больше нет, а срез
   никуда не делся. Прежняя проверка на `===` при включённом тёмновом токе
   пропускала все срезанные линии подряд.

   Поэтому смотрим не на равенство, а на плоскость: у настоящей линии
   соседний отсчёт ниже вершины на десятки процентов (у EVA на 546 нм —
   0.735 от вершины), у срезанной несколько отсчётов подряд лежат вплотную
   к ней.

   «Вплотную» приходится мерить от шума, а не долей от потолка. Разброс,
   который вносит вычитание тёмнового тока, — это и есть шум: на линии
   398.4 нм у DualV он дал 197 отсчётов, и постоянного допуска в 0.2 %
   потолка (128 отсчётов) не хватило. Отсюда max(0.2 % потолка, 4 шума).

   Двух плоских отсчётов достаточно: одних их мало (у линии, чья вершина
   попала между отсчётами, два верхних тоже равны), но вместе с условием
   «вершина у потолка спектра» это уже однозначно. Проверено на всех
   327 пиках восьми файлов лампы в обоих режимах тёмнового тока: три
   чистых файла дают ноль срезов, пять пересвеченных — находятся все. */
/* Массив, по которому искать срез вершины: отсчёты прибора. Если спектр
   поделён на чувствительность (renderer/response.js), значения умножаются
   обратно — потолок АЦП общий для всех пикселей только в отсчётах, а после
   деления самой высокой может стать другая линия, и настоящий срез прошёл
   бы незамеченным. Годится для y, yEff и ySmooth: множитель плавный. */
function clipView(ds, ys){
  const f = ds && ds.respFactor;
  if (!f || !ys) return ys;
  return Array.from(ys, (v, i) => v * (f[i] || 1));
}

function looksClipped(ys, i, ceiling, noise){
  if (!(ys[i] >= ceiling * 0.98)) return false;
  const tol = Math.max(ceiling * 0.002, 4 * (noise > 0 ? noise : 0));
  let flat = 0;
  for (let k = i - 3; k <= i + 3; k++){
    if (k < 0 || k >= ys.length) continue;
    if (Math.abs(ys[k] - ys[i]) <= tol) flat++;
  }
  return flat >= 2;
}

function apparLampScan(ds, tolNm = 0.4){
  const xs = ds.xRaw || ds.xOrig || ds.x;
  /* Лампа — в отсчётах прибора: и срез, и пороги шума считаются в них. */
  const ys = clipView(ds, ds.y);
  if (!xs || !ys || ys.length < 32) return { error: 'В наборе слишком мало точек' };

  const noise = apparNoise(ys);
  if (!(noise > 0)) return { error: 'Не удалось оценить шум спектра' };

  const cand = apparPeakCandidates(xs, ys, noise, 12);
  if (!cand.length) return { error: 'Линий над шумом не нашлось. Это спектр лампы?' };

  const lamp = apparIdentifyLamp(cand, xs, tolNm);
  if (!lamp || !lamp.ok) return { lamp, pairs: [] };

  const lo = Math.min(xs[0], xs[xs.length-1]);
  const hi = Math.max(xs[0], xs[xs.length-1]);
  const ceiling = Math.max(...ys);
  const step = Math.abs(xs[1] - xs[0]) || 0.05;

  /* Калибровочная лампа светит ртутью и аргоном СРАЗУ, а опознание
     выбирает из них один — тот, по которому совпадений больше. Брать
     дальше только его значит выбросить половину плеча, и это не мелочь.

     У EVA ртуть попадает в диапазон тремя линиями: 546.1, 577.0, 579.1.
     Плечо 33 нм — по такому куску наклон не найти, программа честно
     кладёт постоянный сдвиг +0.013 нм. А линии аргона той же лампы стоят
     на 696–738 нм, и там нужная поправка уже +0.034…+0.055: сдвига не
     хватает втрое, метки садятся мимо пиков, и именно это видно глазом
     на факеле.

     Взяв оба элемента, получаем плечо 192 нм вместо 33 и остаток
     ±0.008 нм вместо +0.046…+0.072. */
  const pairs = [];
  const used = new Set();
  const byEl = {};
  let saturated = 0, blended = 0;

  const collect = (key) => {
    const ov = OVERLAYS[key];
    if (!ov || !ov.lines) return [];
    const near = lampNeighbourLines(key);
    const got = [];
    for (const r of ov.lines){
    if (!(r.lambda > lo + 1 && r.lambda < hi - 1)) continue;
    /* Ищем вокруг общего сдвига, найденного при опознании: так соседний
       чужой пик не перехватывает совпадение у своей линии. */
    let best = null, bestD = tolNm;
    for (const p of cand){
      const d = Math.abs(p.lambda - (r.lambda + lamp.shift));
      if (d < bestD){ bestD = d; best = p; }
    }
    if (!best || used.has(best.i)) continue;
    const i = best.i;
    used.add(i);
    /* Срезанную вершину пропускаем, и это не мелочь. На тех же лампах,
       снятых с большей экспозицией, плато сдвигает найденный центр на
       0.1–0.4 нм — то есть вносит ошибку, которую калибровка как раз
       и должна убрать, только с обратным знаком. На EVA файл с 1000 мс
       давал сдвиг −0.060 нм там, где чистый файл со 100 мс даёт +0.013. */
    if (looksClipped(ys, i, ceiling, noise)){ saturated++; continue; }

    /* Проверка на слипание. Если в полутора аппаратных ширинах от
       табличной длины волны стоит ещё одна линия лампы, прибор покажет
       их одним пиком, а его вершина будет не там, где написано в
       таблице. Для ширины это мелочь (0.03 нм в квадратуре к 0.11
       почти ничего не меняют), а для калибровки — половина отделяющего
       их расстояния, то есть как раз тот порядок, который мы ищем.
       Поэтому здесь такие линии не берём вовсе, а в автопоиске ширины
       оставляем. */
    const w = lineWidthAt(xs, ys, i);
    const win = 1.5 * (w > 0 ? w : 3 * step);
    if (near.some(v => Math.abs(v - r.lambda) > 1e-6 && Math.abs(v - r.lambda) < win)){ blended++; continue; }

      got.push({ x: peakVertex(xs, ys, i), lr: r.lambda, el: r.label, key });
    }
    return got;
  };

  /* Сначала опознанный элемент — он заведомо тот самый. */
  const primary = collect(lamp.key);
  for (const p of primary) pairs.push(p);
  byEl[lamp.key] = primary.length;

  const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
  const shiftOf = (list) => median(list.map(p => p.lr - p.x));

  /* Второй элемент берём с оговоркой: если лампа на самом деле чистая
     ртутная, случайные совпадения с таблицей аргона дадут разнобойный
     сдвиг. Поэтому требуем от него не меньше двух линий и согласия с
     первым элементом: своя лампа сдвинута одинаково, чужие совпадения —
     как попало. */
  for (const key of ['hg_i', 'ar_i']){
    if (key === lamp.key) continue;
    const extra = collect(key);
    const s0 = shiftOf(primary), s1 = shiftOf(extra);
    if (extra.length >= 2 && s0 != null && s1 != null && Math.abs(s1 - s0) < 0.1){
      for (const p of extra) pairs.push(p);
      byEl[key] = extra.length;
    } else if (extra.length){
      byEl[key] = 0;
    }
  }

  pairs.sort((a, b) => a.lr - b.lr);
  return { lamp, pairs, saturated, blended, noise, cand, lo, hi, byEl };
}

/* Поправка по парам «где линия — где ей положено».

   Наклон ищем не по числу линий, а по тому, на каком куске они лежат.
   Двух точек мало всегда — прямая пройдёт через них точно и соврёт между
   ними. Но и десяток линий, сбившихся в тридцати нанометрах, ничего не
   говорит о наклоне на всём диапазоне: полученный по такому куску угол,
   вынесенный на двести нанометров в сторону, врёт больше, чем простой
   сдвиг. Поэтому требуем и трёх линий, и участка не у́же пятой части
   диапазона. */
function apparCalibFit(pairs, span){
  const n = pairs.length;
  if (n < 2) return null;

  const lrs = pairs.map(p => p.lr);
  const covered = Math.max(...lrs) - Math.min(...lrs);
  const needed = Math.max(20, (span > 0 ? span : 0) * 0.15);
  const slopeOk = n >= 3 && covered >= needed;

  let calib;
  if (!slopeOk){
    const offs = pairs.map(p => p.lr - p.x).sort((a, b) => a - b);
    const shift = offs[offs.length >> 1];
    calib = { type: 'shift', shift,
      info: `общий сдвиг ${shift >= 0 ? '+' : '−'}${Math.abs(shift).toFixed(4)} нм` +
        (n >= 3 ? ` (линии уложились в ${covered.toFixed(0)} нм — по такому куску о наклоне судить нельзя)` : '') };
  } else {
    calib = fitSegment(pairs, n >= 8);
  }

  const res = pairs.map(p => p.lr - applyCalib(p.x, calib));
  calib.n = n;
  calib.rms = Math.sqrt(res.reduce((s, r) => s + r * r, 0) / n);
  calib.maxRes = Math.max(...res.map(Math.abs));
  calib.range = [Math.min(...pairs.map(p => p.lr)), Math.max(...pairs.map(p => p.lr))];
  const mid = (calib.range[0] + calib.range[1]) / 2;
  calib.shiftAt = applyCalib(mid, calib) - mid;
  calib.id = Date.now();
  return calib;
}

/* fitSegment дописывает RMS прямо в свою строку — в панели меток она там
   единственная. Здесь остаток печатается отдельно и подробнее, поэтому
   хвост убираем: одно и то же число дважды подряд читается как опечатка. */
const calibText = (c) => String(c && c.info || '').replace(/,\s*RMS\s*=\s*[\d.]+\s*нм\s*$/, '');

/* Приложить поправку к набору. Исходная шкала из файла хранится отдельно
   (xRaw) и не переписывается — поэтому пересчёт всегда идёт от неё, и
   новая калибровка заменяет прежнюю, а не складывается с ней. */
function dsApplyCalib(ds, calib){
  if (!ds.xRaw) ds.xRaw = (ds.xOrig || ds.x).slice();
  ds.xOrig = calib ? ds.xRaw.map(v => applyCalib(v, calib)) : ds.xRaw.slice();
  ds.x = ds.xOrig.slice();
  ds.calib = calib || null;
  ds.calibId = calib ? calib.id : null;
  /* Отклик задан по длине волны: шкала сдвинулась — пересчитать множители. */
  if (ds.yRaw && typeof SpecResponse !== 'undefined') SpecResponse.apply(ds, deviceOf(ds));
}

/* При открытии спектра — приложить поправку его прибора, если она есть
   И если она той же эпохи, что сам спектр. Выбор делает CalibEpoch:
   поправок в профиле может быть несколько, снятых в разные месяцы.

   Почему это важно ровно здесь: шкала уходит со временем, а спектр
   открывается молча. Поправка января 2024 года, приложенная к съёмке
   июня 2026, сдвигает линии на 0.04 нм в сторону, обратную нужной, —
   и нигде об этом не сказано. Теперь чужая эпоха не прикладывается,
   а причина видна в панели «Аппаратная функция».

   Возвращает профиль, если шкала действительно изменилась. */
function maybeApplyDeviceCalib(ds){
  const auto = $('#apparCalibAuto');
  if (auto && !auto.checked) return null;
  const dev = deviceOf(ds);
  if (!dev) return null;
  const p = deviceProfiles.get(dev);
  if (!p) return null;

  const choice = CalibEpoch.pick(p, ds.meta && ds.meta.date);
  ds.calibChoice = choice;                       // для панели: что выбрано и почему
  if (!choice.calib || !CalibEpoch.applies(choice.level)){
    if (ds.calibId) dsApplyCalib(ds, null);      // снять чужую, если была приложена
    return null;
  }
  if (ds.calibId === choice.calib.id) return null;
  dsApplyCalib(ds, choice.calib);
  return p;
}

/* Что известно о приборах, спектры которых сейчас открыты.

   Строка нужна затем, что и аппаратная функция, и поправка шкалы
   прикладываются сами: молча изменённая шкала — худшее, что программа
   может сделать с чужими данными, поэтому она говорит об этом на виду. */
function deviceInfoRender(){
  const host = $('#apparDevInfo');
  if (!host) return;

  const ids = [];
  for (const ds of dataSets){
    const d = deviceOf(ds);
    if (d && !ids.includes(d)) ids.push(d);
  }
  if (!ids.length){ host.innerHTML = ''; return; }

  const rows = ids.map(id => {
    const p = deviceProfiles.get(id);
    const own = apparMeasurements.filter(m => m.device === id);

    /* Ширина, как и шкала, привязана ко времени: набор, снятый лампой два
       года назад, к нынешним спектрам может не относиться. У DualUV так и
       вышло — 0.095 нм по лампе января 2024 против 0.074 нм по линиям июня
       2026, и это десять процентов температуры. Поэтому рядом с числом
       говорится, чьей эпохи оно и годится ли для открытых спектров. */
    const opened = dataSets.filter(ds => deviceOf(ds) === id);
    const dateOfOpen = (opened.find(ds => ds.meta && ds.meta.date) || {}).meta;
    const wPick = p ? CalibEpoch.pick(p, dateOfOpen && dateOfOpen.date, { kind: 'fwhm' }) : null;

    let w;
    if (own.length){
      w = `аппаратная функция по ${own.length} лини${own.length === 1 ? 'и' : 'ям'} ` +
        `(${Math.min(...own.map(m => m.lambda)).toFixed(0)}–${Math.max(...own.map(m => m.lambda)).toFixed(0)} нм)`;
      if (wPick && wPick.measurements && wPick.level !== 'none'){
        const n = wPick.measurements.length;
        const src = wPick.entry && wPick.entry.source ? `${escHtml(wPick.entry.source)}, ` : '';
        w += wPick.level === 'ok'
          ? ` — для открытых спектров подходит набор «${src}${n} изм.», ${escHtml(wPick.why)}`
          : ` — <span class="status status--warn">для открытых спектров подходящего набора нет: ${escHtml(wPick.why)}</span>`;
      }
    } else {
      w = '<span class="status status--warn">аппаратная функция не измерена</span>';
    }

    let c;
    const own2 = dataSets.filter(ds => deviceOf(ds) === id);
    const choice = (own2.find(ds => ds.calibChoice) || {}).calibChoice || null;
    const shown = (choice && choice.calib) || (p && p.calib) || null;

    if (shown){
      const applied = own2.some(ds => ds.calibId === shown.id);
      const rng = Array.isArray(shown.range)
        ? ` по ${shown.n} лини${shown.n === 1 ? 'и' : 'ям'} в ${shown.range[0].toFixed(0)}–${shown.range[1].toFixed(0)} нм`
        : '';
      /* Эпоха поправки — не украшение: спектр и поправка могут отстоять
         на годы, и тогда «применена» значило бы «испорчена». */
      const epoch = choice
        ? (choice.level === 'ok' ? ` (${escHtml(choice.why)})`
          : ` — <span class="status status--warn">${escHtml(choice.why)}</span>`)
        : '';
      c = `шкала: ${escHtml(calibText(shown))}, RMS ${Number(shown.rms).toFixed(4)} нм${rng}` +
          (applied ? ' — <b>применена</b>' : ' — <span class="status status--warn">не применена</span>') +
          epoch;
    } else {
      c = 'шкала по лампе не калибрована';
    }

    /* Чувствительность — так же на виду, как шкала: отсчёты в окне уже не те,
       что в файле. */
    const re = typeof SpecResponse !== 'undefined' ? SpecResponse.entry(id) : null;
    const rOn = own2.some(ds => ds.response && ds.response.info);
    const r = re
      ? `чувствительность: ${escHtml(re.info)} — ${rOn ? '<b>учтена</b>' : '<span class="status status--warn">не учтена</span>'}`
      : 'чувствительность не калибрована';
    /* Световод — по дате каждого спектра: у одного прибора могут быть
       спектры и с синим, и без него. */
    const fe = typeof SpecResponse !== 'undefined' ? SpecResponse.fiberEntry(id) : null;
    let fz = '';
    if (fe && own2.length){
      const on = own2.filter(ds => ds.response && ds.response.fiber).length;
      const boxOff = $('#fiberAuto') && !$('#fiberAuto').checked;
      const why = [...new Set(own2.filter(ds => !(ds.response && ds.response.fiber))
        .map(ds => (boxOff ? 'выключено' : (SpecResponse.fiberFor(ds, id).why || 'выключено'))))];
      fz = '; синий световод: ' +
        (on ? `<b>учтён</b>${on < own2.length ? ` у ${on} из ${own2.length}` : ''}` : '<span class="status status--warn">не учтён</span>') +
        (why.length ? ` <span class="hint">(${escHtml(why.join('; '))})</span>` : '');
    }
    return `<li>${escHtml(deviceTitle(id))} — ${w}; ${c}; ${r}${fz}` +
           (p && p.lamp ? ` <span class="hint">(лампа: ${escHtml(String(p.lamp.file).split('/').pop())})</span>` : '') +
           '</li>';
  }).join('');

  host.innerHTML = `<ul class="hint" style="margin:0 0 0 var(--s-3)">${rows}</ul>`;

  /* Таблица измерений по умолчанию показывает прибор открытого спектра —
     значит она устаревает ровно тогда же, когда эта строка. Обновляем
     вместе, чтобы не оставлять на экране список от прошлого файла. */
  apparDrawTable();
}

/* Спектральная чувствительность прибора (renderer/response.js) делится при
   открытии спектра, как прикладывается поправка шкалы: это свойство
   спектрометра, а не файла. Исходные отсчёты остаются в ds.yRaw — по ним
   ищется срез (clipView), к ним возвращает снятая галочка. */
/* Две галочки: чувствительность прибора (#respAuto) и пропускание синего
   световода (#fiberAuto). Стоял ли синий при съёмке, решает SpecResponse
   по дате спектра. */
function maybeApplyResponse(ds){
  if (typeof SpecResponse === 'undefined') return false;
  const r = $('#respAuto'), f = $('#fiberAuto');
  return SpecResponse.apply(ds, deviceOf(ds), { response: !r || r.checked, fiber: !f || f.checked });
}

/* ---------- пакетный анализ ----------

   Панель «Пакетный анализ» разбирает серию спектров с диска, не открывая их
   в окне по одному. Сам разбор здесь не считается: главный процесс запускает
   scripts/spectrum-report.js или scripts/height-report.js отдельным процессом
   (batch:run в main.js), а сюда построчно приходит ход работы. Так документ
   из окна и документ из командной строки — один и тот же документ.

   Список выбранных файлов держится в batchFiles: путь к папке нужен, чтобы
   галочка «с вложенными папками» могла пересобрать список, не спрашивая
   пользователя заново. */

let batchFiles = [];
let batchRoot = null;

/* Путь Windows — с обратными разделителями; для показа имени папки
   приводим к прямым. */
const slash = (p) => String(p).replace(/\\/g, '/');

function batchSay(text, kind){
  const el = $('#batchMsg');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'status' + (kind ? ' status--' + kind : '');
}

/* Ход счёта показывается в том окошке, откуда его запустили: панель
   пакетного анализа или блок «Отчёт». */
let batchTarget = '#batchLog';

function batchLog(line){
  const el = $(batchTarget);
  if (!el) return;
  el.textContent += (el.textContent ? '\n' : '') + line;
  el.scrollTop = el.scrollHeight;
}

function batchShowCount(){
  const el = $('#batchCount');
  if (!el) return;
  if (!batchFiles.length){ el.textContent = 'спектры не выбраны'; return; }
  const devs = new Set(batchFiles.map(f => slash(f).split('/').pop().split('_')[0]));
  el.textContent = `выбрано ${batchFiles.length} ${plural(batchFiles.length, 'спектр', 'спектра', 'спектров')}` +
    (batchRoot ? ' из ' + slash(batchRoot).split('/').pop() : '') +
    (devs.size > 1 ? `, приборов ${devs.size}` : '');
}

function plural(n, one, few, many){
  const a = n % 100, b = n % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

async function batchPick(mode){
  if (typeof batch === 'undefined') return;
  const r = await batch.pick(mode, $('#batchNested') && $('#batchNested').checked);
  if (!r || r.canceled) return;
  batchFiles = r.files || [];
  batchRoot = mode === 'folder' ? r.root : null;
  batchShowCount();
  batchSay(batchFiles.length ? '' : 'в папке нет спектров (.raw8, .rwd8, .txt, .xlsx)', batchFiles.length ? '' : 'warn');
}

async function batchRescan(){
  if (!batchRoot || typeof batch === 'undefined') return;
  const r = await batch.rescan(batchRoot, $('#batchNested').checked);
  batchFiles = (r && r.files) || [];
  batchShowCount();
}

/* Что программа поняла из описания опыта — показывается под полем сразу,
   чтобы ошибку разбора было видно до счёта, а не в готовом отчёте. */
function batchDescribed(){
  const text = ($('#batchCond') && $('#batchCond').value || '').trim();
  return (window.Conditions && text) ? window.Conditions.parse(text) : { text, found: [], gas: null };
}
function batchShowParsed(){
  const el = $('#batchParsed');
  if (!el) return;
  const c = batchDescribed();
  if (!c.text){ el.textContent = ''; return; }
  const parts = c.found.slice();
  if (!c.gas) parts.push('газ не назван — принят аргон');
  else if (c.gas.key !== 'Ar') parts.push(`поправки на столкновения для водорода не будет: формула есть только для аргона`);
  if (!c.T && !Number($('#batchT').value)) parts.push('T газа не названа — плотность при 3000 K и её разброс при 1000…6000 K');
  el.textContent = 'Из описания: ' + parts.join('; ');
}
if ($('#batchCond')) $('#batchCond').addEventListener('input', debounce(batchShowParsed, 300));
if ($('#batchT')) $('#batchT').addEventListener('input', debounce(batchShowParsed, 300));

async function batchRun(){
  if (typeof batch === 'undefined') return;
  if (!batchFiles.length){ batchSay('сначала выберите спектры', 'warn'); return; }
  const each = $('#batchEach').checked, compare = $('#batchCompare').checked;
  if (!each && !compare){ batchSay('нечего делать: отметьте отчёт или сравнение', 'warn'); return; }

  const described = batchDescribed();
  const common = {
    files: batchFiles,
    out: ($('#batchOut').value || '').trim() || null,
    /* Описание идёт в отчёт строкой условий, а spectrum-report.js
       разбирает его сам (renderer/conditions.js) — тем же кодом, что
       показал строку «из описания» под полем. Поля ниже важнее описания. */
    description: described.text || null,
    conditions: described.text || null,          // сравнению по положению (height-report.js) — строкой условий
    device: $('#batchDevice').value || null,
    arWidth: !!($('#batchArWidth') && $('#batchArWidth').checked),
    arScale: !!($('#batchArScale') && $('#batchArScale').checked),
    respFig: !!($('#batchRespFig') && $('#batchRespFig').checked),
    noFiber: !!($('#batchNoFiber') && $('#batchNoFiber').checked),
    date: $('#batchDate').value || null,
    drive: $('#batchDrive').checked,
    gasT: Number($('#batchT').value) || null,
    /* Газ не назван — аргон, как во всех прежних отчётах; назван другой —
       поправки на столкновения нет (формула есть только для аргона). */
    vdw: !described.gas || described.gas.key === 'Ar' ? 'авто' : null,
    windowHb: ($('#batchHb').value || '').trim() || null,
    sections: {
      bands: $('#batchBands').checked,
      decode: $('#batchDecode').checked,
      excitation: $('#batchExc').checked,
      hydrogen: $('#batchHyd').checked,
    },
  };

  batchTarget = '#batchLog';
  $('#batchRun').disabled = true;
  $('#batchStop').disabled = false;
  $('#batchLog').textContent = '';
  batchSay('считаю…');
  try {
    if (each){
      const r = await batch.run({ ...common, compare: false });
      if (!r.ok && r.error) batchLog('не вышло: ' + r.error);
    }
    if (compare){
      const r = await batch.run({ ...common, compare: true });
      if (!r.ok && r.error) batchLog('не вышло: ' + r.error);
    }
    batchSay('готово');
  } catch (e){
    batchLog('не вышло: ' + (e && e.message ? e.message : e));
    batchSay('не вышло', 'warn');
  } finally {
    $('#batchRun').disabled = false;
    $('#batchStop').disabled = true;
  }
}

/* Куда лягут отчёты, если папку не указать, — настоящий путь, а не
   обещание: в собранной программе и при разработке он разный. */
if ($('#batchOut') && typeof batch !== 'undefined' && batch.defaultOut){
  batch.defaultOut().then(p => { if (p) $('#batchOut').placeholder = 'по умолчанию — ' + p; }).catch(() => {});
}
if ($('#batchPickFiles')) $('#batchPickFiles').addEventListener('click', () => batchPick('files'));
if ($('#batchPickDir')) $('#batchPickDir').addEventListener('click', () => batchPick('folder'));
if ($('#batchNested')) $('#batchNested').addEventListener('change', batchRescan);
if ($('#batchRun')) $('#batchRun').addEventListener('click', batchRun);
if ($('#batchStop')) $('#batchStop').addEventListener('click', async () => {
  if (typeof batch !== 'undefined') await batch.stop();
  batchSay('остановлено', 'warn');
});
if (typeof batch !== 'undefined') batch.onLog(batchLog);
batchShowCount();

for (const id of ['respAuto', 'fiberAuto']){
  try {
    const v = localStorage.getItem(id);
    if (v !== null && $('#' + id)) $('#' + id).checked = v === '1';
  } catch {}
}

async function respBoxesChanged(){
  const r = !$('#respAuto') || $('#respAuto').checked;
  const f = !$('#fiberAuto') || $('#fiberAuto').checked;
  try { localStorage.setItem('respAuto', r ? '1' : '0'); localStorage.setItem('fiberAuto', f ? '1' : '0'); } catch {}
  let touched = false;
  for (const ds of dataSets){
    const before = ds.respFactor || null;
    maybeApplyResponse(ds);
    if ((ds.respFactor || null) !== before) touched = true;
  }
  deviceInfoRender();
  if (touched){ await applyBackgroundIfAny(); redraw(); }
  $('#apparMsg').textContent = !r && !f
    ? 'Чувствительность и световод не учитываются — отсчёты как в файлах'
    : 'Спектры поделены на ' + [
        r ? 'чувствительность своих приборов (где она откалибрована)' : '',
        f ? 'пропускание синего световода (где он стоял и форма снята)' : '',
      ].filter(Boolean).join(' и ');
  $('#apparMsg').className = 'status';
}
for (const id of ['respAuto', 'fiberAuto']) if ($('#' + id)) $('#' + id).addEventListener('change', respBoxesChanged);

/* Галочку помним между запусками: выключил человек автоприменение —
   значит, у него есть причина, и напоминать о ней каждое утро не надо. */
try {
  const v = localStorage.getItem('apparCalibAuto');
  if (v !== null) $('#apparCalibAuto').checked = v === '1';
} catch {}

$('#apparCalibAuto').addEventListener('change', async () => {
  const on = $('#apparCalibAuto').checked;
  try { localStorage.setItem('apparCalibAuto', on ? '1' : '0'); } catch {}
  let touched = false;
  for (const ds of dataSets){
    if (on){ if (maybeApplyDeviceCalib(ds)) touched = true; }
    else if (ds.calibId){ dsApplyCalib(ds, null); touched = true; }
  }
  deviceInfoRender();
  if (touched){ await applyBackgroundIfAny(); redraw(); }
  $('#apparMsg').textContent = on
    ? 'Поправки шкалы приборов применяются к их спектрам'
    : 'Поправки шкалы сняты — спектры показаны как в файлах';
  $('#apparMsg').className = 'status';
});

$('#apparCalib').addEventListener('click', async () => {
  const msg = $('#apparMsg');
  const ds = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  if (!ds){ msg.textContent = 'Нет загруженного спектра'; msg.className = 'status status--error'; return; }

  const dev = deviceOf(ds);
  if (!dev){
    msg.textContent = 'В файле не записан серийный номер прибора, и привязать поправку не к чему. ' +
      'Калибровка по лампе работает на файлах Avantes (.raw8, .rwd8).';
    msg.className = 'status status--error';
    return;
  }

  const r = apparLampScan(ds);
  if (r.error){ msg.textContent = r.error; msg.className = 'status status--error'; return; }
  if (!r.lamp || !r.lamp.ok){
    msg.textContent = 'Это не похоже на спектр калибровочной лампы' +
      (r.lamp && r.lamp.matched ? ` (с таблицей ${r.lamp.name} совпало ${r.lamp.matched} из ${r.lamp.inRange})` : '') +
      ' — шкалу по нему править нельзя.';
    msg.className = 'status status--warn';
    return;
  }

  const calib = apparCalibFit(r.pairs, r.hi - r.lo);
  if (!calib){
    msg.textContent = r.saturated
      ? `Линии лампы срезаны по вершине (в насыщении: ${r.saturated}), годных для калибровки осталось ${r.pairs.length}. ` +
        'У плато нет положения, и поправка по нему вышла бы неверной на десятые доли нанометра. ' +
        'Снимите лампу с меньшей экспозицией.'
      : `Совпавших линий ${r.pairs.length}` +
        (r.blended ? `, из них слиплось с соседними ${r.blended}` : '') +
        ' — для поправки шкалы нужно хотя бы две';
    msg.className = 'status status--warn';
    return;
  }
  calib.lamp = r.lamp.name;
  calib.file = ds.name;
  calib.date = new Date().toISOString();

  const targets = dataSets.filter(d => deviceOf(d) === dev);
  const marked = lineMarks.filter(m => targets.some(d => d.name === m.ds_name)).length;

  const dropped = [
    r.blended ? `слиплось с соседней: ${r.blended}` : null,
    r.saturated ? `срезано по вершине: ${r.saturated}` : null,
  ].filter(Boolean).join(', ');

  const ok = confirm(
    `Лампа ${r.lamp.name}, взято линий: ${calib.n} в ${calib.range[0].toFixed(0)}–${calib.range[1].toFixed(0)} нм.` +
    (dropped ? `\nОтброшено — ${dropped}.` : '') +
    /* Одна срезанная линия — приговор всему файлу, а не только ей.
       Срез означает, что экспозиция велика; соседние линии при этом ещё
       не уперлись в потолок, но уже сидят в нелинейной части, и центр у
       них смещён. На DualUV пересвеченный файл дал +0.017 нм там, где
       чистый даёт −0.023, а RMS выросла с 0.002 до 0.025. */
    (r.saturated ? `\n\nВНИМАНИЕ: в этом спектре лампы есть срезанные линии (${r.saturated}) — экспозиция была велика.` +
      ` Оставшимся линиям тоже верить трудно: они сняты в той же нелинейной области.` +
      ` Надёжнее снять лампу короче и калибровать по спектру без единого среза.` : '') + '\n\n' +
    `Поправка: ${calibText(calib)}\n` +
    `Остаток после поправки: RMS ${calib.rms.toFixed(4)} нм, наибольший ${calib.maxRes.toFixed(4)} нм.\n` +
    `Сдвиг в середине участка: ${calib.shiftAt >= 0 ? '+' : '−'}${Math.abs(calib.shiftAt).toFixed(3)} нм.\n\n` +
    `Записать в профиль прибора ${deviceTitle(dev)} и применить к открытым спектрам (${targets.length})?` +
    (marked ? `\n\nВНИМАНИЕ: на этих спектрах стоит меток: ${marked}. Их координаты не пересчитаются — шкала съедет относительно них.` : '')
  );
  if (!ok){ msg.textContent = 'Калибровка не применена'; msg.className = 'status'; return; }

  const p = deviceProfileEnsure(dev, ds);
  /* Эпоха — дата съёмки самой лампы из её заголовка, а не сегодняшнее
     число: файл лампы бывает и двухлетней давности, и записать его как
     свежую поправку значит соврать о том, к каким спектрам она относится. */
  const shot = (ds.meta && ds.meta.date) || calib.date;
  CalibEpoch.add(p, {
    calib,
    source: 'лампа',
    lamp: { name: r.lamp.name, file: ds.name },
    epoch: { from: shot, to: shot },
    date: calib.date,
  });
  p.lamp = { name: r.lamp.name, file: ds.name, date: calib.date };
  apparSave();                       // заодно запишет профиль на диск

  for (const d of targets) dsApplyCalib(d, calib);
  deviceInfoRender();
  await applyBackgroundIfAny();
  redraw();

  msg.innerHTML = `Шкала ${escHtml(deviceTitle(dev))} исправлена по лампе ${escHtml(r.lamp.name)}: ` +
    `${escHtml(calibText(calib))}, RMS ${calib.rms.toFixed(4)} нм по ${calib.n} линиям. ` +
    `Применено к ${targets.length} спектр${targets.length === 1 ? 'у' : 'ам'}; ` +
    'записано в профиль прибора и будет применяться к его спектрам при открытии.';
  msg.className = 'status status--ok';
});

/* ===== Справочник Пирса-Гейдона ===== */

const escHtml = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));

/* Поиск по молекулам идёт по каталогу кантов (факты из книги Пирса и
   Гейдона, без её текста). Сама книга есть только при запуске из
   репозитория — тогда номера страниц открывают её, а к выдаче добавляются
   совпадения в тексте. В собранной программе книги нет. */
async function refInit(){
  const st = await window.reference.status();
  const el = $('#refStatus');
  $('#refOpen').hidden = !st.book;
  if (!st.ok){
    el.textContent = st.reason || 'каталог кантов недоступен';
    el.style.color = 'var(--danger)';
    $('#refSearch').disabled = true;
    return;
  }
  el.style.color = 'var(--ink-3)';
  el.textContent = `${st.molecules} молекул, ${st.heads.toLocaleString('ru-RU')} кантов` + (st.book ? ` · книга: ${st.book.pages} стр.` : '');
}

/* «N2+» → N₂⁺ для подписи. */
const refFormula = (f) => escHtml(f).replace(/(\d)/g, (d) => String.fromCharCode(0x2080 + Number(d))).replace(/\+/g, '⁺').replace(/-$/, '⁻');

function refRender(res){
  const host = $('#refResults');
  if (!res.ok){ host.innerHTML = `<span class="status status--error">${escHtml(res.error||'ошибка поиска')}</span>`; return; }
  const page = (p) => res.canOpen
    ? `<button type="button" class="quiet ref-page" data-book="${p}" title="Открыть страницу книги">с. ${p}</button>`
    : `с. ${p}`;
  const deg = (d) => d === 'red' ? 'к красному' : d === 'violet' ? 'к фиолетовому' : '—';
  const band = (h) => h.v1 != null && h.v2 != null ? `${h.v1}, ${h.v2}` : '—';
  let html = '';

  if (res.mode === 'wavelength'){
    if (!res.results.length) html = `<span class="hint">В пределах ±${res.tol} нм от ${res.lambda} нм кантов в каталоге нет</span>`;
    else html = `<div class="tbl-wrap"><table class="tbl"><thead><tr>
        <th>λ, нм</th><th title="Кант минус искомая длина волны">Δ, нм</th><th>Молекула</th><th>Система</th>
        <th>v′, v″</th><th>Ветвь</th><th title="Оценка интенсивности в книге, 0–10">I</th>
        <th title="В какую сторону от канта тянется полоса">Оттенена</th><th>Пирс–Гейдон</th></tr></thead><tbody>` +
      res.results.map(h => `<tr>
        <td>${h.nm.toFixed(2)}</td><td>${h.delta > 0 ? '+' : ''}${h.delta.toFixed(2)}</td>
        <td><b>${refFormula(h.formula)}</b></td><td>${escHtml(h.system || '—')}</td>
        <td>${band(h)}</td><td>${escHtml(h.branch || '—')}</td><td>${h.I ?? '—'}</td>
        <td>${deg(h.degraded)}</td>
        <td>${page(h.page)}${h.note ? ` <span class="hint">${escHtml(h.note)}</span>` : ''}</td></tr>`).join('') +
      `</tbody></table></div>`;
  } else {
    if (!res.results.length) html = `<span class="hint">В каталоге нет молекулы или системы «${escHtml(res.query)}»</span>`;
    else html = res.results.map(m => `<div class="ref-mol">
      <div><b>${refFormula(m.formula)}</b> <span class="hint">— Пирс–Гейдон, ${page(m.page)}</span></div>
      ${m.systems.length ? m.systems.map(s => `<div class="hint">${escHtml(s.system || 'система без названия')}${s.range ? ', ' + escHtml(s.range) : ''}
        · оттенены ${deg(s.degraded)} · кантов ${s.count}${s.strongest.length ? ': ' + s.strongest.map(h =>
          `${h.nm.toFixed(2)}${h.v1 != null ? ` (${band(h)})` : ''}${h.branch ? ' ' + escHtml(h.branch) : ''}${h.I != null ? ` I ${h.I}` : ''}`).join('; ') : ''}</div>`).join('')
        : '<div class="hint">кантов в книге не приведено</div>'}
    </div>`).join('');
  }
  if (res.total > res.results.length) html += `<p class="hint">показано ${res.results.length} из ${res.total}</p>`;

  /* Совпадения в тексте книги — только там, где она есть. */
  if (res.textHits && res.textHits.length){
    html += `<p class="hint" style="margin-top:var(--s-2)">В тексте книги:</p>` + res.textHits.map(r =>
      `<button type="button" class="ref-hit" data-page="${r.pdfPage}">
        <span class="ref-hit__title">${escHtml(r.title)}</span><span class="hint"> — ${escHtml(r.note)}</span>
        ${r.excerpt ? `<span class="ref-hit__ex">${escHtml(r.excerpt)}</span>` : ''}</button>`).join('');
  }
  host.innerHTML = html;
  host.querySelectorAll('[data-book]').forEach(el => el.addEventListener('click', () => window.reference.openBook(Number(el.dataset.book))));
  host.querySelectorAll('.ref-hit[data-page]').forEach(el => el.addEventListener('click', () => window.reference.open(Number(el.dataset.page))));
}

async function refSearch(){
  const q = $('#refQuery').value.trim();
  if (!q){ $('#refResults').innerHTML = ''; return; }
  $('#refResults').innerHTML = '<span class="hint">Поиск…</span>';
  try{
    refRender(await window.reference.search(q));
  }catch(e){
    $('#refResults').innerHTML = '<span class="status status--error">Ошибка поиска</span>';
  }
}

$('#refSearch').addEventListener('click', refSearch);
$('#refQuery').addEventListener('keydown', e => { if (e.key === 'Enter') refSearch(); });
$('#refOpen').addEventListener('click', ()=> window.reference.open(1));

/* ===== NIST: что за линия на этой длине волны ===== */

// λ последней поставленной метки — чтобы не переписывать число руками
function lastMarkLambda(){
  if (!lineMarks.length) return null;
  const m = lineMarks[lineMarks.length - 1];
  const lam = bzNumber(m.lambda_real) || bzNumber(m.x1);
  return Number.isFinite(lam) && lam > 0 ? lam : null;
}

function nistRender(res, lambda){
  const host = $('#nistResults');
  if (!res.ok){ host.innerHTML = `<span class="status status--error">${escHtml(res.error||'ошибка запроса')}</span>`; return; }

  const list = res.candidates || [];
  if (!list.length){
    host.innerHTML = `<p class="hint">Ни одной линии в пределах ±${res.tolerance} нм. Расширьте допуск или добавьте элементы.</p>`
      + (res.star ? starMooreNote(res.star.moore) : '');
    return;
  }
  if (res.star){ host.innerHTML = starNistTable(res, list); return; }

  const rows = list.slice(0, 60).map((c, i) => {
    const d = c.delta >= 0 ? `+${c.delta.toFixed(3)}` : c.delta.toFixed(3);
    const level = [c.confK, c.termK].filter(Boolean).join(' ');
    /* Первая строка — наиболее вероятный кандидат. Помечена и цветом строки,
       и знаком у названия: по одному цвету вывод делать нельзя. */
    return `<tr${i === 0 ? ' class="best" title="Наиболее вероятный кандидат"' : ''}>
      <td>${escHtml(c.spectrum || '—')}${i === 0 ? ' ◄' : ''}</td>
      <td class="num r">${c.wl.toFixed(3)}</td>
      <td class="num r${Math.abs(c.delta) < 0.05 ? ' status--ok' : ''}">${d}</td>
      <td class="num r">${c.intens ? escHtml(c.intens) : '—'}</td>
      <td class="num r">${c.Aki != null ? c.Aki.toExponential(2) : '—'}</td>
      <td class="num r">${c.Ek != null ? c.Ek.toFixed(3) : '—'}</td>
      <td class="num r">${c.gk != null ? c.gk : '—'}</td>
      <td class="hint">${escHtml(level)}</td>
    </tr>`;
  }).join('');

  host.innerHTML = `<div class="tbl-wrap"><table class="tbl">
    <thead><tr>
      <th>Спектр</th>
      <th class="r">λ, нм</th>
      <th class="r" title="Отклонение от искомой длины волны">Δ, нм</th>
      <th class="r" title="Относительная интенсивность по NIST">I</th>
      <th class="r">A_ki</th>
      <th class="r">E_up, эВ</th>
      <th class="r">g_k</th>
      <th>верхний уровень</th>
    </tr></thead><tbody>${rows}</tbody></table></div>
    <p class="hint">Порядок учитывает и близость, и интенсивность: слабая линия рядом менее вероятна, чем сильная чуть дальше.${
      list.length > 60 ? ` Показано 60 из ${list.length}.` : ''}</p>`;
}

async function nistIdentify(){
  const lam = bzNumber($('#nistLambda').value);
  const tol = bzNumber($('#nistTol').value) || 0.3;
  const els = $('#nistElements').value.trim();

  if (!Number.isFinite(lam) || lam <= 0){ $('#nistMsg').textContent = 'Укажите длину волны'; return; }
  if (!els){ $('#nistMsg').textContent = 'Укажите элементы'; return; }

  const btn = $('#nistIdentify');
  btn.disabled = true;
  $('#nistMsg').textContent = 'Запрос к NIST…';
  $('#nistResults').innerHTML = '';
  /* По щелчку запросы идут один за другим; ответ на прежний щелчок,
     пришедший позже нового, показывать нельзя. */
  const seq = ++nistReqSeq;

  try{
    const res = await window.nist.identify({ elements: els, lambda: lam, tolerance: tol });
    if (seq !== nistReqSeq) return;
    /* В «Звёздах» кандидатов упорядочивает не лабораторная яркость, а
       ожидаемая сила линии в атмосфере звезды — см. starRankCandidates. */
    if (res.ok && starsActive() && (await starLayerLoad()) && starLayer.physics){
      const t = starIdTemperature();
      const r = starRankCandidates(starLayer.physics, res.candidates || [], lam, tol, t.T);
      res.star = { T: t.T, from: t.from, logPe: r.logPe, moore: starNearestAt(lam, tol) };
    }
    if (res.ok){
      const n = (res.candidates || []).length;
      $('#nistMsg').textContent = `${lam} ± ${tol} нм: найдено ${n}`
        + (res.skipped && res.skipped.length ? `, не вошли: ${res.skipped.join(', ')}` : '');
    } else {
      $('#nistMsg').textContent = '';
    }
    nistRender(res, lam);
  }catch(e){
    if (seq === nistReqSeq) $('#nistMsg').textContent = 'Нет связи с NIST';
  }finally{
    if (seq === nistReqSeq) btn.disabled = false;
  }
}
let nistReqSeq = 0;

$('#nistIdentify').addEventListener('click', nistIdentify);
$('#nistLambda').addEventListener('keydown', e => { if (e.key === 'Enter') nistIdentify(); });
$('#nistElements').addEventListener('keydown', e => { if (e.key === 'Enter') nistIdentify(); });

$('#nistFromMark').addEventListener('click', ()=>{
  const lam = lastMarkLambda();
  if (lam == null){ $('#nistMsg').textContent = 'Сначала поставьте метку на графике'; return; }
  $('#nistLambda').value = lam.toFixed(3);
  $('#nistMsg').textContent = '';
  nistIdentify();
});

$('#refFromMark').addEventListener('click', ()=>{
  const lam = lastMarkLambda();
  if (lam == null){ $('#refStatus').textContent = 'Сначала поставьте метку'; return; }
  $('#refQuery').value = lam.toFixed(1);
  refSearch();
});

$('#nistOpenBtn').addEventListener('click', ()=>{
  const lam = bzNumber($('#nistLambda').value);
  const els = $('#nistElements').value.trim();
  const first = els.split(/[;,]/)[0]?.trim();
  if (!first){ window.nist.open({}); return; }
  if (Number.isFinite(lam) && lam > 0){
    const tol = (bzNumber($('#nistTol').value) || 0.3) * 10;
    window.nist.open({ spectrum: first, lowWl: lam - tol, uppWl: lam + tol });
  } else {
    window.nist.open({ spectrum: first });
  }
});

/* Заполнение A_ki, g_k и E_up из NIST ASD.
   Запрос идёт через main-процесс, поэтому CORS не мешает (в вебе это было невозможно).
   На каждый элемент — один запрос диапазоном, а не по линии на запрос. */
async function bzFillFromNist(){
  const msg = $('#bzNistMsg');
  const tol = Math.max(0.02, bzNumber($('#bzNistTol').value) || 0.3);

  const atoms = lineMarks.filter(m => m.type === 'atomic');
  if (!atoms.length){ msg.textContent = 'Нет атомарных меток'; return; }
  m_ensureBz(atoms);

  // Группируем метки по элементу
  const groups = new Map();
  for (const m of atoms){
    const el = String(m.element || '').trim();
    const lam = bzNumber(m.lambda_real) || bzNumber(m.x1);
    if (!el || !Number.isFinite(lam) || lam <= 0) continue;
    if (!groups.has(el)) groups.set(el, []);
    groups.get(el).push({ m, lam });
  }
  if (!groups.size){
    msg.textContent = 'У меток не заполнены элемент и/или λ. Укажите элемент в виде «Fe I», «Ar II».';
    return;
  }

  msg.textContent = 'Запрос к NIST…';
  const btn = $('#bzNistFill'); btn.disabled = true;
  let filled = 0, missed = 0;
  const errors = [];

  try{
    for (const [el, items] of groups){
      const lams = items.map(i => i.lam);
      let res;
      try{
        res = await window.nist.lines({
          spectrum: el,
          lowWl: Math.min(...lams) - tol,
          uppWl: Math.max(...lams) + tol
        });
      }catch(e){ errors.push(el + ': нет связи'); continue; }

      if (!res || !res.ok){ errors.push(el + ': ' + ((res && res.error) || 'ошибка')); continue; }

      // Годятся только записи с полным набором параметров
      const lines = (res.lines || []).filter(l => l.Aki > 0 && l.gk > 0);
      if (!lines.length){ missed += items.length; continue; }

      /* Ближайшая по длине волны — не значит верная. У Ar I рядом с 706.72
         (сильная, A=3.8e6, уровень 13.30 эВ) стоит 706.87 (слабая, A=2.0e6,
         уровень 14.85 эВ). Выбор «кто ближе» брал вторую, и один такой
         промах переворачивает наклон больцмановского графика: он создаёт
         единственное плечо в два электронвольта там, где настоящие линии
         укладываются в четыре десятых.

         Считаем как identify_peaks: близость И сила. Наблюдаемый пик почти
         всегда принадлежит сильной линии, слабая соседка в полутора десятых
         нанометра не даёт видимого пика. */
      for (const { m, lam } of items){
        const near = lines
          .map(l => ({ l, d: Math.abs(l.wl - lam) }))
          .filter(o => o.d <= tol)
          // Сила в логарифме: между 2e6 и 4e7 разница в два порядка, а не в 38
          .map(o => ({ ...o, score: Math.log10(o.l.Aki * (o.l.gk || 1)) - (o.d / tol) * 2 }))
          .sort((a, b) => b.score - a.score);

        if (!near.length){ missed++; continue; }
        const best = near[0].l, bestD = near[0].d;

        /* Сопоставимый конкурент в допуске — то самое место, где
           отождествление разваливается молча. Запоминаем, чтобы сказать. */
        if (near[1] && near[0].score - near[1].score < 0.7){
          m.bz._rival = { wl: near[1].l.wl, Aki: near[1].l.Aki, Ek: near[1].l.Ek };
        } else {
          delete m.bz._rival;
        }
        m.bz.Aki = best.Aki;
        m.bz.g = best.gk;
        if (Number.isFinite(best.Ek)){
          m.bz.Eup_eV = best.Ek;
          m.bz.Eup_cm = '';           // эВ имеет приоритет, см⁻¹ чистим во избежание путаницы
        }
        m.bz._nist = { wl: best.wl, term: best.termK, conf: best.confK, dist: bestD };
        filled++;
      }
    }
  } finally {
    btn.disabled = false;
  }

  bzDrawParamTable();

  let text = 'Заполнено линий: ' + filled;
  if (missed) text += ', не найдено: ' + missed;
  if (errors.length) text += '. ' + errors.join('; ');
  msg.textContent = text;
}

/* Автопоиск линий одного атома для Больцман-плота.

   Устроен как «Автопоиск по лампе», только ищет не ширину, а интенсивности:
   спрашивает у NIST все линии элемента в участке, меряет каждую и оставляет
   те, у которых измеренная площадь заведомо своя.

   Вся отбраковка сводится к одному вопросу — принадлежит ли площадь именно
   этой линии:

   • рядом своя же линия ближе полутора аппаратных ширин — контур общий,
     поделить площадь между ними нечем;
   • измеренная ширина заметно БОЛЬШЕ аппаратной — в контур подмешалось
     что-то ещё. Чем именно, знать не нужно, и это главное достоинство
     проверки: в воздушном факеле поверх слабых линий аргона сидят азот,
     кислород и молекулярные полосы, перечислить их списком нельзя, а
     ширина ловит их все разом. На EVA так отсеиваются 703.0, 715.9, 720.7;
   • ширина заметно МЕНЬШЕ аппаратной — линии там нет вовсе, измерен шум
     или промах базовой линии (Ar I 747.1 дал 0.44 аппаратной ширины);
   • пик срезан или тонет в шуме.

   Аппаратную ширину берём по самым сильным линиям этого же спектра, а не
   из профиля прибора: профиль может быть ещё не снят, а сравнение нужно
   относительное, и общий множитель в нём сокращается. */
/* Высота и площадь линии — подгонкой приборного контура.

   Прежде площадь бралась суммой в окне ±0.5 нм над прямой, проведённой по
   краям окна. На EVA (контур 0.2 нм) в такое окно у слабых линий аргона
   попадают соседние пики и ступеньки фона, и прямая уходит вместе с ними.
   У факела −4 мм «линия» Ar I 748.4 оказалась верхом ступеньки и вышла
   в 2.9 раза ярче прямой больцман-плота; подгонка оставляет у неё остаток
   25–28 % высоты, и автопоиск её отбраковывает. Линии 731.2 и 737.2,
   выходившие в 2–3 раза слабее, слабы и при подгонке контура, с остатком
   8–13 %: дело у них не в окне, а, вероятно, в вероятностях переходов
   класса точности D+ — их отсекает проверка класса в bzAutoScanLines.

   Здесь контур один на все линии спектра (ширина и доля лоренца заданы),
   свободны только центр (±0.45 ширины), высота и наклонный фон; модель
   усреднена по пикселю, как в подгонке водорода. Окно — 2.5 ширины в
   каждую сторону. Всё, что в окне не линия, остаётся в остатке: resid —
   наибольший остаток, по нему автопоиск отбраковывает линию с соседом. */
function bzLineFit(xs, ys, lam, fwhm, eta, noise, step){
  step = step || Math.abs((xs[xs.length - 1] - xs[0]) / (xs.length - 1));
  const half = Math.max(2.5 * fwhm, 4 * step);
  const X = [], Y = [];
  for (let i = 0; i < xs.length; i++) if (Math.abs(xs[i] - lam) <= half){ X.push(xs[i]); Y.push(ys[i]); }
  if (X.length < 7) return { ok: false, error: 'мало точек в окне линии' };
  const dmax = 0.45 * fwhm, dstep = Math.min(step, fwhm) / 10;
  let best = null;
  for (let dc = -dmax; dc <= dmax + 1e-12; dc += dstep){
    const m = pixelAveraged(eta, fwhm, lam + dc, X, step);
    let s11 = 0, s12 = 0, s13 = 0, s22 = 0, s23 = 0, s33 = 0, r1 = 0, r2 = 0, r3 = 0;
    for (let i = 0; i < X.length; i++){
      const u = m[i], w = X[i] - lam;
      s11 += u * u; s12 += u; s13 += u * w; s22 += 1; s23 += w; s33 += w * w;
      r1 += u * Y[i]; r2 += Y[i]; r3 += w * Y[i];
    }
    const sol = solve3([[s11, s12, s13], [s12, s22, s23], [s13, s23, s33]], [r1, r2, r3]);
    if (!sol || !(sol[0] > 0)) continue;
    let ssr = 0, maxr = 0;
    for (let i = 0; i < X.length; i++){
      const d = Y[i] - (sol[0] * m[i] + sol[1] + sol[2] * (X[i] - lam));
      ssr += d * d;
      if (Math.abs(d) > maxr) maxr = Math.abs(d);
    }
    if (!best || ssr < best.ssr) best = { ssr, maxr, amp: sol[0], centre: lam + dc };
  }
  if (!best) return { ok: false, error: 'контур не ложится: высота выходит неположительной' };
  if (noise > 0 && best.amp < 6 * noise){
    return { ok: false, error: 'после подгонки контура высота ' + (best.amp / noise).toFixed(1) + ' σ — тонет в шуме' };
  }
  const mean = Y.reduce((a, b) => a + b, 0) / Y.length;
  let sst = 0;
  for (const v of Y) sst += (v - mean) ** 2;
  /* Площадь контура единичной высоты: гаусс — 1.0645·ширина, лоренц — π/2·ширина. */
  const K = fwhm * ((1 - eta) * 1.0644670 + eta * Math.PI / 2);
  return { ok: true, amp: best.amp, area: best.amp * K, centre: best.centre, resid: best.maxr,
           ssr: best.ssr, r2: sst > 0 ? 1 - best.ssr / sst : 0, n: X.length };
}

/* Общий контур для площадей: аппаратная функция своей эпохи, если её
   набор покрывает участок; иначе — подогнанный по пяти самым сильным
   линиям этого же спектра (медиана ширины и доли лоренца). Для отношения
   площадей важно, чтобы контур был один на все линии, а не чтобы он был
   ровно приборным: у EVA и 80V лампа даёт ширину при 434–656 нм, а
   аргон считается при 690–750. */
function bzContour(ds, cand, xs, ys, step, guess, lamMid){
  try {
    const ins = hydrogenInstrument(lamMid, deviceOf(ds), ds.meta && ds.meta.date);
    if (ins && ins.fwhm > 0 && (ins.level === 'ok' || ins.level === 'near') && !ins.outside){
      return { fwhm: ins.fwhm, eta: ins.eta || 0, from: 'аппаратная функция прибора (' + ins.source + ')' };
    }
  } catch (e) {}
  const med = (a) => { const s = a.slice().sort((p, q) => p - q); return s.length ? s[s.length >> 1] : null; };
  const top = cand.slice().sort((a, b) => b.peak - a.peak).slice(0, 5);
  const ws = [], es = [];
  for (const c of top){
    let best = null;
    for (let e = 0; e <= 10; e++){
      for (let fw = 0.6 * guess; fw <= 1.6 * guess; fw += guess / 40){
        const f = bzLineFit(xs, ys, c.at + c.dev, fw, e / 10, 0, step);
        if (f.ok && (!best || f.ssr < best.ssr)) best = { ssr: f.ssr, fw, eta: e / 10 };
      }
    }
    if (best){ ws.push(best.fw); es.push(best.eta); }
  }
  return ws.length
    ? { fwhm: med(ws), eta: med(es), from: 'контур ' + ws.length + ' самых сильных линий этого спектра' }
    : { fwhm: guess, eta: 0, from: 'ширина по полувысоте сильных линий, форма принята гауссовой' };
}

async function bzAutoScanLines(ds, element, lo, hi){
  const res = await window.nist.lines({ spectrum: element, lowWl: lo, uppWl: hi });
  if (!res || !res.ok) return { error: (res && res.error) || 'NIST не ответил' };
  const table = (res.lines || []).filter(l => l.Aki > 0 && l.gk > 0 && Number.isFinite(l.wl) && Number.isFinite(l.Ek));
  if (table.length < 3) return { error: `NIST отдал ${table.length} линий с полным набором A, g, E — по такому набору искать нечего` };

  const xs = ds.x, ys = ds.ySmooth || ds.yEff || ds.y;
  const dlo = Math.min(xs[0], xs[xs.length - 1]), dhi = Math.max(xs[0], xs[xs.length - 1]);
  const step = Math.abs((xs[xs.length - 1] - xs[0]) / (xs.length - 1));
  const inRange = table.filter(l => l.wl > Math.max(lo, dlo + 1) && l.wl < Math.min(hi, dhi - 1));
  if (inRange.length < 3) return { error: 'В этом участке спектра линий элемента почти нет' };

  /* Сдвиг шкалы — по самым сильным линиям: если прибор ещё не калиброван
     по лампе, метки надо ставить туда, где пик виден, а не туда, где он
     должен быть. Медиана, а не среднее: один промах не должен утянуть всё. */
  const peakIndex = (t, w) => {
    const i0 = findIndexNearX(xs, t - w), i1 = findIndexNearX(xs, t + w);
    if (i0 < 0 || i1 < 0) return -1;
    let bi = i0;
    for (let i = i0; i <= i1; i++) if (ys[i] > ys[bi]) bi = i;
    return bi;
  };
  /* Центр — вершина параболы, а не положение самого высокого отсчёта.
     У EVA шаг 0.13 нм, и округление до отсчёта размывает положение
     настолько, что подменённая линия проходит проверку. */
  const centreAt = (t, w) => {
    const i = peakIndex(t, w);
    return i < 0 ? null : peakVertex(xs, ys, i);
  };
  const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };

  /* Сдвиг шкалы — по самым сильным линиям, одним числом на весь участок.

     Пробовал вести через отклонения прямую, чтобы охватить и широкий
     участок: стало хуже. На узком участке подгонять наклон не по чему —
     несколько точек, и прямая ложится на шум; проверенный результат
     (13 линий, R² 0.89) просел до девяти линий и R² 0.41. Широкий участок
     для Больцман-плота всё равно не годится по другой причине, так что
     чинить его ценой рабочего случая незачем — достаточно сказать, что
     шкала по нему уезжает. */
  const bright = inRange.slice().sort((a, b) => b.Aki * b.gk - a.Aki * a.gk).slice(0, 8);
  const rough = [];
  for (const l of bright){
    const c = centreAt(l.wl, 0.6);
    if (c != null) rough.push({ wl: l.wl, dev: c - l.wl });   // по своей линии, а не по чужой
  }
  const off = median(rough.map(p => p.dev));

  const raw = inRange.map(l => {
    const m = { type: 'atomic', x1: l.wl + off, ds_name: ds.name };
    computeMarkIntensity(m);
    return { l, o: off, peak: m._peakAbove || 0, area: m._area || 0, fwhm: m._fwhm, centre: centreAt(l.wl + off, 0.5) };
  });

  const widths = raw.filter(r => r.fwhm > 0).sort((a, b) => b.peak - a.peak).slice(0, 5).map(r => r.fwhm).sort((a, b) => a - b);
  const instr = widths.length ? widths[Math.floor(widths.length / 2)] : 3 * step;
  const win = Math.max(1.5 * instr, 2 * step);

  /* Потолок АЦП: у Avantes он 16 бит, но точное число зависит от прибора,
     поэтому за срез считаем плоскую вершину, а не заданный порог. Проверка
     та же, что у калибровки по лампе, — см. looksClipped. */
  const yc = clipView(ds, ys);
  const ceiling = Math.max(...yc);
  const ycNoise = apparNoise(yc);
  const flatTop = (t) => {
    const i0 = findIndexNearX(xs, t - win), i1 = findIndexNearX(xs, t + win);
    if (i0 < 0 || i1 < 0) return false;
    let bi = i0;
    for (let i = i0; i <= i1; i++) if (yc[i] > yc[bi]) bi = i;
    return looksClipped(yc, bi, ceiling, ycNoise);
  };

  const noise = apparNoise(ys);
  const good = [], bad = [], cand = [];
  let posRejects = 0;
  /* Вероятности переходов класса точности D+ и хуже (NIST: погрешность
     больше 25 %) без отдельного решения не берутся: на факеле именно такие
     линии верхних уровней аргона давали выбросы. */
  const allowLowAcc = !!($('#bzAutoLowAcc') && $('#bzAutoLowAcc').checked);
  for (const r of raw){
    const l = r.l;
    const rej = (why) => bad.push({ wl: l.wl, why });
    if (inRange.some(o => o !== l && Math.abs(o.wl - l.wl) < win && o.Aki * o.gk > 0.25 * l.Aki * l.gk)){
      rej(`слиплась со своей же соседкой ближе ${win.toFixed(2)} нм`); continue;
    }
    if (!(r.peak > Math.max(6 * noise, 40))){ rej('тонет в шуме'); continue; }
    if (flatTop(l.wl + r.o)){ rej('вершина срезана'); continue; }
    /* Пик стоит не там, где ему положено — значит это другая линия.

       Проверка по ширине такое не ловит: подменившая линия сама по себе
       одиночная и узкая. Ровно так на факеле вместо слабой Ar I 742.231
       мерилась сильная N I 742.364 — в 68 раз ярче по A·g. Точка уезжала
       вверх на 2.95 в логарифме, то есть в девятнадцать раз, и тянула
       наклон за собой.

       Порог — 0.45 аппаратной ширины. На спектрах EVA у правильно
       опознанных линий отклонение не превышает 0.38 ширины, у подменённых
       начинается с 0.54; порог стоит в этом разрыве. */
    const dev = r.centre == null ? null : Math.abs(r.centre - (l.wl + r.o));
    if (dev == null){ rej('вершину не найти'); continue; }
    if (dev > 0.45 * instr){
      posRejects++;
      rej(`пик стоит на ${(r.centre - r.o).toFixed(2)} нм — это ${(dev / instr).toFixed(1)} аппаратной ширины в сторону, значит линия другая`);
      continue;
    }
    /* Ширину проверяет подгонка контура ниже: по полувысоте двух отсчётов
       на сетке EVA она ошибалась. */
    cand.push({ wl: l.wl, Aki: l.Aki, gk: l.gk, Ek: l.Ek, termK: l.termK, confK: l.confK, acc: l.acc || '',
                at: l.wl + r.o, peak: r.peak, area: r.area, fwhm: r.fwhm,
                dev: r.centre - (l.wl + r.o) });
  }

  /* Площадь — подгонкой одного контура на все линии, и отбраковка по самому
     спектру: если после подгонки в окне линии остаётся больше 15 % её высоты
     (и больше 4σ), рядом стоит другая линия или ступенька фона, и площадь
     по такому окну не своя. Порог — по синтетике на шаге EVA: сосед вдвое
     ниже линии в 2–2.5 ширинах занижает площадь на 11–20 % и оставляет
     18–19 %; сосед в пятую часть высоты — 5–8 % площади при остатке 7–8 %,
     как у одиночных линий EVA (5–9 %). Таблица соседей этого не видит:
     ступенька у 748.4 нм на EVA — не табличная линия. */
  const contour = bzContour(ds, cand, xs, ys, step, instr, (lo + hi) / 2);
  for (const c of cand){
    const rej = (why) => bad.push({ wl: c.wl, why });
    if (!allowLowAcc && /^(D\+?|E)$/i.test(c.acc)){
      rej('вероятность перехода известна плохо: класс точности NIST ' + c.acc + ' (погрешность больше 25 %)');
      continue;
    }
    const f = bzLineFit(xs, ys, c.at + c.dev, contour.fwhm, contour.eta, noise, step);
    if (!f.ok){ rej(f.error); continue; }
    /* Ширина — по подгонке, а не по полувысоте двух отсчётов. Прежняя
       проверка «шире аппаратной в 1.35 раза» на сетке EVA ошибалась и на
       −4 мм выбросила Ar I 703.0 и 720.7, которые на соседних высотах
       ложатся на прямую с остатком после подгонки 6–8 %. Теперь линия шире
       общего контура, только если лучшая свободная ширина отличается больше
       чем на 35 % и контур общей ширины описывает её заметно хуже: сумма
       квадратов больше, чем у лучшей ширины, на 4/ν — около двух сигм.
       Слабую линию шум так не забракует. */
    let wBest = contour.fwhm, sBest = f.ssr;
    for (let k = 0; k <= 60; k++){
      const w = contour.fwhm * (0.5 + k * 0.025);
      const g2 = bzLineFit(xs, ys, c.at + c.dev, w, contour.eta, 0, step);
      if (g2.ok && g2.ssr < sBest){ sBest = g2.ssr; wBest = w; }
    }
    const ratioW = wBest / contour.fwhm;
    const worse = f.ssr > sBest * (1 + 4 / Math.max(1, f.n - 4));
    if (worse && ratioW > 1.35){ rej('шире общего контура в ' + ratioW.toFixed(2) + ' раза — в контур подмешана чужая линия'); continue; }
    if (worse && ratioW < 0.75){ rej('уже общего контура в ' + (1 / ratioW).toFixed(2) + ' раза — это не линия'); continue; }
    if (f.resid > Math.max(0.15 * f.amp, 4 * noise)){
      rej('в окне линии соседняя деталь спектра: после подгонки контура остаток ' +
        Math.round(100 * f.resid / f.amp) + ' % высоты линии');
      continue;
    }
    good.push({ ...c, area: f.area, amp: f.amp, fitR2: f.r2, fitW: contour.fwhm, fitEta: contour.eta, residRel: f.resid / f.amp, widthRatio: ratioW });
  }
  good.sort((a, b) => a.wl - b.wl);

  /* Насколько шкала «гуляет» по участку — считаем ТОЛЬКО по принятым линиям.

     Первая версия брала восемь самых ярких по таблице, и это было неверно:
     яркая по таблице и яркая в этом спектре — разные вещи. Там, где пика
     нет, поиск хватал соседний, и разброс выходил 0.83 нм на пустом месте,
     то есть предупреждение кричало на исправной калибровке. По принятым
     линиям на том же спектре разброс 0.12 нм при ширине 0.21. */
  const devSpread = good.length >= 3
    ? Math.max(...good.map(g => g.dev)) - Math.min(...good.map(g => g.dev))
    : 0;

  return { good, bad, off, instr, win, noise, devSpread, posRejects, nTable: inRange.length, contour };
}

/* Самопроверка по общему верхнему уровню.

   Температура входит в точку графика только через заселённость верхнего
   уровня. У двух линий, вышедших с ОДНОГО уровня, заселённость одна и та
   же, а всё остальное — Aki, g, λ — из интенсивности уже поделено. Значит
   лечь они обязаны на одну высоту, и это верно при любой температуре:
   проверка ничего не предполагает и ни от какой модели не зависит.

   Разошлись — ошиблось измерение, а не физика. Обычные причины: не учтена
   чувствительность прибора, которая на краях диапазона падает в разы;
   перепутана линия; в контур попала соседка; сильная линия самопоглощена
   в собственной плазме.

   Главное здесь вот что: на столько же ошибаются и все остальные точки,
   у которых напарницы просто не нашлось. Поэтому расхождение пары — это
   не курьёз, а масштаб ошибки всей таблицы, и сравнивать его надо не с
   нулём, а с тем, насколько прямая вообще падает на своём плече.

   Для молекул работает так же: полосы одной прогрессии (0,1), (0,2), (0,3)
   выходят с общего верхнего уровня v′, и E у них в таблице одна и та же. */
function bzBranches(pts){
  const groups = new Map();
  for (const p of pts){
    const key = `${p.el}|${p.x.toFixed(4)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(p);
  }
  const out = [];
  for (const list of groups.values()){
    if (list.length < 2) continue;
    list.sort((a, b) => a.lam - b.lam);
    const ys = list.map(p => p.y);
    out.push({ E: list[0].x, el: list[0].el, list, spread: Math.max(...ys) - Math.min(...ys) });
  }
  out.sort((a, b) => b.spread - a.spread);
  return out;
}

async function bzAutoScanRun(){
  const msg = $('#bzAutoMsg'), info = $('#bzAutoInfo');
  const ds = dataSets.find(d => d.isVisible !== false) || dataSets[0];
  if (!ds){ msg.textContent = 'Сначала откройте спектр.'; return; }

  const el = String($('#bzAutoEl').value || '').trim();
  if (!el){ msg.textContent = 'Укажите элемент: «Ar I», «O I».'; return; }

  const xs = ds.x;
  const dlo = Math.min(xs[0], xs[xs.length - 1]), dhi = Math.max(xs[0], xs[xs.length - 1]);
  const lo = bzNumber($('#bzAutoFrom').value), hi = bzNumber($('#bzAutoTo').value);
  const from = Number.isFinite(lo) ? Math.max(lo, dlo) : dlo;
  const to   = Number.isFinite(hi) ? Math.min(hi, dhi) : dhi;
  if (!(to > from + 1)){ msg.textContent = 'Участок пуст: проверьте «от» и «до».'; return; }

  const btn = $('#bzAutoScan'); btn.disabled = true;
  msg.textContent = `Запрос к NIST: ${el} в ${from.toFixed(0)}–${to.toFixed(0)} нм…`;
  info.innerHTML = '';
  let r;
  try { r = await bzAutoScanLines(ds, el, from, to); }
  catch(e){ msg.textContent = 'Не вышло: ' + e.message; btn.disabled = false; return; }
  finally { btn.disabled = false; }

  if (r.error){ msg.textContent = r.error; return; }

  const why = r.bad.length
    ? '<details style="margin-top:var(--s-2)"><summary class="hint">отсеяно ' + r.bad.length +
      ' — почему</summary><ul class="hint" style="margin:var(--s-1) 0 0 var(--s-3)">' +
      r.bad.sort((a,b)=>a.wl-b.wl).map(b => '<li>' + b.wl.toFixed(2) + ' нм — ' + escHtml(b.why) + '</li>').join('') +
      '</ul></details>'
    : '';

  if (!r.good.length){
    msg.textContent = `Ни одной линии ${el} измерить не удалось.`;
    info.innerHTML = why;
    return;
  }

  const Es = r.good.map(g => g.Ek);
  const eSpan = Math.max(...Es) - Math.min(...Es);
  const lSpan = Math.max(...r.good.map(g => g.wl)) - Math.min(...r.good.map(g => g.wl));
  const levels = new Set(Es.map(e => e.toFixed(4))).size;

  /* Ради чего вообще предлагается сузить участок.

     Ошибка от неучтённой чувствительности растёт с шириной участка по
     длине волны, а полезный сигнал — с размахом энергий уровней. Годится
     не «побольше линий», а узкий участок с высокими и низкими уровнями
     сразу. У аргона такой есть: в 690–750 нм лежат и уровни 4p (13.1 эВ),
     и 5p с 4d (14.7–15.1 эВ) — плечо почти два электронвольта на полосе
     в шестьдесят нанометров, где отклик прибора измениться не успевает. */
  const notes = [];
  if (r.contour){
    notes.push(`<div class="hint">Площади — подгонкой общего контура: ширина ${r.contour.fwhm.toFixed(3)} нм, доля лоренца ${r.contour.eta.toFixed(2)} (${escHtml(r.contour.from)}).</div>`);
  }
  if (eSpan < 1){
    notes.push(`<div class="status--warn">Размах энергий всего ${eSpan.toFixed(2)} эВ — для наклона мало. Поищите участок, где рядом видны и низкие, и высокие уровни.</div>`);
  }
  /* Шкала не сводится к одному сдвигу на этом участке.

     Судим не по разбросу принятых линий — у них он мал по построению,
     они же и прошли проверку положения, — а по тому, сколько линий
     из-за неё отсеялось. Если пики массово стоят не на своих местах,
     дело не в линиях, а в том, что смещение по участку меняется. */
  if (r.posRejects >= 5 && r.posRejects > r.good.length){
    notes.push(`<div class="status--warn">Не на своём месте оказались ${r.posRejects} линий из ${r.posRejects + r.good.length}.
      Столько промахов сразу означает не чужие линии, а то, что смещение шкалы по участку меняется и одним числом не описывается.
      Лечится калибровкой по лампе (у аргон-ртутной берутся линии обоих элементов, и они покрывают участок целиком) или более узким участком.</div>`);
  } else if (r.devSpread > r.instr){
    notes.push(`<div class="status--warn">Принятые линии сошлись на разные сдвиги: разброс ${r.devSpread.toFixed(2)} нм при аппаратной ширине ${r.instr.toFixed(2)} нм. Часть меток стоит мимо пиков.</div>`);
  }

  if (lSpan > 100 && eSpan < 2.5){
    notes.push(`<div class="status--warn">Участок широкий — ${lSpan.toFixed(0)} нм. Чувствительность прибора на таком плече меняется в разы и притворяется наклоном. Лучше сузить участок, даже ценой числа линий: важен размах энергий, а не количество точек.</div>`);
  }

  /* confirm() нельзя звать прямо из продолжения промиса.

     Во всей остальной программе модальные окна поднимаются из обычных
     обработчиков, а здесь перед ним стоит await запроса к NIST — и это
     единственное такое место. В Electron модальное окно, поднятое из
     микрозадачи, оставляет окно без клавиатурного ввода: поля диапазона
     после первого же поиска переставали принимать цифры.

     setTimeout переносит вызов в обычную задачу, и окно ведёт себя как
     везде. Заодно возвращаем фокус туда, где он был. */
  const ask = (text) => new Promise(res => setTimeout(() => res(confirm(text)), 0));
  const focused = document.activeElement;

  const ok = await ask(
    `${el}: в ${from.toFixed(0)}–${to.toFixed(0)} нм у NIST ${r.nTable} линий с полным набором A, g, E.\n` +
    `Измерено и принято: ${r.good.length}, отсеяно ${r.bad.length}.\n\n` +
    `Уровней: ${levels}, размах энергий ${eSpan.toFixed(2)} эВ на участке шириной ${lSpan.toFixed(0)} нм.\n` +
    `Аппаратная ширина по этому спектру ${r.instr.toFixed(3)} нм.\n\n` +
    `Поставить ${r.good.length} меток с готовыми A, g, E?`
  );
  try { if (focused && focused.focus) focused.focus(); } catch(e){}
  if (!ok){ msg.textContent = 'Отменено, метки не поставлены.'; info.innerHTML = why; return; }

  /* Одна точка отката на всю пачку: двенадцать меток убирать по одной —
     наказание за нажатие кнопки. */
  snapshotMarks(`автопоиск линий ${el}`);

  let added = 0, dup = 0;
  for (const g of r.good){
    const same = lineMarks.some(m => m.type === 'atomic' && (m.element || '').trim() === el &&
      Math.abs((bzNumber(m.lambda_real) || m.x1) - g.wl) < 0.02);
    if (same){ dup++; continue; }
    const m = addLineMark({
      type: 'atomic', ds_name: ds.name, x1: g.at, element: el,
      lambda_real: String(g.wl),
      notes: `[автопоиск] ширина ${g.fwhm.toFixed(3)} нм при аппаратной ${r.instr.toFixed(3)}` +
             (g.termK ? `, уровень ${g.termK}` : ''),
    });
    if (!m) continue;
    m_ensureBz([m]);
    m.bz.Aki = g.Aki; m.bz.g = g.gk; m.bz.Eup_eV = g.Ek; m.bz.Eup_cm = '';
    m.bz.acc = g.acc; m.bz.fitW = g.fitW; m.bz.fitEta = g.fitEta;
    m.bz._nist = { wl: g.wl, term: g.termK, conf: g.confK, dist: 0 };
    added++;
  }

  drawLineMarksTable();
  bzDrawParamTable();
  msg.textContent = `Поставлено меток: ${added}` + (dup ? `, уже были: ${dup}` : '') + '. Нажмите «Построить».';
  info.innerHTML = notes.join('') + why;
}

/* Итог последнего построения — его берёт отчёт.

   Раньше bzBuildPlot только рисовала: температура жила в разметке на
   экране, и отчёту пришлось бы разбирать её обратно из текста. Теперь
   числа остаются числами, а разметка строится из них. */
let bzLastFit = null;

function bzBuildPlot(){
  const mode = $('#bzMode').value;
  recomputeMarkIntensities();
  const pts = [];   // {x: E(эВ), y: ln(...), label}
  const rows = lineMarks.filter(m => mode==='atomic' ? m.type==='atomic' : m.type==='molecular');
  rows.forEach(m=>{
    if (!m.bz || m.bz.use === false) return;
    let I = bzGetMarkValue(m);
    if (!(I > 0)) return;
    // Нормировка на время экспозиции канала (мс): убирает систематику
    // при смешении линий из каналов с разной Int.time. Пусто/0 = не делить.
    const expMs = bzNumber(m.bz.expMs);
    if (Number.isFinite(expMs) && expMs > 0) I = I / expMs;
    const lamNm = bzNumber(m.lambda_real) || m.x1;
    if (!Number.isFinite(lamNm) || lamNm<=0) return;
    if (mode === 'atomic'){
      const A = bzNumber(m.bz.Aki), g = bzNumber(m.bz.g);
      let Eev = bzNumber(m.bz.Eup_eV);
      if (!Number.isFinite(Eev)){
        const Ecm = bzNumber(m.bz.Eup_cm);
        if (Number.isFinite(Ecm)) Eev = Ecm * 1.239841984e-4; // см⁻¹ → эВ
      }
      if (!(A>0) || !(g>0) || !Number.isFinite(Eev)) return;
      /* ln( I / (g·A) ) от E_up, наклон = −1/(kT). Без множителя λ: у Aragón,
         Aguilera (Spectrochim. Acta B 63, 2008, ур. 8) ордината — ελ/(gA), где
         ε — излучательная способность в Вт·м⁻³·ср⁻¹, а отсчёты детектора
         пропорциональны числу фотонов, то есть ελ/hc. До 14.09.2026 здесь
         стояло I·λ — лишний множитель λ, T_exc была занижена на 0.6–1.2 %. */
      const y = Math.log( I / (g * A) );
      /* Подписью служит длина волны, а не элемент: элемент у всех точек
         один и тот же — иначе график не имел бы смысла, — и десять
         одинаковых надписей «Ar I» не давали опознать точку. */
      pts.push({ x: Eev, y, lam: lamNm, el: (m.element||'').trim(), label: lamNm.toFixed(1) });
    } else {
      const q = bzNumber(m.bz.q) || 1;
      const S = bzNumber(m.bz.S) || 1;
      const Ecm = bzNumber(m.bz.E_cm);
      if (!Number.isFinite(Ecm)) return;
      const Eev = Ecm * 1.239841984e-4;       // см⁻¹ → эВ
      const nu = 1e7 / lamNm;                  // волновое число см⁻¹ (∝ частота)
      // ln( I / (ν⁴·q·S) ) vs E  → наклон = −1/(kT)
      const denom = Math.pow(nu,4) * q * S;
      if (!(denom>0)) return;
      const y = Math.log( I / denom );
      pts.push({ x: Eev, y, lam: lamNm, el: (m.element||'').trim(), label: lamNm.toFixed(1) });
    }
  });

  const resEl = $('#bzResult');
  if (pts.length < 2){
    resEl.innerHTML = '<span class="status status--error">Нужно ≥2 точки с заполненными параметрами уровней (A, g, E для атомов; q, S, E для молекул).</span>';
    $('#bzPlot').style.display='none';
    bzLastFit = null;
    return;
  }
  // Линейная регрессия y = a·x + b
  let n=pts.length, Sx=0,Sy=0,Sxx=0,Sxy=0;
  pts.forEach(p=>{ Sx+=p.x; Sy+=p.y; Sxx+=p.x*p.x; Sxy+=p.x*p.y; });
  const det = n*Sxx - Sx*Sx || 1;
  const a = (n*Sxy - Sx*Sy)/det;     // наклон
  const b = (Sy - a*Sx)/n;
  // R²
  const ybar = Sy/n; let ssTot=0, ssRes=0;
  pts.forEach(p=>{ const yh=a*p.x+b; ssRes+=(p.y-yh)**2; ssTot+=(p.y-ybar)**2; });
  const R2 = ssTot>0 ? 1 - ssRes/ssTot : 0;
  // Погрешность наклона
  const seA = Math.sqrt( (ssRes/Math.max(1,n-2)) / (Sxx - Sx*Sx/n) );
  // T = -1/(k·a)   (a отрицателен)
  let T = NaN, dT = NaN;
  if (a < 0){
    T = -1/(KB_EV * a);
    dT = Math.abs( seA / a ) * T;     // относительная погрешность наклона → погрешность T
  }
  // Рисуем
  const xs = pts.map(p=>p.x), ys=pts.map(p=>p.y);
  const xfit = [Math.min(...xs), Math.max(...xs)];
  const yfit = xfit.map(x=>a*x+b);
  /* Хром берём из темы, как у главного графика: белое полотно в тёмном окне
     светит в глаза сильнее, чем весь остальной интерфейс. */
  const axCh = {
    gridcolor: cssVar('--rule-2', '#dde4e8'),
    linecolor: cssVar('--rule-strong', '#7a8891'),
    zerolinecolor: cssVar('--rule', '#ccd5da'),
    ticks: 'outside',
  };
  const div = $('#bzPlot'); div.style.display='';
  Plotly.react(div, [
    { x:xs, y:ys, mode:'markers+text', type:'scatter', text:pts.map(p=>p.label),
      textposition:'top center', marker:{size:9, color: cssVar('--accent', '#14507e')}, name:'точки' },
    { x:xfit, y:yfit, mode:'lines', type:'scatter',
      line:{ color: cssVar('--danger', '#ab2318'), dash:'dash' }, name:'линейная регрессия' }
  ], {
    margin:{l:60,r:20,t:20,b:50},
    paper_bgcolor:'rgba(0,0,0,0)', plot_bgcolor:'rgba(0,0,0,0)',
    font:{ family:'IBM Plex Sans, system-ui, sans-serif', color: cssVar('--ink-2', '#4a5761') },
    xaxis:{ title:'Энергия уровня E (эВ)', ...axCh },
    yaxis:{ title: mode==='atomic' ? 'ln(I / g·A)' : 'ln(I / ν⁴·q·S)', ...axCh },
    showlegend:false
  }, {displaylogo:false, responsive:true});

  /* --- честный ответ на вопрос «можно ли этому верить» ---

     R² сам по себе обманчив: на коротком плече по энергии он бывает
     высоким при полностью выдуманной температуре, а низким — при верной.
     Сравнивать надо две величины: насколько прямая падает на всём плече
     (это сигнал) и насколько врут сами измерения (это шум). Шум мы знаем
     не по разбросу вокруг прямой — тот заранее занижен подгонкой, — а из
     линий с общим верхним уровнем, где ответ известен заранее. */
  const span = Math.max(...xs) - Math.min(...xs);
  const drop = Math.abs(a) * span;
  const branches = bzBranches(pts);
  const worst = branches.length ? branches[0].spread : null;
  const kT = (t) => span / (KB_EV * t);

  /* Слабый наклон надо ловить отдельно от кривого измерения: линии могут
     быть померены прекрасно, а аргона в этом месте факела уже почти нет,
     и прямая идёт по шуму. Тогда пары сходятся, а температуры всё равно
     нет — и сказать «наклону можно верить» было бы неправдой. */
  const shaky = !Number.isFinite(T) || (Number.isFinite(dT) && dT > 0.35 * T);

  const notes = [];
  if (branches.length){
    const bad = worst > 0.3 * drop || shaky;
    const li = branches.slice(0, 4).map(b =>
      `<li>${escHtml(b.el || 'уровень')} ${b.E.toFixed(3)} эВ: ${b.list.map(p => p.lam.toFixed(1)).join(' и ')} нм — расходятся на ${b.spread.toFixed(2)} (в ${Math.exp(b.spread).toFixed(1)} раза по интенсивности)</li>`).join('');
    notes.push(`<div class="${bad ? 'status--warn' : ''}" style="margin-top:6px">
      <b>Линии с общего верхнего уровня</b> обязаны лечь на одну высоту при любой температуре — расхождение показывает ошибку самого измерения:
      <ul style="margin:4px 0 0 18px">${li}</ul>
      ${worst > 0.3 * drop
        ? `Наибольшее расхождение ${worst.toFixed(2)} против падения прямой ${drop.toFixed(2)} на всём плече: ошибка сравнима с тем, что мы пытаемся измерить, и температура тут не определяется. Обычная причина — не учтена чувствительность прибора: к краям диапазона она падает в разы, и это притворяется наклоном. Помогает не добавить линий, а сузить участок по длине волны, сохранив разброс энергий.`
        : shaky
          ? `Само измерение в порядке: наибольшее расхождение ${worst.toFixed(2)} против падения ${drop.toFixed(2)}. Ненадёжен здесь сам наклон — линии слишком слабые, смотрите на погрешность.`
          : `Наибольшее расхождение ${worst.toFixed(2)} против падения прямой ${drop.toFixed(2)} — измерение заметно точнее сигнала, наклону можно верить.`}
    </div>`);
  } else if (pts.length >= 3){
    notes.push(`<div style="margin-top:6px">Проверить измерение нечем: среди взятых линий нет ни одной пары с общего верхнего уровня.
      Такая пара — единственный способ отделить ошибку прибора от температуры, и стоит она одной лишней метки.</div>`);
  }

  /* Точки собрались в две кучки — R² перестаёт что-либо значить.

     У аргона так выходит само собой: уровни 4p лежат около 13.3 эВ,
     а 5p и 4d — около 14.8, и между ними полтора электронвольта пустоты.
     Прямая через две кучки почти всегда даёт высокий R², потому что его
     считают от общего размаха, а размах здесь создан разрывом, а не
     линейностью. Судить надо по разбросу ВНУТРИ кучек: если он мал по
     сравнению с падением прямой, наклон настоящий.

     На EVA у среза так и есть: внутри кучек 0.27 и 0.48 при падении 2.9,
     и температура по двум средним точкам (7110 K) совпадает с общей
     подгонкой (7122 K) — то есть прямая ничего не выдумывает. */
  const sorted = xs.slice().sort((p, q) => p - q);
  let gap = 0, gapAt = 1;
  for (let i = 1; i < sorted.length; i++){
    const d = sorted[i] - sorted[i - 1];
    if (d > gap){ gap = d; gapAt = i; }
  }
  if (pts.length >= 4 && gap > 0.5 * span){
    const sd = (a) => {
      if (a.length < 2) return 0;
      const m = a.reduce((s, v) => s + v, 0) / a.length;
      return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / (a.length - 1));
    };
    const loP = pts.filter(p => p.x <= sorted[gapAt - 1]).map(p => p.y);
    const hiP = pts.filter(p => p.x >= sorted[gapAt]).map(p => p.y);
    const inner = Math.max(sd(loP), sd(hiP));
    notes.push(`<div style="margin-top:6px">Точки стоят двумя группами: ${loP.length} около ${sorted[gapAt - 1].toFixed(1)} эВ и ${hiP.length} около ${sorted[gapAt].toFixed(1)} эВ, между ними ${gap.toFixed(1)} эВ пустоты.
      R² при таком расположении высок почти всегда — его создаёт разрыв, а не линейность, и как мера качества он тут не годится.
      Смотреть надо на разброс внутри групп: ${inner.toFixed(2)} против падения прямой ${drop.toFixed(2)}${inner < 0.3 * drop ? ' — наклон держится на самих группах, а не на одной-двух точках.' : ' — сопоставимо, наклон определяется разбросом.'}</div>`);
  }

  if (Number.isFinite(T) && Number.isFinite(dT) && dT > 0.35 * T){
    notes.push(`<div class="status--warn" style="margin-top:6px">Погрешность больше трети самой температуры: это порядок величины, а не измерение.
      Точки почти не выстраиваются в прямую (R² = ${R2.toFixed(2)}) — обычно значит, что линии верхних уровней уже утонули в шуме.</div>`);
  }

  if (span < 1){
    notes.push(`<div class="status--warn" style="margin-top:6px">Плечо по энергии всего ${span.toFixed(2)} эВ.
      Даже при T = 10 000 K прямая упала бы на нём лишь на ${kT(10000).toFixed(2)} в логарифме — меньше обычной ошибки интенсивности.
      Нужны линии с уровнями, разнесёнными хотя бы на пару электронвольт.</div>`);
  }

  /* Устойчивость. Наклон должен держаться на нескольких линиях с обоих
     концов плеча, а не на одной. У факела на EVA −4 мм четыре линии стояли
     при 13.3 эВ и одна при 14.7 эВ: температура целиком держалась на ней,
     а погрешность по разбросу точек этого не видела — разброс давала нижняя
     группа. Два условия:
       — в нижней и в верхней половинах плеча по энергии не меньше двух линий;
       — исключение любой одной линии сдвигает T не больше двух её
         погрешностей. Порог — по синтетике на расположении линий EVA −4 мм
         (разброс точек 0.22, 20 000 повторов): у правильной прямой сдвиг
         больше одной погрешности бывает в 42 % случаев — крайняя по энергии
         точка тянет наклон всегда, — больше двух — в 4 %.
     Не выполнено — это оценка, а не измерение, и так и говорится. */
  const eMid = Math.min(...xs) + span / 2;
  const nLo = xs.filter(x => x <= eMid).length, nHi = xs.length - nLo;
  let jackMax = 0, jackLam = null, jackBroken = false;
  if (pts.length >= 3){
    for (let i = 0; i < pts.length; i++){
      let n2 = 0, sx2 = 0, sy2 = 0, sxx2 = 0, sxy2 = 0;
      pts.forEach((p, j) => { if (j === i) return; n2++; sx2 += p.x; sy2 += p.y; sxx2 += p.x * p.x; sxy2 += p.x * p.y; });
      const d2 = n2 * sxx2 - sx2 * sx2;
      const a2 = Math.abs(d2) > 1e-12 ? (n2 * sxy2 - sx2 * sy2) / d2 : NaN;
      const T2 = a2 < 0 ? -1 / (KB_EV * a2) : NaN;
      if (!Number.isFinite(T2)){ jackBroken = true; jackLam = pts[i].lam; break; }
      const sh = Math.abs(T2 - T);
      if (sh > jackMax){ jackMax = sh; jackLam = pts[i].lam; }
    }
  } else jackBroken = true;
  const robustWhy = [];
  if (nLo < 2) robustWhy.push('в нижней половине плеча по энергии ' + nLo + ' линия');
  if (nHi < 2) robustWhy.push('в верхней половине плеча по энергии ' + nHi + ' линия');
  if (jackBroken) robustWhy.push(jackLam != null ? 'без линии ' + jackLam.toFixed(1) + ' нм наклона не остаётся' : 'линий меньше трёх');
  else if (Number.isFinite(T) && Number.isFinite(dT) && jackMax > 2 * dT){
    robustWhy.push('без линии ' + jackLam.toFixed(1) + ' нм температура сдвигается на ' + Math.round(jackMax) + ' K — больше двух своих погрешностей (2 × ' + Math.round(dT) + ' K)');
  }
  const robust = Number.isFinite(T) && !robustWhy.length;
  if (Number.isFinite(T) && !robust){
    notes.push(`<div class="status--warn" style="margin-top:6px"><b>Наклон держится не на группах линий:</b> ${escHtml(robustWhy.join('; '))}. Это оценка, а не измерение: погрешность по разбросу точек ошибку одной линии не видит.</div>`);
  }

  /* Какой спектр: отчёт Word — один спектр на документ, и больцман-плот
     должен попасть в документ своего спектра, а не в любой. */
  const dsNames = [...new Set(rows.filter(m => m.bz && m.bz.use !== false).map(m => m.ds_name).filter(Boolean))];
  bzLastFit = {
    mode,
    dsName: dsNames.length === 1 ? dsNames[0] : null,
    areaBy: $('#bzUseArea').checked && rows.filter(m => m.bz && m.bz.use !== false).every(m => m.bz.fitW > 0) ? 'contour' : 'window',
    accs: [...new Set(rows.filter(m => m.bz && m.bz.use !== false && m.bz.acc).map(m => m.bz.acc))],
    robust, robustWhy, nLo, nHi, jackMax, jackLam,
    element: [...new Set(pts.map(p => p.el).filter(Boolean))].join(', ') || null,
    points: pts.map(p => ({ x: p.x, y: p.y, lam: p.lam, el: p.el, label: p.label })),
    slope: a, intercept: b, r2: R2, seSlope: seA,
    T, dT, span, drop, n,
    branches: branches.map(br => ({ el: br.el, E: br.E, spread: br.spread, lam: br.list.map(q => q.lam) })),
    useArea: $('#bzUseArea').checked,
    when: new Date().toISOString(),
  };

  const Tstr = Number.isFinite(T)
    ? `<b>T = ${T.toFixed(0)} ± ${Number.isFinite(dT)?dT.toFixed(0):'?'} K</b>`
    : `<span class="status status--error">Наклон положительный: точки не падают с энергией, а растут. Температуры здесь нет</span>`;

  resEl.innerHTML = `${Tstr} &nbsp;|&nbsp; линий: ${n} &nbsp;|&nbsp; размах энергий ${span.toFixed(2)} эВ &nbsp;|&nbsp; R² = ${R2.toFixed(4)} &nbsp;|&nbsp; наклон = ${a.toPrecision(4)} эВ⁻¹
    ${notes.join('')}
    <div class="hint" style="margin-top:6px">${mode==='atomic'
      ? 'Te — электронная температура (в предположении больцмановского распределения по уровням возбуждённого атома).'
      : 'T — вращательная (если E = E_rot(J)) или колебательная (если E = E_vib(v′)) температура.'}</div>`;
}


function buildMarksShapesAndAnnotations(){
  const shapes = [], annotations = [];
  if (currentMode !== 'lines') return { shapes, annotations };

  // Overlay первым — чтобы метки рисовались поверх
  const ov = buildOverlayShapesAndAnnotations();
  shapes.push(...ov.shapes);
  annotations.push(...ov.annotations);

  /* Подписи разносим по ярусам.

     Раньше все они стояли на одной высоте, и в области 385–430 нм, где меток
     полтора десятка, надписи наезжали друг на друга до полной нечитаемости.
     Порог близости считаем от видимого диапазона, а не в нанометрах:
     при увеличении подписи должны расходиться обратно. */
  const visible = lineMarks.filter(m => m.visible && Number.isFinite(m.x1));
  const xs = dataSets.flatMap(d => (d.isVisible !== false && d.x.length) ? [d.x[0], d.x[d.x.length-1]] : []);
  const span = xs.length ? Math.max(...xs) - Math.min(...xs) : 1;
  const near = span / 28;
  const TIERS = [1.0, 1.045, 1.09];
  const lastAt = [-Infinity, -Infinity, -Infinity];

  /* Одна и та же линия, отмеченная на трёх спектрах серии, давала три
     одинаковые подписи друг на друге. Заливки и штрихи рисуем для каждой
     метки — они принадлежат своим спектрам, — а подпись ставим один раз. */
  const labelled = new Set();

  [...visible].sort((a, b) => a.x1 - b.x1).forEach(m => {
    const c = m.color || '#e74c3c';
    const isMol = m.type !== 'atomic';
    if (isMol && !Number.isFinite(m.x2)) return;

    const xMid = isMol ? (m.x1 + m.x2)/2 : m.x1;
    const key = (m.element || '') + '@' + xMid.toFixed(1);
    const showLabel = !labelled.has(key);
    if (showLabel) labelled.add(key);

    let tier = 0;
    if (showLabel){
      while (tier < TIERS.length - 1 && xMid - lastAt[tier] < near) tier++;
      lastAt[tier] = xMid;
    }
    const y = TIERS[tier];

    if (isMol){
      shapes.push({ type:'rect', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: m.x1, x1: m.x2, y0:0, y1:1, fillcolor: c, opacity: 0.18, line:{ width:0 } });
      shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: m.x1, x1: m.x1, y0:0, y1:1, line:{ width:1, color: c, dash:'dot' } });
      shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: m.x2, x1: m.x2, y0:0, y1:1, line:{ width:1, color: c, dash:'dot' } });
    } else {
      shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: m.x1, x1: m.x1, y0: 0, y1: 1, line:{ width:2, color: c } });
    }

    if (!showLabel) return;

    // Выноска от метки до её яруса, иначе на верхних ярусах непонятно, к чему подпись
    if (tier > 0){
      shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: xMid, x1: xMid, y0: 1, y1: y, line:{ width:0.8, color: c, dash:'dot' } });
    }

    annotations.push({ x: xMid, y, xref:'x', yref:'paper',
      xanchor: isMol ? 'center' : 'left', yanchor:'bottom', showarrow:false,
      text: (isMol ? '' : ' ') + (m.element || ''), font:{ size:11, color: c } });
  });
  if (pendingMolecular && Number.isFinite(pendingMolecular.x1)){
    shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
      x0: pendingMolecular.x1, x1: pendingMolecular.x1, y0:0, y1:1, line:{ dash:'dot', width:1, color: cssVar('--ink-2', '#4a5761') } });
  }
  return { shapes, annotations };
}

// Обновить ТОЛЬКО метки на графике без перерисовки traces (сохраняет zoom/autoscale)
function updateMarksOnly(){
  if (currentMode !== 'lines') { redraw(); return; }
  const { shapes, annotations } = buildMarksShapesAndAnnotations();
  /* Подогнанный контур сюда не добавляется намеренно: эта функция трогает
     только layout.shapes через relayout, чтобы не сбивать масштаб графика.
     Кривые живут в traces, а их обновляет redraw. */
  layoutCh.shapes = shapes;
  layoutCh.annotations = annotations;
  const gd = document.getElementById('plot');
  if (gd && gd._fullLayout) {
    Plotly.relayout(gd, { shapes, annotations });
  } else {
    redraw();
  }
}

function handleLineClick(pt, mouse){
  let xVal = pt.x; if (!Number.isFinite(xVal)) return;
  const dsIndex = pt.fullData.meta;
  const ds = dataSets[dsIndex];
  const dsName = ds ? ds.name : '';

  if (lineSubMode === 'atomic'){
    /* В «Звёздах» линии — впадины, и метка встаёт в дно ближайшей. Берём
       не точку, которую отдал Plotly, — это ближайшая к курсору точка
       кривой, и при щелчке над впадиной она оказывается на её склоне, —
       а горизонталь самого курсора. */
    if (starsActive() && ds){
      const gd = document.getElementById('plot'), xa = gd._fullLayout && gd._fullLayout.xaxis;
      if (mouse && xa && Number.isFinite(mouse.clientX)){
        const xc = xa.p2l(mouse.clientX - gd.getBoundingClientRect().left - xa._offset);
        if (Number.isFinite(xc)) xVal = xc;
      }
      xVal = starSnapToMinimum(ds, xVal);
    }
    addLineMark({ type:'atomic', ds_name: dsName, x1: xVal });
    let hint = `Метка добавлена: x = ${xVal.toFixed(3)}.`;
    const near = starNearest(xVal);
    if (near){
      const l = near.line;
      hint += l
        ? ` По таблице линий Солнца: ${starLineName(l)} ${l.lam.toFixed(3)} нм${l.w != null ? `, W = ${l.w} мÅ` : ''}.`
        : ` В таблице линий Солнца ближе ${near.tol.toFixed(3)} нм линий нет.`;
    }
    $('#linesHint').textContent = hint;
    /* Длина волны метки сразу уходит в поле NIST, а с галочкой «по щелчку»
       — и сам запрос: щёлкнули по впадине — получили кандидатов. */
    if (starsActive()){
      $('#nistLambda').value = xVal.toFixed(3);
      if ($('#nistOnClick')?.checked) nistIdentify();
    }
  } else {
    if (!pendingMolecular){
      pendingMolecular = { ds_name: dsName, x1: xVal };
      $('#linesHint').textContent = `Молекулярная: первая граница x = ${xVal.toFixed(3)}. Кликните вторую.`;
      updateMarksOnly();
    } else {
      const x1 = Math.min(pendingMolecular.x1, xVal);
      const x2 = Math.max(pendingMolecular.x1, xVal);
      pendingMolecular = null;
      addLineMark({ type:'molecular', ds_name: dsName, x1, x2 });
      $('#linesHint').textContent = `Полоса добавлена: [${x1.toFixed(2)}; ${x2.toFixed(2)}].`;
    }
  }
}

/* Какие строки раскрыты. Заметка и цвет нужны редко, а места в строке
   занимали больше всех остальных полей вместе; держим их за раскрытием,
   но помним состояние — таблица перерисовывается на каждую правку. */
const marksExpanded = new Set();

function drawLineMarksTable(){
  const el = $('#linesTable');
  if (!lineMarks.length){
    el.innerHTML = '<p class="empty">Меток пока нет.<br>Щёлкните по графику или введите длину волны в поле «Метка на λ» под графиком.</p>';
    bzDrawParamTable();   // и там строк тоже быть не должно
    return;
  }

  recomputeMarkIntensities();
  const order = getSortedMarkIndices();

  /* Заголовок-сортировка — настоящая кнопка внутри th: <th> не фокусируется,
     и сортировка оставалась недоступной с клавиатуры. aria-sort объявляет
     текущее направление вслух. */
  const sortTh = (key, label, extra = '') => {
    const on = marksSortMode === key;
    const dir = on ? (marksSortDir > 0 ? 'ascending' : 'descending') : 'none';
    const mark = on ? (marksSortDir > 0 ? '▲' : '▼') : '↕';
    return `<th data-sort="${key}" aria-sort="${dir}"${extra}>` +
      `<button type="button" class="th-sort" data-act="sort" data-key="${key}">` +
      `${label}<span class="th-sort__mark" aria-hidden="true">${mark}</span></button></th>`;
  };

  // Колонка файла осмысленна только когда открыт не один спектр
  const manyFiles = dataSets.length > 1;

  let html = `<div class="tbl-wrap"><table class="tbl tbl--marks">
    <thead><tr>
      <th class="c"><span class="vh">Показывать на графике</span></th>
      ${sortTh('type', 'Тип')}
      ${manyFiles ? '<th>Файл</th>' : ''}
      ${sortTh('wavelength', 'x₁', ' class="r"')}
      <th class="r">x₂</th>
      ${sortTh('intensity', 'I', ' class="r" title="Атомарная: амплитуда пика над фоном. Молекулярная: интеграл (y−bg) по диапазону."')}
      ${sortTh('intensity', 'I_rel', ' class="r" title="Относительно максимальной интенсивности среди меток"')}
      ${sortTh('element', 'Элемент / линия')}
      ${sortTh('lambda_real', 'λ_real (NIST)', ' class="r"')}
      <th class="c"><span class="vh">Заметка и цвет</span></th>
      <th class="c"><span class="vh">Удалить</span></th>
    </tr></thead><tbody>`;

  // Форматирование интенсивностей
  const fmtI = v => {
    if (!Number.isFinite(v) || v <= 0) return '—';
    if (v >= 10000) return v.toExponential(2);
    if (v >= 100) return v.toFixed(0);
    if (v >= 1) return v.toFixed(1);
    return v.toFixed(3);
  };
  const fmtRel = v => {
    if (!Number.isFinite(v) || v <= 0) return '—';
    return (v * 100).toFixed(v >= 0.1 ? 1 : 2) + '%';
  };

  const cols = manyFiles ? 11 : 10;

  order.forEach(i => {
    const m = lineMarks[i];
    const dsLabel = m.ds_name ? (m.ds_name.includes('/') ? m.ds_name.split('/').pop() : m.ds_name) : '—';
    const who = `${m.element || 'метка'} ${Number.isFinite(m.x1) ? Number(m.x1).toFixed(2) : ''} нм`;
    const open = marksExpanded.has(m.id);
    html += `<tr>
      <td class="c"><input type="checkbox" data-mid="${m.id}" data-act="vis" ${m.visible?'checked':''} aria-label="Показывать ${escHtml(who)} на графике"></td>
      <td>${m.type==='atomic'?'⏐ Атом':'▭ Молек'}</td>
      ${manyFiles ? `<td class="cell-file" title="${escHtml(m.ds_name||'')}">${escHtml(dsLabel)}</td>` : ''}
      <td class="r"><input type="number" step="0.01" data-mid="${m.id}" data-act="x1" value="${Number.isFinite(m.x1)?Number(m.x1).toFixed(3):''}" style="width:84px" aria-label="Левая граница ${escHtml(who)}" title="Левая граница. Для полосы — начало участка"></td>
      <td class="r">${
        m.type === 'molecular'
          ? `<input type="number" step="0.01" data-mid="${m.id}" data-act="x2" value="${m.x2!=null && Number.isFinite(m.x2) ? Number(m.x2).toFixed(3) : ''}" style="width:84px" aria-label="Правая граница ${escHtml(who)}" title="Правая граница полосы. Растяните до места, где кривая вышла на подложку">` +
            `<button class="quiet btn-fit" data-mid="${m.id}" data-act="fit" aria-label="Подобрать границы полосы ${escHtml(who)} по спектру" title="Подобрать границы по спектру: от канта до места, где полоса кончается">⇔</button>`
          : '—'
      }</td>
      <td class="num r" title="${
        m.type==='molecular'
          ? `Интеграл (площадь над базой): ${(m._area||0).toPrecision(4)} нм·counts&#10;Пик над базой: ${(m._peakAbove||0).toPrecision(4)} @ ${(m._peakX||0).toFixed(2)} нм&#10;FWHM: ${m._fwhm!=null?m._fwhm.toFixed(3)+' нм':'—'}`
          : `Амплитуда над фоном: ${(m._peakAbove||0).toPrecision(4)}&#10;Площадь линии: ${(m._area||0).toPrecision(4)} нм·counts&#10;FWHM: ${m._fwhm!=null?m._fwhm.toFixed(3)+' нм':'—'}`
      }">${fmtI(m._iAbs)}</td>
      <td class="num r">${fmtRel(m._iRel)}</td>
      <td><input type="text" data-mid="${m.id}" data-act="element" value="${(m.element||'').replace(/"/g,'&quot;')}" placeholder="Ar I, OH, N₂…" style="width:130px" aria-label="Излучатель для метки ${Number.isFinite(m.x1) ? Number(m.x1).toFixed(2) : ''} нм"></td>
      <td class="r"><input type="text" data-mid="${m.id}" data-act="lr" value="${(m.lambda_real||'').toString().replace(/"/g,'&quot;')}" placeholder="напр. 738.398" style="width:90px" aria-label="Справочная длина волны для ${escHtml(who)}"></td>
      <td class="c"><button class="quiet" data-mid="${m.id}" data-act="more" aria-expanded="${open}" aria-label="Заметка и цвет для ${escHtml(who)}" title="Заметка и цвет">${open ? '▾' : '⋯'}</button></td>
      <td class="c"><button class="quiet" data-mid="${m.id}" data-act="del" aria-label="Удалить метку ${escHtml(who)}" title="Удалить метку">×</button></td>
    </tr>`;
    if (open){
      html += `<tr class="row-more"><td colspan="${cols}">
        <label class="row-more__f">Заметка
          <input type="text" data-mid="${m.id}" data-act="notes" value="${(m.notes||'').replace(/"/g,'&quot;')}" placeholder="источник, степень уверенности, сомнения">
        </label>
        <label class="row-more__f row-more__f--color">Цвет
          <input type="color" data-mid="${m.id}" data-act="color" value="${m.color||'#e74c3c'}">
        </label>
      </td></tr>`;
    }
  });
  html += '</tbody></table></div>';
  el.innerHTML = html;

  /* Больцман-плот кормится теми же метками. Раньше его таблица рисовалась
     только при запуске и смене метода, и поставленные метки в неё не
     попадали — выглядело так, будто их надо куда-то отдельно загружать. */
  bzDrawParamTable();

  el.onchange = (ev)=>{
    const t = ev.target; const id = t.dataset.mid; const act = t.dataset.act; if(!id||!act) return;
    const m = lineMarks.find(x=>x.id===id); if(!m) return;
    marksDirty = true;
    if (act === 'vis')        { m.visible = !!t.checked; updateMarksOnly(); }
    else if (act === 'element'){ m.element = t.value; updateMarksOnly(); }
    else if (act === 'lr')     { m.lambda_real = t.value; }
    else if (act === 'notes')  { m.notes = t.value; }
    else if (act === 'color')  { m.color = t.value; updateMarksOnly(); }
    /* Границы правятся руками: автоматика выделяет полосу не всегда точно,
       а от ширины участка зависят и площадь, и линейная база под ней. */
    else if (act === 'x1' || act === 'x2'){
      const v = Number(String(t.value).replace(',', '.'));
      if (!Number.isFinite(v)) { drawLineMarksTable(); return; }
      m[act] = v;
      // Границы могли поменяться местами — база строится по краям, порядок важен
      if (m.type === 'molecular' && Number.isFinite(m.x2) && m.x1 > m.x2){
        const t2 = m.x1; m.x1 = m.x2; m.x2 = t2;
      }
      updateMarksOnly();
      drawLineMarksTable();   // интенсивность и доля пересчитываются сразу
    }
  };
  el.onclick = (ev)=>{
    const btn = ev.target.closest('[data-act]');
    if (!btn) return;
    const t = btn; const id = t.dataset?.mid; const act = t.dataset?.act;
    if (act === 'sort'){ sortMarksBy(t.dataset.key); return; }
    if (act === 'more' && id){
      if (marksExpanded.has(id)) marksExpanded.delete(id); else marksExpanded.add(id);
      drawLineMarksTable();
      // Фокус возвращаем на ту же кнопку: таблица перерисована целиком
      const again = el.querySelector(`[data-act="more"][data-mid="${id}"]`);
      if (again) again.focus();
      return;
    }
    if (act === 'del' && id) removeLineMark(id);
    /* Подобрать границы полосы по спектру. Ширину, которую выбрал человек,
       сохраняем как замысел: узкое выделение уточняется до одной полосы,
       широкое — до всей последовательности. Двигаются только края. */
    else if (act === 'fit' && id){
      const m = lineMarks.find(x => x.id === id);
      if (!m || m.type !== 'molecular') return;
      const ds = dataSets.find(d => d.name === m.ds_name) || dataSets.find(d => d.isVisible);
      if (!ds){ alert('Спектр этой метки не открыт'); return; }
      const seed = Number.isFinite(m._peakX) ? m._peakX
                 : Number.isFinite(m.x2) ? (Number(m.x1) + Number(m.x2)) / 2 : Number(m.x1);
      const e = agentBandExtent(ds, seed);
      if (!e){ alert('Рядом с этой меткой нет превышения над континуумом'); return; }
      const cur = Number.isFinite(m.x2) ? Math.abs(m.x2 - m.x1) : 0;
      const single = [e.from_nm, e.to_nm], complex = [e.complex_from_nm, e.complex_to_nm];
      const pick = cur > 0 && Math.abs((complex[1]-complex[0]) - cur) < Math.abs((single[1]-single[0]) - cur)
        ? complex : single;
      m.x1 = pick[0]; m.x2 = pick[1];
      updateMarksOnly();
      drawLineMarksTable();
      const w = e.warnings.length ? '\n\n' + e.warnings.join('\n') : '';
      $('#lmSpreadMsg').textContent =
        `${m.element || 'полоса'}: ${pick[0].toFixed(2)}–${pick[1].toFixed(2)} нм, ` +
        `кант ${e.head_nm} нм, деградация ${e.degradation}, граница — ${e.stop_reason}` +
        (e.warnings.length ? ' ⚠' : '');
      if (w) console.warn('band_extent' + w);
    }
  };
}

/* ===== Калибровка по меткам (СЕГМЕНТНАЯ) ===== */

function detectSegments(xs){
  const n = xs ? xs.length : 0;
  if (n === 0) return [];
  if (n === 1) return [{ from:0, to:0, xMin: xs[0], xMax: xs[0] }];
  const steps = [];
  for (let i = 1; i < n; i++) steps.push(Math.abs(xs[i] - xs[i-1]));
  const sorted = steps.slice().sort((a,b)=>a-b);
  const medStep = sorted[Math.floor(sorted.length/2)] || 1;
  const threshold = Math.max(2.0, 5 * medStep);
  const segs = [];
  let segStart = 0;
  for (let i = 1; i < n; i++) {
    if (Math.abs(xs[i] - xs[i-1]) > threshold) {
      const a = xs[segStart], b = xs[i-1];
      segs.push({ from: segStart, to: i-1, xMin: Math.min(a,b), xMax: Math.max(a,b) });
      segStart = i;
    }
  }
  const a = xs[segStart], b = xs[n-1];
  segs.push({ from: segStart, to: n-1, xMin: Math.min(a,b), xMax: Math.max(a,b) });
  return segs;
}

function quadraticFit(xs, ys){
  const n = xs.length;
  if (n < 3) return null;
  let Sx=0, Sx2=0, Sx3=0, Sx4=0, Sy=0, Sxy=0, Sx2y=0;
  for (let i = 0; i < n; i++) {
    const x = xs[i], y = ys[i], x2 = x*x;
    Sx += x; Sx2 += x2; Sx3 += x2*x; Sx4 += x2*x2;
    Sy += y; Sxy += x*y; Sx2y += x2*y;
  }
  const det3 = M =>
    M[0][0]*(M[1][1]*M[2][2] - M[1][2]*M[2][1]) -
    M[0][1]*(M[1][0]*M[2][2] - M[1][2]*M[2][0]) +
    M[0][2]*(M[1][0]*M[2][1] - M[1][1]*M[2][0]);
  const A = [[n, Sx, Sx2], [Sx, Sx2, Sx3], [Sx2, Sx3, Sx4]];
  const D = det3(A);
  if (Math.abs(D) < 1e-20) return null;
  const Ac = [[Sy, Sx, Sx2], [Sxy, Sx2, Sx3], [Sx2y, Sx3, Sx4]];
  const Ab = [[n, Sy, Sx2], [Sx, Sxy, Sx3], [Sx2, Sx2y, Sx4]];
  const Aa = [[n, Sx, Sy], [Sx, Sx2, Sxy], [Sx2, Sx3, Sx2y]];
  return { c: det3(Ac)/D, b: det3(Ab)/D, a: det3(Aa)/D };
}

function fitSegment(pairs, useQuadratic){
  const n = pairs.length;
  if (n === 0) return { type:'identity', n:0, rms:0, info:'нет меток — без коррекции' };
  if (n === 1) {
    const p = pairs[0];
    const shift = p.lr - p.x;
    return { type:'shift', shift, n:1, rms:0, info:`только сдвиг = ${shift>=0?'+':''}${shift.toFixed(4)} нм (по «${p.el||'?'}»)` };
  }
  const xs = pairs.map(p=>p.x), ls = pairs.map(p=>p.lr);
  if (useQuadratic && n >= 3) {
    const q = quadraticFit(xs, ls);
    if (q) {
      const res = ls.map((l,j)=>l - (q.a*xs[j]*xs[j] + q.b*xs[j] + q.c));
      const rms = Math.sqrt(res.reduce((s,r)=>s+r*r,0)/res.length);
      return { type:'quadratic', a:q.a, b:q.b, c:q.c, n, rms,
        info:`квадрат.: λ = ${q.a.toExponential(3)}·x² ${signed(q.b, 6)}·x ${signed(q.c, 3)}, RMS = ${rms.toFixed(4)} нм` };
    }
  }
  const {a,b} = linearFit(xs, ls);
  const res = ls.map((l,j)=>l - (a*xs[j]+b));
  const rms = Math.sqrt(res.reduce((s,r)=>s+r*r,0)/res.length);
  return { type:'linear', a, b, n, rms,
    info:`линейная: λ = ${a.toFixed(6)}·x ${signed(b, 3)}, RMS = ${rms.toFixed(4)} нм` };
}

/* Слагаемое со своим знаком: «+ -0.279» в записи поправки читалось как
   опечатка. */
function signed(v, digits){
  return (v < 0 ? '− ' : '+ ') + Math.abs(v).toFixed(digits);
}

function applyCalib(x, calib){
  if (!calib || calib.type === 'identity') return x;
  if (calib.type === 'shift') return x + calib.shift;
  if (calib.type === 'linear') return calib.a * x + calib.b;
  if (calib.type === 'quadratic') return calib.a * x * x + calib.b * x + calib.c;
  return x;
}

function applyCalibSegments(x, segCalibs){
  for (const sc of segCalibs) {
    if (x >= sc.segment.xMin && x <= sc.segment.xMax) return applyCalib(x, sc.calib);
  }
  // вне всех сегментов — берём ближайший
  let best = segCalibs[0], bestD = Infinity;
  for (const sc of segCalibs) {
    const d = Math.min(Math.abs(x - sc.segment.xMin), Math.abs(x - sc.segment.xMax));
    if (d < bestD) { bestD = d; best = sc; }
  }
  return best ? applyCalib(x, best.calib) : x;
}

function calibrateAllDatasetsBySegments(useQuadratic){
  const visible = dataSets.filter(d => d.isVisible);
  if (!visible.length) return null;

  const allPairs = lineMarks
    .filter(m => m.type === 'atomic' && Number.isFinite(Number(String(m.lambda_real).replace(',','.'))))
    .map(m => ({ x: Number(m.x1), lr: Number(String(m.lambda_real).replace(',','.')), el: m.element || '' }));

  if (allPairs.length === 0) return { error:'Нет ни одной атомарной метки с заданной λ_real.' };

  const perDs = visible.map(ds => {
    const xs = ds.xOrig || ds.x;
    const segs = detectSegments(xs);
    const segCalibs = segs.map(seg => {
      const inSeg = allPairs.filter(p => p.x >= seg.xMin && p.x <= seg.xMax);
      const calib = fitSegment(inSeg, useQuadratic);
      return { segment: seg, pairs: inSeg, calib };
    });
    return { dsName: ds.name, segCalibs };
  });

  return { perDs };
}

$('#lmCalibrate').addEventListener('click', ()=>{
  const useQ = $('#lmQuadratic').checked;
  const result = calibrateAllDatasetsBySegments(useQ);
  if (!result) { calibFromMarks = null; $('#lmCalibInfo').innerHTML = '<span class="status status--error">Нет видимых спектров.</span>'; return; }
  if (result.error) { calibFromMarks = null; $('#lmCalibInfo').innerHTML = '<span class="status status--error">'+result.error+'</span>'; return; }
  calibFromMarks = result;

  let html = '';
  result.perDs.forEach(d => {
    const short = d.dsName.includes('/') ? d.dsName.split('/').pop() : d.dsName;
    html += `<div style="margin-top:6px"><b>${short}</b> — сегментов: ${d.segCalibs.length}</div>`;
    html += '<ul style="margin:2px 0 4px 18px;padding:0">';
    d.segCalibs.forEach((sc,i) => {
      const seg = sc.segment;
      const ptsStr = sc.pairs.length ? sc.pairs.map(p=>`${p.el||'?'} @ ${p.x.toFixed(2)}→${p.lr.toFixed(3)}`).join('; ') : '—';
      const warn = sc.pairs.length === 0 ? ' <span style="color:#b58900">[без меток]</span>' : '';
      html += `<li style="margin:2px 0">[${seg.xMin.toFixed(2)}; ${seg.xMax.toFixed(2)}] — ${sc.calib.info}${warn}<br><span style="color:#666;font-size:12px">точки: ${ptsStr}</span></li>`;
    });
    html += '</ul>';
  });
  $('#lmCalibInfo').innerHTML = html;
});

$('#lmApplyToMarks').addEventListener('click', ()=>{
  if (!calibFromMarks || !calibFromMarks.perDs) {
    alert('Сначала нажмите «Откалибровать».');
    return;
  }
  if (!lineMarks.length) {
    alert('Нет меток.');
    return;
  }
  if (!confirm(
    `Пересчитать X-координаты всех ${lineMarks.length} меток через найденную калибровку?\n\n` +
    `Поле λ_real (NIST) у меток не меняется — оно и так в истинных нанометрах.\n` +
    `Поле x1/x2 пересчитается из «исходной» шкалы в «калиброванную».\n\n` +
    `После этого:\n` +
    `• метки встанут на правильные места поверх калиброванного спектра;\n` +
    `• разметку рекомендуется сохранить под новым именем («Копия»), чтобы старая (для исходного спектра) сохранилась.`
  )) return;

  let converted = 0, skipped = 0;
  // Если в perDs есть только один датасет — просто берём его калибровку для всех меток.
  // Иначе — для каждой метки ищем сегкалибровку её исходного датасета по ds_name.
  const onlyOneDs = calibFromMarks.perDs.length === 1;

  lineMarks.forEach(m => {
    let segCalibs = null;
    if (onlyOneDs) {
      segCalibs = calibFromMarks.perDs[0].segCalibs;
    } else if (m.ds_name) {
      const entry = calibFromMarks.perDs.find(p => p.dsName === m.ds_name);
      if (entry) segCalibs = entry.segCalibs;
    }
    if (!segCalibs && calibFromMarks.perDs.length) {
      // fallback: первый, если по имени не нашли
      segCalibs = calibFromMarks.perDs[0].segCalibs;
    }
    if (!segCalibs) { skipped++; return; }
    if (Number.isFinite(m.x1)) m.x1 = applyCalibSegments(m.x1, segCalibs);
    if (Number.isFinite(m.x2)) m.x2 = applyCalibSegments(m.x2, segCalibs);
    converted++;
  });

  // После пересчёта старая калибровка (calibFromMarks) уже неактуальна:
  // координаты меток стали «истинными», и применять её к ним повторно нельзя.
  calibFromMarks = null;
  $('#lmCalibInfo').innerHTML = '<span style="color:#0a7">Калибровка применена к меткам. Результат калибровки сброшен.</span>';

  updateMarksOnly();
  drawLineMarksTable();

  alert(`Готово.\nПреобразовано меток: ${converted}\nПропущено: ${skipped}\n\nДля сохранения новой разметки (привязанной к калиброванной шкале) используйте «Копия» с новым именем.`);
});

$('#lmSaveCalib').addEventListener('click', async ()=>{
  if (!calibFromMarks || !calibFromMarks.perDs) {
    alert('Сначала нажмите «Откалибровать».');
    return;
  }
  const visible = dataSets.filter(d => d.isVisible);
  if (!visible.length){ alert('Нет видимых спектров.'); return; }
  if (!confirm(`Сохранить ${visible.length} калиброванных спектров на сервер?`)) return;

  let okCount = 0, errCount = 0;
  for (const ds of visible){
    try{
      const entry = calibFromMarks.perDs.find(p => p.dsName === ds.name);
      if (!entry) { errCount++; continue; }
      const segCalibs = entry.segCalibs;
      const baseX = ds.xOrig || ds.x;
      const y = ds.yEff || ds.y;
      const n = Math.min(baseX.length, y.length);
      const lines = new Array(n);
      for (let i=0;i<n;i++){
        const xn = applyCalibSegments(baseX[i], segCalibs);
        lines[i] = `${xn.toFixed(6)}\t${y[i]}`;
      }
      const txt = lines.join('\n') + '\n';
      const baseName = ds.name.includes('/') ? ds.name.split('/').pop() : ds.name;
      const stem = baseName.replace(SPECTRUM_RE,'');
      const newName = `${stem}_calibrated.txt`;
      const folder = ds.name.includes('/') ? ds.name.split('/').slice(0,-1).join('/') : '';
      const blob = new Blob([txt], {type:'text/plain'});
      const file = new File([blob], newName, {type:'text/plain'});
      await apiUpload([file], folder);
      okCount++;
    }catch(e){ errCount++; }
  }
  await buildServerList();
  alert(`Готово. Сохранено: ${okCount}. Ошибок: ${errCount}.`);
});

/* ===== Marks save/load ===== */
async function refreshMarksSelect(){
  try{
    const items = await apiPresets();
    const onlyMarks = items.filter(n => typeof n === 'string' && n.startsWith(MARKS_PREFIX)).map(n => n.slice(MARKS_PREFIX.length));
    $('#marksSel').innerHTML = '<option value="">— выберите разметку —</option>' + onlyMarks.map(n=>`<option>${n}</option>`).join('');
  }catch(e){ $('#marksSel').innerHTML = '<option>ошибка списка</option>'; }
}
$('#marksApply').addEventListener('click', async ()=>{
  const label = $('#marksSel').value; if(!label) return;
  /* Загрузка ЗАМЕНЯЕТ разметку целиком. Рядом стоит «Сохранить», которая
     аккуратно переспрашивает про перезапись, — без такой же осторожности
     здесь кнопка учит ложной уверенности и однажды съедает сеанс. */
  if (!confirmLoseMarks(`Загрузить разметку «${label}»? Текущие метки будут заменены.`)) return;
  try{
    const pr = await apiPresetGet(MARKS_PREFIX + label);
    const arr = Array.isArray(pr.entries) ? pr.entries : [];
    snapshotMarks('загрузку разметки');
    lineMarks = arr.map((e,i)=>({
      id: 'm_load_' + i + '_' + Math.random().toString(36).slice(2,6),
      type: e.type === 'molecular' ? 'molecular' : 'atomic',
      ds_name: e.ds_name || '',
      x1: Number(e.x1),
      x2: (e.x2!=null && e.x2!=='') ? Number(e.x2) : null,
      element: e.element || '',
      lambda_real: e.lambda_real || '',
      notes: e.notes || '',
      visible: e.visible !== false,
      color: e.color || markColors[i % markColors.length],
      bz: (e.bz && typeof e.bz === 'object') ? e.bz : { use:true }
    }));
    calibFromMarks = null; $('#lmCalibInfo').textContent = '';
    currentMarksLabel = label;
 marksDirty = false;
    $('#marksLabel').value = label;
    updateMarksOnly();
    drawLineMarksTable();
    $('#marksMsg').textContent = `Загружено: ${lineMarks.length}`; setTimeout(()=>$('#marksMsg').textContent='',1500);
  }catch(e){ $('#marksMsg').textContent = 'Ошибка загрузки'; }
});

function _marksEntries(){
  return lineMarks.map(m=>({
    type: m.type, ds_name: m.ds_name, x1: m.x1, x2: m.x2,
    element: m.element, lambda_real: m.lambda_real, notes: m.notes,
    visible: m.visible, color: m.color,
    bz: m.bz || null
  }));
}
function _existingMarksLabels(){
  const sel = $('#marksSel');
  const out = [];
  for (let i = 0; i < sel.options.length; i++){
    const v = sel.options[i].value; if (v) out.push(v);
  }
  return out;
}

// Сохранить: либо обновить текущую, либо переименовать (если имя изменилось), либо создать новую
$('#marksSave').addEventListener('click', async ()=>{
  if (!lineMarks.length){ alert('Нет меток для сохранения.'); return; }
  const newLabel = ($('#marksLabel').value || '').trim();
  if (!newLabel){ alert('Введите имя разметки в поле «Имя».'); return; }

  const existing = _existingMarksLabels();
  const isRename = currentMarksLabel && currentMarksLabel !== newLabel;
  const willOverwrite = existing.includes(newLabel) && newLabel !== currentMarksLabel;

  if (isRename) {
    if (!confirm(`Переименовать разметку «${currentMarksLabel}» → «${newLabel}»?` +
                 (willOverwrite ? `\n\nВНИМАНИЕ: разметка «${newLabel}» уже существует и будет перезаписана.` : ''))) return;
  } else if (willOverwrite) {
    if (!confirm(`Перезаписать существующую разметку «${newLabel}»?`)) return;
  }

  try{
    await apiPresetSave(MARKS_PREFIX + newLabel, _marksEntries());
    if (isRename) {
      try { await apiPresetDelete(MARKS_PREFIX + currentMarksLabel); } catch(_) {}
    }
    currentMarksLabel = newLabel;
 marksDirty = false;
    await refreshMarksSelect();
    $('#marksSel').value = newLabel;
    $('#marksMsg').textContent = isRename ? 'Переименовано' : 'Сохранено';
    setTimeout(()=>$('#marksMsg').textContent='',1500);
  }catch(e){ $('#marksMsg').textContent = 'Ошибка сохранения'; }
});

// Сохранить копию: создаёт новую под именем из input, текущую не трогает
$('#marksSaveCopy').addEventListener('click', async ()=>{
  if (!lineMarks.length){ alert('Нет меток для сохранения.'); return; }
  let newLabel = ($('#marksLabel').value || '').trim();
  if (!newLabel || newLabel === currentMarksLabel) {
    const proposed = currentMarksLabel ? (currentMarksLabel + '_copy') : 'разметка_1';
    newLabel = (prompt('Имя для копии:', proposed) || '').trim();
  }
  if (!newLabel){ return; }
  if (newLabel === currentMarksLabel){ alert('Имя копии должно отличаться от текущего.'); return; }

  const existing = _existingMarksLabels();
  if (existing.includes(newLabel)){
    if (!confirm(`Разметка «${newLabel}» уже существует. Перезаписать?`)) return;
  }

  try{
    await apiPresetSave(MARKS_PREFIX + newLabel, _marksEntries());
    currentMarksLabel = newLabel;
 marksDirty = false;
    $('#marksLabel').value = newLabel;
    await refreshMarksSelect();
    $('#marksSel').value = newLabel;
    $('#marksMsg').textContent = 'Копия сохранена';
    setTimeout(()=>$('#marksMsg').textContent='',1500);
  }catch(e){ $('#marksMsg').textContent = 'Ошибка сохранения копии'; }
});

// Удалить разметку с сервера (по выбору в селекторе)
$('#marksDeleteServer').addEventListener('click', async ()=>{
  const label = $('#marksSel').value; if (!label) return;
  if (!confirm(`Удалить разметку «${label}» с сервера?`)) return;
  try{
    await apiPresetDelete(MARKS_PREFIX + label);
    if (currentMarksLabel === label){
      currentMarksLabel = null;
      $('#marksLabel').value = '';
    }
    await refreshMarksSelect();
    $('#marksSel').value = '';
    $('#marksMsg').textContent = 'Удалено'; setTimeout(()=>$('#marksMsg').textContent='',1500);
  }catch(e){ $('#marksMsg').textContent = 'Ошибка удаления'; }
});

/* ===== Ratio ===== */
function computeRatioInRange() {
  const infoEl = $('#ratioInfo');
  if (!ratioRange || ratioRange.x1 == null || ratioRange.x2 == null) {
    infoEl.innerHTML = currentMode === 'ratio' ? 'Режим отношения: кликните две точки.' : 'Режим пиков / ROI.'; return;
  }
  const visible = dataSets.filter(ds => ds.isVisible);
  if (visible.length !== 2) { infoEl.innerHTML = 'Для отношения должны быть включены ровно 2 спектра.'; return; }
  const [ds1, ds2] = visible;

  function statsInRange(ds) {
    const xArr = ds.x; const yArr = ds.yEff ?? ds.y;
    const vals = []; let sum = 0;
    const from = Math.min(ratioRange.x1, ratioRange.x2); const to = Math.max(ratioRange.x1, ratioRange.x2);
    for (let i = 0; i < xArr.length; i++) {
      const x = xArr[i];
      if (x >= from && x <= to) { const v = yArr[i]; vals.push(v); sum += v; }
    }
    if (!vals.length) return { sum: 0, mean: 0, median: 0, n: 0 };
    vals.sort((a, b) => a - b);
    const n = vals.length; const mean = sum / n;
    const median = (n % 2) ? vals[(n - 1) / 2] : 0.5 * (vals[n / 2 - 1] + vals[n / 2]);
    return { sum, mean, median, n };
  }

  const s1 = statsInRange(ds1); const s2 = statsInRange(ds2);
  if (s1.sum <= 0 || s2.sum <= 0 || !s1.n || !s2.n) { infoEl.innerHTML = 'В выбранном диапазоне мало данных.'; return; }

  const Rint = s1.sum / s2.sum;
  const from = Math.min(ratioRange.x1, ratioRange.x2); const to = Math.max(ratioRange.x1, ratioRange.x2);

  const x1 = ds1.x; const y1 = ds1.yEff ?? ds1.y;
  const x2 = ds2.x; const y2 = ds2.yEff ?? ds2.y;
  const rVals = []; const n = Math.min(x1.length, x2.length);

  for (let i = 0; i < n; i++) {
    const x = x1[i]; if (x < from || x > to) continue;
    const a = y1[i]; const b = y2[i];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) continue;
    rVals.push(a / b);
  }

  let meanR = NaN, medianR = NaN, nR = rVals.length;
  if (nR) {
    rVals.sort((a, b) => a - b);
    const sumR = rVals.reduce((s, v) => s + v, 0); meanR = sumR / nR;
    medianR = (nR % 2) ? rVals[(nR - 1) / 2] : 0.5 * (rVals[nR / 2 - 1] + rVals[nR / 2]);
  }

  infoEl.innerHTML = `<div style="font-size:15px">
    <div><strong>Диапазон</strong> [${from.toFixed(1)}; ${to.toFixed(1)}], точек: ${s1.n} / ${s2.n}</div>
    <table class="tbl">
      <thead><tr>
        <th>Спектр</th><th class="r">S = Σy</th><th class="r">mean</th><th class="r">median</th>
      </tr></thead>
      <tbody>
        <tr><td>${escHtml(ds1.name)}</td><td class="num r">${s1.sum.toFixed(1)}</td><td class="num r">${s1.mean.toFixed(1)}</td><td class="num r">${s1.median.toFixed(1)}</td></tr>
        <tr><td>${escHtml(ds2.name)}</td><td class="num r">${s2.sum.toFixed(1)}</td><td class="num r">${s2.mean.toFixed(1)}</td><td class="num r">${s2.median.toFixed(1)}</td></tr>
      </tbody>
    </table>
    <div style="margin-top:4px">Отношение интегралов (верхний / нижний): <b>S₁/S₂ = ${Rint.toFixed(3)}</b></div>
    ${nR ? `<div style="margin-top:4px">Среднее: <b>${meanR.toFixed(3)}</b> | Медиана: <b>${medianR.toFixed(3)}</b></div>` : ''}
  </div>`;
}

function handleRatioClick(pt) {
  const xVal = pt.x; if (!Number.isFinite(xVal)) return;
  if (!ratioRange || ratioRange.x1 == null || ratioRange.x2 != null) {
    ratioRange = { x1: xVal, x2: null };
    $('#ratioInfo').textContent = `Первая граница: x = ${xVal.toFixed(1)}. Кликните вторую точку.`;
  } else {
    ratioRange.x2 = xVal;
    if (ratioRange.x2 < ratioRange.x1) { const tmp = ratioRange.x1; ratioRange.x1 = ratioRange.x2; ratioRange.x2 = tmp; }
    computeRatioInRange();
  }
  redraw();
}

/* ===== Transmission ===== */
function computeTransmissionInRange() {
  const infoEl = $('#ratioInfo');
  const visible = dataSets.filter(ds => ds.isVisible);
  if (visible.length !== 2) { infoEl.innerHTML = 'Режим пропускания: включите ровно 2 спектра.'; return null; }

  const [ds1, ds2] = visible;
  const x1 = ds1.x; const y1 = ds1.ySmooth ?? (ds1.yEff ?? ds1.y);
  const x2 = ds2.x; const y2 = ds2.ySmooth ?? (ds2.yEff ?? ds2.y);

  let from = -Infinity, to = Infinity;
  if (transRange && transRange.x1 != null && transRange.x2 != null) {
    from = Math.min(transRange.x1, transRange.x2); to = Math.max(transRange.x1, transRange.x2);
  }

  const n = Math.min(x1.length, x2.length);
  const tx = [], ty = [], tVals = [];

  for (let i = 0; i < n; i++) {
    const x = x1[i]; if (x < from || x > to) continue;
    const a = y1[i]; const b = y2[i];
    if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) continue;
    const t = a / b; if (!Number.isFinite(t)) continue;
    
    if (i > 0 && Math.abs(x1[i] - x1[i-1]) > 10) { tx.push(NaN); ty.push(NaN); }
    tx.push(x); ty.push(t); tVals.push(t);
  }

  if (!tVals.length) { infoEl.innerHTML = 'Нет корректных точек для пропускания.'; return null; }

  tVals.sort((a,b)=>a-b);
  const sumT = tVals.reduce((s,v)=>s+v,0); const meanT = sumT / tVals.length;
  const medianT = (tVals.length % 2) ? tVals[(tVals.length - 1) / 2] : 0.5 * (tVals[tVals.length/2 - 1] + tVals[tVals.length/2]);

  const rangeText = (from !== -Infinity) ? `[${from.toFixed(1)}; ${to.toFixed(1)}]` : 'весь диапазон';
  infoEl.innerHTML = `
    <div style="font-size:15px">
      <div><strong>Пропускание</strong> T(x) = S₁/S₂</div>
      <div>Диапазон: ${rangeText}</div>
      <div style="margin-top:4px"><b>mean(T) = ${meanT.toFixed(3)}</b> | <b>median(T) = ${medianT.toFixed(3)}</b></div>
    </div>`;

  return { tx, ty, ds1Name: ds1.name, ds2Name: ds2.name };
}

function handleTransmissionClick(pt) {
  const xVal = pt.x; if (!Number.isFinite(xVal)) return;
  if (!transRange || transRange.x1 == null || transRange.x2 != null) {
    transRange = { x1: xVal, x2: null };
    $('#ratioInfo').textContent = `Пропускание: первая граница x = ${xVal.toFixed(1)}. Кликните вторую точку.`;
  } else {
    transRange.x2 = xVal;
    if (transRange.x2 < transRange.x1) { const tmp = transRange.x1; transRange.x1 = transRange.x2; transRange.x2 = tmp; }
    redraw();
  }
}

/* ===== Peaks Core ===== */
function addPeakForAll(ch){
  if(!dataSets.length || currentMode === 'ratio' || currentMode === 'lines') return;
  dataSets.forEach((ds,i)=>{
    if (!ds.isVisible) return;
    const n=(ds.yEff??ds.y).length; const chInt=Math.max(0,Math.min(n-1,ch));
    peaks.push({ ds:i, ch:chInt, kL:1.6, kR:1.2, active:true, energy:'', use:false });
  });
  calib=null; redraw();
}
function togglePeak(di,ch){
  const idx=peaks.findIndex(p=>p.ds===di&&p.ch===ch);
  if(idx>=0)peaks.splice(idx,1); else peaks.push({ ds:di, ch, kL:1.6, kR:1.2, active:true, energy:'', use:false });
  calib=null; redraw();
}
function roiForPeak(ds,p){
  const yS = ds.ySmooth || (ds.yEff??ds.y);
  const width=estFWHM(yS,p.ch);
  let L=Math.floor(p.ch-p.kL*width), R=Math.ceil(p.ch+p.kR*width);
  const n=(ds.yEff??ds.y).length; L=Math.max(0,L); R=Math.min(n-1,R);
  if($('#snapMin').checked){
    L = findNearestMinimum(yS, Math.max(1,L), -1, 200);
    R = findNearestMinimum(yS, Math.min(yS.length-2,R), +1, 200);
  }
  return {L,R,width};
}

/* ===== Слоты открытых спектров =====
   Заменяют легенду Plotly: она отдавала под полные пути файлов
   до двух третей ширины графика. Цвет закреплён за слотом. */

// Короткие имена; при совпадении добавляется родительская папка
function shortNames(names){
  const base = names.map(n => n.split('/').pop().replace(SPECTRUM_RE, ''));
  const count = new Map();
  base.forEach(b => count.set(b, (count.get(b) || 0) + 1));
  return names.map((n, i) => {
    if (count.get(base[i]) === 1) return base[i];
    const parts = n.split('/');
    return parts.length > 1 ? parts[parts.length - 2] + ' / ' + base[i] : base[i];
  });
}

function drawSlots(){
  const host = $('#slots');
  if (!host) return;

  if (!dataSets.length){
    host.innerHTML = '<span class="slots__empty">откройте спектр: щёлкните файл в списке выше или «Выбрать файлы» справа</span>';
    const info0 = $('#fInfo');
    if (info0) info0.textContent = '—';
    return;
  }

  const shown = dataSets.filter(d => d.isVisible !== false).length;
  const info = $('#fInfo');
  if (info) info.textContent = dataSets.length === shown
    ? `${dataSets.length} спектр${dataSets.length === 1 ? '' : dataSets.length < 5 ? 'а' : 'ов'}`
    : `${shown} из ${dataSets.length}`;

  const short = shortNames(dataSets.map(d => d.name));
  host.innerHTML = dataSets.map((ds, i) => {
    const col = colors[i % colors.length];
    const off = ds.isVisible === false;
    return `<div class="slot${off ? ' slot--off' : ''}" role="listitem" style="--slot-color:${col}">
      <span class="slot__swatch" aria-hidden="true"></span>
      <span class="slot__name" title="${escHtml(ds.name)}">${escHtml(short[i])}</span>
      <button data-slot-vis="${i}" title="${off ? 'Показать на графике' : 'Скрыть с графика'}"
              aria-label="${off ? 'Показать' : 'Скрыть'} ${escHtml(short[i])}"><svg class="i"><use href="#ic-eye"/></svg></button>
      <button data-slot-close="${i}" title="Убрать спектр"
              aria-label="Убрать ${escHtml(short[i])}"><svg class="i"><use href="#ic-x"/></svg></button>
    </div>`;
  }).join('');

  host.querySelectorAll('[data-slot-vis]').forEach(b => {
    b.addEventListener('click', () => {
      const ds = dataSets[+b.dataset.slotVis];
      if (!ds) return;
      ds.isVisible = ds.isVisible === false;
      redraw();
      deviceInfoRender();   // список измерений по умолчанию идёт за открытым спектром
    });
  });
  host.querySelectorAll('[data-slot-close]').forEach(b => {
    b.addEventListener('click', async () => {
      const ds = dataSets[+b.dataset.slotClose];
      if (!ds) return;
      removeDatasetByName(ds.name);
      const chk = document.querySelector(`.srv-check[data-name="${CSS.escape(ds.name)}"]`);
      if (chk) chk.checked = false;
      await applyBackgroundIfAny();
      redraw();
    });
  });
}

/* ===== Прореживание длинных спектров =====

   Спектр Солнца — 330 тысяч точек, а на экране полторы тысячи пикселей.
   Рисовать всё Plotly умеет, но на каждое движение мыши он ищет ближайшую
   к курсору точку, и по 330 тысячам это 140 мс: сдвиг и масштаб мышью
   идут рывками. Поэтому на график идёт не больше двух точек на пиксель —
   минимум и максимум каждого столбика в порядке следования, так что ни
   одна впадина и ни один пик не теряются, — а при увеличении, когда
   точек в окне становится мало, весь спектр без прореживания.

   Прореживается не только видимое окно, а окно с запасом — по ширине окна
   с каждой стороны: при сдвиге левой кнопкой Plotly новых данных не
   спрашивает до отпускания, и без запаса край спектра обрывался бы.
   После сдвига или масштаба прореживание пересчитывается (scheduleDecim).
   Спектры короче DECIM_MIN_POINTS (все спектры плазмы) рисуются как есть.
   Расчёты — метки, подгонки, привязка к минимуму — идут по полным данным. */
const DECIM_MIN_POINTS = 20000;

function plotXRange(){
  const gd = document.getElementById('plot');
  const fl = gd && gd._fullLayout;
  const r = fl && fl.xaxis && fl.xaxis.range;
  if (!r || !Number.isFinite(+r[0]) || !Number.isFinite(+r[1]) || !(gd.data && gd.data.length)) return null;
  return { lo: Math.min(+r[0], +r[1]), hi: Math.max(+r[0], +r[1]), w: (fl._size && fl._size.w) || 1200 };
}

function lowerIdx(xs, v){ let a = 0, b = xs.length; while (a < b){ const m = (a + b) >> 1; if (xs[m] < v) a = m + 1; else b = m; } return a; }

/* Точки спектра для графика: с разрывом там, где между отсчётами больше
   10 единиц шкалы (стык каналов), и прореженные, если спектр длинный. */
function decimatedXY(ds){
  const xs = ds.x, ys = ds.ySmooth ?? ds.yEff ?? ds.y, n = xs.length;
  const out = { x: [], y: [] };
  const push = (i, prev) => {
    if (prev >= 0 && Math.abs(xs[i] - xs[prev]) > 10){ out.x.push(NaN); out.y.push(NaN); }
    out.x.push(xs[i]); out.y.push(ys[i]);
  };
  ds._decim = null;
  if (n < DECIM_MIN_POINTS || !(xs[n - 1] > xs[0])){
    for (let i = 0; i < n; i++) push(i, i - 1);
    return out;
  }
  const v = plotXRange();
  const W = v ? v.w : 1200, full = xs[n - 1] - xs[0];
  const vw = v ? v.hi - v.lo : full;
  const lo = v ? v.lo - vw : xs[0], hi = v ? v.hi + vw : xs[n - 1];
  const i0 = Math.max(0, lowerIdx(xs, lo) - 1), i1 = Math.min(n, lowerIdx(xs, hi) + 1);
  ds._decim = { lo, hi, vw };

  /* Минимум и максимум каждого столбика ширины bw, в порядке следования. */
  let prev = -1;
  const emit = (a, b, bw) => {
    let cur = null, iMin = -1, iMax = -1;
    const flush = () => {
      if (iMin < 0) return;
      const p = Math.min(iMin, iMax), q = Math.max(iMin, iMax);
      push(p, prev); prev = p;
      if (q !== p){ push(q, prev); prev = q; }
    };
    for (let i = a; i < b; i++){
      const k = Math.floor((xs[i] - xs[a]) / bw);
      if (k !== cur){ flush(); cur = k; iMin = iMax = i; continue; }
      if (ys[i] < ys[iMin]) iMin = i;
      if (ys[i] > ys[iMax]) iMax = i;
    }
    flush();
  };
  /* Вне окна с запасом — грубо, столбик на пиксель всего диапазона: так
     двойной щелчок («весь спектр») видит спектр целиком, а не один запас. */
  const coarse = full / W;
  emit(0, i0, coarse);
  const fineBw = vw / W;
  if (i1 - i0 <= 2 * (hi - lo) / fineBw){
    for (let i = i0; i < i1; i++){ push(i, prev); prev = i; }
  } else emit(i0, i1, fineBw);
  emit(i1, n, coarse);
  return out;
}

/* Окно сдвинули или растянули: если оно вышло за прореженный запас или
   масштаб сменился больше чем в полтора раза — пересчитать. */
function scheduleDecim(){
  if (decimTimer) return;
  decimTimer = setTimeout(() => {
    decimTimer = null;
    const v = plotXRange();
    if (!v) return;
    const gd = document.getElementById('plot');
    const idx = [], xsNew = [], ysNew = [];
    dataSets.forEach((ds, di) => {
      if (!ds._decim || !gd.data[di] || gd.data[di].meta !== di) return;
      const d = ds._decim, vw = v.hi - v.lo;
      const inside = v.lo >= d.lo && v.hi <= d.hi;
      const scaleOk = vw / d.vw > 0.67 && vw / d.vw < 1.5;
      if (inside && scaleOk) return;
      const r = decimatedXY(ds);
      idx.push(di); xsNew.push(r.x); ysNew.push(r.y);
    });
    if (idx.length) Plotly.restyle(gd, { x: xsNew, y: ysNew }, idx);
  }, 80);
}
let decimTimer = null;

/* ===== Redraw ===== */
function redraw(){
  autoFoldSource();
  const w = Math.max(1, Number($('#smoothW').value) || 1);
  dataSets.forEach(ds => { const y = ds.yEff ?? ds.y; ds.ySmooth = movingAverage(y, w); });

  if (currentMode === 'transmission') {
    const res = computeTransmissionInRange();
    const shapesT = [];
    if (transRange && transRange.x1 != null) {
      if (transRange.x2 == null) {
        shapesT.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper', x0: transRange.x1, x1: transRange.x1, y0:0, y1:1, line:{dash:'dot', width:1, color: cssVar('--ink-2', '#4a5761')} });
      } else {
        const left = Math.min(transRange.x1, transRange.x2); const right = Math.max(transRange.x1, transRange.x2);
        shapesT.push({ type:'rect', layer:'below', captureevents:false, xref:'x', yref:'paper', x0:left, x1:right, y0:0, y1:1, fillcolor:'rgba(52,152,219,0.18)', opacity:1, line:{width:0} });
      }
    }
    layoutCh.shapes = shapesT; layoutCh.annotations = [];
    layoutCh.xaxis.title = { text: UNIT_TITLE[currentUnit() || 'index'], standoff: 10 };
    layoutCh.yaxis.title = { text: 'Пропускание T', standoff: 10 };
    layoutCh.yaxis.type = 'linear'; layoutCh.yaxis.rangemode = 'tozero';
    if (!res) Plotly.react('plot', [], layoutCh, { responsive: true });
    else Plotly.react('plot', [{ type:'scattergl', x: res.tx, y: res.ty, name: `T = ${res.ds1Name} / ${res.ds2Name}`, mode:'lines', line:{ width:2 } }], layoutCh, { responsive: true });
    
    drawTable(); drawCalibration(); buildEnergyToggles(); drawEnergyPlot();
    drawLineMarksTable();
    bindPlotClickOnce();
    return;
  }

  // обычная отрисовка спектров: подпись оси следует за реальными единицами
  layoutCh.xaxis.title = { text: UNIT_TITLE[currentUnit() || 'index'], standoff: 10 };
  layoutCh.yaxis.title = { text: starsActive() ? starsYTitle() : 'Интенсивность, отсчёты', standoff: 10 };
  updateUnitContext();
  drawSlots();

  const traces = [], shapes = [], annotations = [];
  dataSets.forEach((ds, di) => {
    const col = colors[di % colors.length];

    const { x: pX, y: pY } = decimatedXY(ds);

    traces.push({ type: 'scattergl', x: pX, y: pY, name: ds.name, mode: 'lines', line: { width: 1, color: col }, meta: di, visible: ds.isVisible ? true : 'legendonly' });

    if (ds.isVisible && currentMode === 'peaks') {
      peaks.filter(p => p.ds === di && p.active).forEach(p => {
        const { L, R } = roiForPeak(ds, p);
        const x0 = ds.x[L] ?? L; const x1 = ds.x[R] ?? R; const xc = ds.x[p.ch] ?? p.ch;
        const bad = Math.abs(p.kurt ?? 0) > 0.8;
        shapes.push({ type: 'rect', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0, x1, y0: 0, y1: 1, fillcolor: bad ? '#e74c3c' : '#1f77b4', opacity: 0.12, line: { width: 0 } });
        shapes.push({ type: 'line', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0: xc, x1: xc, y0: 0, y1: 1, line: { dash: 'dot', width: 1, color: col } });
      });
    }
  });

  /* Подогнанный контур поверх измеренного: без него результат — просто
     число, и увидеть, где модель расходится с данными, нечем.

     Место важно: это traces, а не layout.shapes, поэтому добавлять его
     можно только здесь. В updateMarksOnly() переменной traces нет — она
     обновляет одни лишь метки через relayout, чтобы сохранить масштаб. */
  if (synthFit) {
    const sds = dataSets.find(d => d.name === synthFit.dsName);
    if (sds && sds.isVisible !== false) {
      traces.push({
        type: 'scattergl', x: synthFit.xs, y: synthFit.model,
        name: 'модель ' + synthFit.label, mode: 'lines',
        line: { width: 2, color: '#e67e22', dash: 'dot' },
      });
    }
  }

  /* Кривая Планка режима «Звёзды» — тоже trace, по той же причине. */
  const bbTrace = bbPlanckTrace();
  if (bbTrace) traces.push(bbTrace);

  if (currentMode === 'ratio' && ratioRange && ratioRange.x1 != null) {
    if (ratioRange.x2 == null) {
      shapes.push({ type: 'line', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0: ratioRange.x1, x1: ratioRange.x1, y0: 0, y1: 1, line: { dash: 'dot', width: 1, color: cssVar('--ink-2', '#4a5761') } });
    } else {
      const left  = Math.min(ratioRange.x1, ratioRange.x2); const right = Math.max(ratioRange.x1, ratioRange.x2);
      shapes.push({ type: 'rect', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0: left, x1: right, y0: 0, y1: 1, fillcolor: 'rgba(52,152,219,0.18)', opacity: 1, line: { width: 0 } });
      shapes.push({ type: 'line', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0: left, x1: left, y0: 0, y1: 1, line: { dash: 'dot', width: 1, color: cssVar('--ink-2', '#4a5761') } });
      shapes.push({ type: 'line', layer: 'below', captureevents: false, xref: 'x', yref: 'paper', x0: right, x1: right, y0: 0, y1: 1, line: { dash: 'dot', width: 1, color: cssVar('--ink-2', '#4a5761') } });
    }
  }

  if (currentMode === 'lines') {
    // отрисовка меток
    lineMarks.forEach(m=>{
      if (!m.visible) return;
      const c = m.color || '#e74c3c';
      if (m.type === 'atomic'){
        shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
          x0: m.x1, x1: m.x1, y0: 0, y1: 1, line:{ width:2, color: c } });
        annotations.push({ x: m.x1, y: 1.0, xref:'x', yref:'paper', xanchor:'left', yanchor:'bottom',
          showarrow:false, text:` ${m.element || ''}`, font:{ size:11, color: c } });
      } else {
        shapes.push({ type:'rect', layer:'below', captureevents:false, xref:'x', yref:'paper',
          x0: m.x1, x1: m.x2, y0:0, y1:1, fillcolor: c, opacity: 0.18, line:{ width:0 } });
        shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
          x0: m.x1, x1: m.x1, y0:0, y1:1, line:{ width:1, color: c, dash:'dot' } });
        shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
          x0: m.x2, x1: m.x2, y0:0, y1:1, line:{ width:1, color: c, dash:'dot' } });
        annotations.push({ x: (m.x1 + m.x2)/2, y: 1.0, xref:'x', yref:'paper', xanchor:'center', yanchor:'bottom',
          showarrow:false, text: m.element || '', font:{ size:11, color: c } });
      }
    });
    if (pendingMolecular){
      shapes.push({ type:'line', layer:'below', captureevents:false, xref:'x', yref:'paper',
        x0: pendingMolecular.x1, x1: pendingMolecular.x1, y0:0, y1:1, line:{ dash:'dot', width:1, color: cssVar('--ink-2', '#4a5761') } });
    }
  }

  layoutCh.shapes = shapes;
  layoutCh.annotations = annotations;
  if ($('#logY').checked) { layoutCh.yaxis.type = 'log'; layoutCh.yaxis.rangemode = 'normal'; } 
  else { layoutCh.yaxis.type = 'linear'; layoutCh.yaxis.rangemode = 'tozero'; }
  Plotly.react('plot', traces, layoutCh, { responsive: true });

  bindPlotClickOnce();

  drawTable(); drawCalibration(); buildEnergyToggles(); drawEnergyPlot();
  drawLineMarksTable();
  fillSpectrumSelects();
  bbFillDatasets();
  if (starsActive()) starsRenderList();
}

function bindPlotClickOnce(){
  if (_clickBoundCh) return;
  const plotDiv = document.getElementById('plot');
  plotDiv.on('plotly_click', (ev) => {
    const pt = ev.points?.[0]; if (!pt) return;
    if (currentMode === 'ratio') handleRatioClick(pt);
    else if (currentMode === 'transmission') handleTransmissionClick(pt);
    else if (currentMode === 'lines') handleLineClick(pt, ev.event);
    else { const dsIndex = pt.fullData.meta; const chIndex = pt.pointIndex; togglePeak(dsIndex, chIndex); }
  });
  /* Слой линий Солнца отбирает линии по видимому окну — после сдвига,
     масштаба или новой отрисовки его надо пересобрать. */
  plotDiv.on('plotly_relayout', scheduleStarLayer);
  plotDiv.on('plotly_afterplot', scheduleStarLayer);
  /* Длинные спектры прорежены по окну — после сдвига и масштаба пересчитать. */
  plotDiv.on('plotly_relayout', scheduleDecim);
  plotDiv.on('plotly_legendclick', (ev) => {
    const dsIndex = ev.fullData?.[ev.curveNumber]?.meta;
    if (typeof dsIndex !== 'number') return true;
    dataSets[dsIndex].isVisible = !dataSets[dsIndex].isVisible; redraw(); deviceInfoRender(); return false;
  });
  _clickBoundCh = true;
}

function drawEnergyPlot(){
  if(!calib){ Plotly.react('plotE',[],layoutE,{responsive:true}); return; }
  const traces=[];
  dataSets.forEach((ds,di)=>{
    if(!ds.showE) return;
    const col=colors[di%colors.length], y=ds.yEff??ds.y;
    const pX = [], pY = [];
    for(let i=0; i<ds.x.length; i++) {
        if (i>0 && Math.abs(ds.x[i]-ds.x[i-1])>10) { pX.push(NaN); pY.push(NaN); }
        pX.push(calib.a*ds.x[i]+calib.b); pY.push(y[i]);
    }
    traces.push({type:'scattergl',x:pX,y:pY, name:ds.name+' (Energy)', mode:'lines', line:{width:1,color:col}});
  });
  const shapes=[],ann=[];
  if(energyCursorX!==null){
    shapes.push({type:'line',xref:'x',yref:'paper',x0:energyCursorX,x1:energyCursorX,y0:0,y1:1,line:{dash:'dot',width:1,color:'#333'}});
    ann.push({x:energyCursorX,y:1.02,xref:'x',yref:'paper',showarrow:false,text:`E = ${energyCursorX.toFixed(1)} keV`,font:{size:12,color:'#333'}});
  }
  layoutE.shapes=shapes; layoutE.annotations=ann;
  Plotly.react('plotE',traces,layoutE,{responsive:true});
  if(!_clickBoundE){
    document.getElementById('plotE').on('plotly_click',(ev)=>{
      const pt=ev.points?.[0]; if(!pt) return;
      energyCursorX = pt.x; drawEnergyPlot();
    }); _clickBoundE=true;
  }
}

function drawTable(){
  let html = '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
    '<th>Файл</th><th class="r">Пик (канал)</th><th class="r">kL</th><th class="r">kR</th>' +
    '<th class="r">ROI L</th><th class="r">ROI R</th><th class="r">μ (канал)</th>' +
    '<th class="r">Энергия</th><th class="r">kurt</th><th class="r">Асимметрия</th>' +
    '<th class="c">Исп.</th><th class="c"><span class="vh">Удалить</span></th></tr></thead><tbody>';
  peaks.forEach((p,i)=>{
    const ds=dataSets[p.ds]; if(!ds) return;
    const {L,R}=roiForPeak(ds,p); const mu=centroidInROI(ds,L,R);
    const krt=kurtosisInROI(ds,L,R); const asym = asymmetryInROI(ds, L, R, p.ch);
    p._lastLR=[L,R]; p._lastMu=mu; p.kurt=krt;
    const bad = Math.abs(krt)>0.8;
    const shortName = ds.name.includes('/') ? ds.name.split('/').pop() : ds.name;
    html += `<tr>
      <td class="cell-file" title="${escHtml(ds.name)}">${escHtml(shortName)}</td>
      <td class="num r">${p.ch}</td>
      <td class="r"><input type="number" value="${p.kL}" step="0.1" min="0.05" style="width:50px" data-idx="${i}" data-action="update-kl" aria-label="Левый коэффициент ROI для пика ${p.ch}"></td>
      <td class="r"><input type="number" value="${p.kR}" step="0.1" min="0.05" style="width:50px" data-idx="${i}" data-action="update-kr" aria-label="Правый коэффициент ROI для пика ${p.ch}"></td>
      <td class="num r">${L}</td><td class="num r">${R}</td>
      <td class="num r">${mu.toFixed(2)}</td>
      <td class="r"><input type="number" step="0.1" style="width:80px" value="${p.energy ?? ''}" data-idx="${i}" data-action="update-energy" aria-label="Энергия пика ${p.ch}"></td>
      <td class="num r${bad ? ' status--warn' : ''}"${bad ? ' title="Эксцесс велик: контур далёк от гауссова, центроида ненадёжна"' : ''}>${krt.toFixed(2)}${bad ? ' ⚠' : ''}</td>
      <td class="num r">${asym.toFixed(3)}</td>
      <td class="c"><input type="checkbox" ${p.use?'checked':''} data-idx="${i}" data-action="update-use" aria-label="Использовать пик ${p.ch} в калибровке"></td>
      <td class="c"><button class="quiet" data-idx="${i}" data-action="delete-peak" aria-label="Удалить пик ${p.ch}" title="Удалить пик">×</button></td></tr>`;
  });
  html += '</tbody></table></div>'; $('#peaksTable').innerHTML = html; setupTableListeners();
}

function setupTableListeners() {
  const table = $('#peaksTable'); const newTable = table.cloneNode(true); table.parentNode.replaceChild(newTable, table);
  const freshTable = $('#peaksTable');
  freshTable.addEventListener('change', e => {
    const target = e.target; const action = target.dataset.action; if (!action) return;
    const idx = parseInt(target.dataset.idx, 10); if (isNaN(idx) || !peaks[idx]) return;
    switch (action) {
      case 'update-kl': { peaks[idx].kL = Math.max(0.05, Number(target.value.replace(',', '.')) || peaks[idx].kL); calib = null; energyCursorX = null; redraw(); break;}
      case 'update-kr': { peaks[idx].kR = Math.max(0.05, Number(target.value.replace(',', '.')) || peaks[idx].kR); calib = null; energyCursorX = null; redraw(); break;}
      case 'update-energy': peaks[idx].energy = target.value; break;
      case 'update-use': peaks[idx].use = !!target.checked; break;
    }
  });
  freshTable.addEventListener('click', e => {
    const target = e.target;
    if (target.dataset.action === 'delete-peak') {
      const idx = parseInt(target.dataset.idx, 10);
      if (!isNaN(idx) && peaks[idx]) { peaks.splice(idx, 1); calib = null; energyCursorX = null; redraw(); }
    }
  });
}

function drawCalibration(){
  let html = `<div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><button id="btnCalib">Calibrate</button><span id="calibRes" style="color:#333"></span></div>`;
  $('#calibUI').innerHTML = html;
  $('#btnCalib').onclick = ()=>{
    const mu=[],E=[];
    peaks.forEach(p=>{
      if(!p.use) return; const Ei=Number(String(p.energy).replace(',','.')); if(!Number.isFinite(Ei)) return;
      mu.push(p._lastMu??0); E.push(Ei);
    });
    if(E.length<2){ $('#calibRes').textContent='Нужно ≥2 точки и энергии.'; calib=null; energyCursorX=null; drawEnergyPlot(); return; }
    const {a,b}=linearFit(mu,E); calib={a,b};
    const res=E.map((Ei,j)=>Ei-(a*mu[j]+b)); const rms=Math.sqrt(res.reduce((s,r)=>s+r*r,0)/res.length);
    $('#calibRes').textContent = `E = ${a.toFixed(6)} · ch + ${b.toFixed(3)}  (по ${E.length}; RMS = ${rms.toFixed(2)} кэВ)`; drawEnergyPlot();
  };
}

function buildEnergyToggles(){
  if(!dataSets.length){ $('#energyTogglesInner').textContent='нет данных'; return; }
  $('#energyTogglesInner').innerHTML = dataSets.map((ds,i)=>{
    const shortName = ds.name.includes('/') ? ds.name.split('/').pop() : ds.name;
    return `<label style="margin-right:10px;white-space:nowrap" title="${ds.name}">
       <input type="checkbox" ${ds.showE?'checked':''} onchange="window.__setShowE(${i}, this.checked)"> ${shortName}
     </label>`;
  }).join('');
  window.__setShowE=(i,on)=>{ dataSets[i].showE=!!on; drawEnergyPlot(); };
}

async function refreshPresetSelect(){
  try{
    const items=await apiPresets();
    const peakOnly = items.filter(n => typeof n === 'string' && !n.startsWith(MARKS_PREFIX));
    $('#presetSel').innerHTML = '<option value="">—выберите—</option>' + peakOnly.map(n=>`<option>${n}</option>`).join('');
  }catch(e){ $('#presetSel').innerHTML='<option>ошибка списка</option>'; }
}
$('#presetApply').addEventListener('click', async ()=>{
  const label=$('#presetSel').value; if(!label) return;
  try{
    const pr=await apiPresetGet(label); peaks.length=0;
    pr.entries.forEach(e=>{
      const di=dataSets.findIndex(d=>d.name===e.file); if(di<0) return;
      dataSets[di].isVisible = true;
      const n=(dataSets[di].yEff??dataSets[di].y).length; const ch=Math.max(0,Math.min(n-1,Math.round(e.ch)));
      peaks.push({ ds:di, ch, kL:e.kL, kR:e.kR, energy:e.energy, use:!!e.use, active:true });
    });
    calib=null; energyCursorX=null; redraw();
    $('#presetMsg').textContent='Загружено'; setTimeout(()=>$('#presetMsg').textContent='',1200);
  }catch(e){ $('#presetMsg').textContent='Ошибка загрузки'; }
});
$('#presetSave').addEventListener('click', async ()=>{
  const label = prompt('Название пресета (на сервере):'); if(!label) return;
  const entries = peaks.map(p=>({ file:dataSets[p.ds]?.name, ch:p.ch, kL:p.kL, kR:p.kR, energy:p.energy, use:p.use })).filter(e=>!!e.file);
  if(!entries.length){ alert('Нет пиков для сохранения'); return; }
  try{
    await apiPresetSave(label, entries); await refreshPresetSelect(); $('#presetSel').value=label;
    $('#presetMsg').textContent='Сохранено'; setTimeout(()=>$('#presetMsg').textContent='',1200);
  }catch(e){ $('#presetMsg').textContent='Ошибка сохранения'; }
});
$('#presetDelete').addEventListener('click', async ()=>{
  const label=$('#presetSel').value; if(!label) return;
  if(!confirm('Удалить пресет «'+label+'»?')) return;
  try{
    await apiPresetDelete(label); await refreshPresetSelect(); $('#presetSel').value=''; $('#presetMsg').textContent='Удалено'; setTimeout(()=>$('#presetMsg').textContent='',1200);
  }catch(e){ $('#presetMsg').textContent='Ошибка удаления'; }
});

/* ============================================================
   ОТЧЁТ PDF

   Один файл, который можно отправить коллеге. График вставлен как SVG
   и остаётся вектором: увеличение не размывает ни кривую, ни подписи.
   Подписи — текст, поэтому по отчёту работает поиск.

   Один и тот же отчёт годится и для одиночного спектра, и для серии:
   раздел сравнения появляется, только когда спектров больше одного.
   ============================================================ */

/* Отрисовка во временном контейнере за пределами экрана.
   Штатный график трогать нельзя: у него свой масштаб и своё состояние,
   а отчёт должен показывать весь диапазон целиком. */
async function reportSvg(traces, layout, width, height){
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:-20000px;top:0;width:${width}px;height:${height}px`;
  document.body.appendChild(host);
  try{
    await Plotly.newPlot(host, traces, layout, { staticPlot: true, responsive: false });
    const url = await Plotly.toImage(host, { format: 'svg', width, height });
    const svg = decodeURIComponent(url.replace(/^data:image\/svg\+xml,/, ''));
    // Без viewBox картинка не тянется по ширине страницы при печати
    return svg.replace(/<svg([^>]*?)>/, (m, attrs) => {
      const w = (attrs.match(/\swidth="(\d+(?:\.\d+)?)"/) || [])[1] || width;
      const h = (attrs.match(/\sheight="(\d+(?:\.\d+)?)"/) || [])[1] || height;
      const clean = attrs.replace(/\s(width|height)="[^"]*"/g, '');
      return `<svg${clean} viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" style="width:100%;height:auto">`;
    });
  } finally {
    try { Plotly.purge(host); } catch {}
    host.remove();
  }
}

/* Тот же рисунок растром — для отчёта в Word.

   PDF получает вектор и от этого выигрывает: увеличение не размывает ни
   кривую, ни подписи. В .docx вектор вставить нельзя — формат принимает
   растр, — поэтому рисуем вдвое крупнее макета и отдаём Word уменьшенным.
   Тогда на печати остаётся 200 точек на дюйм, и волосяные линии графика
   не съедаются растеризацией. */
async function reportPng(traces, layout, width, height, scale = 2){
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:-20000px;top:0;width:${width}px;height:${height}px`;
  document.body.appendChild(host);
  try{
    await Plotly.newPlot(host, traces, layout, { staticPlot: true, responsive: false });
    return await Plotly.toImage(host, { format: 'png', width, height, scale });
  } finally {
    try { Plotly.purge(host); } catch {}
    host.remove();
  }
}

/* Подписи меток над графиком.

   Горизонтальные подписи на два десятка линий сливаются в кашу, поэтому
   текст ставим вертикально — так делают в атласах спектров, — а близкие
   по длине волны разносим по ярусам. */
/* Подписи меток над графиком.

   Текст стоит вертикально, как в атласах спектров, и это меняет правила:
   по горизонтали подпись занимает высоту строки (десяток пикселей), а
   вверх тянется на всю свою длину. Ярусы, разнесённые на пару десятков
   пикселей, длинную подпись вроде «N2+ 1st Neg (0-0)» не разводят — она
   прошивает соседние ярусы насквозь. Так и получалась каша в тесноте
   380–392 нм.

   Поэтому разводим по ГОРИЗОНТАЛИ: подпись отходит от своей линии вбок
   ровно настолько, чтобы не задеть соседнюю, а выноска ведёт от линии к
   уехавшему тексту. Два яруса оставлены, чтобы вдвое сократить нужную
   ширину: соседние по x подписи ставятся на разные ярусы. */
function reportMarkLayout(marks, xFrom, xTo, plotW = 916, plotH = 244){
  const shapes = [], annotations = [];
  const span = xTo - xFrom;
  const perPx = span / plotW;
  const GAP = 12 * perPx;             // высота строки 9.5 pt плюс воздух

  /* Серия из трёх спектров даёт три метки на каждую линию, и подписи
     ложились друг на друга втрое. Заливки рисуем все, подпись — одну. */
  const labelled = new Set();
  const items = [];

  for (const m of [...marks].sort((a, b) => a.x1 - b.x1)){
    const xMid = m.type === 'molecular' && Number.isFinite(m.x2) ? (m.x1 + m.x2) / 2 : m.x1;
    const key = (m.element || '') + '@' + xMid.toFixed(1);
    const showLabel = !labelled.has(key);
    if (showLabel) labelled.add(key);
    items.push({ m, xMid, showLabel, c: m.color || '#c62828' });
  }

  /* Раскладка подписей: сначала слева направо, потом справа налево — так
     плотная группа расползается в обе стороны, а не упирается в край. */
  const lab = items.filter(o => o.showLabel);
  lab.forEach((o, i) => { o.tier = i % 2; });
  const STEP = GAP * 1.3;   // высота строки плюс небольшой воздух
  for (const t of [0, 1]){
    const row = lab.filter(o => o.tier === t);
    let prev = -Infinity;
    for (const o of row){ o.lx = Math.max(o.xMid, prev + STEP); prev = o.lx; }
    let next = Infinity;
    for (let i = row.length - 1; i >= 0; i--){
      const o = row[i];
      if (o.lx > xTo - GAP) o.lx = Math.min(o.lx, next - STEP, xTo - GAP);
      next = o.lx;
    }
  }

  // Длина самой длинной подписи в долях высоты области построения
  const maxChars = lab.reduce((n, o) => Math.max(n, String(o.m.element || '').length), 0);
  const textPaper = (maxChars * 9.5 * 0.55) / plotH;
  const TIERS = [1.02, 1.02 + textPaper + 0.06];

  for (const o of items){
    const { m, xMid, c } = o;
    if (m.type === 'molecular' && Number.isFinite(m.x2) && m.x2 !== m.x1){
      shapes.push({ type:'rect', layer:'below', xref:'x', yref:'paper',
        x0:m.x1, x1:m.x2, y0:0, y1:1, fillcolor:c, opacity:0.13, line:{width:0} });
    }

    const line = { width: m.type === 'molecular' ? 1 : 1.4, color:c,
                   dash: m.type === 'molecular' ? 'dot' : 'solid' };

    if (!o.showLabel){
      shapes.push({ type:'line', layer:'below', xref:'x', yref:'paper',
        x0:xMid, x1:xMid, y0:0, y1:1, line });
      continue;
    }

    const y = TIERS[o.tier];
    // Стойка вдоль самой линии, затем наклонный отвод к уехавшей подписи
    shapes.push({ type:'line', layer:'below', xref:'x', yref:'paper',
      x0:xMid, x1:xMid, y0:0, y1:y - 0.05, line });
    if (Math.abs(o.lx - xMid) > perPx){
      shapes.push({ type:'line', layer:'below', xref:'x', yref:'paper',
        x0:xMid, x1:o.lx, y0:y - 0.05, y1:y - 0.012,
        line:{ width:0.8, color:c, dash:'dot' } });
    }

    annotations.push({
      x: o.lx, y, xref:'x', yref:'paper',
      xanchor:'center', yanchor:'bottom', textangle:-90, showarrow:false,
      text: m.element || '', font:{ size:9.5, color:c, family:'IBM Plex Sans Condensed, sans-serif' },
    });
  }
  return { shapes, annotations };
}

function reportPlotLayout(title, xFrom, xTo, marks){
  const W = 1000, H = 470, M = { l: 68, r: 16, t: 200, b: 46 };
  const { shapes, annotations } =
    reportMarkLayout(marks || [], xFrom, xTo, W - M.l - M.r, H - M.t - M.b);
  return {
    width: W, height: H,
    margin: M,   // сверху место под два яруса вертикальных подписей
    paper_bgcolor:'#fff', plot_bgcolor:'#fff',
    font: { family:'IBM Plex Sans, sans-serif', size:11, color:'#16212a' },
    xaxis: { title:{ text:'λ, нм', standoff:8 }, range:[xFrom, xTo],
             gridcolor:'#e6ebee', linecolor:'#7d8a92', ticks:'outside', ticklen:4, zeroline:false },
    yaxis: { title:{ text:'Интенсивность, отсчёты', standoff:8 },
             gridcolor:'#e6ebee', linecolor:'#7d8a92', ticks:'outside', ticklen:4, zeroline:false },
    showlegend: false,
    shapes, annotations,
  };
}

const reportShort = (n) => String(n).split('/').pop().replace(SPECTRUM_RE, '');

/* Приведение к отсчётам в секунду.

   Спектры серии снимают с разной экспозицией: у DualV это 300 мс на одной
   высоте и 1000 мс на другой. Сравнивать сырые отсчёты между ними нельзя —
   выйдет «ход по высоте» в три с лишним раза, целиком созданный настройками
   прибора. Усреднение (Avg) на уровень сигнала не влияет, только на шум,
   поэтому делим лишь на время накопления. */
function reportExposure(ds){
  const t = ds.meta && ds.meta.intTimeMs;
  return Number.isFinite(t) && t > 0 ? t : null;
}

/* Открытые спектры — не всегда серия.

   Часто это части ОДНОГО спектра: УФ-канал и его продолжение в видимой
   области. Сравнивать их по интенсивности нечего — у каждой линии есть
   ровно один спектр, в котором она видна, а остальные колонки таблицы
   заполнятся прочерками. Хуже того, отсчёты разных каналов несопоставимы
   и при одинаковой экспозиции: у каждого своя решётка, своя дифракционная
   эффективность и своя чувствительность детектора.

   Поэтому спектры разбиваются на группы по диапазону: сравнение строится
   внутри группы, а стык между группами объясняется словами. */
function reportRangeGroups(dss){
  const groups = [];
  for (const d of dss){
    const lo = d.x[0], hi = d.x[d.x.length - 1];
    // Своим считаем диапазон, перекрывающийся больше чем наполовину с уже набранным
    const g = groups.find(g =>
      Math.min(g.hi, hi) - Math.max(g.lo, lo) > 0.5 * Math.min(g.hi - g.lo, hi - lo));
    if (g){ g.items.push(d); g.lo = Math.min(g.lo, lo); g.hi = Math.max(g.hi, hi); }
    else groups.push({ lo, hi, items: [d] });
  }
  return groups.sort((a, b) => b.items.length - a.items.length || a.lo - b.lo);
}

function reportTable(head, rows){
  if (!rows.length) return '<p class="muted">Нет данных.</p>';
  return '<table><thead><tr>' + head.map(h => `<th>${h}</th>`).join('') + '</tr></thead><tbody>' +
    rows.map(r => '<tr>' + r.map(c => `<td>${c}</td>`).join('') + '</tr>').join('') +
    '</tbody></table>';
}

/* Метка, поставленная помощником, помечена в заметке приставкой со степенью
   уверенности. Раньше там стояло имя «Gemini», и оно попало в сохранённые
   файлы меток; помощников с тех пор стало четыре. Пишем нейтральное слово,
   а разбираем и старую форму — иначе прежняя разметка потеряла бы степень
   уверенности и источник, превратившись в безымянный текст заметки. */
const AGENT_TAG = 'помощник';
const CONF_RE = /\[(?:помощник|Gemini|Claude|ChatGPT|OpenRouter) · ([^\]]+)\]\s*(.*)$/;

// Из заметки метки достаём степень уверенности и источник, если их ставил помощник
function reportSource(m){
  const raw = String(m.notes || '');
  const hit = raw.match(CONF_RE);
  if (!hit) return { conf: '', source: raw };
  return { conf: hit[1].trim(), source: hit[2].trim() };
}

const num = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');

/* ===== заключение помощника =====

   Таблицы отчёта — это измерения: их посчитала программа, и они
   воспроизводятся. Заключение — истолкование этих измерений языковой
   моделью, и оно воспроизводится хуже. Смешивать их в одном потоке текста
   нельзя: через месяц по отчёту будет не понять, где число, а где мнение.
   Поэтому заключение живёт отдельным блоком, подписано и датировано. */
let agentConclusions = [];

function loadConclusions(){
  try {
    const raw = localStorage.getItem('agentConclusions');
    agentConclusions = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(agentConclusions)) agentConclusions = [];
  } catch { agentConclusions = []; }
}

function saveConclusions(){
  try { localStorage.setItem('agentConclusions', JSON.stringify(agentConclusions)); } catch {}
  const el = $('#repConcMsg');
  if (!el) return;
  const n = agentConclusions.length;
  el.textContent = n ? `заключение помощника: ${n} ${n === 1 ? 'запись' : 'записей'}` : '';
}

/* Заключение по одному спектру заменяется целиком, а не копится:
   переспросив помощника, пользователь ждёт нового ответа, а не второго
   рядом с прежним. */
/* Кто это написал — берём из панели в момент записи, а не при печати отчёта:
   помощника и модель можно сменить, а заключение остаётся прежним, и подпись
   под ним должна называть того, кто его на самом деле составил. Читаем из
   полей окна, потому что выбор провайдера живёт в своём блоке, а сюда его
   тащить незачем. */
function agentAuthor(){
  const p = $('#agProvider');
  const m = $('#agModel');
  const via = p && p.selectedOptions[0] ? p.selectedOptions[0].textContent.trim() : '';
  const model = m && m.value ? m.value.trim() : '';
  return [via, model].filter(Boolean).join(' · ') || 'языковая модель';
}

function setConclusion(dsName, summary, structures){
  const key = dsName || null;
  agentConclusions = agentConclusions.filter(c => (c.ds_name || null) !== key);
  agentConclusions.push({
    ds_name: key,
    author: agentAuthor(),
    /* Правку письма делаем при записи, а не при показе: заключение хранится
       и переживает перезапуск, а исправлять его при каждой печати — значит
       держать в хранилище заведомо испорченный текст. */
    summary: fixScript(summary).trim(),
    structures: (Array.isArray(structures) ? structures : []).map(s => ({
      from_nm: Number(s.from_nm),
      to_nm: Number(s.to_nm),
      title: fixScript(s.title).trim(),
      text: fixScript(s.text).trim(),
    })).filter(s => s.text),
    stamp: new Date().toISOString(),
  });
  saveConclusions();
}

function conclusionFor(dsName){
  return agentConclusions.find(c => (c.ds_name || null) === (dsName || null)) || null;
}

function reportConclusion(c, heading){
  if (!c || (!c.summary && !c.structures.length)) return '';
  const when = new Date(c.stamp).toLocaleString('ru');
  /* Текст приходит от модели с разметкой Markdown. Печатать её как есть
     нельзя: в PDF остаются звёздочки вместо полужирного. Разбирает её тот же
     agentMd, что и в переписке, — иначе одно и то же заключение выглядело бы
     в чате и в отчёте по-разному. */
  const rows = c.structures
    .sort((a, b) => a.from_nm - b.from_nm)
    .map(s => [
      Number.isFinite(s.from_nm) && Number.isFinite(s.to_nm)
        ? `${num(s.from_nm, 1)}–${num(s.to_nm, 1)}` : '—',
      agentMd(s.title || '—'),
      agentMd(s.text),
    ]);
  return `<section class="verdict">
    <h3>${escHtml(heading)}</h3>
    ${c.summary ? agentMd(c.summary) : ''}
    ${rows.length ? reportTable(['Участок, нм', 'Структура', 'Что это и почему'], rows) : ''}
    <p class="muted">Написано помощником${c.author ? ` (${escHtml(c.author)})` : ''} ${escHtml(when)}.
      Это истолкование, а не измерение: числа в остальных таблицах посчитаны программой и
      проверяемы, а этот текст — нет. Читайте его как мнение, требующее проверки.</p>
  </section>`;
}

/* Стык каналов надо назвать вслух. Иначе читатель отчёта решит, что перед
   ним серия, и станет сравнивать высоты линий из разных диапазонов — а они
   несопоставимы: каждый канал снят своим прибором со своей чувствительностью. */
function joinNote(groups){
  if (groups.length < 2) return '';
  const list = groups
    .slice()
    .sort((a, b) => a.lo - b.lo)
    .map(g => `${g.items.map(d => escHtml(reportShort(d.name))).join(', ')} — ` +
              `${num(g.lo, 0)}–${num(g.hi, 0)} нм`)
    .join('; ');
  return `<p class="note"><b>Спектр собран из ${groups.length} диапазонов:</b> ${list}.
    Это части одного спектра, а не серия, поэтому сравнения по интенсивности между ними нет:
    каждая линия видна только в своём диапазоне. Высоты линий из разных диапазонов
    несопоставимы и при одинаковой экспозиции — у каждого канала своя решётка, своя
    дифракционная эффективность и своя чувствительность детектора. Сравнивать можно
    только внутри одного диапазона.</p>`;
}

/* Разная экспозиция — самая тихая из возможных ошибок при сравнении серии:
   числа выглядят правдоподобно, а разница в них создана настройками прибора.
   Поэтому отчёт говорит об этом прямо, а не прячет в примечание. */
function normNote(norm, dss){
  if (!norm.differ) return '';
  // Экспозицию берём у самого спектра: сюда может прийти подмножество,
  // и индексы в norm.times тогда указывали бы не на те файлы
  const list = dss.map((d) => {
    const t = reportExposure(d);
    return `${escHtml(reportShort(d.name))} — ${t != null ? num(t, 0) + ' мс' : 'неизвестно'}`;
  }).join('; ');

  if (norm.on){
    return `<p class="warn"><b>Экспозиции разные, значения приведены к отсчётам в секунду.</b> ${list}.</p>`;
  }
  if (!norm.possible){
    return `<p class="warn"><b>Внимание: экспозиции спектров различаются, привести их не удалось —
      время накопления записано не во всех файлах.</b> ${list}.
      Сравнивать эти числа между спектрами нельзя.</p>`;
  }
  return `<p class="warn"><b>Внимание: экспозиции спектров различаются, приведение отключено.</b>
    ${list}. Разница в числах отчасти создана настройками прибора, а не плазмой.</p>`;
}

function confClass(c){
  if (/подтвер/i.test(c)) return 'ok';
  if (/вероят/i.test(c)) return 'maybe';
  return 'guess';
}

/* Отчёт печатается из временного файла в другой папке, поэтому ссылки
   на ресурсы приложения должны быть абсолютными. */
function cssUrl(rel){
  return location.href.replace(/\/[^/]*$/, '') + '/' + rel;
}

if (window.report){
  // Условия опыта меняются редко — незачем набирать их к каждому отчёту заново
  try{
    const saved = localStorage.getItem('repConditions');
    if (saved) $('#repConditions').value = saved;
  }catch{}
  $('#repConditions').addEventListener('change', () => {
    try { localStorage.setItem('repConditions', $('#repConditions').value); } catch {}
  });

  loadConclusions();
  saveConclusions();
}

/* ============================================================
   АГЕНТ GEMINI

   Инструменты, которым нужен сам спектр, живут здесь: в окне данные
   уже сглажены, очищены от фона и откалиброваны. Модель массив
   отсчётов не видит — только список пиков, окна по запросу и картинку.
   ============================================================ */

/* Спектр, с которым работает инструмент.

   Без имени берётся первый видимый — так «пик 588.9» остаётся однозначным
   в обычном разговоре об одном спектре. Но имя можно назвать явно, и это
   главное: расшифровав один спектр, помощник должен уметь перейти к
   следующему, а не разбирать первый снова и снова. */
function agentSpectrum(name){
  if (!name) return dataSets.find(d => d.isVisible !== false) || dataSets[0] || null;

  const want = String(name).trim().toLowerCase();
  const hit = dataSets.find(d => d.name.toLowerCase() === want)
           || dataSets.find(d => reportShort(d.name).toLowerCase() === want)
           || dataSets.find(d => d.name.toLowerCase().includes(want));
  if (!hit){
    throw new Error(
      `Спектр «${name}» не открыт. Открыты: ${dataSets.map(d => reportShort(d.name)).join(', ') || 'ни одного'}`
    );
  }
  return hit;
}

/* Поиск пиков по заметности над локальным фоном.
   Просто «выше порога» не годится: на подложке непрерывного излучения
   так находятся десятки ложных вершин, а слабая линия в чистой области
   теряется. Заметность — высота над более высоким из двух соседних
   минимумов — от уровня подложки не зависит. */
function agentFindPeaks(ds, opts){
  const x = ds.x;
  const y = ds.ySmooth || ds.yEff || ds.y;
  const n = Math.min(x.length, y.length);
  if (n < 5) return [];

  const from = Number.isFinite(opts.from) ? opts.from : -Infinity;
  const to   = Number.isFinite(opts.to)   ? opts.to   :  Infinity;

  let yMin = Infinity, yMax = -Infinity;
  for (let i = 0; i < n; i++){ if (y[i] < yMin) yMin = y[i]; if (y[i] > yMax) yMax = y[i]; }
  const minProm = (yMax - yMin) * (opts.minPromPct != null ? opts.minPromPct : 1) / 100;

  const WIN = 400; // дальше этого искать основание бессмысленно
  const out = [];

  for (let i = 1; i < n - 1; i++){
    if (!(y[i] > y[i-1] && y[i] >= y[i+1])) continue;
    if (x[i] < from || x[i] > to) continue;

    let lMin = y[i];
    for (let j = i - 1; j >= Math.max(0, i - WIN); j--){
      if (y[j] > y[i]) break;
      if (y[j] < lMin) lMin = y[j];
    }
    let rMin = y[i];
    for (let j = i + 1; j <= Math.min(n - 1, i + WIN); j++){
      if (y[j] > y[i]) break;
      if (y[j] < rMin) rMin = y[j];
    }

    const base = Math.max(lMin, rMin);
    const prom = y[i] - base;
    if (prom < minProm) continue;

    out.push({
      lambda: Number(x[i].toFixed(4)),
      height: Number(y[i].toFixed(2)),
      prominence: Number(prom.toFixed(2)),
      fwhm: (() => { const w = widthAtFraction(x, y, i, base, 0.5); return w != null ? Number(w.toFixed(4)) : null; })(),
    });
  }

  out.sort((a, b) => b.prominence - a.prominence);
  // Предел щедрый: разбор должен охватывать спектр целиком, а не верхушку
  return out.slice(0, opts.max || 80);
}

/* Поиск широких полос.

   Отдельный инструмент понадобился потому, что поиск пиков их не видит,
   и это не мелкий недочёт, а свойство метода. Заметность считается над
   ближайшими минимумами, а колебательная полоса состоит из вращательных
   линий, стоящих вплотную: у каждой заметность мала, и в списке пиков
   полоса не появляется вовсе. Модель видела россыпь атомных линий и
   не догадывалась, что под ними лежит первая положительная система азота.

   Здесь наоборот: вращательную структуру сглаживаем, чтобы осталась
   огибающая, вычитаем медленную подложку и ищем связные превышения. */
function agentFindBands(ds, opts = {}){
  const x = ds.x;
  const y = ds.yEff || ds.y;
  const n = Math.min(x.length, y.length);
  if (n < 64) return [];

  const step = (x[n - 1] - x[0]) / (n - 1);
  if (!(step > 0)) return [];

  const odd = (v) => { const k = Math.max(3, Math.round(v)); return k % 2 ? k : k + 1; };
  const wEnv  = odd(Math.max(5, (opts.smoothNm || 1.5) / step));   // убрать вращательные линии
  const wBase = Math.max(wEnv * 4, Math.round((opts.baselineNm || 30) / step));
  // Отдельная, более лёгкая огибающая: канты внутри полосы стоят в паре
  // нанометров друг от друга и сильным сглаживанием стираются
  const wHead = odd(Math.max(3, (opts.headNm || 0.5) / step));

  const env = movingAverage(y, wEnv);
  const envHead = movingAverage(y, wHead);

  // Подложка — скользящий минимум огибающей, затем сглаживание:
  // непрерывное излучение и тёмновой пьедестал уходят, полоса остаётся
  const minRun = new Array(n);
  const half = wBase >> 1;
  for (let i = 0; i < n; i++){
    let m = Infinity;
    const a = Math.max(0, i - half), b = Math.min(n - 1, i + half);
    for (let j = a; j <= b; j++) if (env[j] < m) m = env[j];
    minRun[i] = m;
  }
  const base = movingAverage(minRun, wBase);

  const above = new Array(n);
  let peakAbove = 0;
  for (let i = 0; i < n; i++){
    above[i] = env[i] - base[i];
    if (above[i] > peakAbove) peakAbove = above[i];
  }
  if (peakAbove <= 0) return [];

  /* Порог считаем от шума, а не от самой сильной полосы. Проверка на
     реальных файлах показала, зачем: при пороге «доля от максимума» на
     шумовом спектре находилось три десятка «полос» — там всё шум, и
     максимум тоже шум, — а в спектре с очень яркой полосой пропадали
     слабые, включая ту самую первую отрицательную систему азота.
     Шум оцениваем по разбросу сырого сигнала вокруг огибающей,
     через медиану модулей: одиночные выбросы её не сдвигают. */
  const resid = new Array(n);
  for (let i = 0; i < n; i++) resid[i] = Math.abs(y[i] - env[i]);
  const sorted = resid.slice().sort((p, q) => p - q);
  const sigma = 1.4826 * (sorted[n >> 1] || 0);

  const snrMin = opts.snr != null ? opts.snr : 6;
  const thr = Math.max(sigma * snrMin, peakAbove * 0.02);
  const minWidth = opts.minWidthNm || 3;

  const bands = [];
  let start = -1;
  for (let i = 0; i <= n; i++){
    const on = i < n && above[i] > thr;
    if (on && start < 0) start = i;
    if (!on && start >= 0){
      const end = i - 1;
      if (x[end] - x[start] >= minWidth) bands.push([start, end]);
      start = -1;
    }
  }

  return bands.map(([a, b]) => {
    let iPeak = a;
    for (let i = a; i <= b; i++) if (above[i] > above[iPeak]) iPeak = i;

    /* Изрезанность: насколько сырой сигнал отходит от огибающей.
       У колебательной полосы с разрешённой вращательной структурой она
       заметная, у непрерывного излучения — почти нулевая. Признак грубый,
       поэтому отдаём число, а не вывод. */
    let dev = 0, cnt = 0;
    for (let i = a; i <= b; i++){ dev += Math.abs(y[i] - env[i]); cnt++; }
    const roughness = cnt && above[iPeak] > 0 ? (dev / cnt) / above[iPeak] : 0;

    /* Направление деградации по крутизне краёв: у полосы с кантом
       со стороны канта подъём резкий, с другой — пологий спад. */
    const rise = (x[iPeak] - x[a]) || 1e-9;
    const fall = (x[b] - x[iPeak]) || 1e-9;
    const asym = rise / fall;
    const degradation = asym < 0.6 ? 'в красную сторону'
                      : asym > 1.7 ? 'в фиолетовую сторону'
                      : 'края сопоставимы';

    /* Канты внутри полосы. Соседние системы часто перекрываются и приходят
       одним куском: у DualV участок 377–425 нм — это и циан, и первая
       отрицательная система азота сразу. Без разбиения на канты модель
       видит один блок и не может назвать, что в нём. */
    const bandH = above[iPeak];
    const heads = [];
    for (let i = a + 1; i < b; i++){
      const v = envHead[i] - base[i];
      if (!(envHead[i] > envHead[i-1] && envHead[i] >= envHead[i+1])) continue;

      let lMin = v, rMin = v;
      for (let j = i - 1; j >= a; j--){
        const w = envHead[j] - base[j];
        if (w > v) break;
        if (w < lMin) lMin = w;
      }
      for (let j = i + 1; j <= b; j++){
        const w = envHead[j] - base[j];
        if (w > v) break;
        if (w < rMin) rMin = w;
      }
      const prom = v - Math.max(lMin, rMin);
      if (bandH > 0 && prom >= bandH * 0.08 && prom > sigma * 3){
        heads.push({ nm: Number(x[i].toFixed(2)), _v: v });
      }
    }
    // Доли считаем от самого сильного канта полосы, а не от её высоты:
    // огибающая для кантов сглажена слабее, и отношение выходило больше единицы
    const headMax = heads.reduce((mx, h) => Math.max(mx, h._v), 0);
    heads.forEach(h => { h.rel = headMax > 0 ? Number((h._v / headMax).toFixed(3)) : 0; delete h._v; });
    heads.sort((p, q) => q.rel - p.rel);

    return {
      from_nm: Number(x[a].toFixed(2)),
      to_nm: Number(x[b].toFixed(2)),
      peak_nm: Number(x[iPeak].toFixed(2)),
      width_nm: Number((x[b] - x[a]).toFixed(2)),
      height: Math.round(above[iPeak]),
      rel: Number((above[iPeak] / peakAbove).toFixed(3)),
      snr: sigma > 0 ? Number((above[iPeak] / sigma).toFixed(1)) : null,
      roughness: Number(roughness.toFixed(3)),
      degradation,
      heads: heads.slice(0, 10),
    };
  }).sort((p, q) => q.height - p.height);
}

/* Скользящее среднее сдвигает данные назад на половину окна. Для порогов это
   безразлично, а для канта полосы — нет: граница уезжает на пол-окна. Здесь
   окно центрировано. */
function smoothCentered(y, w){
  const k = Math.max(1, w | 0);
  if (k <= 1) return y.slice();
  const h = k >> 1, n = y.length, out = new Array(n);
  let acc = 0, lo = 0, hi = -1;
  for (let i = 0; i < n; i++){
    const a = Math.max(0, i - h), b = Math.min(n - 1, i + h);
    while (hi < b) acc += y[++hi];
    while (lo < a) acc -= y[lo++];
    out[i] = acc / (hi - lo + 1);
  }
  return out;
}

/* Границы полосы по данным, а не на глаз.

   Модель задавала их сама, глядя на числа find_bands, и выделяла то половину
   полосы, то кусок соседней. Здесь от указанного канта идём наружу по спектру
   и останавливаемся там, где полоса кончается физически. */
function agentBandExtent(ds, lambda, opt = {}){
  const xs = ds.x, ys = ds.yEff || ds.y;
  const n = Math.min(xs.length, ys.length);
  if (n < 64 || !Number.isFinite(lambda)) return null;
  const step = (xs[n-1] - xs[0]) / (n - 1);
  if (!(step > 0)) return null;

  const env  = smoothCentered(ys, Math.round((opt.smoothNm || 1.2) / step));  // без вращательной структуры
  const envH = smoothCentered(ys, Math.round((opt.headNm   || 0.4) / step));  // с кантами
  const wB = Math.max(9, Math.round((opt.baselineNm || 30) / step));
  const half = wB >> 1;
  const mn = new Array(n);
  for (let i = 0; i < n; i++){
    let m = Infinity;
    for (let j = Math.max(0,i-half); j <= Math.min(n-1,i+half); j++) if (env[j] < m) m = env[j];
    mn[i] = m;
  }
  const base = smoothCentered(mn, wB);          // континуум под полосой
  const above = new Array(n), aboveH = new Array(n);
  for (let i = 0; i < n; i++){ above[i] = env[i]-base[i]; aboveH[i] = envH[i]-base[i]; }

  const res = new Array(n);
  for (let i = 0; i < n; i++) res[i] = Math.abs(ys[i]-env[i]);
  const srt = res.slice().sort((a,b)=>a-b);
  const sigma = 1.4826 * (srt[n>>1] || 0);

  // 1. Кант: максимум узкой огибающей рядом с указанной длиной волны
  const tol = opt.tolNm != null ? opt.tolNm : 2;
  let c = 0;
  for (let i = 1; i < n; i++) if (Math.abs(xs[i]-lambda) < Math.abs(xs[c]-lambda)) c = i;
  const kt = Math.max(1, Math.round(tol/step));
  let head = c;
  for (let i = Math.max(0,c-kt); i <= Math.min(n-1,c+kt); i++) if (aboveH[i] > aboveH[head]) head = i;

  /* 2. Высота — своя, а не соседняя. Максимум в пределах пары нанометров от
     канта: по всему участку полоса рядом с вчетверо более яркой получила бы
     её высоту, а с ней и завышенный порог подошвы. */
  const kh = Math.max(1, Math.round(1.5/step));
  let H = 0;
  for (let i = Math.max(0,head-kh); i <= Math.min(n-1,head+kh); i++) if (above[i] > H) H = above[i];
  /* Просто «больше нуля» здесь ничего не проверяло: на пустом участке шум
     тоже даёт положительный максимум, и вместо отказа возвращалась «полоса»
     из шума — с границами, деградацией и площадью. Требуем превышение,
     различимое на фоне разброса. */
  if (!(H > sigma * 3)) return null;

  /* 3. Куда деградирует. Со стороны канта интенсивность обрывается, с другой
     тянется вращательный хвост — сравниваем полуширины. Это надёжнее наклона
     в фиксированной точке: наклон сбивается о вращательные линии. */
  const halfW = (dir) => {
    for (let i = head + dir; i >= 0 && i < n; i += dir){
      const d = Math.abs(xs[i] - xs[head]);
      if (d > 15) return 15;
      if (above[i] <= H*0.5) return d;
    }
    return 15;
  };
  const hwL = halfW(-1), hwR = halfW(+1);
  const degradation = hwL > hwR*1.4 ? 'в фиолетовую сторону'
                    : hwR > hwL*1.4 ? 'в красную сторону' : 'края сопоставимы';
  const tailDir = degradation === 'в фиолетовую сторону' ? -1
                : degradation === 'в красную сторону'    ? +1 : 0;

  /* 4. Ход наружу от канта. Останавливаемся, когда превышение падает до доли
     высоты (доля, а не абсолютный порог: иначе одна и та же полоса в ярком и
     слабом спектре выделяется по-разному, а сравнивать надо одно и то же),
     либо когда после дна начинается новый подъём, либо когда хвост лёг. */
  const floor = Math.max(sigma*2, H*(opt.footFrac != null ? opt.footFrac : 0.15));
  const kf = Math.max(1, Math.round(0.6/step));
  let reason = 'подошва полосы';
  /* Пока не отошли от канта на ширину сглаживания, о соседях судить нельзя.
     Кант — это резкий обрыв, а above сглажено окном smoothNm: сразу за кантом
     широкая огибающая ЕЩЁ РАСТЁТ, добирая полосу в окно. Раньше здесь стояло
     фиксированное 0.8 нм — меньше самого окна (1.2 нм). Бегущий минимум успевал
     застрять вплотную к канту, собственный подъём полосы принимался за соседнюю
     систему, и полоса обрезалась в четверть нанометра: у OH вместо 306–312
     выходило 306.4–306.6. Отступ считаем от окна, а не от числа с потолка. */
  const blind = Math.max(0.8, (opt.smoothNm || 1.2));
  const walk = (dir, riseFrac, maxNm) => {
    /* Отсчёт ведём от вершины широкой огибающей, а не от самого канта.
       В канте above занижено: окно сглаживания захватывает пустоту перед
       полосой. Бегущий минимум, засеянный этим заниженным значением, тут же
       оказывался ложным, а собственный подъём полосы — «соседней системой».
       Поднимаемся вдоль растущей огибающей, но не дальше слепой зоны. */
    let top = head;
    for (let i = head + dir; i >= 0 && i < n; i += dir){
      if (Math.abs(xs[i] - xs[head]) > blind) break;
      if (above[i] < above[top]) break;
      top = i;
    }
    let mv = above[top], mi = top, last = top;
    for (let i = top + dir; i >= 0 && i < n; i += dir){
      const off = Math.abs(xs[i] - xs[head]);
      if (off > maxNm) return last;
      if (above[i] <= floor) return i;
      if (above[i] < mv){ mv = above[i]; mi = i; }
      /* Порог по расстоянию, а не по доле высоты: у полосы рядом с яркой
         соседкой дно между ними лежит высоко. */
      else if (off > blind && above[i] > mv + Math.max(sigma*3, H*riseFrac)){
        reason = 'дно между полосами'; return mi;
      }
      /* Хвост кончается там, где кривая легла: первый заметный минимум ниже
         трети высоты. Без этого выделение уползает на десяток нанометров по
         пологому пьедесталу, которого в самой полосе уже нет. */
      if (above[i] < H*0.35){
        let low = true;
        for (let j = Math.max(0,i-kf); j <= Math.min(n-1,i+kf); j++) if (above[j] < above[i]){ low = false; break; }
        if (low){ reason = 'хвост лёг на подложку'; return i; }
      }
      last = i;
    }
    return last;
  };
  // Со стороны канта полосе идти некуда: до фона, но не дальше полутора
  // полуширин — дальше уже соседняя система
  const cutLim = Math.max(1, (tailDir < 0 ? hwR : hwL) * 1.5);
  const tailLim = opt.maxSideNm || 25;

  let a, b, ca, cb;
  if (tailDir < 0){
    a = walk(-1, 0.12, tailLim); b = walk(+1, 0.12, cutLim);
    ca = walk(-1, 0.50, tailLim); cb = b;
  } else if (tailDir > 0){
    a = walk(-1, 0.12, cutLim);   b = walk(+1, 0.12, tailLim);
    ca = a; cb = walk(+1, 0.50, tailLim);
  } else {
    a = walk(-1, 0.12, tailLim); b = walk(+1, 0.12, tailLim);
    ca = walk(-1, 0.50, tailLim); cb = walk(+1, 0.50, tailLim);
  }

  // 5. Канты внутри участка — чтобы видеть, одна это полоса или последовательность
  const heads = [];
  for (let i = ca+1; i < cb; i++){
    if (!(aboveH[i] > aboveH[i-1] && aboveH[i] >= aboveH[i+1])) continue;
    let lm = aboveH[i], rm = aboveH[i];
    for (let j = i-1; j >= ca; j--){ if (aboveH[j] > aboveH[i]) break; if (aboveH[j] < lm) lm = aboveH[j]; }
    for (let j = i+1; j <= cb; j++){ if (aboveH[j] > aboveH[i]) break; if (aboveH[j] < rm) rm = aboveH[j]; }
    const prom = aboveH[i] - Math.max(lm, rm);
    if (prom > sigma*3 && prom > H*0.08) heads.push(Number(xs[i].toFixed(2)));
  }

  const width = xs[b] - xs[a];
  const warn = [];
  if (width < 1.5) warn.push('участок уже 1.5 нм — для полосы мало, возможно это линия или шум');
  if (H < sigma*5) warn.push('превышение над континуумом меньше пяти шумов — полоса ненадёжна');
  if (Math.abs(xs[head] - lambda) > tol*0.8) warn.push('кант найден у края допуска — проверьте, тот ли это кант');

  return {
    head_nm: Number(xs[head].toFixed(2)),
    from_nm: Number(xs[a].toFixed(2)),
    to_nm: Number(xs[b].toFixed(2)),
    width_nm: Number(width.toFixed(2)),
    complex_from_nm: Number(xs[ca].toFixed(2)),
    complex_to_nm: Number(xs[cb].toFixed(2)),
    degradation,
    // Во сколько раз одно крыло шире другого: у 1.4 вывод о деградации
    // держится на волоске, у 5 он твёрдый
    asymmetry: Number((Math.max(hwL, hwR) / Math.max(0.01, Math.min(hwL, hwR))).toFixed(1)),
    height: Math.round(H),
    snr: sigma > 0 ? Number((H/sigma).toFixed(1)) : null,
    continuum: Math.round(base[head]),
    heads_inside: heads.slice(0, 12),
    stop_reason: reason,
    warnings: warn,
  };
}

/* Прореживание окна берёт в каждой корзине максимум, а не среднее:
   усреднение съедает узкие линии, а именно они и интересны. */
function agentRegion(ds, from, to, points){
  const x = ds.x, y = ds.ySmooth || ds.yEff || ds.y;
  const n = Math.min(x.length, y.length);
  const idx = [];
  for (let i = 0; i < n; i++) if (x[i] >= from && x[i] <= to) idx.push(i);
  if (!idx.length) return null;

  const want = Math.max(10, Math.min(points || 120, 400));
  const step = Math.max(1, Math.ceil(idx.length / want));
  const xs = [], ys = [];
  for (let k = 0; k < idx.length; k += step){
    let best = idx[k];
    for (let j = k; j < Math.min(k + step, idx.length); j++) if (y[idx[j]] > y[best]) best = idx[j];
    xs.push(Number(x[best].toFixed(3)));
    ys.push(Number(y[best].toFixed(1)));
  }
  return { x: xs, y: ys, points: xs.length, binned_from: idx.length };
}

/* Вопрос пользователю: агент ждёт живого ответа, а не угадывает.
   Промис разрешается кликом по варианту или отправкой своего текста. */
function agentAskUser(question, options){
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'ag-ask';
    box.innerHTML =
      `<p class="ag-ask__q">${escHtml(question)}</p>` +
      `<div class="ag-ask__opts">` +
      (options || []).map((o, i) => `<button data-opt="${i}">${escHtml(o)}</button>`).join('') +
      `</div>` +
      `<div class="ag-ask__own"><input type="text" placeholder="Свой ответ" aria-label="${escHtml(question)}"><button class="ag-ask__send">Ответить</button></div>`;

    $('#agLog').appendChild(box);
    box.scrollIntoView({ block: 'nearest' });
    const input = box.querySelector('input');
    input.focus();

    const done = (answer) => {
      box.classList.add('is-answered');
      box.querySelectorAll('button, input').forEach(el => { el.disabled = true; });
      box.querySelector('.ag-ask__opts').innerHTML = `<span class="ag-ask__answer">${escHtml(answer)}</span>`;
      box.querySelector('.ag-ask__own').remove();
      resolve({ answer });
    };

    box.querySelectorAll('[data-opt]').forEach((b) => {
      b.addEventListener('click', () => done((options || [])[Number(b.dataset.opt)]));
    });
    const send = () => { const v = input.value.trim(); if (v) done(v); };
    box.querySelector('.ag-ask__send').addEventListener('click', send);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter'){ e.preventDefault(); send(); } });
  });
}

/* Поиск равномерной гребёнки — признак интерференции в тракте.

   Тонкий слой в оптике (зазор между торцами световода, плёнка, окошко)
   работает как эталон Фабри–Перо. Его максимумы стоят равномерно по
   ЧАСТОТЕ, а по длине волны расходятся как λ²: Δλ = λ²/(2nd). Одно число
   nd задаёт положение всех максимумов сразу.

   Молекула так не умеет: головы полос стоят там, где велят её колебательные
   постоянные. Поэтому серия максимумов, описываемая одним nd, — почти
   наверняка не излучение.

   Проверка нужна потому, что ловушка качественная: у C2 головы полос Свана
   на 473.7 и 516.5 нм случайно попадают почти на узлы такой гребёнки, и
   отождествление выглядит убедительным.

   ВАЖНО: сама по себе гребёнка интерференцию НЕ доказывает. Колебательная
   последовательность молекулы, попавшая в видимую область вторым порядком
   решётки, тоже расходится почти по λ²: шаг секвенции растёт с длиной волны,
   а удвоение шкалы это сохраняет. Прежде чем списывать серию максимумов на
   эталон, прогоните её через check_second_order. */
function agentFindComb(lambdas, tolPct = 15){
  const xs = [...new Set(lambdas.map(v => Number(v)))].filter(Number.isFinite).sort((a, b) => a - b);
  if (xs.length < 4) return null;

  // nd для каждой соседней пары; у настоящей гребёнки они совпадают
  const nd = [];
  for (let i = 1; i < xs.length; i++){
    const dl = xs[i] - xs[i-1];
    const lm = (xs[i] + xs[i-1]) / 2;
    nd.push(dl > 0 ? (lm * lm) / (2 * dl) / 1000 : NaN);   // мкм
  }

  // Самая длинная цепочка подряд идущих пар с согласованным nd
  let best = null, from = 0;
  for (let i = 0; i <= nd.length; i++){
    const run = nd.slice(from, i);
    const broken = i === nd.length ||
      !Number.isFinite(nd[i]) ||
      (run.length && Math.abs(nd[i] - run.reduce((a,b)=>a+b,0)/run.length) /
        (run.reduce((a,b)=>a+b,0)/run.length) > tolPct/100);
    if (broken){
      if (run.length >= 3 && (!best || run.length > best.pairs)){
        const mean = run.reduce((a,b)=>a+b,0)/run.length;
        const sd = Math.sqrt(run.reduce((a,b)=>a+(b-mean)**2,0)/run.length);
        best = { pairs: run.length, from: xs[from], to: xs[from + run.length],
                 nd: mean, spreadPct: 100*sd/mean,
                 maxima: xs.slice(from, from + run.length + 1) };
      }
      from = i;
    }
  }
  return best;
}

/* Второй порядок дифракции — самая незаметная подмена в видимой области.

   Решётка отправляет в точку λ не только само λ, но и λ/2 второго порядка.
   Если у прибора нет отсекающего фильтра, ультрафиолет проявляется в видимой
   части на удвоенной шкале: с кантом, с деградацией в ту же сторону, с
   правильно расходящейся секвенцией. По одному спектру это не отличить от
   настоящей полосы — ни по форме, ни по шагу.

   Отличить можно, когда открыт спектр, покрывающий половинные длины волн:
   сжатие шкалы РОВНО вдвое обязано совместить рисунки. Множитель ищется, а
   не задаётся: 2.000 — второй порядок, всё прочее — структура своя.

   Сравниваем не сами кривые, а модуляцию — отклонение от местной основы.
   Иначе совпадут просто два спадающих континуума, и сойдётся что угодно. */
function agentSecondOrderCurve(d, lo, hi, fineNm, baseNm){
  const x = d.x, y = d.yEff || d.y;
  const n = Math.min(x.length, y.length);
  if (n < 32) return null;
  const step = (x[n - 1] - x[0]) / (n - 1);
  if (!(step > 0)) return null;

  let i0 = 0, i1 = n - 1;
  while (i0 < n - 1 && x[i0] < lo) i0++;
  while (i1 > 0 && x[i1] > hi) i1--;
  if (i1 - i0 < 32) return null;

  // Тонкая кривая — медиана: она выбрасывает узкие атомные линии целиком,
  // тогда как среднее размазало бы сильную линию в ложный горб
  const kf = Math.max(1, Math.round(fineNm / 2 / step));
  const fine = new Array(i1 - i0 + 1);
  for (let i = i0; i <= i1; i++){
    const w = [];
    for (let j = Math.max(0, i - kf); j <= Math.min(n - 1, i + kf); j++) w.push(y[j]);
    w.sort((a, b) => a - b);
    fine[i - i0] = w[w.length >> 1];
  }

  // Основа — скользящее среднее уже очищенной кривой: линий в ней нет,
  // и медиана здесь была бы только дороже
  const kb = Math.max(kf + 1, Math.round(baseNm / 2 / step));
  const m = new Array(fine.length);
  let acc = 0, a = 0, b = -1;
  for (let i = 0; i < fine.length; i++){
    const p = Math.max(0, i - kb), q = Math.min(fine.length - 1, i + kb);
    while (b < q) acc += fine[++b];
    while (a < p) acc -= fine[a++];
    const base = acc / (b - a + 1);
    m[i] = base > 0 ? fine[i] / base - 1 : 0;
  }
  return { x: Array.prototype.slice.call(x, i0, i1 + 1), m };
}

function agentSecondOrder(ds, from, to){
  const lo = Math.min(from, to), hi = Math.max(from, to);
  if (!(hi - lo >= 20)) throw new Error('Участок короче 20 нм: на нём совпадение рисунков ничего не значит');

  /* Окно основы задаётся масштабом структуры, а не длиной запроса: полосы
     колебательной последовательности отстоят на десяток-другой нанометров,
     и основа шире этого просто съест сам рисунок. В УФ всё вдвое уже. */
  const baseNm = Math.min(20, (hi - lo) / 2);
  const vis = agentSecondOrderCurve(ds, lo - 5, hi + 5, 1.2, baseNm);
  if (!vis) throw new Error('В этом участке слишком мало точек');

  const at = (c, nm) => {
    const n = c.x.length;
    if (nm <= c.x[0] || nm >= c.x[n - 1]) return null;
    let a = 0, b = n - 1;
    while (b - a > 1){ const k = (a + b) >> 1; if (c.x[k] < nm) a = k; else b = k; }
    const t = (nm - c.x[a]) / (c.x[b] - c.x[a]);
    return c.m[a] + t * (c.m[b] - c.m[a]);
  };

  const tried = [];
  for (const d of dataSets){
    if (d === ds) continue;
    const dLo = d.x[0], dHi = d.x[d.x.length - 1];
    // Нужен спектр, покрывающий половинные длины волн — почти весь участок
    const cover = (Math.min(dHi, hi / 2) - Math.max(dLo, lo / 2)) / ((hi - lo) / 2);
    if (cover < 0.8){
      tried.push({ spectrum: reportShort(d.name), covers_half_range: false });
      continue;
    }
    const uv = agentSecondOrderCurve(d, lo / 2 - 3, hi / 2 + 3, 0.6, baseNm / 2);
    if (!uv){ tried.push({ spectrum: reportShort(d.name), covers_half_range: false }); continue; }

    const corr = (k, sh) => {
      let s1 = 0, s2 = 0, s3 = 0, n = 0;
      for (let nm = lo; nm <= hi; nm += 0.25){
        const p = at(vis, nm), q = at(uv, nm / k + sh);
        if (p == null || q == null) continue;
        s1 += p * q; s2 += p * p; s3 += q * q; n++;
      }
      return n > 80 && s2 > 0 && s3 > 0 ? s1 / Math.sqrt(s2 * s3) : NaN;
    };

    // Сдвиг — не подгонка, а калибровка: у разных приборов своя шкала
    let best = { r: -2, k: 2, sh: 0 };
    for (let k = 1.95; k <= 2.0501; k += 0.002)
      for (let sh = -1.5; sh <= 1.5001; sh += 0.05){
        const r = corr(k, sh);
        if (r > best.r) best = { r, k, sh };
      }
    if (best.r < -1) continue;

    /* Есть ли в ультрафиолете вообще что отражать.

       Без этой проверки инструмент даёт ложное срабатывание на шуме, и это
       не редкость: масштаб и сдвиг перебираются в трёх тысячах сочетаний,
       берётся максимум, а независимых точек в окне около семнадцати —
       кривая сглажена по 1.2 нм. Максимум из такого числа проб на шуме сам
       по себе выходит около 0.8. Так и случилось на факеле −10 мм: участок
       540 нм получил scale 2.000 и корреляцию 0.81, а на половинной длине
       волны, у 270 нм, в ультрафиолете оказалась ровная шумовая подложка —
       отражать было нечего.

       Порог поиска занижен намеренно: здесь важно не пропустить слабую
       полосу, а не отобрать надёжные. */
    const half = [lo / 2, hi / 2];
    const src = agentFindBands(d, { snr: 3, minWidthNm: 1.5 })
      .filter(b => Math.min(b.to_nm, half[1]) - Math.max(b.from_nm, half[0]) > 0);

    tried.push({
      spectrum: reportShort(d.name),
      covers_half_range: true,
      scale: Number(best.k.toFixed(3)),
      correlation: Number(best.r.toFixed(2)),
      shift_nm: Number(best.sh.toFixed(2)),
      // Контроль: если рисунок совпадает и вдали от 2.000, совпадение случайно
      correlation_at_1_9: Number((corr(1.9, best.sh) || 0).toFixed(2)),
      source_bands: src.map(b => ({ from_nm: b.from_nm, to_nm: b.to_nm })),
      has_source: src.length > 0,
    });
  }

  const usable = tried.filter(t => t.covers_half_range);
  if (!usable.length){
    return {
      spectrum: reportShort(ds.name), range_nm: [lo, hi], checked: false,
      tried,
      half_range_nm: [Number((lo / 2).toFixed(2)), Number((hi / 2).toFixed(2))],
      verdict: 'проверить нечем',
      note:
        `Ни один открытый спектр не покрывает ${(lo/2).toFixed(0)}–${(hi/2).toFixed(0)} нм, ` +
        'сличать не с чем. Но вывод всё равно можно получить: прогоните через pearse_search ' +
        'ПОЛОВИНУ длины волны каждого канта этого участка. Второй порядок выдаёт себя тем, ' +
        'что на измеренных длинах волн в справочнике пусто, а при λ/2 стоят канты одной ' +
        'системы подряд — три-четыре совпадения в правильном порядке решают дело без ' +
        'ультрафиолетового спектра. Если и там пусто, скажите пользователю, что проверить ' +
        'нечем, и попросите открыть УФ-спектр того же опыта либо снять этот же спектр через ' +
        'обычное стекло: оно режет всё короче 330 нм, и второй порядок исчезнет, а ' +
        'собственное свечение останется. Без одной из этих проверок выше «предположения» ' +
        'не поднимайтесь.',
    };
  }

  const best = usable.reduce((p, c) => (c.correlation > p.correlation ? c : p));

  /* Множитель обязан выйти на 2.000, и совпадение обязано быть именно там:
     если рисунок так же ложится и при 1.9, значит совпадает что угодно.

     Допуск с запасом на машинную погрешность. Без него значение ровно на
     границе не проходило: scale округляется до трёх знаков, а 1.99 - 2 в
     двоичной дроби даёт -0.010000000000000009, и сравнение с 0.01 давало
     ложь. На настоящем спектре из-за этого участок 495 нм с корреляцией
     0.78 был объявлен собственной структурой, хотя по существу проходил. */
  const near2 = Math.abs(best.scale - 2) <= 0.01 + 1e-9;
  // Та же оговорка: 0.85 - 0.65 в двоичной дроби даёт 0.19999999999999996
  const sharp = best.correlation - best.correlation_at_1_9 >= 0.2 - 1e-9;
  const strong = best.correlation >= 0.7;

  /* Совпадение рисунков ничего не значит, если в ультрафиолете на этих
     длинах волн нет структуры. Это условие стоит первым и отдельно:
     остальные три говорят «рисунки похожи», и только оно — «есть чему
     быть похожим». */
  const verdict = !best.has_source ? 'отражать нечего'
                : near2 && sharp && strong ? 'второй порядок'
                : near2 && sharp && best.correlation >= 0.4 ? 'второй порядок частично'
                : 'своя структура';

  return {
    spectrum: reportShort(ds.name),
    range_nm: [lo, hi],
    checked: true,
    checked_against: tried,
    best,
    verdict,
    /* Какой именно признак не сошёлся. Без этого вердикт «своя структура»
       выглядит приговором, тогда как он может держаться на одном признаке
       из трёх — и человеку это надо видеть, чтобы решить, доверять ли. */
    criteria: {
      source_exists: !!best.has_source,
      scale_near_2: near2,
      peak_is_at_2: sharp,
      correlation_strong: strong,
      failed: [!best.has_source && `в ультрафиолете на ${(lo/2).toFixed(0)}–${(hi/2).toFixed(0)} нм полос нет — отражать нечего`,
               !near2 && 'множитель не вышел на 2.000',
               !sharp && 'рисунок так же ложится и при 1.9 — совпадение неразборчиво',
               !strong && 'совпадение слабое'].filter(Boolean),
    },
    note:
      'scale — во сколько раз пришлось сжать шкалу участка, чтобы рисунок совпал с ' +
      'ультрафиолетовым спектром; correlation — насколько совпал. ' +
      '«второй порядок»: это не излучение на этих длинах волн, а ультрафиолет на ' +
      'удвоенной шкале — полосу здесь ставить нельзя, отождествлять надо кант при ' +
      'λ/2 по УФ-спектру. Совпадение при correlation_at_1_9, близком к основному, ' +
      'обесценивает вывод: значит, совпадает что угодно. ' +
      '«отражать нечего»: на половинных длинах волн в ультрафиолете полос нет вовсе, ' +
      'а значит высокая корреляция случайна — масштаб и сдвиг перебираются в тысячах ' +
      'сочетаний, и на шуме максимум из такого числа проб сам по себе выходит около 0.8. ' +
      'При таком ответе второй порядок ИСКЛЮЧЁН, а не подтверждён. ' +
      '«своя структура» означает только, что второй порядок исключён; чем эта ' +
      'структура является, вопрос отдельный. ' +
      'source_bands — что именно нашлось в ультрафиолете на половинных длинах волн; ' +
      'при вердикте «второй порядок» отождествлять надо именно эти канты.',
  };
}

function agentReviewMarks(ds){
  const marks = lineMarks.filter(m => m.ds_name === ds.name && Number.isFinite(m.x1));
  if (!marks.length) return { spectrum: reportShort(ds.name), findings: [], note: 'Меток нет' };

  const conf = (m) => { const h = String(m.notes||'').match(CONF_RE); return h ? h[1].trim() : ''; };
  const findings = [];
  const lo = ds.x[0], hi = ds.x[ds.x.length - 1];

  // 1. Две метки на одной длине волны с разными излучателями
  for (let i = 0; i < marks.length; i++){
    for (let j = i + 1; j < marks.length; j++){
      if (Math.abs(marks[i].x1 - marks[j].x1) < 0.05 && marks[i].element !== marks[j].element){
        findings.push({ kind: 'конфликт', lambda_nm: marks[i].x1,
          detail: `на одной длине волны два разных излучателя: «${marks[i].element}» и «${marks[j].element}»` });
      }
    }
  }

  // 2. Элемент подтверждён единственной линией, но помечен как подтверждённый
  const byEl = new Map();
  marks.forEach(m => { if (isAtomicSpecies(m.element)) byEl.set(m.element, (byEl.get(m.element)||0) + 1); });
  for (const [el, n] of byEl){
    if (n !== 1) continue;
    const m = marks.find(x => x.element === el);
    if (/подтвер/i.test(conf(m))){
      findings.push({ kind: 'слабое основание', species: el, lambda_nm: m.x1,
        detail: 'помечено как подтверждённое, но у элемента отмечена всего одна линия; ' +
                'проверьте через nist_lines, есть ли в спектре другие его сильные линии' });
    }
  }

  // 3. Полоса нулевой ширины — площадь по ней не считается
  marks.filter(m => m.type === 'molecular' && (!Number.isFinite(m.x2) || m.x2 === m.x1))
    .forEach(m => findings.push({ kind: 'полоса без границ', species: m.element, lambda_nm: m.x1,
      detail: 'у полосы не задан конец участка, интенсивность по ней не измеряется' }));

  // 4. Метка вне диапазона спектра
  marks.filter(m => m.x1 < lo || m.x1 > hi)
    .forEach(m => findings.push({ kind: 'вне диапазона', species: m.element, lambda_nm: m.x1,
      detail: `спектр охватывает ${lo.toFixed(1)}–${hi.toFixed(1)} нм` }));

  /* 5. Равномерная гребёнка среди найденных полос — подозрение на интерференцию.
        Порог ниже обычного: рябь эталона мельче настоящих полос, и при
        штатном пороге часть её узлов не находится, а по трём точкам
        гребёнку не отличить от случайности. */
  const bands = agentFindBands(ds, { snr: 3, minWidthNm: 4 });
  const comb = agentFindComb(bands.map(b => b.peak_nm));
  if (comb){
    const hit = marks.filter(m => comb.maxima.some(v => Math.abs(v - m.x1) < 3));
    findings.push({
      kind: 'подозрение на интерференцию',
      detail: `максимумы ${comb.maxima.map(v => v.toFixed(1)).join(', ')} нм расходятся по закону λ² ` +
              `с одной оптической толщиной nd = ${comb.nd.toFixed(2)} мкм (разброс ${comb.spreadPct.toFixed(0)} %). ` +
              'Так ведёт себя эталон Фабри–Перо в оптическом тракте, а не излучение: ' +
              'у молекулы головы полос стоят там, где велят её постоянные, и одним числом не описываются.' +
              (hit.length ? ` Под подозрением метки: ${hit.map(m => `${m.element} @ ${Number(m.x1).toFixed(1)}`).join(', ')}.` : ''),
      suspect_marks: hit.map(m => ({ species: m.element, lambda_nm: m.x1 })),
    });
  }

  return {
    spectrum: reportShort(ds.name),
    marks: marks.length,
    findings,
    note: findings.length
      ? 'Каждую находку надо либо объяснить в итоге, либо исправить. Молча игнорировать нельзя.'
      : 'Механические противоречия не найдены. Это не означает, что отождествления верны.',
  };
}

let agentMarkIds = [];   // что поставил агент — чтобы снимать только своё

/* Атомная линия или молекулярная полоса.

   Считаем атомной только то, что записано как в NIST: символ элемента
   и стадия ионизации римской цифрой — «Ar I», «Fe II», «H I». Всё
   прочее — молекула. Раньше проверка была обратной, искала признаки
   полосы вида «(0-0)», и «N2 1st Pos (Δv=4)» под неё не подошло —
   полоса азота попала в таблицу атомной линией. Перечислять обозначения
   молекулярных систем бессмысленно, их слишком много; перечислить
   способ записи атомной линии — можно, он ровно один. */
function isAtomicSpecies(s){
  const t = String(s || '').trim();
  if (!t) return false;
  return /^[A-Z][a-z]?\s*$/.test(t) || /^[A-Z][a-z]?\s+[IVX]+\b/.test(t);
}

async function agentRunTool(name, args){
  /* Здесь стоял список инструментов, которым нужен спектр, — и он разошёлся
     с делом: find_bands и band_extent в него не попали. ds оставался null,
     оба падали на первом же обращении к ds.x, и весь разбор шёл без поиска
     полос — молекулярную часть модель вела вслепую, не понимая почему.

     Список перевёрнут: перечислены те, кто работает БЕЗ спектра. Забыть
     пополнить его тоже можно, но тогда новый инструмент попросит открыть
     спектр — это видно сразу и лечится за секунду, в отличие от обращения
     к null, которое выглядит как поломка программы. */
  const noSpectrum = ['list_spectra','copy_marks','write_conclusion','clear_marks',
                      'check_coverage','review_marks','ask_user','list_line_systems',
                      'temperature_report'];
  let ds = null;
  if (!noSpectrum.includes(name)){
    ds = agentSpectrum(args.spectrum);
    if (!ds) throw new Error('Ни один спектр не открыт. Попросите пользователя открыть спектр в панели «Источник».');
  }

  switch (name){
    case 'list_spectra': {
      const cur = agentSpectrum();
      return {
        current: cur ? reportShort(cur.name) : null,
        spectra: dataSets.map(d => ({
          name: reportShort(d.name),
          full_path: d.name,
          points: d.x.length,
          from_nm: Number(d.x[0].toFixed(2)),
          to_nm: Number(d.x[d.x.length - 1].toFixed(2)),
          marks: lineMarks.filter(m => m.ds_name === d.name).length,
          exposure_ms: (d.meta && d.meta.intTimeMs) != null ? d.meta.intTimeMs : null,
          visible: d.isVisible !== false,
        })),
        note:
          'Имя из поля name можно передавать в аргументе spectrum любому инструменту. ' +
          'Обратите внимание на exposure_ms: при разной экспозиции сырые отсчёты ' +
          'разных спектров несравнимы.',
      };
    }

    /* Перенос уже сделанной расшифровки на другой спектр.
       Заново спрашивать NIST об одних и тех же линиях незачем: это те же
       линии, снятые тем же прибором. Копирование точное и стоит одного хода. */
    case 'copy_marks': {
      const to = agentSpectrum(args.to_spectrum);
      const from = args.from_spectrum ? agentSpectrum(args.from_spectrum) : null;
      const src = lineMarks.filter(m => (from ? m.ds_name === from.name : m.ds_name !== to.name));
      if (!src.length) throw new Error('Нечего переносить: у спектра-источника нет меток');

      const lo = to.x[0], hi = to.x[to.x.length - 1];
      const copied = [], skipped = [];

      for (const m of src){
        if (m.x1 < lo || m.x1 > hi){
          skipped.push({ species: m.element, lambda_nm: m.x1, why: 'вне диапазона этого спектра' });
          continue;
        }
        if (lineMarks.some(o => o.ds_name === to.name && o.element === m.element &&
                                Math.abs(Number(o.x1) - Number(m.x1)) < 0.005)){
          skipped.push({ species: m.element, lambda_nm: m.x1, why: 'уже отмечено' });
          continue;
        }
        // Цвет сохраняем: одна и та же линия должна выглядеть одинаково на всех спектрах
        const added = addLineMark({ ...m, id: undefined, ds_name: to.name, color: m.color });
        if (added && added.id) agentMarkIds.push(added.id);
        copied.push({ species: m.element, lambda_nm: m.x1 });
      }

      return { ok: true, to: reportShort(to.name), copied: copied.length, marks: copied, skipped };
    }

    case 'get_spectrum_info': {
      const unit = datasetUnit(ds);
      const x = ds.x, y = ds.yEff || ds.y;
      const mid = (x[0] + x[x.length-1]) / 2;
      let note = '';
      try { note = ($('#noteFile').value === ds.name) ? $('#noteText').value.trim() : ''; } catch {}
      return {
        file: ds.name,
        points: y.length,
        x_from: Number(x[0].toFixed(3)),
        x_to: Number(x[x.length-1].toFixed(3)),
        units: unit === 'nm' ? 'нанометры' : 'каналы',
        calibrated: unit === 'nm',
        y_max: Math.round(Math.max(...y)),
        instrument_fwhm_nm: unit === 'nm' ? apparWidthAt(mid, deviceOf(ds)) : null,
        instrument_fwhm_source: apparMeasurements.length
          ? `измерено по ${apparMeasurements.length} линии(ям)`
          : 'задано вручную в панели аппаратной функции',
        // Без экспозиции интенсивности разных спектров несравнимы
        exposure_ms: (ds.meta && ds.meta.intTimeMs) != null ? ds.meta.intTimeMs : null,
        averages: (ds.meta && ds.meta.averages) != null ? ds.meta.averages : null,
        background_subtracted: !!($('#useBg').checked && $('#bgSelect').value),
        smoothing_window: Number($('#smoothW').value) || 1,
        user_note: note || null,
        other_open: dataSets.filter(d => d !== ds).map(d => d.name),
      };
    }

    case 'get_peaks': {
      const peaks = agentFindPeaks(ds, {
        from: args.from_nm, to: args.to_nm,
        max: args.max, minPromPct: args.min_prominence_pct,
      });
      const unit = datasetUnit(ds);
      const mid = (ds.x[0] + ds.x[ds.x.length-1]) / 2;
      const instr = unit === 'nm' ? apparWidthAt(mid, deviceOf(ds)) : null;
      return {
        units: unit === 'nm' ? 'нанометры' : 'каналы',
        calibrated: unit === 'nm',
        count: peaks.length,
        // Допуск сопоставления не берётся с потолка: линии ближе аппаратной
        // функции всё равно не разрешаются
        suggestedTolerance: instr ? Number((instr * 1.5).toFixed(3)) : 0.3,
        peaks,
      };
    }

    case 'find_bands': {
      const bands = agentFindBands(ds, {
        snr: Number.isFinite(args.snr) ? args.snr : undefined,
        minWidthNm: args.min_width_nm,
      });
      return {
        spectrum: reportShort(ds.name),
        count: bands.length,
        bands,
        note:
          'heads — канты внутри участка, доля от сильнейшего. Соседние системы часто ' +
          'перекрываются и приходят одним участком, поэтому опознавать надо именно канты: ' +
          'по ним и различаются циан и азот, стоящие рядом. ' +
          'roughness — изрезанность сырого сигнала относительно огибающей: у полосы с ' +
          'разрешённой вращательной структурой заметно больше нуля, у непрерывного ' +
          'излучения около нуля. Узкий участок с малой изрезанностью — скорее сильная ' +
          'атомная линия с крыльями, а не полоса; проверьте по NIST. ' +
          'degradation — по крутизне краёв, признак грубый. ' +
          'Границы from_nm и to_nm — весь участок целиком; если в нём несколько систем, ' +
          'отмечайте каждую по её собственным кантам, а не участок одной меткой. ' +
          'Прежде чем ставить метку полосы, прогоните её кант через band_extent: ' +
          'здесь границы участка, а там — границы самой полосы.',
      };
    }

    case 'band_extent': {
      const r = agentBandExtent(ds, Number(args.head_nm), {
        tolNm: Number.isFinite(args.tolerance_nm) ? args.tolerance_nm : undefined,
      });
      if (!r) throw new Error('Рядом с этой длиной волны нет превышения над континуумом');
      return {
        spectrum: reportShort(ds.name),
        ...r,
        note:
          'from_nm..to_nm — одна полоса: от канта до места, где хвост лёг на подложку либо ' +
          'началась соседняя структура. complex_* — весь блок вместе с соседними кантами той же ' +
          'последовательности. Для метки одного колебательного перехода (v\'-v") берите первое, ' +
          'для метки последовательности Δv — второе. ' +
          'degradation меряется по форме полосы и сверяется с буквой V или R у Пирса. ' +
          'asymmetry — во сколько раз одно крыло шире другого: около 1.4 вывод о деградации ' +
          'держится на волоске, от 3 он твёрдый. Если stop_reason «дно между полосами» и в ' +
          'heads_inside несколько кантов, полоса перекрыта соседкой и форму задаёт не она — ' +
          'тогда измеренное направление неинформативно. ' +
          'Границы посчитаны по этому спектру. В серии не пересчитывайте их для каждого файла: ' +
          'определите на самом ярком и перенесите через copy_marks, иначе площади будут ' +
          'посчитаны по разным участкам и сравнивать их нельзя.',
      };
    }

    case 'list_line_systems': {
      const r = await window.synth.systems();
      if (!r || !r.ok) throw new Error((r && r.error) || 'Списки линий недоступны');
      return {
        systems: r.systems.map(s => ({
          key: s.key,
          name: s.name,
          lines: s.count,
          range_nm: [Number(s.range[0].toFixed(1)), Number(s.range[1].toFixed(1))],
          suggested_windows: s.windows || [],
          source: s.source,
        })),
        note:
          'suggested_windows посчитаны по самому списку линий при 1500/3000 К, а не взяты ' +
          'из справочника: share_pct — доля излучения системы, попадающая в окно, ' +
          'vib_levels — какие колебательные уровни в нём светят и в какой доле, ' +
          'rotational_lever_kT — размах вращательных энергий в единицах kT. ' +
          'vibrational_determinable=false означает, что в окне светит практически один ' +
          'колебательный уровень: вращательную температуру он даст, колебательную — нет, ' +
          'и её придётся либо брать из более широкого окна, либо не называть вовсе. ' +
          'others_here — какие ещё системы достают в это окно, с долей их собственного ' +
          'излучения. Это не значит, что они там ярче, но проверить обязательно: самое ' +
          'яркое окно системы часто накрыто чужой полосой. На факеле лучшее по яркости ' +
          'окно OH (307–314 нм) перекрыто последовательностью Δv=+1 системы N₂ C–B с ' +
          'кантами 315.9, 313.6, 311.7, 310.3 нм; у сопла участок 313.8–316 описывался ' +
          'азотом с r2 = 0.99 против 0.52 у OH, то есть «температура OH» бралась с чужой ' +
          'полосы. Помогло сужение до 306.4–309.5 нм, где азота нет. ' +
          'Окна перекрываются, это варианты одного и того же места, а не разные полосы. ' +
          'Прежде чем подгонять, убедитесь через get_peaks или find_bands, что излучение ' +
          'этой системы в спектре действительно есть: подгонка к пустому месту даёт ' +
          'низкий r2 и бессмысленное число, а не ошибку.',
      };
    }

    case 'fit_temperature': {
      const system = String(args.system || '').trim();
      const from = Number(args.from_nm);
      const to = Number(args.to_nm);
      if (!system) throw new Error('Не указана система: возьмите ключ из list_line_systems');
      if (!(to > from)) throw new Error('Границы участка заданы неверно: to_nm должно быть больше from_nm');
      if (datasetUnit(ds) !== 'nm') {
        throw new Error('Шкала спектра не откалибрована — по номерам каналов температуру считать нельзя');
      }

      /* Несглаженные отсчёты: скользящее среднее расширяет эффективную
         аппаратную функцию, а в подгонку идёт приборная, и разница уходит
         в температуру — на OH в DualUV сглаживание окном 9 занижало её вдвое. */
      const fitY = ds.yEff || ds.y;

      const xs = [], ys = [];
      for (let i = 0; i < ds.x.length; i++){
        if (ds.x[i] >= from && ds.x[i] <= to){ xs.push(ds.x[i]); ys.push(fitY[i]); }
      }
      if (xs.length < 20){
        throw new Error(`В участке ${from}–${to} нм всего ${xs.length} точек — подгонять нечего`);
      }

      /* Ширина аппаратной функции: явно заданная, иначе измеренная
         в программе. Она важнее всех прочих величин — ошибка в ней
         переходит прямо в температуру. */
      const mid = (from + to) / 2;
      const measured = apparWidthAt(mid, deviceOf(ds));
      const fwhm = Number.isFinite(Number(args.instrument_fwhm_nm))
        ? Number(args.instrument_fwhm_nm)
        : (measured || Number($('#syFwhm').value) || 0.1);
      const fitFwhm = !!args.fit_fwhm;
      const compareEq = args.compare_equilibrium !== false;

      const extra = Array.isArray(args.with_systems)
        ? args.with_systems.filter((k) => k && k !== system)
        : [];

      const twoRot = !!args.two_rotational;
      if ($('#syTwoRot')) $('#syTwoRot').checked = twoRot;

      const r = await window.synth.fit({
        system, from, to, xs, ys,
        extraSystems: extra,
        twoRotational: twoRot,
        profileUncertainty: apparProfileUncertainty(mid, deviceOf(ds), fwhm),
        fwhm, fixFwhm: !fitFwhm,
        shape: ['lorentz','voigt'].includes(args.shape) ? args.shape : 'gauss',
        Trot: 1000, Tvib: 3000,
        alsoOneT: compareEq,
      });
      if (!r || !r.ok) throw new Error((r && r.error) || 'Подгонка не удалась');
      const res = r.result;

      /* Показываем пользователю то же, что увидела модель: панель,
         график сравнения и наложение на основной спектр. Иначе помощник
         рассуждает о числах, которых человек на экране не видит. */
      $('#sySystem').value = system;
      $('#syDs').value = String(dataSets.indexOf(ds));
      $('#syFrom').value = from;
      $('#syTo').value = to;
      $('#syFwhm').value = fwhm;
      $('#syFixFwhm').checked = !fitFwhm;
      $('#syOneT').checked = compareEq;
      if ($('#sySystem2')) $('#sySystem2').value = extra.length ? extra[0] : '';

      /* Сумма систем: показываем и отдаём иначе — температур несколько,
         и втискивать их в графы, рассчитанные на одну молекулу, значит
         выдать чужое число за температуру выбранной системы. */
      if (res.mixture){
        synthRememberMixture(res, ds, from, to, xs, ys);
        const collectedMix = args.add_to_report === false ? null : synthCollect(synthLastFit);
        synthFit = { dsName: ds.name, xs, model: res.model, label: res.systemName };
        synthDrawPlot({
          xs, ys, model: res.model, baseline: res.baseline,
          modelName: 'сумма систем',
          parts: res.parts,
          partNames: res.systems.map((sy, i) => synthComponentName(res, sy, i) + ': Tвращ ' + sy.Trot.toFixed(0) + ' К'),
        });
        synthRenderMixture(res, ds, from, to);
        redraw();

        /* Те же оговорки, что видит человек на экране: модель не должна
           рассуждать о числах, к которым в окне приписано предупреждение. */
        const problemsMix = synthMixtureNotes(res).map((t) => t + '.');

        return {
          spectrum: reportShort(ds.name),
          mixture: true,
          window_nm: [from, to],
          lines_used: res.lineCount,
          systems: res.systems.map((sy) => {
            const d = sy.diagnostics || {};
            const rel = (v, e) => (e != null && v > 0 ? e / v : Infinity);
            return {
              system: sy.system,
              name: sy.name,
              share: Number(sy.share.toFixed(3)),
              rotational: {
                value_K: Math.round(sy.Trot),
                uncertainty_K: sy.errors.Trot != null ? Math.round(sy.errors.Trot) : null,
                determined: !!(d.rotDetermined && rel(sy.Trot, sy.errors.Trot) < 0.3 && sy.share > 0.1),
              },
              vibrational: {
                value_K: Math.round(sy.Tvib),
                uncertainty_K: sy.errors.Tvib != null ? Math.round(sy.errors.Tvib) : null,
                determined: !!(d.vibDetermined && rel(sy.Tvib, sy.errors.Tvib) < 0.3 && sy.share > 0.1),
              },
              predissociation_applied: !!sy.predissociation,
            };
          }),
          instrument_fwhm_nm: Number(res.fwhm.toFixed(4)),
          wavelength_shift_nm: Number(res.shift.toFixed(4)),
          r2: Number(res.r2.toFixed(4)),
          residual_rms: Math.round(res.rms),
          single_system: res.solo ? {
            r2: Number(res.solo.r2.toFixed(4)),
            trot_K: Math.round(res.solo.Trot),
            mixture_removes_pct: res.gainPct != null ? Number(res.gainPct.toFixed(1)) : null,
          } : null,
          /* Равновесная модель для смеси: T_кол связана с T_вращ у каждой
             системы. Без этого сравнения неравновесность не утверждать. */
          equilibrium_model: res.equilibrium ? {
            r2: Number(res.equilibrium.r2.toFixed(4)),
            temperatures_K: res.equilibrium.systems.map((sy) => ({ system: sy.system, value_K: Math.round(sy.T) })),
            two_temperature_gain_pct: Number(res.equilibrium.gainPct.toFixed(2)),
          } : null,
          residuals: res.residuals || null,
          collected_for_report: collectedMix ? collectedMix.count : null,
          problems: problemsMix,
          note:
            'Температуры систем НЕ связаны между собой намеренно: разные молекулы ' +
            'возбуждаются по-разному. Расхождение между ними — результат, а не ошибка ' +
            'подгонки; у OH(A) в разрядах вращательное распределение часто нетепловое, ' +
            'и его T_вращ нельзя без проверки называть температурой газа. Смотрите share: ' +
            'у системы с долей меньше 0.1 температура не определена.',
        };
      }

      $('#syTrot').value = res.Trot.toFixed(0);
      $('#syTvib').value = res.Tvib.toFixed(0);
      synthFit = { dsName: ds.name, xs, model: res.model, label: res.systemName };
      synthDrawPlot({
        xs, ys, model: res.model, baseline: res.baseline, sticks: res.sticks,
        modelName: 'модель: Tвращ ' + res.Trot.toFixed(0) + ' К, Tкол ' + res.Tvib.toFixed(0) + ' К',
        modelOneT: res.oneT ? res.oneT.model : null,
        modelOneTName: res.oneT ? ('равновесная: T ' + res.oneT.Trot.toFixed(0) + ' К') : null,
      });
      synthRenderResult(res, ds, from, to);
      /* Подгонка помощника попадает в набор для отчёта сразу.

         Иначе разбор серии из пяти высот оставлял бы только последнюю:
         снимок один, и каждая следующая подгонка затирала предыдущую.
         Ключ набора — спектр плюс окно, поэтому повторная подгонка того же
         места (например, после уточнения ширины) заменяет запись, а пять
         разных спектров дают пять условий. */
      synthRemember(res, ds, from, to, xs, ys);
      const collected = args.add_to_report === false ? null : synthCollect(synthLastFit);
      redraw();

      const d = res.diagnostics || {};
      const relErr = (v,e) => (e != null && v > 0 ? e/v : Infinity);
      const rotOk = d.rotDetermined && relErr(res.Trot, res.errors.Trot) < 0.3;
      const vibOk = d.vibDetermined && relErr(res.Tvib, res.errors.Tvib) < 0.3;

      /* Что не так — разбираем здесь, а не оставляем модели угадывать
         по числам. Каждый пункт с указанием, что делать. */
      const problems = [];
      /* Специфичность идёт первой: без неё модель увидит R² = 0.999 и
         уверенно назовёт температуру системы, которой в спектре нет. */
      const sp = res.specificity;
      if (sp && !sp.specific){
        problems.push('УЧАСТОК НЕ РАЗЛИЧАЕТ МОЛЕКУЛЫ: посторонняя система ' + sp.rival_name +
          ' описывает его не хуже родной (R² ' + sp.rival_r2 + ' против ' + res.r2.toFixed(3) +
          ', запас ' + sp.margin + '). Высокий R² здесь ничего не доказывает, и называть ' +
          'температуру этой системы нельзя. Причина — мало независимых элементов формы: ' +
          'в окне их ' + (res.shape_elements != null ? res.shape_elements : '?') +
          ', а различать молекулы удаётся начиная с десяти. Расширьте окно в несколько раз ' +
          '(именно ширина окна, делённая на аппаратную функцию, а не сама аппаратная функция, ' +
          'решает дело) либо возьмите спектр с более узкой аппаратной функцией.');
      }
      if (res.r2 < 0.5){
        problems.push('r2 = ' + res.r2.toFixed(2) + ': модель не описывает участок совсем. ' +
          'Скорее всего излучения этой системы здесь нет. Проверьте через find_bands, что светит ' +
          'в этом окне, и возьмите ту систему, либо скажите пользователю, что полосы нет.');
      } else if (res.r2 < 0.95){
        problems.push('r2 = ' + res.r2.toFixed(3) + ': модель описывает участок неточно. ' +
          'Обычная причина — в окне есть чужая система или атомная линия. Сузьте окно до одной ' +
          'полосы, либо проверьте через find_bands и pearse_search, что ещё светит рядом.');
      }
      if (!vibOk){
        problems.push('колебательная температура не определена этим окном' +
          (d.vibShare && d.vibShare[0] ? ' (уровень v′=' + d.vibShare[0].v + ' даёт ' +
            Math.round(d.vibShare[0].share*100) + '% излучения)' : '') +
          '. Расширьте окно так, чтобы попали полосы разных v′ — какие, скажет list_line_systems. ' +
          'Если расширять некуда, не называйте её вовсе.');
      }
      if (!rotOk){
        problems.push('вращательная температура определена ненадёжно: размах заселённых вращательных энергий ' +
          (d.rotLever != null ? d.rotLever.toFixed(2) : '?') + '·kT. Расширьте окно от канта вглубь ' +
          'полосы, туда, где сидят высокие J.');
      }
      if (Math.abs(res.shift) > 0.05){
        problems.push('сдвиг шкалы ' + res.shift.toFixed(3) + ' нм — калибровка спектра уехала. ' +
          'Это отдельная проблема, и до её решения температура ненадёжна.');
      }
      if (fitFwhm){
        problems.push('аппаратная ширина подбиралась вместе с температурой: они обмениваются, ' +
          'и разделить их по одному контуру нельзя. Измерьте ширину по изолированной атомной линии ' +
          'и задайте instrument_fwhm_nm.');
      }
      if (!measured && !Number.isFinite(Number(args.instrument_fwhm_nm))){
        problems.push('аппаратная функция в программе не измерена, взято значение по умолчанию ' +
          fwhm + ' нм. Ошибка в нём переходит прямо в температуру.');
      }
      /* Систематика в остатках и выпавшая полоса — то, из-за чего высокий
         r2 может сопровождаться температурой, ошибочной на сотни градусов.
         Модель должна видеть это в problems, а не выводить из чисел сама. */
      for (const note of synthQualityNotes(res)) problems.push(note + '.');

      const eq = res.oneT ? {
        temperature_K: Math.round(res.oneT.Trot),
        r2: Number(res.oneT.r2.toFixed(4)),
        // Насколько две температуры описывают спектр лучше одной
        ssr_gain_pct: Number(((1 - res.ssr / res.oneT.ssr) * 100).toFixed(2)),
      } : null;

      return {
        spectrum: reportShort(ds.name),
        system: res.systemName,
        window_nm: [from, to],
        lines_used: res.lineCount,
        rotational: {
          value_K: Math.round(res.Trot),
          uncertainty_K: res.errors.Trot != null ? Math.round(res.errors.Trot) : null,
          determined: rotOk,
          lever_kT: d.rotLever != null ? Number(d.rotLever.toFixed(2)) : null,
        },
        vibrational: {
          value_K: Math.round(res.Tvib),
          uncertainty_K: res.errors.Tvib != null ? Math.round(res.errors.Tvib) : null,
          determined: vibOk,
          vib_levels: (d.vibShare || []).filter(v => v.share > 0.01)
            .map(v => ({ v: v.v, share_pct: Math.round(v.share*100) })),
        },
        instrument_fwhm_nm: Number(res.fwhm.toFixed(4)),
        instrument_fwhm_fitted: fitFwhm,
        instrument_fwhm_source: Number.isFinite(Number(args.instrument_fwhm_nm))
          ? 'задана в запросе'
          : (measured ? 'измерена в программе' : 'значение по умолчанию'),
        wavelength_shift_nm: Number(res.shift.toFixed(4)),
        r2: Number(res.r2.toFixed(4)),
        residual_rms: Math.round(res.rms),
        equilibrium_model: eq,
        /* Различает ли участок эту молекулу от прочих. Смотреть раньше,
           чем на r2: высокий r2 без специфичности ничего не значит. */
        specificity: sp ? {
          specific: sp.specific,
          best_rival: sp.rival_name,
          rival_r2: sp.rival_r2,
          margin: sp.margin,
        } : null,
        shape_elements: res.shape_elements,
        /* Похожи ли остатки на шум. Систематический след в пару процентов
           высоты полосы не виден в r2, а температуру смещает заметно. */
        residuals: res.residuals ? {
          noise_counts: res.residuals.noise,
          rms_counts: res.residuals.rms,
          systematic_counts: res.residuals.systematic,
          systematic_pct_of_band: res.residuals.systematicPct,
          noise_like: res.residuals.noiseLike,
          zones: res.residuals.zones.map(z => ({
            from_nm: z.from, to_nm: z.to,
            peak_pct_of_band: z.peak,
            data_above_model: z.dataAbove,
          })),
        } : null,
        /* Просит ли каждая полоса ту же температуру. Расхождение означает,
           что окно не описывается одной моделью, и общая температура —
           компромисс между полосами. */
        band_balance: res.bandBalance ? {
          consistent: res.bandBalance.consistent,
          spread_K: res.bandBalance.spread,
          bands: res.bandBalance.bands.map(b => ({
            v_upper: b.v,
            share: b.share,
            asks_delta_K: b.dTrot,
            uncertainty_K: b.err,
            off: b.off,
          })),
        } : null,
        /* Во сколько градусов обходится незнание приборного профиля.
           Часто больше статистической погрешности — и тогда рассказывать
           про «± столько-то К» по одному лишь разбросу точек нельзя. */
        instrument_systematics: res.systematics ? {
          trot_K: res.systematics.Trot,
          tvib_K: res.systematics.Tvib,
          from_fwhm_K: res.systematics.byFwhm ? res.systematics.byFwhm.Trot : null,
          from_shape_K: res.systematics.byShape ? res.systematics.byShape.Trot : null,
          fwhm_sigma_nm: res.systematics.fwhmSigma,
          source: res.systematics.source || null,
          variants: res.systematics.variants.map(v => ({
            label: v.label, fwhm_nm: v.fwhm, shape: v.shape, trot_K: v.Trot, tvib_K: v.Tvib, r2: v.r2,
          })),
          prefers: res.systematics.prefers || null,
        } : null,
        predissociation: res.predissociation ? {
          state: res.predissociation.state,
          max_J: res.predissociation.maxJ,
          source: res.predissociation.source,
          intensity_removed_share: (res.diagnostics && res.diagnostics.predissociationLoss)
            ? Number(res.diagnostics.predissociationLoss.share.toFixed(3))
            : null,
        } : null,
        // Сколько условий уже собрано для отчёта: по этому числу видно,
        // что серия накапливается, а не затирается
        collected_for_report: collected ? collected.count : null,
        problems,
        note:
          'СНАЧАЛА specificity, потом всё остальное. specificity.specific=false означает, ' +
          'что в этом окне чужая молекула ложится не хуже родной: тогда r2 хоть 0.999, ' +
          'но к выбранной системе он отношения не имеет, и температуру называть нельзя. ' +
          'shape_elements — ширина окна, делённая на аппаратную функцию; ниже десяти ' +
          'молекулы неразличимы, и лечится это расширением окна, а не сменой прибора. ' +
          'Числа возвращаются всегда, в том числе когда участок их не определяет — ' +
          'поэтому сначала determined и r2, и только потом сами значения. ' +
          'Величину с determined=false называть температурой нельзя. ' +
          'uncertainty_K учитывает только разброс точек: систематика в неё не входит и ' +
          'на проверке занижала истинный разброс примерно вдвое, так что огрубляйте вдвое. ' +
          (eq
            ? ('equilibrium_model — та же подгонка при T_кол = T_вращ. ssr_gain_pct показывает, ' +
               'насколько две температуры описывают спектр лучше одной. Здесь ' + eq.ssr_gain_pct +
               '%. Единицы процента означают, что данные двух температур не различают, и ' +
               'о неравновесности говорить не на чем, какими бы разными ни вышли два числа.')
            : 'Равновесная модель не считалась, поэтому судить о неравновесности не по чему.') +
          (system === 'OHAX'
            ? ' OH(A) в разрядах часто заселён нетепловым путём: молекула рождается сразу на ' +
              'высоких вращательных уровнях и не успевает столкнуться. Вращательная под ' +
              '3000–4000 К при явно более холодном разряде — типичный признак. Посчитайте ' +
              'по N₂ C–B (system=N2CB), если её полоса есть в спектре, и сравните: расхождение ' +
              'между ними — результат, а не ошибка.'
            : '') +
          ' Пользователь видит на экране график с измеренным спектром, моделью и остатками — ' +
          'можно ссылаться на него в ответе.',
      };
    }

    case 'temperature_report': {
      if (args.clear){
        synthRuns = [];
        synthDrawRuns();
        $('#syRunsMsg').textContent = 'Набор очищен';
        return { ok: true, cleared: true, conditions: [] };
      }

      /* Убираем по номерам сверху вниз, иначе после первого же удаления
         остальные номера съезжают и убирается не то. */
      if (Array.isArray(args.drop) && args.drop.length){
        const idx = args.drop.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= synthRuns.length)
                             .sort((a, b) => b - a);
        for (const n of idx) synthRuns.splice(n - 1, 1);
        synthDrawRuns();
        $('#syRunsMsg').textContent = `В отчёте условий: ${synthRuns.length}`;
      }

      const list = synthRuns.map((r, i) => ({
        n: i + 1,
        spectrum: r.label || r.dsName,
        system: r.systemName,
        window_nm: [r.from, r.to],
        rotational_K: r.rotOk ? Math.round(r.Trot) : null,
        rotational_unc_K: r.rotOk && r.errTrot != null ? Math.round(r.errTrot) : null,
        vibrational_K: r.vibOk ? Math.round(r.Tvib) : null,
        vibrational_unc_K: r.vibOk && r.errTvib != null ? Math.round(r.errTvib) : null,
        r2: Number(r.r2.toFixed(4)),
        specific: r.specificity ? r.specificity.specific : null,
      }));

      if (!args.save){
        return {
          conditions: list,
          note: list.length
            ? 'Это набор для отчёта. Условия попадают в него из fit_temperature сами, ' +
              'по одному на спектр и окно. Перед печатью уберите через drop те, где ' +
              'specific=false или r2 низкий: в отчёте они будут выглядеть как результат. ' +
              'Печать — save: true.'
            : 'Набор пуст: сначала промерьте спектры через fit_temperature.',
        };
      }

      if (!synthRuns.length && !synthLastFit){
        throw new Error('Нечего печатать: ни одной подгонки ещё не было');
      }
      await synthBuildReport();
      return {
        ok: true,
        printed: synthRuns.length || 1,
        conditions: list,
        note: 'Пользователю показано окно сохранения PDF. Он мог его и отменить — ' +
              'состояние окна отсюда не видно, так что не утверждайте, что файл сохранён.',
      };
    }

    case 'check_second_order': {
      return agentSecondOrder(ds, Number(args.from_nm), Number(args.to_nm));
    }

    case 'write_conclusion': {
      const target = args.spectrum ? agentSpectrum(args.spectrum) : null;
      const summary = String(args.summary || '').trim();
      const structures = Array.isArray(args.structures) ? args.structures : [];
      if (!summary && !structures.length){
        throw new Error('Пустое заключение: нужен summary либо хотя бы одна структура');
      }
      setConclusion(target ? target.name : null, summary, structures);
      const c = conclusionFor(target ? target.name : null);
      return {
        saved_for: target ? reportShort(target.name) : 'весь отчёт',
        structures: c.structures.length,
        note:
          'Заключение попадёт в PDF отдельным блоком с пометкой, что его написал помощник и ' +
          'что это истолкование, а не измерение. Повторный вызов для того же спектра заменяет ' +
          'прежнее заключение целиком. Числа в него не переписывай: интенсивности и границы ' +
          'уже есть в таблицах отчёта, здесь нужен вывод и его обоснование.',
      };
    }

    case 'get_region': {
      const r = agentRegion(ds, Number(args.from_nm), Number(args.to_nm), args.points);
      if (!r) throw new Error('В окне нет точек — проверьте границы');
      return { from_nm: Number(args.from_nm), to_nm: Number(args.to_nm), ...r };
    }

    case 'get_plot_image': {
      const gd = $('#plot');
      let restore = null;
      if (Number.isFinite(args.from_nm) && Number.isFinite(args.to_nm)){
        restore = (gd.layout?.xaxis?.range || []).slice();
        await Plotly.relayout(gd, { 'xaxis.range': [args.from_nm, args.to_nm] });
      }
      const url = await Plotly.toImage(gd, { format: 'png', width: 1100, height: 560, scale: 1 });
      if (restore && restore.length) await Plotly.relayout(gd, { 'xaxis.range': restore });
      return {
        note: 'Картинка приложена. Числа с неё не снимать — только форма.',
        __inlineData: { mimeType: 'image/png', data: url.split(',')[1] },
      };
    }

    case 'mark_lines': {
      const list = Array.isArray(args.marks) ? args.marks : [];
      if (!list.length) throw new Error('Список меток пуст');

      const placed = [], skipped = [];
      for (const a of list){
        const lam = Number(a.lambda_nm);
        if (!Number.isFinite(lam)){ skipped.push({ species: a.species, why: 'некорректная длина волны' }); continue; }

        const species = String(a.species || '').trim();
        const molecular = !isAtomicSpecies(species);

        /* Повторная расшифровка того же спектра не должна плодить дубликаты:
           в таблице они выглядели как две метки одной линии разных цветов.
           Сравниваем в пределах одного спектра: та же линия на соседнем
           спектре серии — это отдельная метка, и она нужна. */
        const dup = lineMarks.find(m => m.ds_name === ds.name &&
          m.element === species && Math.abs(Number(m.x1) - lam) < 0.005);
        if (dup){ skipped.push({ species, lambda_nm: lam, why: 'такая метка уже есть' }); continue; }

        /* Полоса — это участок, а не линия, и границы участка считает программа.
           Раньше их задавала модель, глядя на числа find_bands, и выделяла то
           половину полосы, то кусок соседней — площадь выходила бессмысленной.
           Теперь от указанного канта границы ищутся по самому спектру.
           Что именно взять — одну полосу или всю последовательность — решаем по
           ширине, которую просила модель: её замысел о масштабе уважаем,
           поправляем только края. exact_range отключает поправку целиком. */
        const to = Number(a.lambda_to_nm);
        const askedTo = Number.isFinite(to) && to !== lam ? to : null;
        // Итоговый участок полосы: [начало, конец] либо null у атомной линии
        let range = molecular && askedTo != null ? [Math.min(lam, askedTo), Math.max(lam, askedTo)] : null;
        let adjusted = null;

        if (molecular && a.exact_range !== true){
          const ext = agentBandExtent(ds, lam);
          if (ext){
            const single  = [ext.from_nm, ext.to_nm];
            const complex = [ext.complex_from_nm, ext.complex_to_nm];
            let pick = single;
            if (askedTo != null){
              const asked = Math.abs(askedTo - lam);
              if (Math.abs((complex[1]-complex[0]) - asked) < Math.abs((single[1]-single[0]) - asked)) pick = complex;
            }
            if (pick[1] - pick[0] > 0.2){
              const was = askedTo != null ? [Math.min(lam, askedTo), Math.max(lam, askedTo)] : null;
              range = pick;
              adjusted = {
                from_nm: pick[0], to_nm: pick[1], head_nm: ext.head_nm,
                degradation: ext.degradation,
                was: was ? `${was[0].toFixed(2)}–${was[1].toFixed(2)}` : 'границы не задавались',
                warnings: ext.warnings.length ? ext.warnings : undefined,
              };
            }
          }
        }

        /* Полосу часто отмечают по частям: сначала один кусок, потом соседний.
           На графике это выглядело как две отдельные заливки одной системы.
           Соприкасающиеся или перекрывающиеся куски одной полосы сливаем
           в одну метку, а не добавляем рядом. */
        if (range){
          const [lo, hi] = range;
          const GAP = 2;   // нм: полосу редко режут точно встык
          const near = lineMarks.find(m => m.ds_name === ds.name && m.type === 'molecular' &&
            m.element === species && Number.isFinite(m.x2) &&
            Math.min(m.x1, m.x2) - GAP <= hi && Math.max(m.x1, m.x2) + GAP >= lo);
          if (near){
            near.x1 = Math.min(Number(near.x1), lo);
            near.x2 = Math.max(Number(near.x2), hi);
            updateMarksOnly(); drawLineMarksTable();
            placed.push({ lambda_nm: near.x1, to_nm: near.x2, type: 'полоса', merged: true });
            continue;
          }
        }

        /* Справочная длина волны нужна не для красоты: по ней считается
           поправка калибровки шкалы и заполняется больцмановский график.
           Модель обязана прислать её в reference_nm, но источник она всё
           равно пишет текстом вида «NIST: Ar I 763.5106 нм» — если поле
           забыли, достаём число оттуда, чем заставлять человека переписывать
           его руками из чужого текста. */
        const refNm = Number(a.reference_nm) > 0 ? Number(a.reference_nm)
                                                 : refFromSource(String(a.source || ''), lam);

        const added = addLineMark({
          type: molecular ? 'molecular' : 'atomic',
          ds_name: ds.name,
          x1: range ? range[0] : lam,
          x2: range ? range[1] : null,
          element: species,
          lambda_real: refNm != null ? String(refNm) : '',
          notes: `[${AGENT_TAG} · ${a.confidence || 'без оценки'}] ` +
                 `${fixScript(a.source) || 'источник не указан'}`,
        });
        // Идентификатор берём из возвращённой метки, а не по концу списка:
        // так учёт не зависит от того, что успело нарисоваться
        if (added && added.id) agentMarkIds.push(added.id);
        agentLogMark(a);
        placed.push({
          lambda_nm: lam,
          type: molecular ? 'полоса' : 'линия',
          ...(refNm != null ? { reference_nm: refNm, delta_nm: Number((lam - refNm).toFixed(3)) } : {}),
          ...(range ? { from_nm: range[0], to_nm: range[1] } : {}),
          ...(adjusted ? { границы: adjusted } : {}),
        });
      }
      const fixed = placed.filter(p => p['границы']).length;
      return {
        ok: true, placed: placed.length, marks: placed, skipped,
        ...(fixed ? { note:
          `Границы полос (${fixed} шт.) программа посчитала по спектру от указанного канта. ` +
          'Поле «границы» показывает, что получилось и что просили. Сверьтесь: если участок ' +
          'явно не тот, поставьте метку заново с exact_range: true и своими числами.' } : {}),
      };
    }

    case 'clear_marks': {
      const set = new Set(agentMarkIds);
      const removed = lineMarks.filter(m => set.has(m.id)).length;
      for (let i = lineMarks.length - 1; i >= 0; i--) if (set.has(lineMarks[i].id)) lineMarks.splice(i, 1);
      agentMarkIds = [];
      updateMarksOnly(); drawLineMarksTable();
      return { ok: true, removed };
    }

    /* Что осталось неразобранным.

       Полагаться на память модели в вопросе «всё ли я покрыл» нельзя:
       к концу разбора у неё в контексте полсотни чисел, и «кажется, всё»
       появляется само собой. Здесь ответ считается, а не вспоминается. */
    case 'check_coverage': {
      const target = agentSpectrum(args.spectrum);
      const marks = lineMarks.filter(m => m.ds_name === target.name);
      const tol = Number(args.tolerance_nm) > 0 ? Number(args.tolerance_nm)
                : (apparWidthAt((target.x[0] + target.x[target.x.length-1]) / 2, deviceOf(target)) || 0.3) * 2;

      const covered = (lam) => marks.some(m =>
        m.type === 'molecular' && Number.isFinite(m.x2)
          ? lam >= Math.min(m.x1, m.x2) - tol && lam <= Math.max(m.x1, m.x2) + tol
          : Math.abs(Number(m.x1) - lam) <= tol);

      const peaks = agentFindPeaks(target, {
        max: args.max || 120,
        minPromPct: args.min_prominence_pct != null ? args.min_prominence_pct : 0.5,
      });
      const bands = agentFindBands(target, {});

      const peaksLeft = peaks.filter(p => !covered(p.lambda));
      const bandsLeft = bands.filter(b => !covered(b.peak_nm));

      return {
        spectrum: reportShort(target.name),
        tolerance_nm: Number(tol.toFixed(3)),
        marks: marks.length,
        peaks_total: peaks.length,
        peaks_uncovered: peaksLeft.length,
        bands_total: bands.length,
        bands_uncovered: bandsLeft.length,
        uncovered_peaks: peaksLeft.slice(0, 40).map(p => ({
          lambda_nm: p.lambda, height: p.height, prominence: p.prominence,
        })),
        uncovered_bands: bandsLeft.map(b => ({
          from_nm: b.from_nm, to_nm: b.to_nm, peak_nm: b.peak_nm, height: b.height, snr: b.snr,
        })),
        note:
          'Каждый непокрытый пик должен получить исход: отождествлён, отождествлён ' +
          'с оговоркой либо честно назван неопознанным с указанием причины. ' +
          'Молча пропускать нельзя — пользователь не узнает, что о нём забыли.',
      };
    }

    /* Механическая проверка собственной работы.

       «Проверь себя критически» — просьба слабая: модель перечитывает
       свой же текст и находит его убедительным. Здесь проверки считаются
       по данным, и модель получает список фактов, которые надо объяснить
       или исправить. */
    case 'review_marks':
      return agentReviewMarks(agentSpectrum(args.spectrum));

    case 'ask_user':
      return agentAskUser(args.question, args.options);

    default:
      throw new Error('Окно не умеет инструмент ' + name);
  }
}

/* ---- панель разговора ---- */

let agentHistory = [];   // contents в формате Gemini
let agentBusy = false;
/* Хронометраж объявлен здесь, а не рядом с обработчиком событий: сбрасывает
   его agentSend, а он лежит вне того блока. Объявление внутри блока делало
   сброс невидимым, и время накапливалось за весь разговор — строка «всего»
   показывала сумму по всем запросам, хотя читалась как время одного. */
let agentTimings = [];

function agentAdd(cls, html){
  const el = document.createElement('div');
  el.className = 'ag-msg ' + cls;
  el.innerHTML = html;
  $('#agLog').appendChild(el);
  $('#agLog').scrollTop = $('#agLog').scrollHeight;
  return el;
}

/* Отметка агента показывается со степенью уверенности и источником:
   утверждение без источника должно выглядеть иначе, чем проверенное. */
function agentLogMark(a){
  const conf = String(a.confidence || '');
  const cls = conf === 'подтверждено' ? 'is-ok' : conf === 'вероятно' ? 'is-maybe' : 'is-guess';
  agentAdd('ag-mark ' + cls,
    `<b>${escHtml(String(a.species || ''))}</b> · ${Number(a.lambda_nm).toFixed(3)} нм` +
    `<span class="ag-mark__conf">${escHtml(conf)}</span>` +
    `<div class="ag-mark__src">${escHtml(String(a.source || 'источник не указан'))}</div>`);
}

const TOOL_TITLE = {
  list_spectra: 'смотрит, какие спектры открыты',
  copy_marks: 'переносит расшифровку на другой спектр',
  get_spectrum_info: 'читает параметры спектра',
  get_peaks: 'ищет пики',
  find_bands: 'ищет широкие полосы',
  get_region: 'смотрит форму участка',
  check_second_order: 'проверяет второй порядок решётки',
  write_conclusion: 'пишет заключение в отчёт',
  get_plot_image: 'смотрит на график',
  identify_peaks: 'сверяет пики с NIST и Пирсом',
  nist_identify: 'спрашивает NIST',
  nist_lines: 'загружает линии из NIST',
  pearse_search: 'ищет в справочнике Пирса',
  mark_lines: 'ставит метки',
  clear_marks: 'убирает свои метки',
  check_coverage: 'проверяет, что осталось неразобранным',
  review_marks: 'проверяет себя на противоречия',
  ask_user: 'спрашивает вас',
};

/* Перевод формул LaTeX в Unicode.

   Движок LaTeX сюда не поставить: CSP запрещает внешние скрипты, а тащить
   его в комплект ради десятка термсимволов — перебор. Спектроскопическая
   запись целиком выражается юникодом: B²Σ⁺ → X²Σ⁺ читается не хуже
   набранного формулой. Модели велено писать сразу так; это разбор
   для тех случаев, когда она всё-таки скатилась в доллары. */

/* Только цифры и знаки. Буквы оставляем обычными: подстрочной «g» в юникоде
   нет вовсе, и Σᵤ⁺ рядом с Σg⁺ выглядело бы разнобоем. Σu⁺ – Σg⁺ — ровно та
   запись, которой пользуются в статьях. */
const SUP = { '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹',
              '+':'⁺','-':'⁻','−':'⁻','(':'⁽',')':'⁾' };
const SUB = { '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉',
              '+':'₊','-':'₋','−':'₋','(':'₍',')':'₎' };

const GREEK = {
  Sigma:'Σ', sigma:'σ', Pi:'Π', pi:'π', Delta:'Δ', delta:'δ', Lambda:'Λ', lambda:'λ',
  Gamma:'Γ', gamma:'γ', Omega:'Ω', omega:'ω', Phi:'Φ', phi:'φ', varphi:'φ', Theta:'Θ',
  theta:'θ', alpha:'α', beta:'β', epsilon:'ε', nu:'ν', mu:'μ', tau:'τ', rho:'ρ', chi:'χ',
  to:'→', rightarrow:'→', leftarrow:'←', leftrightarrow:'↔', pm:'±', mp:'∓', times:'×',
  cdot:'·', approx:'≈', sim:'∼', le:'≤', leq:'≤', ge:'≥', geq:'≥', neq:'≠', infty:'∞',
  prime:'′', circ:'°', ell:'ℓ',
};

const mapChars = (s, table) => [...s].map(c => table[c] || c).join('');

function deLatex(s){
  let t = String(s);

  // \text{...} и \mathrm{...} — просто обёртки, содержимое остаётся
  t = t.replace(/\\(?:text|mathrm|mathit|operatorname)\s*\{([^{}]*)\}/g, '$1');

  /* Греческие буквы и знаки — раньше индексов. Наоборот нельзя: в \Sigma_u^+
     подчёркивание съедалось первым, команда склеивалась в \Sigmau, и вместо
     Σu⁺ выходило «Sigmau⁺». */
  const isGreek = (v) => /[Ͱ-Ͽ]/.test(v);

  // Пробел после греческой буквы в LaTeX лишь завершает команду: \Delta v = Δv.
  // После стрелки и знаков он настоящий: \to X остаётся «→ X».
  t = t.replace(/\\([A-Za-z]+) (?=[A-Za-z0-9])/g, (_, name) => {
    const v = GREEK[name];
    if (v == null) return name + ' ';
    return isGreek(v) ? v : v + ' ';
  });
  t = t.replace(/\\([A-Za-z]+)/g, (_, name) => (GREEK[name] != null ? GREEK[name] : name));

  // Индексы: сперва в фигурных скобках, затем одиночный символ
  t = t.replace(/\^\{([^{}]+)\}/g, (_, g) => mapChars(g, SUP));
  t = t.replace(/_\{([^{}]+)\}/g, (_, g) => mapChars(g, SUB));
  t = t.replace(/\^(-?[0-9+\-−])/g, (_, g) => mapChars(g, SUP));
  t = t.replace(/_(-?[0-9+\-−])/g, (_, g) => mapChars(g, SUB));
  // Буквенный индекс просто теряет знак: Σ_u -> Σu
  t = t.replace(/[_^]([A-Za-z])/g, '$1');

  // Оставшиеся доллары и фигурные скобки — служебные, показывать их незачем
  t = t.replace(/\$+/g, '').replace(/[{}]/g, '');
  return t;
}

/* Разбор Markdown: заголовки, списки нумерованные и маркированные,
   жирный, курсив, код. Полный движок здесь не нужен — модель пишет
   ограниченным набором, и лучше поддержать его целиком, чем половину. */
/* Модель изредка сбивается со шрифта посреди русского слова: «максимumы»,
   «паразitные», «оптическiй». По смыслу слово написано верно — часть букв
   пришла латиницей. Это артефакт разбиения на токены, подсказкой в промпте
   он лечится ненадёжно, а в PDF-отчёте, который уходит другим людям,
   выглядит как брак.

   Чиним только СМЕШАННЫЕ слова и только в сторону большинства. Слово целиком
   латинское не трогаем вовсе: NIST, Ar I, OH, N2, Fabry, reviewmarks должны
   остаться собой. Слово целиком кириллическое трогать незачем. */
const LAT_TO_CYR = {
  a:'а', b:'б', c:'с', d:'д', e:'е', f:'ф', g:'г', h:'х', i:'и', j:'й', k:'к', l:'л',
  m:'м', n:'н', o:'о', p:'п', q:'к', r:'р', s:'с', t:'т', u:'у', v:'в', w:'в', x:'х',
  y:'у', z:'з',
  A:'А', B:'В', C:'С', D:'Д', E:'Е', F:'Ф', G:'Г', H:'Н', I:'И', J:'Й', K:'К', L:'Л',
  M:'М', N:'Н', O:'О', P:'Р', Q:'К', R:'Р', S:'С', T:'Т', U:'У', V:'В', W:'В', X:'Х',
  Y:'У', Z:'З',
};

/* Обратный ход — только для похожих начертаний. Транслитерировать кириллицу
   в латиницу нельзя: «ж» и «ш» одной буквой не пишутся, и слово развалится.
   Если в латинском слове попалась кириллица без двойника — оставляем как есть. */
const CYR_TO_LAT = {
  а:'a', с:'c', е:'e', о:'o', р:'p', х:'x', у:'y',
  А:'A', В:'B', С:'C', Е:'E', Н:'H', К:'K', М:'M', О:'O', Р:'P', Т:'T', Х:'X',
};

const RE_CYR = /[А-яЁё]/;
const RE_LAT = /[A-Za-z]/;
const RE_CYR_G = /[А-яЁё]/g;   // для замены нужен свой, с флагом g

function fixScript(src){
  const s = String(src == null ? '' : src);
  if (!RE_CYR.test(s) || !RE_LAT.test(s)) return s;   // смешения нет — не за чем ходить

  return s.replace(/[\p{L}\p{M}]+/gu, (word) => {
    let cyr = 0, lat = 0;
    for (const ch of word){
      if (RE_CYR.test(ch)) cyr++;
      else if (RE_LAT.test(ch)) lat++;
    }
    if (!cyr || !lat) return word;                    // однородное слово не трогаем

    /* Строгое «больше», не «больше или равно». При ничьей — а это короткие
       слова вроде «Аr» с кириллической А — направление по счёту не угадать.
       Тогда идём в ветку двойников: она либо вернёт «Ar», либо не тронет
       слово вовсе. Испортить обозначение линии хуже, чем оставить опечатку
       в двухбуквенном слове: опечатку видно, подмену Ar на Ар — нет. */
    if (cyr > lat){
      return word.replace(/[A-Za-z]/g, (c) => LAT_TO_CYR[c] || c);
    }
    // Латинское слово с вкраплением кириллицы: правим только двойников
    if ([...word].some((c) => RE_CYR.test(c) && !CYR_TO_LAT[c])) return word;
    return word.replace(RE_CYR_G, (c) => CYR_TO_LAT[c] || c);
  });
}

function agentMd(src){
  const text = deLatex(escHtml(fixScript(src)));

  const inline = (s) => s
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<i>$2</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  /* Разбираем построчно, а не поблочно: модель мешает нумерованный пункт
     с вложенными тире в одном абзаце, и проверка «все строки одного вида»
     на таком блоке проваливалась, оставляя дефисы в тексте.

     Тире после нумерованного пункта — его подпункты, поэтому список тире
     вкладывается внутрь открытого <li>. Иначе каждый <ol> закрывается
     и открывается заново, и все пункты нумеруются единицей. */
  const out = [];
  let mode = 'none';    // верхний уровень: 'none' | 'ol' | 'ul'
  let liOpen = false;   // внутри <ol> открыт пункт
  let subUl = false;    // внутри этого пункта открыт вложенный <ul>
  let para = [];

  const closePara = () => {
    if (para.length){ out.push('<p>' + inline(para.join('<br>')) + '</p>'); para = []; }
  };
  const closeLists = () => {
    if (mode === 'ol'){
      if (subUl){ out.push('</ul>'); subUl = false; }
      if (liOpen){ out.push('</li>'); liOpen = false; }
      out.push('</ol>');
    } else if (mode === 'ul'){
      out.push('</ul>');
    }
    mode = 'none';
  };

  /* Пустая строка перед абзацем решает, продолжение это пункта или новый
     абзац. Модель пишет заголовок пункта строкой, а пояснение к нему —
     следующей, без отступа и без пустой строки; после же списка ставит
     пустую строку и общий вывод. Без этого различения любой такой абзац
     закрывал список, и следующий пункт снова получал номер один. */
  let prevBlank = true;

  for (const raw of text.split('\n')){
    const line = raw.trim();
    if (!line){ closePara(); prevBlank = true; continue; }
    const afterBlank = prevBlank;
    prevBlank = false;

    const head = line.match(/^(#{1,6})\s+(.*)$/);
    if (head){
      closeLists(); closePara();
      const tag = head[1].length <= 3 ? 'h4' : 'h5';
      out.push(`<${tag} class="ag-h">${inline(head[2])}</${tag}>`);
      continue;
    }

    const num = line.match(/^\d+[.)]\s+(.*)$/);
    if (num){
      closePara();
      if (mode === 'ul'){ out.push('</ul>'); mode = 'none'; }
      if (mode !== 'ol'){ out.push('<ol>'); mode = 'ol'; }
      else {
        if (subUl){ out.push('</ul>'); subUl = false; }
        if (liOpen){ out.push('</li>'); liOpen = false; }
      }
      out.push('<li>' + inline(num[1]));
      liOpen = true;
      continue;
    }

    const bullet = line.match(/^[-*•]\s+(.*)$/);
    if (bullet){
      closePara();
      if (mode === 'ol' && liOpen){
        if (!subUl){ out.push('<ul>'); subUl = true; }
      } else if (mode !== 'ul'){
        closeLists();
        out.push('<ul>'); mode = 'ul';
      }
      out.push('<li>' + inline(bullet[1]) + '</li>');
      continue;
    }

    // Строка вплотную за пунктом — его пояснение, список не закрываем
    if (mode === 'ol' && liOpen && !afterBlank){
      if (subUl){ out.push('</ul>'); subUl = false; }
      out.push('<p>' + inline(line) + '</p>');
      continue;
    }

    closeLists();
    para.push(line);
  }
  closeLists(); closePara();

  return out.join('');
}

async function agentSend(text){
  if (agentBusy) return;
  const msg = String(text || '').trim();
  if (!msg) return;

  agentBusy = true;
  agentTimings = [];
  $('#agSend').disabled = true;
  $('#agStop').hidden = false;
  $('#agInput').value = '';
  agentAdd('ag-you', agentMd(msg));

  agentHistory.push({ role: 'user', parts: [{ text: msg }] });
  const status = agentAdd('ag-work', 'думает…');

  try{
    const r = await window.agent.send(agentHistory);
    status.remove();
    if (!r.ok){
      agentAdd('ag-err', escHtml(r.error));
    } else {
      agentHistory = r.history;
      if (r.text) agentAdd('ag-bot', agentMd(r.text));
      // Разбор оборвался, но всё собранное осталось в истории:
      // следующий вопрос продолжит с этого места, а не начнёт заново
      if (r.stopped) agentAdd('ag-warn', escHtml(r.stopped) + ' Спросите дальше — всё найденное сохранено.');
      const timing = agentTimingSummary();
      if (timing) agentAdd('ag-timing', timing);
      if (r.usage) {
        $('#agUsage').textContent =
          `токенов: ${r.usage.totalTokenCount ?? '—'} (запрос ${r.usage.promptTokenCount ?? '—'})`;
      }
    }
  }catch(e){
    status.remove();
    agentAdd('ag-err', escHtml(String(e && e.message || e)));
  }finally{
    agentBusy = false;
    $('#agSend').disabled = false;
    $('#agStop').hidden = true;
    $('#agLog').scrollTop = $('#agLog').scrollHeight;
  }
}

if (window.agent){
  window.agent.onToolRequest(async ({ id, name, args }) => {
    try{
      const result = await agentRunTool(name, args);
      window.agent.toolReply(id, true, result);
    }catch(e){
      window.agent.toolReply(id, false, null, String(e && e.message || e));
    }
  });

  /* Хронометраж. Разбор может идти минутами, и без него непонятно, что
     съедает время: раздумья модели, запрос в NIST или своя обработка.
     Гадать об этом бессмысленно — числа видны прямо в панели. */
  const secs = (ms) => (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + ' с';

  window.agent.onEvent((ev) => {
    const el = $('#agAction');
    if (!el) return;

    if (ev.type === 'thinking'){
      // Видно, сколько ходов осталось: иначе обрыв по лимиту приходит без предупреждения
      el.textContent = `думает… шаг ${ev.step + 1} из ${ev.maxSteps} · ${secs(ev.elapsedMs)}`;
    } else if (ev.type === 'answered'){
      agentTimings.push({ what: 'модель', ms: ev.ms });
      el.textContent = `шаг ${ev.step + 1}/${ev.maxSteps} · модель ${secs(ev.ms)}` +
        (ev.promptTokens ? ` · запрос ${Math.round(ev.promptTokens / 1000)}k` : '') +
        ` · всего ${secs(ev.elapsedMs)}`;
    } else if (ev.type === 'tool-start'){
      el.textContent = '→ ' + (TOOL_TITLE[ev.name] || ev.name) + '…';
    } else if (ev.type === 'tool-done'){
      agentTimings.push({ what: ev.name, ms: ev.ms });
      el.textContent = (ev.ok ? '✓ ' : '✗ ') + (TOOL_TITLE[ev.name] || ev.name) + ' · ' + secs(ev.ms);
    } else if (ev.type === 'wrapping'){
      el.textContent = 'шаги кончились, подводит итог';
    }
  });

  // Куда ушло время — сводкой, самое долгое сверху
  function agentTimingSummary(){
    if (!agentTimings.length) return '';
    const by = new Map();
    for (const t of agentTimings){
      const cur = by.get(t.what) || { n: 0, ms: 0 };
      cur.n++; cur.ms += t.ms;
      by.set(t.what, cur);
    }
    const rows = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6);
    const total = agentTimings.reduce((s, t) => s + t.ms, 0);
    return `<b>Время:</b> всего ${secs(total)} — ` +
      rows.map(([k, v]) => `${escHtml(TOOL_TITLE[k] || k)} ${secs(v.ms)}${v.n > 1 ? ` ×${v.n}` : ''}`).join(', ');
  }

  $('#agSend').addEventListener('click', () => agentSend($('#agInput').value));
  $('#agInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)){ e.preventDefault(); agentSend($('#agInput').value); }
  });
  $('#agStop').addEventListener('click', () => window.agent.cancel());
  $('#agReset').addEventListener('click', () => {
    agentHistory = [];
    $('#agLog').innerHTML = '';
    $('#agUsage').textContent = '';
    $('#agAction').textContent = '';
  });

  document.querySelectorAll('[data-ag-preset]').forEach(b => {
    b.addEventListener('click', () => agentSend(b.getAttribute('data-ag-preset')));
  });

  /* ---- ключ и модель ---- */

  /* Из всего, что отдаёт Google, в выборе оставляем две модели: быструю
     на каждый день и pro для трудных мест. Остальное — прошлые версии и
     превью: список от них длинный, а выбирать там нечего. Имена с «-latest»
     Google держит постоянными, привязка к номеру версии устарела бы. */
  /* У каждого помощника свой короткий список: быстрая модель на каждый
     день и сильная для трудных мест. Остальное — прошлые версии и превью:
     список от них длинный, а выбирать там нечего. Имена без номера версии
     («-latest» у Google, «-5» у Anthropic) держат постоянными оба. */
  const AG_MODELS = {
    gemini: { list: ['gemini-flash-latest', 'gemini-pro-latest'], def: 'gemini-flash-latest' },
    claude: { list: ['claude-sonnet-5', 'claude-opus-5'], def: 'claude-sonnet-5' },
    openai: { list: ['gpt-5.6-terra', 'gpt-5.6-sol'], def: 'gpt-5.6-terra' },
    /* У OpenRouter имя модели начинается с провайдера. Держим по паре от
       каждого: сравнивать Claude и GPT на одном спектре — ровно то, ради
       чего этот путь и нужен. */
    openrouter: {
      list: ['anthropic/claude-sonnet-5', 'anthropic/claude-opus-5',
             'openai/gpt-5.6-terra', 'openai/gpt-5.6-sol'],
      def: 'anthropic/claude-sonnet-5',
    },
  };

  /* Куда вести человека за ключом. Страницы у всех разные, и без
     подсказки искать их долго. */
  const AG_KEY_HINT = {
    gemini: 'вставьте ключ из Google AI Studio',
    claude: 'вставьте ключ из console.anthropic.com',
    openai: 'вставьте ключ из platform.openai.com',
    openrouter: 'вставьте ключ из openrouter.ai/keys',
  };

  let agProvider = 'gemini';
  const agModels = () => AG_MODELS[agProvider] || { list: [], def: '' };

  async function agentRefreshStatus(){
    const s = await window.agent.status();
    agProvider = s.provider || 'gemini';

    const sel = $('#agProvider');
    if (sel.options.length !== (s.providers || []).length){
      sel.innerHTML = (s.providers || [])
        .map(p => `<option value="${escHtml(p.id)}">${escHtml(p.title)}</option>`).join('');
    }
    sel.value = agProvider;

    const me = (s.providers || []).find(p => p.id === agProvider);
    $('#agKeyLabel').textContent = me ? me.keyHint.replace(/^ключ/, 'Ключ') : 'Ключ API';
    $('#agKey').placeholder = AG_KEY_HINT[agProvider] || 'вставьте ключ';

    // Уровень усилий есть у всех рассуждающих моделей, кроме Gemini
    const hasEffort = agProvider !== 'gemini';
    $('#agEffort').hidden = !hasEffort;
    $('#agEffortLabel').hidden = !hasEffort;
    if (hasEffort) $('#agEffort').value = s.effort || 'high';

    $('#agKeyState').textContent = s.hasKey
      ? (s.encrypted ? 'ключ сохранён и зашифрован средствами Windows' : 'ключ сохранён БЕЗ шифрования: система его не поддерживает')
      : 'ключ не задан';
    $('#agKeyState').className = 'status' + (s.hasKey ? (s.encrypted ? ' status--ok' : ' status--warn') : ' status--warn');
    $('#agSteps').value = s.maxSteps || 30;
    $('#agGate').hidden = !!s.hasKey;
    $('#agChat').hidden = !s.hasKey;

    // Список моделей приходилось обновлять руками при каждом запуске — спрашиваем сами
    if (s.hasKey) {
      await agentPickModel(s.model);
    } else {
      /* Без ключа спросить список не у кого. Оставлять в поле модели
         прежнего помощника нельзя: ключ сохранят — и первый же запрос
         уйдёт с чужим именем модели. */
      $('#agModel').innerHTML = '';
      $('#agModelMsg').textContent = '';
      $('#agModelMsg').className = 'status';
    }
  }

  /* Смена помощника посреди разговора допустима: история хранится в общем
     виде и переводится под нового на лету. Но размышления прежней модели
     подписаны ею, и второй они не годятся — поэтому предупреждаем. */
  $('#agProvider').addEventListener('change', async () => {
    const next = $('#agProvider').value;
    if (agentHistory.length && !confirm(
      'Сменить помощника?\n\nРазговор останется, и новый помощник его прочтёт. ' +
      'Но разбор лучше вести одной моделью: сравнивать их удобнее на чистом разговоре, ' +
      'нажав «Очистить».'
    )){
      $('#agProvider').value = agProvider;
      return;
    }
    const r = await window.agent.setProvider(next);
    if (!r.ok){
      $('#agProviderMsg').textContent = r.error;
      $('#agProviderMsg').className = 'status status--error';
      $('#agProvider').value = agProvider;
      return;
    }
    $('#agProviderMsg').textContent = '';
    $('#agProviderMsg').className = 'status';
    await agentRefreshStatus();
  });

  $('#agEffort').addEventListener('change', async () => {
    const r = await window.agent.setEffort($('#agEffort').value);
    if (r.ok) $('#agEffort').value = r.effort;
  });

  $('#agSteps').addEventListener('change', async () => {
    const r = await window.agent.setSteps($('#agSteps').value);
    $('#agSteps').value = r.maxSteps;
  });

  $('#agKeySave').addEventListener('click', async () => {
    const r = await window.agent.setKey($('#agKey').value);
    $('#agKey').value = '';
    if (!r.ok){ $('#agKeyState').textContent = r.error; return; }
    await agentRefreshStatus();
  });

  async function agentLoadModels(){
    const sel = $('#agModel');
    const r = await window.agent.models();
    if (!r.ok){
      $('#agModelMsg').textContent = r.error;
      $('#agModelMsg').className = 'status status--error';
      return null;
    }
    const ids = r.models.map(m => m.id);

    /* Ищем сначала короткое имя как есть, а если его нет — самый свежий
       датированный снимок той же модели. Google отдаёт «-latest», а
       Anthropic может вернуть только «claude-sonnet-5-20260514»: без
       второго шага список выродился бы в полтора десятка позиций,
       из которых человеку выбирать нечего. */
    const short = agModels().list
      .map(want => ids.includes(want)
        ? want
        : ids.filter(id => id.startsWith(want + '-')).sort().pop())
      .filter(Boolean);

    // Если провайдер переименует эти модели, показать весь список честнее, чем пустой
    const list = short.length ? short : ids;
    const cur = sel.value;
    sel.innerHTML = list.map(id => `<option value="${escHtml(id)}">${escHtml(id)}</option>`).join('');
    if (list.includes(cur)) sel.value = cur;
    $('#agModelMsg').textContent = short.length ? '' : `привычных имён нет, показаны все ${ids.length}`;
    $('#agModelMsg').className = 'status' + (short.length ? '' : ' status--warn');
    return list;
  }

  /* Ставит сохранённую модель, а если её в списке нет — быструю.
     Выбор сразу записывается, иначе после перезапуска он снова разойдётся
     с тем, что показано в поле. */
  async function agentPickModel(saved){
    const list = await agentLoadModels();
    if (!list || !list.length) return;
    const pick = list.includes(saved) ? saved
               : list.includes(agModels().def) ? agModels().def
               : list[0];
    $('#agModel').value = pick;
    if (pick !== saved) await window.agent.setModel(pick);
  }

  /* ---- прокси ---- */
  /* Домен Gemini напрямую недоступен, и без этой настройки помощник
     молча не работает. Поэтому проверка связи стоит на видном месте
     и отделена от проверки ключа: это разные отказы. */
  async function agentRefreshProxy(){
    const p = await window.agent.getProxy();
    $('#agProxyMode').value = p.mode || 'system';
    $('#agProxyUrl').value = p.url || '';
    $('#agProxyUrl').hidden = p.mode !== 'manual';
  }

  async function agentSaveProxy(){
    const mode = $('#agProxyMode').value;
    $('#agProxyUrl').hidden = mode !== 'manual';
    const r = await window.agent.setProxy(mode, $('#agProxyUrl').value);
    $('#agProxyMsg').textContent = r.ok ? 'сохранено' : r.error;
    $('#agProxyMsg').className = 'status' + (r.ok ? '' : ' status--error');
  }

  $('#agProxyMode').addEventListener('change', agentSaveProxy);
  $('#agProxyUrl').addEventListener('change', agentSaveProxy);

  $('#agProxyTest').addEventListener('click', async () => {
    const btn = $('#agProxyTest');
    btn.disabled = true;
    $('#agProxyMsg').textContent = 'проверяю…';
    $('#agProxyMsg').className = 'status';
    try{
      await agentSaveProxy();
      const r = await window.agent.testConnection();
      if (r.ok){
        // Без ключа сервер отвечает 401 или 403 — это тоже значит, что связь есть
        $('#agProxyMsg').textContent = `связь есть (ответ ${r.status}, ${r.ms} мс)`;
        $('#agProxyMsg').className = 'status status--ok';
      } else {
        $('#agProxyMsg').textContent = 'нет связи: ' + r.error;
        $('#agProxyMsg').className = 'status status--error';
      }
    } finally { btn.disabled = false; }
  });

  agentRefreshProxy();

  $('#agModelsLoad').addEventListener('click', () => agentPickModel($('#agModel').value));
  $('#agModel').addEventListener('change', async () => {
    await window.agent.setModel($('#agModel').value);
    $('#agModelMsg').textContent = 'модель сохранена';
  });

  agentRefreshStatus();
}

/* ===== Синтетический контур: Tвращ и Tкол подгонкой =====

   Отличие от больцман-плота рядом: тот берёт разметку человека и строит
   наклон по нескольким точкам, а этот подгоняет весь контур участка
   целиком по табличному списку линий. Второй способ работает там, где
   первый бессилен — когда отдельные вращательные линии не разрешены
   прибором и размечать попросту нечего. */

let synthSystems = [];
let synthFit = null;   // {dsName, xs, model, label} — накладывается на график

async function synthLoadSystems(){
  const sel = $('#sySystem');
  if (!sel) return;
  /* Молча выйти нельзя: пользователь увидит пустой список без единого
     слова о том, почему он пуст, и решит, что сломалась вся панель. */
  if (!window.synth){
    sel.innerHTML = '<option value="">недоступно</option>';
    $('#syFit').disabled = true;
    $('#syMsg').textContent = 'Модуль расчёта полос не запустился — перезапустите программу';
    $('#syMsg').className = 'status status--error';
    return;
  }
  let r;
  try { r = await window.synth.systems(); }
  catch(e){ r = { ok:false, error: String(e && e.message || e) }; }

  if (!r || !r.ok || !r.systems || !r.systems.length){
    sel.innerHTML = '<option value="">нет списков линий</option>';
    $('#syFit').disabled = true;
    $('#syMsg').textContent = 'Нет данных молекулярных полос (папка lines) — переустановите программу';
    $('#syMsg').className = 'status status--error';
    return;
  }
  synthSystems = r.systems;
  const optionsHtml = synthSystems.map(s =>
    '<option value="' + s.key + '" title="' + String(s.source || '').replace(/"/g,'&quot;') + '">' +
    s.name + ' (' + s.count + ' линий, ' + s.range[0].toFixed(0) + '–' + s.range[1].toFixed(0) + ' нм)</option>'
  ).join('');
  sel.innerHTML = optionsHtml;

  /* Второй список — для наложения. Пустая строка первой: одна система
     остаётся обычным случаем, а не требует выбирать «нет». */
  const sel2 = $('#sySystem2');
  if (sel2) sel2.innerHTML = '<option value="">— одна система —</option>' + optionsHtml;
}

/* Списки «Спектр» в панелях синтетического контура и водорода: выбранный
   спектр сохраняется, пока он открыт; иначе — первый видимый. */
function fillSpectrumSelects(){
  for (const id of ['#syDs', '#hydDs']) fillSpectrumSelect($(id));
}
function fillSpectrumSelect(sel){
  if (!sel) return;
  const prevName = sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent : null;
  sel.innerHTML = dataSets.map((d,i) => '<option value="' + i + '">' + d.name + '</option>').join('')
    || '<option value="">нет открытых спектров</option>';
  const keep = dataSets.findIndex(d => d.name === prevName);
  const vis = dataSets.findIndex(d => d.isVisible !== false);
  sel.value = String(keep >= 0 ? keep : Math.max(0, vis));
}

/* Границы участка из текущего масштаба графика: подобрать окно мышью
   быстрее и нагляднее, чем набирать числа. */
function synthRangeFromView(){
  const gd = document.getElementById('plot');
  const r = gd && gd.layout && gd.layout.xaxis && gd.layout.xaxis.range;
  if (!r) return;
  $('#syFrom').value = Number(r[0]).toFixed(2);
  $('#syTo').value = Number(r[1]).toFixed(2);
}

/* Ширина из панели «Аппаратная функция»: берём измерение, ближайшее
   по длине волны к участку подгонки — функция по диапазону меняется. */
function synthFwhmFromAppar(){
  if (!apparMeasurements.length){
    $('#syMsg').textContent = 'Измерений аппаратной функции ещё нет — сделайте их в панели выше';
    $('#syMsg').className = 'status status--warn';
    return;
  }
  /* Только измерения того прибора, которым снят выбранный спектр:
     чужая ширина здесь хуже, чем никакая. */
  const ds = dataSets[Number($('#syDs').value)];
  const dev = deviceOf(ds);
  const own = dev ? apparMeasurements.filter(m => m.device === dev) : apparMeasurements;

  if (!own.length){
    $('#syMsg').textContent = dev
      ? `Для прибора ${dev} измерений нет — есть только по другим спектрометрам, и брать их нельзя`
      : 'Нет подходящих измерений';
    $('#syMsg').className = 'status status--warn';
    return;
  }

  const mid = (Number($('#syFrom').value) + Number($('#syTo').value)) / 2;
  const best = Number.isFinite(mid)
    ? own.reduce((b,m) => Math.abs(m.lambda-mid) < Math.abs(b.lambda-mid) ? m : b)
    : own[own.length-1];
  $('#syFwhm').value = best.fwhm.toFixed(4);
  $('#syMsg').textContent = 'Взята ширина ' + best.fwhm.toFixed(3) + ' нм, измеренная на ' +
    best.lambda.toFixed(2) + ' нм' + (dev ? ' (' + dev + ')' : '') +
    (best.looksLikeHead ? ' — внимание: измерение помечено как кант, ширина завышена' : '');
  $('#syMsg').className = best.looksLikeHead ? 'status status--warn' : 'status';
}

/* Записать ширину, найденную подгонкой контура, как измерение прибора.

   Там, где изолированных атомных линий нет — а в ультрафиолете плазменного
   факела их обычно нет вовсе, — контур полосы остаётся единственным способом
   измерить аппаратную функцию по самим данным. Он даже чувствительнее
   одиночной линии: полоса складывается из сотен линий со случайными сдвигами
   внутри пикселя, и это даёт разрешение, недоступное при двух отсчётах на
   профиль. Проверено возвратом: вложенные 0.107 нм подгонка возвращает как
   0.110, то есть не занижает.

   Записываем отдельным видом измерения, чтобы в таблице было видно, что оно
   получено не по линии: у гауссова приближения к трапецеидальному приборному
   контуру ширина выходит на 10–15 % меньше истинной. */
function synthSaveFwhm(){
  const msg = $('#syMsg');
  if (!synthLastFit){
    msg.textContent = 'Сначала выполните подгонку';
    msg.className = 'status status--warn';
    return;
  }
  const r = synthLastFit;
  if (r.fixFwhm){
    msg.textContent = 'Ширина была закреплена — записывать нечего. Снимите галочку «закрепить» и подгоните заново';
    msg.className = 'status status--warn';
    return;
  }
  const ds = dataSets.find(d => d.name === r.dsName);
  apparMeasurements.push({
    lambda: (r.from + r.to) / 2,
    fwhm: r.fwhm,
    shape: r.shape === 'lorentz' ? 'лоренцева' : r.shape === 'voigt' ? 'фойгтова' : 'гауссова',
    points: null,
    ds: (r.label || r.dsName).split('/').pop(),
    device: deviceOf(ds),
    source: 'контур ' + r.systemName,
    asym: null,
    looksLikeHead: false,
  });
  apparMeasurements.sort((a, b) => a.lambda - b.lambda);
  apparSave();
  apparDrawTable();
  msg.textContent = `Записано: FWHM ${r.fwhm.toFixed(4)} нм на ${((r.from + r.to) / 2).toFixed(1)} нм, ` +
    `по контуру ${r.systemName}`;
  msg.className = 'status status--ok';
}

async function synthRunFit(){
  const msg = $('#syMsg');
  const out = $('#syResult');
  const btn = $('#syFit');

  const di = Number($('#syDs').value);
  const ds = dataSets[di];
  const system = $('#sySystem').value;
  const from = Number($('#syFrom').value);
  const to = Number($('#syTo').value);

  if (!ds){ msg.textContent = 'Нет открытого спектра'; msg.className = 'status status--error'; return; }
  if (!system){ msg.textContent = 'Не выбрана система'; msg.className = 'status status--error'; return; }
  if (!(to > from)){ msg.textContent = 'Задайте участок: от меньшего к большему'; msg.className = 'status status--error'; return; }

  /* Подгонке идут НЕсглаженные отсчёты (фон вычтен, если пользователь
     это включил). Скользящее среднее расширяет эффективную аппаратную
     функцию, а в подгонку идёт приборная — контур данных оказывается
     шире модели, и разница уходит прямо в температуру. Замерено на OH
     в DualUV: сглаживание окном 9 точек уронило T вращ с 4310 до 1953 К,
     то есть вдвое. Подгонка усредняет по всем точкам участка сама,
     сглаживание ей не нужно. */
  const fitY = ds.yEff || ds.y;

  const xs = [], ys = [];
  for (let i=0;i<ds.x.length;i++){
    if (ds.x[i] >= from && ds.x[i] <= to){ xs.push(ds.x[i]); ys.push(fitY[i]); }
  }
  if (xs.length < 20){
    msg.textContent = 'В участке всего ' + xs.length + ' точек — подгонять нечего';
    msg.className = 'status status--error';
    return;
  }

  btn.disabled = true;
  msg.textContent = 'Подгонка по ' + xs.length + ' точкам…';
  msg.className = 'status';
  out.innerHTML = '';

  let r;
  try {
    r = await window.synth.fit({
      system: system, from: from, to: to, xs: xs, ys: ys,
      fwhm: Number($('#syFwhm').value) || 0.1,
      fixFwhm: $('#syFixFwhm').checked,
      shape: $('#syShape').value,
      Trot: Number($('#syTrot').value) || 1000,
      Tvib: Number($('#syTvib').value) || 3000,
      alsoOneT: $('#syOneT').checked,
      profileUncertainty: apparProfileUncertainty((from + to)/2, deviceOf(ds), Number($('#syFwhm').value) || 0),
      /* Вторая система, если выбрана: тогда считается сумма, а не одна
         молекула. Ту же систему второй раз брать бессмысленно. */
      extraSystems: ($('#sySystem2') && $('#sySystem2').value && $('#sySystem2').value !== system)
        ? [$('#sySystem2').value] : [],
      twoRotational: !!($('#syTwoRot') && $('#syTwoRot').checked),
    });
  } catch(e){
    r = { ok:false, error: String(e && e.message || e) };
  }
  btn.disabled = false;

  if (!r || !r.ok){
    msg.textContent = 'Не удалось: ' + ((r && r.error) || 'неизвестная ошибка');
    msg.className = 'status status--error';
    synthFit = null;
    synthDrawPlot(null);
    redraw();
    return;
  }

  const res = r.result;
  msg.textContent = 'Готово: ' + res.calls + ' вычислений контура';
  msg.className = 'status status--ok';

  /* Сумма систем — отдельный вывод: температур несколько, и показывать
     их в графах, рассчитанных на одну молекулу, значит выдать чужое
     число за температуру выбранной системы. */
  if (res.mixture){
    /* В набор для отчёта не кладём сами: у ручной подгонки для этого есть
       кнопка, и молча копить в отчёт пробные окна — не то, чего ждут. */
    synthRememberMixture(res, ds, from, to, xs, ys);
    synthFit = { dsName: ds.name, xs: xs, model: res.model, label: res.systemName };
    synthDrawPlot({
      xs: xs, ys: ys,
      model: res.model, baseline: res.baseline,
      modelName: 'сумма систем',
      parts: res.parts,
      partNames: res.systems.map((sy, i) => synthComponentName(res, sy, i) + ': Tвращ ' + sy.Trot.toFixed(0) + ' К'),
    });
    synthRenderMixture(res, ds, from, to);
    redraw();
    return;
  }

  /* Найденные значения возвращаем в поля: следующая подгонка стартует
     оттуда, а «Показать контур» рисует именно то, что подобралось. */
  $('#syTrot').value = res.Trot.toFixed(0);
  $('#syTvib').value = res.Tvib.toFixed(0);

  synthFit = { dsName: ds.name, xs: xs, model: res.model, label: res.systemName };
  synthRemember(res, ds, from, to, xs, ys);
  synthDrawPlot({
    xs: xs, ys: ys,
    model: res.model, baseline: res.baseline, sticks: res.sticks,
    modelName: 'модель: Tвращ ' + res.Trot.toFixed(0) + ' К, Tкол ' + res.Tvib.toFixed(0) + ' К',
    modelOneT: res.oneT ? res.oneT.model : null,
    modelOneTName: res.oneT ? ('равновесная: T ' + res.oneT.Trot.toFixed(0) + ' К') : null,
  });
  synthRenderResult(res, ds, from, to);
  redraw();
}

/* Контур при заданных температурах, без подгонки.

   Нужен, чтобы увидеть синтетический спектр сам по себе и понять, как он
   отзывается на температуру. Подгонка отвечает «вот число», а этот режим
   позволяет покрутить температуру руками и увидеть, насколько контур
   вообще к ней чувствителен на этом участке. */
async function synthPreview(){
  const msg = $('#syMsg');
  const di = Number($('#syDs').value);
  const ds = dataSets[di];
  const system = $('#sySystem').value;
  const from = Number($('#syFrom').value);
  const to = Number($('#syTo').value);

  if (!ds){ msg.textContent = 'Нет открытого спектра'; msg.className = 'status status--error'; return; }
  if (!system){ msg.textContent = 'Не выбрана система'; msg.className = 'status status--error'; return; }
  if (!(to > from)){ msg.textContent = 'Задайте участок: от меньшего к большему'; msg.className = 'status status--error'; return; }

  // Несглаженные отсчёты — по той же причине, что и при подгонке:
  // сглаживание расширяет эффективную ширину приборного контура
  const fitY = ds.yEff || ds.y;

  const xs = [], ys = [];
  for (let i=0;i<ds.x.length;i++){
    if (ds.x[i] >= from && ds.x[i] <= to){ xs.push(ds.x[i]); ys.push(fitY[i]); }
  }
  if (xs.length < 20){ msg.textContent = 'В участке всего ' + xs.length + ' точек'; msg.className = 'status status--error'; return; }

  const Trot = Number($('#syTrot').value) || 1000;
  const Tvib = Number($('#syTvib').value) || 3000;

  let r;
  try {
    r = await window.synth.curve({
      system: system, from: from, to: to, xs: xs, ys: ys,
      Trot: Trot, Tvib: Tvib,
      fwhm: Number($('#syFwhm').value) || 0.1,
      shape: $('#syShape').value,
    });
  } catch(e){ r = { ok:false, error: String(e && e.message || e) }; }

  if (!r || !r.ok){
    msg.textContent = 'Не удалось: ' + ((r && r.error) || 'неизвестная ошибка');
    msg.className = 'status status--error';
    return;
  }

  msg.textContent = 'Контур при Tвращ ' + Trot + ' К, Tкол ' + Tvib + ' К — без подгонки';
  msg.className = 'status';
  synthFit = { dsName: ds.name, xs: xs, model: r.result.model, label: r.result.systemName };
  synthDrawPlot({
    xs: xs, ys: ys,
    model: r.result.model, baseline: r.result.baseline, sticks: r.result.sticks,
    modelName: 'контур: Tвращ ' + Trot + ' К, Tкол ' + Tvib + ' К',
  });
  redraw();
}


/* Источники списка линий — со ссылками, где они есть.

   По чьим данным посчитана температура, должно быть видно рядом с самой
   температурой, а не в чужом репозитории: списки линий собраны из работ
   других людей, и их авторы просят на себя ссылаться. Адрес открывается
   в системном браузере — обработчик в main.js. */
function sourceRef(src){
  return typeof src === 'string' ? src : (src && src.ref) || '';
}
function sourceHref(src){
  return typeof src === 'string' ? null : (src && src.url) || null;
}
function synthSourcesHtml(list){
  const items = (list || []).map(src => {
    const text = escHtml(sourceRef(src));
    const url = sourceHref(src);
    return url
      ? '<a href="' + escHtml(url) + '" target="_blank" rel="noreferrer">' + text + '</a>'
      : text;
  });
  return items.length ? items.join('; ') : '';
}

/* Оговорки, которых не видно по R².

   Два вопроса, на которые R² не отвечает: похожи ли остатки на шум и
   не выпадает ли одна из полос. Ответы считает synth.js, здесь только
   слова к ним. Текст один на все три места, где он показывается —
   панель, отчёт, помощник, — иначе они разойдутся уже через месяц. */
function synthQualityNotes(res){
  const out = [];

  const rs = res.residuals;
  if (rs && rs.zones && rs.zones.length){
    const z = rs.zones[0];
    const more = rs.zones.length - 1;
    const moreText = more === 0 ? ''
      : ' (и ещё ' + more + (more === 1 ? ' такой участок' : more < 5 ? ' таких участка' : ' таких участков') + ')';
    out.push('остатки не похожи на шум: на ' + z.from.toFixed(2) + '–' + z.to.toFixed(2) + ' нм ' +
      (z.dataAbove ? 'данные выше модели' : 'модель выше данных') + ' на ' + Math.abs(z.peak) +
      ' % высоты полосы' + moreText + '. Шум самого спектра ' + rs.noise +
      ' отсчётов, систематический след ' + rs.systematic + ' — он смещает температуру, ' +
      'но в указанную погрешность не входит');
  }

  const sy = res.systematics;
  if (sy && res.errors && res.errors.Trot != null && sy.Trot > res.errors.Trot){
    out.push('приборный профиль решает больше, чем разброс точек: он даёт ±' + sy.Trot +
      ' К против ±' + Math.round(res.errors.Trot) + ' К от шума. Точность температуры сейчас ' +
      'ограничена не спектром, а тем, что аппаратная функция известна приблизительно — ' +
      'снимите профиль линии лампы в этом же диапазоне и тем же режимом и закрепите ' +
      'не только ширину, но и форму');
  }
  if (sy && sy.prefers){
    out.push('пробный профиль «' + sy.prefers.label + '» (' + sy.prefers.shape + ', ' +
      sy.prefers.fwhm.toFixed(3) + ' нм) описывает участок заметно лучше используемого — ' +
      'невязка меньше в ' + (1/sy.prefers.ssrRatio).toFixed(1) + ' раза, температура при нём ' +
      sy.prefers.Trot + ' К. Брать его нельзя: форма аппаратной функции и температура ' +
      'обмениваются, и подгонка профиля по молекулярной полосе кончается тем, что оба числа ' +
      'подогнаны друг под друга. Это повод проверить, тем ли прибором и в том ли месте ' +
      'спектра измерялся профиль');
  }

  const bb = res.bandBalance;
  if (bb && !bb.consistent){
    const bad = bb.bands.filter(b => b.off);
    const many = bad.length > 1;
    out.push('полос' + (many ? 'ы ' : 'а ') + bad.map(b => 'v′=' + b.v).join(', ') +
      ' прос' + (many ? 'ят' : 'ит') + ' температуру, отличающуюся от остальных на ' +
      bad.map(b => (b.dTrot > 0 ? '+' : '') + b.dTrot + ' ± ' + b.err + ' К').join(', ') +
      ' — участок не описывается одной моделью. Так бывает при предиссоциации верхнего ' +
      'уровня, наложении чужой полосы или неверных силах линий в списке. Пока причина ' +
      'не названа, температура по этому окну — компромисс между полосами, и её ' +
      'погрешность занижена');
  }

  return out;
}

/* Систематика от приборного профиля — в словах.

   Печатать «3214 ± 151 К», когда переход от гауссовой аппаратной функции
   к фойгтовой двигает ответ на 250 К, значит выдавать за измеренное то,
   что на самом деле выбрано за прибор. Поэтому второе число идёт рядом
   с первым, а не прячется в оговорках. */
function synthSystematicsNote(res){
  const sy = res.systematics;
  if (!sy) return '';
  const d = res.diagnostics || {};
  const relErr = (v, e) => (e != null && v > 0 ? e / v : Infinity);
  /* Величину, которую участок не определяет, в оценку не выносим:
     у неё и центрального значения нет, а «± столько-то К» рядом с
     несуществующим числом выглядит как измерение. */
  const rotOk = d.rotDetermined && relErr(res.Trot, res.errors.Trot) < 0.3;
  const vibOk = d.vibDetermined && relErr(res.Tvib, res.errors.Tvib) < 0.3;
  const main = [
    rotOk ? 'T вращательная ±' + sy.Trot + ' К' : null,
    vibOk ? 'T колебательная ±' + sy.Tvib + ' К' : null,
  ].filter(Boolean).join(', ');
  if (!main) return '';
  const parts = [];
  if (sy.byFwhm && sy.byFwhm.Trot) parts.push('ширина ±' + sy.fwhmSigma + ' нм даёт ±' + sy.byFwhm.Trot + ' К');
  if (sy.byShape && sy.byShape.Trot) parts.push('форма профиля — ±' + sy.byShape.Trot + ' К');
  return 'Цена незнания приборного профиля: ' + main +
    (parts.length ? ' (' + parts.join(', ') + ')' : '') +
    (sy.source ? '. Границы взяты из измерений: ' + sy.source : '') + '.';
}

/* Что сделала поправка на предиссоциацию. Не оговорка, а пояснение:
   часть линий в модель не вошла, и об этом надо сказать прямо. */
function synthPredissociationNote(res){
  const pre = res.predissociation;
  if (!pre) return '';
  const limits = Object.keys(pre.maxJ || {})
    .map(v => 'v′=' + v + ' выше J′ = ' + pre.maxJ[v]).join(', ');
  const loss = (res.diagnostics || {}).predissociationLoss;
  const cite = pre.sourceUrl
    ? '<a href="' + escHtml(pre.sourceUrl) + '" target="_blank" rel="noreferrer">' + escHtml(pre.source) + '</a>'
    : escHtml(pre.source);
  return 'Учтена предиссоциация ' + pre.state + ': уровни ' + limits +
    ' разваливаются раньше, чем излучают, и в модель не входят (' + cite + ')' +
    (loss && loss.share > 0.005
      ? '; на этом участке они дали бы ' + (100 * loss.share).toFixed(0) + ' % интенсивности'
      : '') + '.';
}

/* Полный снимок подгонки — всё, что нужно рисунку и таблице отчёта.
   Держим отдельно от synthFit: тот нужен лишь для наложения на график
   и намеренно лёгкий, а здесь данные, модель и все оговорки. */
let synthLastFit = null;

function synthRemember(res, ds, from, to, xs, ys){
  const d = res.diagnostics || {};
  const relErr = (v, e) => (e != null && v > 0 ? e / v : Infinity);
  synthLastFit = {
    dsName: ds.name,
    label: reportShort(ds.name),
    system: $('#sySystem').value,
    systemName: res.systemName,
    from, to,
    xs: xs.slice(), ys: ys.slice(),
    model: res.model.slice(),
    baseline: (res.baseline || []).slice(),
    fine: res.fine || null,            // модель на мелкой сетке — для рисунка
    modelOneT: res.oneT ? res.oneT.model.slice() : null,
    oneT: res.oneT ? { Trot: res.oneT.Trot, r2: res.oneT.r2 } : null,
    ssrGain: res.oneT ? (1 - res.ssr / res.oneT.ssr) * 100 : 0,
    Trot: res.Trot, Tvib: res.Tvib,
    errTrot: res.errors.Trot, errTvib: res.errors.Tvib,
    rotOk: !!(d.rotDetermined && relErr(res.Trot, res.errors.Trot) < 0.3),
    vibOk: !!(d.vibDetermined && relErr(res.Tvib, res.errors.Tvib) < 0.3),
    rotWhy: synthWhyNot(d.rotDetermined, res.Trot, res.errors.Trot, null),
    vibWhy: synthWhyNot(d.vibDetermined, res.Tvib, res.errors.Tvib, null),
    fwhm: res.fwhm, fixFwhm: $('#syFixFwhm').checked, shape: res.shape,
    shift: res.shift, r2: res.r2, rms: res.rms,
    lineCount: res.lineCount,
    specificity: res.specificity || null,
    sources: res.sources || null,
    qualityNotes: synthQualityNotes(res),
    predissociationNote: synthPredissociationNote(res),
    systematicsNote: synthSystematicsNote(res),
    systematics: res.systematics || null,
    shapeElements: res.shape_elements,
    when: new Date().toISOString(),
  };
}

/* Снимок подгонки-смеси для отчёта.

   Держим в том же наборе, что и одиночные: отчёт по серии часто смешанный —
   часть окон разбирается одной системой, часть суммой, и разводить их
   по разным спискам значило бы заставлять человека собирать отчёт дважды.
   Отличается снимок полем systems (их несколько) и parts (вклад каждой). */
function synthRememberMixture(res, ds, from, to, xs, ys){
  const relErr = (v, e) => (e != null && v > 0 ? e / v : Infinity);
  synthLastFit = {
    mixture: true,
    dsName: ds.name,
    label: reportShort(ds.name),
    system: res.systems.map(sy => sy.system).join('+'),
    systemName: res.systemName,
    from, to,
    xs: xs.slice(), ys: ys.slice(),
    model: res.model.slice(),
    baseline: (res.baseline || []).slice(),
    parts: (res.parts || []).map(p => p.slice()),
    twoRotational: !!res.twoRotational,
    sources: res.systems.reduce((acc, sy) => acc.concat(sy.sources || []), []),
    systems: res.systems.map((sy, i) => {
      const d = sy.diagnostics || {};
      return {
        name: synthComponentName(res, sy, i), system: sy.system,
        Trot: sy.Trot, Tvib: sy.Tvib,
        errTrot: sy.errors.Trot, errTvib: sy.errors.Tvib,
        share: sy.share,
        rotOk: !!(d.rotDetermined && relErr(sy.Trot, sy.errors.Trot) < 0.3 && sy.share > 0.1),
        vibOk: !!(d.vibDetermined && relErr(sy.Tvib, sy.errors.Tvib) < 0.3 && sy.share > 0.1),
        rotWhy: synthWhyNot(d.rotDetermined, sy.Trot, sy.errors.Trot, sy.share),
        vibWhy: synthWhyNot(d.vibDetermined, sy.Tvib, sy.errors.Tvib, sy.share),
        predissociationNote: sy.predissociation
          ? 'предиссоциация ' + sy.predissociation.state + ' учтена'
          : null,
      };
    }),
    solo: res.solo || null,
    gainPct: res.gainPct,
    equilibrium: res.equilibrium || null,
    fwhm: res.fwhm, fixFwhm: $('#syFixFwhm').checked, shape: res.shape,
    shift: res.shift, r2: res.r2, rms: res.rms,
    lineCount: res.lineCount,
    residuals: res.residuals || null,
    qualityNotes: synthMixtureNotes(res),
    when: new Date().toISOString(),
  };
}

/* Вывод для суммы систем.

   Главное здесь — доля каждой системы в окне. Подгонка вернёт температуру
   и той молекуле, которой в участке почти нет: формально амплитуда
   положительна, а держится она на нескольких процентах интенсивности,
   и температура при ней означает не больше, чем случайное число. */
/* Подпись компоненты. Когда одна молекула разбита на вращательные части,
   две строки с одинаковым именем читаются как две молекулы — поэтому
   холодную и горячую называем прямо. */
function synthComponentName(res, sy, i){
  if (!res.twoRotational || i > 1) return sy.name;
  const other = res.systems[i === 0 ? 1 : 0];
  if (!other || other.system !== sy.system) return sy.name;
  /* «Холодная» и «горячая» — только когда определены обе. Выше по потоку
     факела холодная доля уходит в ноль, подгонка отдаёт ей случайную
     температуру, и сравнение с ней переворачивало имена: на −20 мм
     «холодной» называлась компонента в 4195 K. Определённость — те же
     условия, что у rotOk в отчёте: T определена участком, погрешность
     меньше 30 %, доля в окне больше 10 %. */
  const ok = (s) => {
    const d = s.diagnostics || {}, e = s.errors && s.errors.Trot;
    return !!(d.rotDetermined && e != null && s.Trot > 0 && e / s.Trot < 0.3 && s.share > 0.1);
  };
  const a = ok(sy), b = ok(other);
  /* Определилась одна из двух — значит, распределение описывается одной
     температурой, и называть её «первой» или «одной из» незачем: это и есть
     ответ по системе. Напарница в модели осталась и рисуется, но названа
     без номера — «вторая» без «первой» читалась как пропуск. */
  if (a && !b) return sy.name;
  if (!a && b) return sy.name + ', добавочная компонента модели';
  return sy.name + (sy.Trot <= other.Trot ? ', холодная' : ', горячая');
}

/* Оговорки к подгонке смеси — одни и те же для панели, отчёта и помощника.

   Главная из них про холодную компоненту. Одна и та же среда не может
   дать двум молекулам вращательные температуры, различающиеся в разы:
   если у OH нашлась холодная часть, а N₂ в том же окне показывает втрое
   больше, значит холодный радикал светит не оттуда же. Обычная причина —
   интегрирование по лучу зрения: луч проходит и через горячее ядро,
   и через холодную зону смешения.

   Почему в холодной зоне виден OH и не виден N₂: у N₂(C) порог
   возбуждения 11 эВ, такую энергию дают только быстрые электроны, а их
   вне разряда нет. OH(A) лежит на 4 эВ и рождается ещё и химически —
   тройной рекомбинацией H + O + M, которая идёт и в холодном газе.
   Проверено на факеле: холодного N₂ в спектре не больше 2–3 % (при 10 %
   невязка растёт на треть), тогда как холодного OH — четверть окна.

   Самопоглощение эту картину не объясняет: оно ослабляет линии с малыми
   N″, то есть съедает как раз холодную часть и завышает температуру.
   На спектрах факела его признака нет — остаток в местах, где преобладает
   P-ветвь, не отличается от R-ветви больше чем на 0.3 % высоты. */
function synthMixtureNotes(res){
  const out = [];
  const esc = (t) => escHtml(String(t));

  if (res.twoRotational && res.systems.length >= 2){
    const [a, b] = res.systems;
    const small = Math.min(a.share, b.share);
    const apart = Math.abs(a.Trot - b.Trot);
    const err = (a.errors.Trot || 0) + (b.errors.Trot || 0);
    if (small < 0.1){
      out.push('вторая вращательная компонента набрала всего ' + (100 * small).toFixed(0) +
        ' % окна — на таком вкладе разделение на холодную и горячую части ничего не значит');
    } else if (apart < 2 * err || apart < 0.2 * Math.max(a.Trot, b.Trot)){
      out.push('вращательные компоненты отличаются на ' + apart.toFixed(0) +
        ' К при погрешностях ±' + Math.round(err / 2) + ' К — это одна температура, ' +
        'а не две: разделение не подтверждается');
    }
    if (res.gainPct != null && res.gainPct < 5){
      out.push('разделение на две вращательные компоненты убирает лишь ' + res.gainPct.toFixed(0) +
        ' % невязки — в этом окне распределение похоже на тепловое');
    }

    /* Колебательное возбуждение компонент. Разница между ними — довод
       за разное происхождение групп; её отсутствие ни о чём не говорит,
       если T_кол вообще не определяется этим окном. */
    const vibOkOf = (sy) => {
      const d = sy.diagnostics || {};
      return !!(d.vibDetermined && sy.errors.Tvib != null && sy.Tvib > 0 &&
        sy.errors.Tvib / sy.Tvib < 0.3 && sy.share > 0.1);
    };
    if (vibOkOf(a) && vibOkOf(b)){
      const dv = Math.abs(a.Tvib - b.Tvib);
      const ev = (a.errors.Tvib || 0) + (b.errors.Tvib || 0);
      const hotter = a.Tvib >= b.Tvib ? a : b;
      const colder = a.Tvib >= b.Tvib ? b : a;
      if (dv > 2 * ev){
        out.push('колебательные температуры компонент разошлись: ' + Math.round(colder.Tvib) +
          ' и ' + Math.round(hotter.Tvib) + ' К. Это довод за то, что группы разного ' +
          'происхождения — горячая приходит возбуждённой и колебательно, то есть родилась ' +
          'при развале родительской молекулы, а не набралась из термализованных');
      }
    }

    /* Холодная компонента против другой молекулы в том же окне. */
    const cold = a.Trot <= b.Trot ? a : b;
    const other = res.systems.slice(2).filter(sy => sy.share > 0.1)
      .sort((x, y) => y.share - x.share)[0];
    if (other && cold.share > 0.1 && other.Trot > 2 * cold.Trot){
      out.push('холодная компонента ' + esc(cold.name) + ' (' + cold.Trot.toFixed(0) + ' К) втрое ниже, ' +
        'чем ' + esc(other.name) + ' в том же окне (' + other.Trot.toFixed(0) + ' К). Одна среда не даёт ' +
        'двум молекулам таких разных вращательных температур — похоже, холодная часть светит ' +
        'из другой зоны по лучу зрения, например из холодной оболочки струи. Такую зону видно ' +
        'в OH и не видно в N₂: у N₂(C) порог возбуждения 11 эВ и вне разряда его не возбудить, ' +
        'а OH(A) лежит на 4 эВ и рождается ещё и химически, тройной рекомбинацией H + O + M. ' +
        'Считать эту температуру температурой газа нельзя — это температура той зоны, ' +
        'откуда пришёл холодный радикал');
    }
  }

  for (const sy of res.systems){
    if (sy.share < 0.1){
      out.push('системы ' + esc(sy.name) + ' в окне почти нет (' + (100 * sy.share).toFixed(0) +
        ' %): её температура держится на нескольких процентах интенсивности, верить ей нельзя. ' +
        'Либо возьмите участок, где она светит, либо считайте одну систему');
    }
  }
  if (!res.twoRotational && res.gainPct != null && res.gainPct < 5){
    out.push('вторая система убирает всего ' + res.gainPct.toFixed(0) +
      ' % невязки — в этом окне она, похоже, не нужна: лишняя модель добавляет степени свободы ' +
      'и размывает температуру первой');
  }

  const eq = res.equilibrium;
  if (eq && eq.gainPct != null){
    if (eq.gainPct < 0){
      out.push('равновесная модель описывает участок ЛУЧШЕ двухтемпературной, чего быть не может: ' +
        'она в неё вложена. Значит подгонка не сошлась — повторите её или сузьте окно');
    } else if (eq.gainPct < 3){
      out.push('двухтемпературная модель выигрывает у равновесной всего ' + eq.gainPct.toFixed(1) +
        ' % невязки: расхождение T_кол и T_вращ этим участком не доказывается');
    }
  }

  if (res.residuals && res.residuals.zones && res.residuals.zones.length){
    const z = res.residuals.zones[0];
    out.push('остатки не похожи на шум: на ' + z.from.toFixed(2) + '–' + z.to.toFixed(2) + ' нм ' +
      (z.dataAbove ? 'данные выше модели' : 'модель выше данных') + ' на ' + Math.abs(z.peak) +
      ' % высоты — возможно, в участке светит что-то третье');
  }
  out.push('погрешности учитывают только разброс точек; систематика в них не входит');
  return out;
}

function synthRenderMixture(res, ds, from, to){
  const relErr = (v, e) => (e != null && v > 0 ? e/v : Infinity);
  const rows = res.systems.map((sy, i) => {
    const d = sy.diagnostics || {};
    const rotOk = d.rotDetermined && relErr(sy.Trot, sy.errors.Trot) < 0.3 && sy.share > 0.1;
    const vibOk = d.vibDetermined && relErr(sy.Tvib, sy.errors.Tvib) < 0.3 && sy.share > 0.1;
    const val = (ok, v, e) => ok
      ? '<b>' + v.toFixed(0) + '</b> ± ' + (e != null ? e.toFixed(0) : '?') + ' К'
      : '<span class="status status--warn">не определена</span>' +
        '<span class="hint"> (подгонка дала ' + v.toFixed(0) + ' К)</span>';
    return '<tr><td>' + escHtml(synthComponentName(res, sy, i)) + '<span class="hint"> — ' +
      (100 * sy.share).toFixed(0) + ' % окна</span></td>' +
      '<td class="r">T вращ ' + val(rotOk, sy.Trot, sy.errors.Trot) +
      '<br>T кол ' + val(vibOk, sy.Tvib, sy.errors.Tvib) + '</td></tr>';
  }).join('');

  const warn = synthMixtureNotes(res);

  $('#syResult').innerHTML =
    '<div class="tbl-wrap"><table class="tbl"><tbody>' + rows +
    '<tr><td>Аппаратная FWHM</td><td class="r">' + res.fwhm.toFixed(3) + ' нм' +
      ($('#syFixFwhm').checked ? ' (закреплена)' : '') + ', ' +
      (res.shape === 'lorentz' ? 'лоренцева' : res.shape === 'voigt' ? 'фойгтова' : 'гауссова') + '</td></tr>' +
    '<tr><td>Сдвиг шкалы</td><td class="r">' + res.shift.toFixed(3) + ' нм</td></tr>' +
    '<tr><td>Согласие</td><td class="r">R² = ' + res.r2.toFixed(4) + ', СКО остатков ' + res.rms.toFixed(1) + '</td></tr>' +
    (res.equilibrium
      ? '<tr><td>Равновесная модель</td><td class="r">T_кол = T_вращ: ' +
        res.equilibrium.systems.map(sy => escHtml(sy.name) + ' ' + sy.T.toFixed(0) + ' К').join(', ') +
        ', R² = ' + res.equilibrium.r2.toFixed(4) +
        '<span class="hint"> — двухтемпературная выигрывает ' + res.equilibrium.gainPct.toFixed(1) +
        ' % невязки</span></td></tr>'
      : '') +
    (res.solo
      ? '<tr><td>' + escHtml(res.solo.label || ('Одна ' + res.systems[0].name)) + '</td><td class="r">R² = ' + res.solo.r2.toFixed(4) +
        ', T вращ ' + res.solo.Trot.toFixed(0) + ' К<span class="hint"> — сумма систем убирает ' +
        (res.gainPct != null ? res.gainPct.toFixed(0) : '?') + ' % невязки</span></td></tr>'
      : '') +
    '</tbody></table></div>' +
    '<div class="hint" style="margin-top:var(--s-2)">' +
      escHtml(res.systemName) + ': ' + res.lineCount + ' линий в окне ' +
      from.toFixed(1) + '–' + to.toFixed(1) + ' нм по спектру «' + escHtml(ds.name) + '».<br>' +
      (() => {
        /* У систем источники свои; одинаковые не повторяем. */
        const seen = new Set();
        const all = [];
        for (const sy of res.systems) {
          for (const src of (sy.sources || [])) {
            const key = sourceRef(src);
            if (seen.has(key)) continue;
            seen.add(key);
            all.push(src);
          }
        }
        return all.length ? 'Списки линий по работам: ' + synthSourcesHtml(all) + '.<br>' : '';
      })() +
      (res.twoRotational
        ? 'Вращательное распределение разбито на холодную и горячую части: у молекулы, ' +
          'рождающейся не термически, оно одной температурой не описывается. Колебательная ' +
          'температура у каждой части своя: группы разного происхождения — холодная ' +
          'набирается из уже термализованных молекул, горячая рождается при развале ' +
          'родительской и приходит возбуждённой колебательно тоже.'
        : 'Температуры у систем свои, аппаратная функция и сдвиг общие — прибор один. ' +
          'Расхождение между молекулами не ошибка подгонки: OH(A) в разрядах часто ' +
          'заселён нетепловым образом, и по нему получается своя температура.') +
    '</div>' +
    '<ul class="hint" style="margin-top:var(--s-2);padding-left:1.1em">' +
      warn.map(w => '<li>' + w + '</li>').join('') +
    '</ul>';
}

/* Вывод результата.

   Величина, которую участок не определяет, не должна выглядеть как
   измеренная: подгонка возвращает четыре числа всегда, независимо
   от того, есть ли в данных сведения о каждом. */
function synthRenderResult(r, ds, from, to){
  const d = r.diagnostics || {};
  const relErr = (v,e) => (e != null && v > 0 ? e/v : Infinity);
  const rotOk = d.rotDetermined && relErr(r.Trot, r.errors.Trot) < 0.3;
  const vibOk = d.vibDetermined && relErr(r.Tvib, r.errors.Tvib) < 0.3;

  const val = (ok, v, e, unit) => ok
    ? '<b>' + v.toFixed(0) + '</b> ± ' + (e != null ? e.toFixed(0) : '?') + ' ' + unit
    : '<span class="status status--warn">не определена этим участком</span>' +
      '<span class="hint"> (подгонка дала ' + v.toFixed(0) + ' ' + unit + ')</span>';

  const shares = (d.vibShare || []).filter(v => v.share > 0.005)
    .map(v => 'v′=' + v.v + ': ' + (v.share*100).toFixed(0) + '%').join(', ');

  const warn = [];
  /* Специфичность важнее R²: высокий R² на неразрешённой полосе ничего
     не доказывает, если чужая молекула ложится не хуже. Поэтому эта
     оговорка идёт первой. */
  const sp = r.specificity;
  if (sp && !sp.specific){
    warn.push('<b>участок не различает молекулы</b>: чужая модель ' + sp.rival_name +
      ' описывает его не хуже (R² ' + sp.rival_r2.toFixed(3) + ' против ' + r.r2.toFixed(3) +
      '). Температура относится не к этой системе, а к чему угодно, что тут светит. ' +
      'Сначала попробуйте расширить окно: сейчас в нём ' +
      (r.shape_elements != null ? r.shape_elements : '?') +
      ' элементов формы (ширина окна, делённая на аппаратную функцию), различать ' +
      'молекулы удаётся от десяти. Если и после расширения не различает — в окне ' +
      'смесь систем, и при такой аппаратной функции разделить её нечем');
  }
  if (r.r2 < 0.95) warn.push('R² = ' + r.r2.toFixed(3) + ' — модель описывает участок плохо, температуре верить нельзя');
  if (Math.abs(r.shift) > 0.05) warn.push('сдвиг шкалы ' + r.shift.toFixed(3) + ' нм великоват — проверьте калибровку длин волн');
  if (!$('#syFixFwhm').checked) warn.push('ширина подбиралась вместе с температурой, они обмениваются: узкая полоса при высокой T похожа на широкую при низкой');
  for (const note of synthQualityNotes(r)) warn.push(note);
  if ($('#sySystem').value === 'OHAX') warn.push('вращательное распределение OH(A) в разрядах часто нетепловое — если рядом есть полоса N₂ C–B, сверьте по ней');
  warn.push('погрешность учитывает только разброс точек; систематика в неё не входит и на проверке занижала разброс примерно вдвое');

  const rows =
    '<tr><td>T вращательная</td><td class="r">' + val(rotOk, r.Trot, r.errors.Trot, 'К') + '</td></tr>' +
    '<tr><td>T колебательная</td><td class="r">' + val(vibOk, r.Tvib, r.errors.Tvib, 'К') + '</td></tr>' +
    '<tr><td>Аппаратная FWHM</td><td class="r">' + r.fwhm.toFixed(3) + ' нм' +
      ($('#syFixFwhm').checked ? ' (закреплена)' : '') + ', ' +
      (r.shape === 'lorentz' ? 'лоренцева' : r.shape === 'voigt' ? 'фойгтова' : 'гауссова') + '</td></tr>' +
    '<tr><td>Сдвиг шкалы</td><td class="r">' + r.shift.toFixed(3) + ' ± ' +
      (r.errors.shift != null ? r.errors.shift.toFixed(3) : '?') + ' нм</td></tr>' +
    '<tr><td>Согласие</td><td class="r">R² = ' + r.r2.toFixed(4) +
      ', СКО остатков ' + r.rms.toFixed(1) + '</td></tr>' +
    (r.systematics && (rotOk || vibOk)
      ? '<tr><td>Цена профиля</td><td class="r">' +
        [rotOk ? 'T вращ ± ' + r.systematics.Trot + ' К' : null,
         vibOk ? 'T кол ± ' + r.systematics.Tvib + ' К' : null].filter(Boolean).join(', ') +
        '<span class="hint"> — насколько уезжает ответ, если аппаратную функцию взять в пределах ' +
        'того, что о ней известно</span></td></tr>'
      : '') +
    (sp
      ? '<tr><td>Различает ли молекулы</td><td class="r">' +
        (sp.specific
          ? '<b>да</b>, запас ΔR² = ' + sp.margin.toFixed(3) + ' над ' + sp.rival_name
          : '<span class="status status--warn">нет</span>' +
            '<span class="hint"> — ' + sp.rival_name + ' описывает не хуже (ΔR² = ' +
            sp.margin.toFixed(3) + ')</span>') +
        '</td></tr>'
      : '') +
    (r.shape_elements != null
      ? '<tr><td>Элементов формы в окне</td><td class="r">' + r.shape_elements +
        '<span class="hint"> (ширина окна / аппаратная функция; ниже 10 молекулы неразличимы)</span></td></tr>'
      : '');

  $('#syResult').innerHTML =
    '<div class="tbl-wrap"><table class="tbl"><tbody>' + rows + '</tbody></table></div>' +
    '<div class="hint" style="margin-top:var(--s-2)">' +
      r.systemName + ': ' + r.lineCount + ' линий в окне ' + from.toFixed(1) + '–' + to.toFixed(1) +
      ' нм по спектру «' + ds.name + '».<br>' +
      'Вклад колебательных уровней — ' + (shares || '—') + '. ' +
      'Размах вращательных энергий ' + (d.rotSpreadCm != null ? d.rotSpreadCm.toFixed(0) : '?') +
      ' см⁻¹ = ' + (d.rotLever != null ? d.rotLever.toFixed(2) : '?') + '·kT.' +
      (!d.vibDetermined ? '<br>Светит практически один колебательный уровень — соотносить не с чем: T колебательную даёт только окно с полосами разных v′.' : '') +
      (!d.rotDetermined ? '<br>Плечо по энергии короткое: наклон задаётся шумом, а не температурой.' : '') +
      (r.sources && r.sources.length
        ? '<br>Список линий по работам: ' + synthSourcesHtml(r.sources) + '.'
        : '') +
      (r.predissociation ? '<br>' + synthPredissociationNote(r) : '') +
      (r.systematics ? '<br>' + synthSystematicsNote(r) : '') +
      (r.residuals && r.residuals.noiseLike
        ? '<br>Остатки похожи на шум спектра (' + r.residuals.noise + ' отсчётов): систематического следа не видно.'
        : '') +
    '</div>' +
    '<ul class="hint" style="margin-top:var(--s-2);padding-left:1.1em">' +
      warn.map(w => '<li>' + w + '</li>').join('') +
    '</ul>';
}

/* График сравнения: измеренное, модель, остатки.

   Оформление намеренно как в статьях по оптической эмиссионной
   спектроскопии: измеренный спектр чёрной сплошной, модели цветными
   штриховыми, ось интенсивности в произвольных единицах. Такую картинку
   можно вставить в текст, не перерисовывая.

   Панель остатков снизу — не украшение. Согласие контуров на глаз
   обманчиво: две кривые, отличающиеся на 5 %, выглядят совпавшими,
   а остатки показывают, где именно модель врёт и систематически ли. */
let synthLastPlot = null;

function synthDrawPlot(state){
  synthLastPlot = state;
  const div = $('#syPlot');
  if (!div) return;
  if (!state || !state.xs || !state.xs.length){ div.style.display = 'none'; return; }
  div.style.display = '';

  const ax = {
    gridcolor: cssVar('--rule-2', '#dde4e8'),
    linecolor: cssVar('--rule-strong', '#7a8891'),
    zerolinecolor: cssVar('--rule', '#ccd5da'),
    ticks: 'outside',
  };
  const ink = cssVar('--ink', '#1b2429');

  const traces = [];

  /* Палочки отдельных линий — под кривыми, чтобы не спорить с ними
     за внимание. Рисуем одной ломаной с разрывами: сотни отдельных
     следов Plotly рисует заметно медленнее. */
  if (state.sticks && state.sticks.length && $('#sySticks').checked){
    const span = Math.max(...state.model) - Math.min(...state.baseline || [0]);
    const sx = [], sy = [];
    for (const s of state.sticks){
      const b = synthBaselineAt(state, s.air);
      sx.push(s.air, s.air, NaN);
      sy.push(b, b + s.rel * span * 0.55, NaN);
    }
    traces.push({
      type: 'scatter', x: sx, y: sy, mode: 'lines', name: 'линии',
      line: { width: 1, color: cssVar('--ink-3', '#8a969d') },
      hoverinfo: 'skip', showlegend: true,
    });
  }

  traces.push({
    type: 'scatter', x: state.xs, y: state.ys, mode: 'lines',
    name: 'измеренный спектр',
    line: { width: 2.2, color: ink },
  });

  if (state.model){
    traces.push({
      type: 'scatter', x: state.xs, y: state.model, mode: 'lines',
      name: state.modelName || 'модель',
      line: { width: 1.6, color: '#1a8f4c', dash: 'dash' },
    });
  }
  if (state.modelOneT){
    traces.push({
      type: 'scatter', x: state.xs, y: state.modelOneT, mode: 'lines',
      name: state.modelOneTName || 'равновесная модель',
      line: { width: 1.6, color: '#d0342c', dash: 'dash' },
    });
  }

  /* Вклады отдельных систем. Без них сумма выглядит как одна кривая,
     и не видно, чья это полоса — а весь смысл наложения в том, чтобы
     это было видно. */
  if (state.parts && state.parts.length){
    const colors = ['#d0342c', '#2b6cb0', '#a26a00'];
    state.parts.forEach((p, i) => {
      traces.push({
        type: 'scatter', x: state.xs, y: p, mode: 'lines',
        name: (state.partNames && state.partNames[i]) || ('система ' + (i + 1)),
        line: { width: 1.2, color: colors[i % colors.length], dash: 'dot' },
      });
    });
  }

  // Остатки на своей оси снизу
  if (state.model){
    const res = state.xs.map((_, i) => state.ys[i] - state.model[i]);
    traces.push({
      type: 'scatter', x: state.xs, y: res, mode: 'lines',
      name: 'остаток', xaxis: 'x', yaxis: 'y2',
      line: { width: 1, color: '#1a8f4c' },
    });
    if (state.modelOneT){
      const res1 = state.xs.map((_, i) => state.ys[i] - state.modelOneT[i]);
      traces.push({
        type: 'scatter', x: state.xs, y: res1, mode: 'lines',
        name: 'остаток равновесной', xaxis: 'x', yaxis: 'y2',
        line: { width: 1, color: '#d0342c' }, showlegend: false,
      });
    }
  }

  Plotly.react(div, traces, {
    margin: { l: 62, r: 16, t: 10, b: 48 },
    paper_bgcolor: 'rgba(0,0,0,0)',
    plot_bgcolor: 'rgba(0,0,0,0)',
    font: { family: 'IBM Plex Sans, system-ui, sans-serif', color: cssVar('--ink-2', '#4a5761') },
    xaxis: { title: { text: 'Длина волны, нм', standoff: 8 }, domain: [0, 1], ...ax },
    yaxis: { title: { text: 'Интенсивность, отсч.', standoff: 10 }, domain: [0.30, 1], ...ax },
    yaxis2: { title: { text: 'остаток', standoff: 10 }, domain: [0, 0.21], ...ax },
    legend: { orientation: 'h', y: 1.02, yanchor: 'bottom', x: 0, font: { size: 12 } },
    hovermode: 'x unified',
    /* Как в основном окне: левой кнопкой двигаем, правой меняем масштаб.
       uirevision привязан к участку — при перерисовке (включили палочки,
       пришёл ответ подгонки) вид сохраняется, а на новом участке
       сбрасывается сам. */
    dragmode: 'pan',
    uirevision: state.xs[0] + ':' + state.xs[state.xs.length - 1],
  }, { displaylogo: false, responsive: true });
}

/* Фон в точке — палочки надо ставить от него, а не от нуля: под полосой
   лежит континуум, и линии, растущие от нуля, выглядели бы утопленными. */
function synthBaselineAt(state, w){
  const b = state.baseline;
  if (!b || !b.length) return 0;
  const xs = state.xs;
  if (w <= xs[0]) return b[0];
  if (w >= xs[xs.length-1]) return b[b.length-1];
  let lo = 0, hi = xs.length - 1;
  while (hi - lo > 1){ const m = (lo + hi) >> 1; if (xs[m] <= w) lo = m; else hi = m; }
  const t = (w - xs[lo]) / (xs[hi] - xs[lo] || 1);
  return b[lo] * (1 - t) + b[hi] * t;
}

/* ===== Отчёт по температуре =====

   Рисунок собирается по правилам, принятым в статьях по оптической
   эмиссионной спектроскопии, и по прямым указаниям научного руководителя:

     - континуум («полка») вычтен. Подгонка ищет его одновременно с контуром
       как наклонную прямую; на рисунок идёт разность с ней, поэтому кривая
       начинается от нуля, а не висит на подложке;
     - измеренный спектр — точками, модель — линией. Так виднее, где модель
       проходит между точками, а где мимо них;
     - Tвращ и Tкол подписаны прямо на поле рисунка, а не только в тексте;
     - несколько условий идут отдельными рисунками с общей таблицей чисел.

   Ось интенсивности после вычитания континуума и нормировки — в
   относительных единицах: абсолютные отсчёты зависят от экспозиции
   и сравнивать их между условиями нельзя. */

let synthRuns = [];   // отложенные результаты: по одному на условие

const SY_AXIS = {
  ru: { x: 'Длина волны, нм', y: 'Интенсивность, отн. ед.',
        exp: 'эксперимент', two: 'модель', one: 'равновесная модель' },
  en: { x: 'Wavelength (nm)', y: 'Intensity (arb. units)',
        exp: 'experiment', two: 'model', one: 'one-temperature model' },
};

function syLang(){ const s = $('#syAxisLang'); return (s && s.value === 'en') ? 'en' : 'ru'; }

/* Отложить текущий результат. Один и тот же спектр с тем же окном
   заменяется, а не копится: повторная подгонка после уточнения ширины —
   это исправление, а не новое условие. */
/* Положить условие в набор для отчёта.

   Ключ — спектр, система и окно: повторная подгонка того же места после
   уточнения ширины заменяет прежнюю запись, а не добавляет вторую. Разные
   спектры серии и разные окна остаются отдельными условиями — именно они
   и составляют отчёт «по высоте факела». */
function synthCollect(run){
  if (!run) return null;
  const key = run.dsName + '|' + run.system + '|' + run.from + '|' + run.to;
  const i = synthRuns.findIndex(v => v.key === key);
  if (i >= 0) synthRuns[i] = { ...run, key };
  else synthRuns.push({ ...run, key });
  synthDrawRuns();
  return { count: synthRuns.length, replaced: i >= 0 };
}

function synthAddRun(){
  if (!synthLastFit){
    $('#syRunsMsg').textContent = 'Сначала выполните подгонку';
    $('#syRunsMsg').className = 'status status--warn';
    return;
  }
  const r = synthCollect(synthLastFit);
  $('#syRunsMsg').textContent = `В отчёте условий: ${r.count}`;
  $('#syRunsMsg').className = 'status status--ok';
}

function synthDrawRuns(){
  const host = $('#syRuns');
  if (!host) return;
  if (!synthRuns.length){ host.innerHTML = ''; return; }

  /* У смеси температура не одна: пишем их через перевод строки с именем
     молекулы, иначе в графе «Tвращ» окажется неизвестно чьё число. */
  const rotCell = (r) => r.mixture
    ? r.systems.map(sy => escHtml(sy.name) + ' ' + (sy.rotOk ? Math.round(sy.Trot) : '—')).join('<br>')
    : (r.rotOk ? Math.round(r.Trot) + ' ± ' + Math.round(r.errTrot) : '—');
  const vibCell = (r) => r.mixture
    ? r.systems.map(sy => sy.vibOk ? Math.round(sy.Tvib) : '—').join('<br>')
    : (r.vibOk ? Math.round(r.Tvib) + ' ± ' + Math.round(r.errTvib) : '—');

  const rows = synthRuns.map((r, i) =>
    '<tr>' +
    '<td>' + escHtml(r.label || r.dsName) + '</td>' +
    '<td>' + escHtml(r.systemName) + '</td>' +
    '<td class="r">' + r.from.toFixed(1) + '–' + r.to.toFixed(1) + '</td>' +
    '<td class="r">' + rotCell(r) + '</td>' +
    '<td class="r">' + vibCell(r) + '</td>' +
    '<td class="r">' + r.r2.toFixed(3) + '</td>' +
    '<td class="c"><button class="quiet" data-syrun="' + i + '" title="Убрать из отчёта">×</button></td>' +
    '</tr>').join('');

  host.innerHTML =
    '<div class="tbl-wrap"><table class="tbl"><thead><tr>' +
    '<th>Условие</th><th>Система</th><th class="r">Окно, нм</th>' +
    '<th class="r">Tвращ, К</th><th class="r">Tкол, К</th><th class="r">R²</th><th></th>' +
    '</tr></thead><tbody>' + rows + '</tbody></table></div>';

  host.querySelectorAll('button[data-syrun]').forEach(b => {
    b.addEventListener('click', () => {
      synthRuns.splice(Number(b.dataset.syrun), 1);
      $('#syRunsMsg').textContent = `В отчёте условий: ${synthRuns.length}`;
      synthDrawRuns();
    });
  });
}

/* Рисунок одного условия.

   Всё, что рисуется, уже без континуума и нормировано на максимум модели:
   разные условия тогда сравнимы по форме, а не по яркости, которая зависит
   от экспозиции. */
/* Рисунок подгонки. Построение отделено от отрисовки: тот же набор
   кривых и осей идёт и в вектор для PDF, и в растр для Word. */
async function synthFigure(run, width, height){
  const spec = synthFigureSpec(run, width, height);
  return reportSvg(spec.traces, spec.layout, width, height);
}

/* Имя системы для таблиц: N2CB и NHAX — внутренние ключи подгонки, читателю
   они ничего не говорят. Хвост («, холодная», «, добавочная…») остаётся. */
function sysName(name){
  return String(name || '')
    .replace(/^N2CB\b/, 'N₂ (C–B)')
    .replace(/^OH\(A-X\)/, 'OH (A–X)')
    .replace(/^NHAX\b/, 'NH (A–X)')
    .replace(/^CNBX\b/, 'CN (B–X)');
}

/* Стадия ионизации — плюсом, а не римской цифрой: «Ar I» → «Ar»,
   «Ti II» → «Ti⁺». Имя спектра NIST остаётся ключом справочника, меняется
   только подпись. Излучателей бывает несколько — строка через запятую. */
function spName(name){
  return String(name || '').split(',').map((s) => s.trim()
    .replace(/^([A-Z][a-z]?) I$/, '$1')
    .replace(/^([A-Z][a-z]?) II$/, '$1⁺')
    .replace(/^([A-Z][a-z]?) III$/, '$1²⁺')).join(', ');
}

/* Имя системы или компоненты на рисунке. Рисунки отчётов — на английском
   (их вынимают в статью), а имена компонент программа даёт по-русски. */
function figName(name, lang){
  const s = String(name || '');
  if (lang !== 'en') return s;
  return s.replace(/^N2CB\b/, 'N<sub>2</sub>(C–B)').replace(/^OH\(A-X\)/, 'OH(A–X)').replace(/^NHAX\b/, 'NH(A–X)')
    .replace(/^CNBX\b/, 'CN(B–X)')
    .replace(/, холодная$/, ', cold').replace(/, горячая$/, ', hot')
    .replace(/, добавочная компонента модели$/, ', extra component of the model')
    .replace(/, окружение струи$/, ', jet surroundings').replace(/, струя$/, ', jet')
    .replace(/, одна компонента$/, ', single component')
    .replace(/, вторая компонента$/, ', second component');
}

async function synthFigurePng(run, width, height, lang, opts){
  const spec = synthFigureSpec(run, width, height, lang, opts);
  return reportPng(spec.traces, spec.layout, width, height);
}

/* opts.hideExtra — не рисовать «добавочную компоненту модели» (вторую
   компоненту, температура которой не определилась): в отчётах её нет ни на
   рисунке, ни в таблице, в сумме модели она остаётся. sy.label — подпись
   вместо имени компоненты (факел: «струя», «окружение струи»). */
function synthFigureSpec(run, width, height, lang, opts){
  /* Без значения по умолчанию в заголовке: скрипты отчётов вырезают
     функцию по первой фигурной скобке после имени (scripts/lib/report-figs.js),
     а в комментариях внутри функции таких скобок быть не должно. */
  opts = opts || {};
  const lg = lang || syLang();
  const L = SY_AXIS[lg];
  const nm = (n) => (lg === 'en' ? figName(n, lg) : n);
  const bl = run.baseline || new Array(run.xs.length).fill(0);
  const sub = (arr) => arr.map((v, i) => v - bl[i]);

  const dataY = sub(run.ys);
  const modelY = sub(run.model);
  /* Модель — плавной кривой на мелкой сетке, если подгонка её отдала
     (synth.fit → fine): в точках данных при двух отсчётах на линию
     ломаная срезала вершины. Нормировка — по вершине плавной модели. */
  const fine = run.fine && run.fine.xs && run.fine.xs.length ? run.fine : null;
  const fineY = fine ? fine.model.map((v, i) => v - fine.baseline[i]) : null;
  const scale = Math.max(...(fineY || modelY)) || 1;
  const norm = (arr) => arr.map(v => v / scale);

  const traces = [
    {
      type: 'scatter', mode: 'markers', x: run.xs, y: norm(dataY),
      name: L.exp,
      marker: { size: 4, color: '#000', symbol: 'circle-open', line: { width: 1 } },
    },
    {
      type: 'scatter', mode: 'lines', x: fine ? fine.xs : run.xs, y: norm(fineY || modelY),
      name: L.two,
      line: { width: 1.8, color: '#c0392b' },
    },
  ];
  if (run.modelOneT){
    traces.push({
      type: 'scatter', mode: 'lines', x: run.xs, y: norm(sub(run.modelOneT)),
      name: L.one,
      line: { width: 1.4, color: '#1a7f3c', dash: 'dash' },
    });
  }

  /* Вклады систем, когда подгонялась сумма: без них на рисунке одна
     кривая, и читателю не видно, какая полоса чья — а в перекрытых
     участках это и есть главное. */
  if (run.mixture && run.parts && run.parts.length){
    const colors = ['#1a7f3c', '#2b6cb0', '#a26a00'];
    run.parts.forEach((p, i) => {
      const sy = run.systems[i];
      if (opts.hideExtra && sy && /, добавочная компонента модели$/.test(sy.name) && !sy.rotOk) return;
      traces.push({
        type: 'scatter', mode: 'lines', x: run.xs, y: norm(sub(p)),
        name: sy ? nm(sy.label || sy.name) : (lg === 'en' ? 'system ' : 'система ') + (i + 1),
        line: { width: 1.2, color: colors[i % colors.length], dash: 'dot' },
      });
    });
  }

  /* Подпись температур прямо на поле: рисунок должен читаться отдельно
     от подписи под ним — его вынут в презентацию без текста. */
  const parts = [];
  if (run.mixture){
    for (const sy of run.systems){
      /* sy.figFull (вся строка) и sy.figText (после имени) — готовые подписи от отчётов без окна (method-spread.js). */
      if (sy.figFull) parts.push(sy.figFull);
      else if (sy.figText) parts.push(nm(sy.label || sy.name) + ': ' + sy.figText);
      else if (sy.rotOk) parts.push(nm(sy.label || sy.name) + ': T<sub>rot</sub> = ' + Math.round(sy.Trot) + ' ± ' + Math.round(sy.errTrot) + ' K');
    }
  } else {
  if (run.rotOk) parts.push('T<sub>rot</sub> = ' + Math.round(run.Trot) + ' ± ' + Math.round(run.errTrot) + ' K');
  if (run.vibOk) parts.push('T<sub>vib</sub> = ' + Math.round(run.Tvib) + ' ± ' + Math.round(run.errTvib) + ' K');
  }

  const ax = {
    showline: true, linewidth: 1.6, linecolor: '#000', mirror: true,
    ticks: 'outside', tickwidth: 1.4, ticklen: 6, tickcolor: '#000',
    showgrid: false, zeroline: false,
    tickfont: { size: 15, color: '#000', family: 'Arial, Helvetica, sans-serif' },
  };

  /* Легенда под осью, а не в углу поля.

     В углу она садилась поверх спектра: у полос с головой справа — а это
     все системы, деградирующие в фиолет, — самая высокая часть контура
     как раз там, и полупрозрачная подложка её не спасала. Под осью места
     хватает всегда, и рисунок остаётся читаемым при вставке в текст.
     Подпись температур занимает левый верхний угол — там у деградирующих
     в фиолет полос обычно пусто. */
  const legendRows = Math.ceil((traces.length || 1) / 3);
  const layout = {
    width, height,
    margin: { l: 78, r: 18, t: 16, b: 62 + 22 * legendRows },
    paper_bgcolor: '#fff', plot_bgcolor: '#fff',
    font: { family: 'Arial, Helvetica, sans-serif', color: '#000' },
    xaxis: { ...ax, title: { text: L.x, font: { size: 17 }, standoff: 12 }, range: [run.from, run.to] },
    /* Запас сверху под подпись температур: без него она садилась на самый
       высокий пик (у OH 310.2 нм — в левом углу, как раз там, где подпись). */
    yaxis: { ...ax, title: { text: L.y, font: { size: 17 }, standoff: 14 },
      range: [Math.min(0, ...norm(dataY)) * 1.05, 1.18] },
    showlegend: true,
    legend: {
      orientation: 'h',
      x: 0.5, xanchor: 'center',
      y: -(52 + 22 * legendRows) / height, yanchor: 'top',
      font: { size: 13 }, bgcolor: 'rgba(0,0,0,0)', borderwidth: 0,
    },
    annotations: parts.length ? [{
      x: 0.02, y: 0.99, xref: 'paper', yref: 'paper',
      xanchor: 'left', yanchor: 'top', showarrow: false, align: 'left',
      text: parts.join('<br>'), font: { size: 14, color: '#000' },
    }] : [],
  };

  return { traces, layout };
}

/* Сборка и сохранение PDF. */
async function synthBuildReport(){
  const msg = $('#syRunsMsg');
  // Если ничего не отложено, но подгонка была — берём её, чтобы не
  // заставлять человека нажимать две кнопки ради одного условия
  const runs = synthRuns.length ? synthRuns : (synthLastFit ? [synthLastFit] : []);
  if (!runs.length){
    msg.textContent = 'Нечего печатать: сначала подгонка';
    msg.className = 'status status--warn';
    return;
  }

  msg.textContent = 'Собираю отчёт…';
  msg.className = 'status';

  const figs = [];
  for (const r of runs) figs.push(await synthFigure(r, 720, 470));

  const when = new Date().toLocaleString('ru-RU');
  const esc = escHtml;

  /* Раздел источников. Списки линий собраны из чужих работ, и их авторы
     просят на себя ссылаться — отчёт уходит в статью, поэтому ссылки
     должны уехать вместе с числами. Повторы убираем: одно и то же окно
     часто разбирается одной и той же системой. */
  const seenSrc = new Set();
  const allSrc = [];
  for (const r of runs) {
    for (const src of (r.sources || [])) {
      const key = sourceRef(src);
      if (!key || seenSrc.has(key)) continue;
      seenSrc.add(key);
      allSrc.push(src);
    }
    if (r.predissociationNote && !seenSrc.has('predis')) {
      seenSrc.add('predis');
      allSrc.push({
        ref: 'Пороги предиссоциации C³Πu: Lofthus A, Krupenie P H — J. Phys. Chem. Ref. Data 6 (1977) 113',
        url: 'https://doi.org/10.1063/1.555546',
      });
    }
  }
  const sourcesSection = allSrc.length ? `
<section>
  <h2>Источники данных</h2>
  <p>Списки линий, по которым считались контуры:</p>
  <ul>${allSrc.map((src) => {
    const url = sourceHref(src);
    const text = esc(sourceRef(src));
    return '<li>' + (url ? '<a href="' + esc(url) + '">' + text + '</a>' : text) + '</li>';
  }).join('')}</ul>
</section>` : '';

  const blocks = runs.map((r, i) => {
    const warn = [];
    /* Сумма систем: температур несколько, и графа «T вращательная» без
       имени молекулы означала бы неизвестно что. */
    if (r.mixture){
      /* Оговорки те же, что в панели: собраны при подгонке, чтобы отчёт
         и экран не разошлись. */
      for (const note of (r.qualityNotes || [])) warn.push(esc(note));
      if (!r.fixFwhm) warn.push('аппаратная ширина подбиралась вместе с температурами');
      return `
      <section class="fig">
        <h2>Условие ${i + 1}. ${esc(r.label || r.dsName)}</h2>
        <figure>
          ${figs[i]}
          <figcaption>Рис. ${i + 1}. Участок ${r.from.toFixed(1)}–${r.to.toFixed(1)} нм, наложение систем
          ${esc(r.systemName)}. Континуум вычтен, интенсивность нормирована на максимум суммы.
          Точки — измеренный спектр, сплошная линия — сумма, пунктир — вклад каждой системы.</figcaption>
        </figure>
        <table class="par">
          <tr><td>Спектр</td><td>${esc(r.dsName)}</td></tr>
          <tr><td>Системы</td><td>${esc(r.systemName)}, ${r.lineCount} линий в окне</td></tr>
          ${r.systems.map(sy => `
          <tr><td>${esc(sy.name)} — ${(100 * sy.share).toFixed(0)} % окна</td><td>
            T вращательная ${sy.rotOk ? '<b>' + Math.round(sy.Trot) + ' ± ' + Math.round(sy.errTrot) + ' К</b>' : 'не определена'},
            T колебательная ${sy.vibOk ? '<b>' + Math.round(sy.Tvib) + ' ± ' + Math.round(sy.errTvib) + ' К</b>' : 'не определена'}
            ${sy.predissociationNote ? '<br><span style="font-size:0.9em">' + esc(sy.predissociationNote) + '</span>' : ''}
          </td></tr>`).join('')}
          <tr><td>Аппаратная функция</td><td>${r.fwhm.toFixed(3)} нм${r.fixFwhm ? ' (закреплена)' : ' (подбиралась)'}, ${r.shape === 'lorentz' ? 'лоренцева' : r.shape === 'voigt' ? 'фойгтова' : 'гауссова'}</td></tr>
          <tr><td>Сдвиг шкалы</td><td>${r.shift.toFixed(3)} нм</td></tr>
          <tr><td>Согласие</td><td>R² = ${r.r2.toFixed(4)}, СКО остатков ${r.rms.toFixed(0)}${
            r.solo ? '; одна ' + esc(r.systems[0].name) + ' даёт R² ' + r.solo.r2.toFixed(4) +
            ', сумма убирает ' + (r.gainPct != null ? r.gainPct.toFixed(0) : '?') + ' % невязки' : ''}</td></tr>
          ${r.equilibrium ? '<tr><td>Равновесная модель</td><td>T_кол = T_вращ: ' +
            r.equilibrium.systems.map(sy => esc(sy.name) + ' ' + Math.round(sy.T) + ' К').join(', ') +
            ', R² = ' + r.equilibrium.r2.toFixed(4) + '; выигрыш двухтемпературной ' +
            r.equilibrium.gainPct.toFixed(1) + ' %</td></tr>' : ''}
        </table>
        ${warn.length ? '<div class="warn"><b>Оговорки.</b><ul>' + warn.map(w => '<li>' + w + '</li>').join('') + '</ul></div>' : ''}
      </section>`;
    }
    if (r.specificity && !r.specificity.specific){
      warn.push('участок не различает молекулы: ' + esc(r.specificity.rival_name) +
        ' описывает его не хуже (ΔR² = ' + r.specificity.margin.toFixed(3) + ')');
    }
    if (r.r2 < 0.95) warn.push('R² = ' + r.r2.toFixed(3) + ' — модель описывает участок неточно');
    if (!r.rotOk) warn.push('вращательная температура этим участком не определяется');
    if (!r.vibOk) warn.push('колебательная температура этим участком не определяется');
    if (Math.abs(r.shift) > 0.05) warn.push('сдвиг шкалы ' + r.shift.toFixed(3) + ' нм — проверьте калибровку');
    if (!r.fixFwhm) warn.push('аппаратная ширина подбиралась вместе с температурой');
    for (const note of (r.qualityNotes || [])) warn.push(esc(note));
    if (r.systematicsNote) warn.push(esc(r.systematicsNote));

    const eq = r.oneT
      ? '<tr><td>Равновесная модель</td><td>T = ' + Math.round(r.oneT.Trot) + ' К, R² = ' +
        r.oneT.r2.toFixed(4) + '; выигрыш двухтемпературной ' + r.ssrGain.toFixed(2) + ' %</td></tr>'
      : '';

    return `
      <section class="fig">
        <h2>Условие ${i + 1}. ${esc(r.label || r.dsName)}</h2>
        <figure>
          ${figs[i]}
          <figcaption>Рис. ${i + 1}. Полоса ${esc(r.systemName)}, участок ${r.from.toFixed(1)}–${r.to.toFixed(1)} нм.
          Континуум вычтен, интенсивность нормирована на максимум модели.
          Точки — измеренный спектр, линия — расчёт.</figcaption>
        </figure>
        <table class="par">
          <tr><td>Спектр</td><td>${esc(r.dsName)}</td></tr>
          <tr><td>Система</td><td>${esc(r.systemName)}, ${r.lineCount} линий в окне</td></tr>
          <tr><td>T вращательная</td><td>${r.rotOk ? '<b>' + Math.round(r.Trot) + ' ± ' + Math.round(r.errTrot) + ' К</b>' : 'не определена'}</td></tr>
          <tr><td>T колебательная</td><td>${r.vibOk ? '<b>' + Math.round(r.Tvib) + ' ± ' + Math.round(r.errTvib) + ' К</b>' : 'не определена'}</td></tr>
          <tr><td>Аппаратная функция</td><td>${r.fwhm.toFixed(3)} нм${r.fixFwhm ? ' (закреплена)' : ' (подбиралась)'}, ${r.shape === 'lorentz' ? 'лоренцева' : r.shape === 'voigt' ? 'фойгтова' : 'гауссова'}</td></tr>
          <tr><td>Сдвиг шкалы</td><td>${r.shift.toFixed(3)} нм</td></tr>
          <tr><td>Согласие</td><td>R² = ${r.r2.toFixed(4)}, СКО остатков ${r.rms.toFixed(0)}</td></tr>
          ${r.predissociationNote ? '<tr><td>Поправки</td><td>' + esc(r.predissociationNote) + '</td></tr>' : ''}
          ${r.systematics && (r.rotOk || r.vibOk) ? '<tr><td>Систематика профиля</td><td>' + [r.rotOk ? 'T вращ ± ' + r.systematics.Trot + ' К' : null, r.vibOk ? 'T кол ± ' + r.systematics.Tvib + ' К' : null].filter(Boolean).join(', ') + '</td></tr>' : ''}
          ${eq}
        </table>
        ${warn.length ? '<div class="warn"><b>Оговорки.</b><ul>' + warn.map(w => '<li>' + w + '</li>').join('') + '</ul></div>' : ''}
      </section>`;
  }).join('');

  // Сводная таблица нужна, только когда условий несколько
  const summary = runs.length > 1 ? `
    <section>
      <h2>Сводка по условиям</h2>
      <table class="sum">
        <thead><tr><th>Условие</th><th>Система</th><th>Окно, нм</th><th>T вращ, К</th><th>T кол, К</th><th>R²</th></tr></thead>
        <tbody>${runs.map((r, i) => r.mixture ? `<tr>
          <td>${esc(r.label || r.dsName)}</td>
          <td>${esc(r.systemName)}</td>
          <td>${r.from.toFixed(1)}–${r.to.toFixed(1)}</td>
          <td>${r.systems.map(sy => sy.rotOk ? esc(sy.name) + ' ' + Math.round(sy.Trot) : esc(sy.name) + ' —').join('<br>')}</td>
          <td>${r.systems.map(sy => sy.vibOk ? Math.round(sy.Tvib) : '—').join('<br>')}</td>
          <td>${r.r2.toFixed(3)}</td>
        </tr>` : `<tr>
          <td>${esc(r.label || r.dsName)}</td>
          <td>${esc(r.systemName)}</td>
          <td>${r.from.toFixed(1)}–${r.to.toFixed(1)}</td>
          <td>${r.rotOk ? Math.round(r.Trot) + ' ± ' + Math.round(r.errTrot) : '—'}</td>
          <td>${r.vibOk ? Math.round(r.Tvib) + ' ± ' + Math.round(r.errTvib) : '—'}</td>
          <td>${r.r2.toFixed(3)}</td></tr>`).join('')}
        </tbody>
      </table>
    </section>` : '';

  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<title>Температура плазмы</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font: 11pt/1.45 "Times New Roman", Georgia, serif; color: #111; margin: 0; }
  h1 { font-size: 17pt; margin: 0 0 2mm; }
  h2 { font-size: 13pt; margin: 6mm 0 2mm; }
  .meta { color: #555; font-size: 9.5pt; margin-bottom: 4mm; }
  .fig { page-break-inside: avoid; }
  figure { margin: 0 0 3mm; text-align: center; }
  figure svg { max-width: 148mm; }
  figcaption { font-size: 9.5pt; color: #333; text-align: left; margin-top: 1.5mm; }
  table { border-collapse: collapse; width: 100%; font-size: 10pt; }
  .par td { border-bottom: 1px solid #ddd; padding: 1.2mm 2mm; }
  .par td:first-child { color: #555; width: 42mm; }
  .sum th, .sum td { border: 1px solid #bbb; padding: 1.2mm 2mm; text-align: left; }
  .sum th { background: #f0f0f0; }
  .warn { font-size: 9.5pt; background: #fbf6e8; border-left: 3px solid #c9a227; padding: 2mm 3mm; margin-top: 2mm; }
  .warn ul { margin: 1mm 0 0; padding-left: 5mm; }
  .method { font-size: 9.5pt; color: #333; border-top: 1px solid #ccc; margin-top: 6mm; padding-top: 2mm; }
</style></head><body>
<h1>Температура плазмы по молекулярным полосам</h1>
<div class="meta">Отчёт составлен ${esc(when)}. Условий: ${runs.length}.</div>
${summary}
${blocks}
<section class="method">
  <h2>Как получены числа</h2>
  <p>Температуры найдены подгонкой синтетического контура полосы под измеренный
  участок. Интенсивность линии считалась как I ∝ A·(2J′+1)·exp(−E<sub>v</sub>·hc/kT<sub>кол</sub>)·exp(−E<sub>J</sub>·hc/kT<sub>вращ</sub>);
  вращательная и колебательная температуры подбирались независимо. Список линий —
  massiveOES (Университет Масарика), положения линий сверены с независимой таблицей
  MoLLIST: медианное расхождение 0.0004 нм.</p>
  <p>Континуум под полосой описан наклонной прямой и найден одновременно с контуром,
  а не вычтен заранее по произвольному правилу; на рисунках он вычтен. Амплитуда и
  континуум входят линейно и решаются точно при каждом наборе температур.</p>
  <p>Указанная погрешность получена обходом профиля невязки и учитывает только
  разброс точек. Систематика — неточность аппаратной функции, чужие линии в окне,
  форма приборного контура — в неё не входит и на проверках превышала её примерно
  вдвое. Вращательное распределение OH(A) в разрядах часто нетепловое, поэтому
  T<sub>вращ</sub>(OH) не следует без проверки отождествлять с температурой газа.</p>
</section>
${sourcesSection}
</body></html>`;

  const name = 'Температура — ' + (runs.length > 1
    ? runs.length + ' условий'
    : (runs[0].label || runs[0].dsName));

  try {
    const res = await window.report.save(html, name, true);
    if (res && res.ok){
      msg.textContent = 'Сохранено: ' + res.path;
      msg.className = 'status status--ok';
    } else if (res && res.canceled){
      msg.textContent = 'Отменено';
      msg.className = 'status';
    } else {
      msg.textContent = 'Не удалось сохранить: ' + ((res && res.error) || 'причина неизвестна');
      msg.className = 'status status--error';
    }
  } catch(e){
    msg.textContent = 'Ошибка отчёта: ' + (e && e.message || e);
    msg.className = 'status status--error';
  }
}


/* Раздел о температуре для ОБЩЕГО отчёта.

   Появляется только тогда, когда подгонка действительно выполнялась, и
   его можно отключить галочкой: отчёт о разметке линий не обязан тащить
   за собой температуру, если она в этом сеансе не главная.

   Рисунки те же, что в отдельном отчёте по температуре, — оформление
   не должно расходиться между двумя документами об одной работе. */
async function reportTemperatureSection(){
  if (!$('#repTemp') || !$('#repTemp').checked) return '';
  const runs = synthRuns.length ? synthRuns : (synthLastFit ? [synthLastFit] : []);
  if (!runs.length) return '';

  const esc = escHtml;
  const figs = [];
  for (const r of runs) figs.push(await synthFigure(r, 700, 450));

  const figHtml = runs.map((r, i) =>
    '<figure>' + figs[i] +
    '<figcaption>Полоса ' + esc(r.systemName) + ', ' + esc(r.label || r.dsName) +
    ', участок ' + r.from.toFixed(1) + '–' + r.to.toFixed(1) + ' нм. Континуум вычтен. ' +
    'Точки — измерение, линия — расчёт.</figcaption></figure>').join('');

  /* Оговорки собираем по всем условиям разом: в общем отчёте важно не
     потерять их за красивыми числами. */
  const warn = [];
  for (const r of runs){
    const who = esc(r.label || r.dsName);
    if (r.specificity && !r.specificity.specific)
      warn.push(who + ': участок не различает молекулы, ' + esc(r.specificity.rival_name) + ' описывает его не хуже');
    if (r.r2 < 0.95) warn.push(who + ': R² = ' + r.r2.toFixed(3) + ', модель описывает участок неточно');
    if (!r.rotOk) warn.push(who + ': вращательная температура участком не определяется');
    if (!r.vibOk) warn.push(who + ': колебательная температура участком не определяется');
    if (!r.fixFwhm) warn.push(who + ': аппаратная ширина подбиралась вместе с температурой');
  }

  return `
<h3>Температура плазмы</h3>
${reportTable(['Спектр','Система','Окно, нм','T вращ, К','T кол, К','R²'],
              runs.map(r => [
                escHtml(r.label || r.dsName), escHtml(r.systemName),
                r.from.toFixed(1) + '–' + r.to.toFixed(1),
                r.rotOk ? Math.round(r.Trot) + ' ± ' + Math.round(r.errTrot) : '—',
                r.vibOk ? Math.round(r.Tvib) + ' ± ' + Math.round(r.errTvib) : '—',
                r.r2.toFixed(3),
              ]))}
${figHtml}
<p class="note">Температуры найдены подгонкой синтетического контура полосы;
вращательная и колебательная подбирались независимо. Континуум описан наклонной
прямой и найден одновременно с контуром. Указанная погрешность учитывает только
разброс точек — систематика (неточность аппаратной функции, чужие линии в окне)
в неё не входит и на проверках превышала её примерно вдвое.</p>
${warn.length ? '<p class="warn"><b>Оговорки к температурам.</b> ' + warn.join('; ') + '.</p>' : ''}`;
}


/* ===== Аппроксимация приборного контура =====

   Отношение ширин на 1/10 и 1/2 высоты даёт форму лишь грубо и сильно
   зависит от оценки подложки. Здесь контур подгоняется целиком: три
   величины — доля лоренцевой части, ширина и положение центра, — плюс
   амплитуда и подложка, решаемые линейно.

   Модель интегрируется по пикселю. Без этого на редкой сетке (у DualUV
   на ширину линии приходится чуть больше двух отсчётов) подгонка
   систематически занижала бы ширину: матрица усредняет по площадке,
   а не берёт значение в точке. */

const APPAR_ETA_STEPS = 20;   // перебор доли лоренцевой части, 0…0.95

/* Псевдофойгт: взвешенная сумма гауссова и лоренцева контуров одной
   ширины. От настоящего фойгта отличается меньше чем на процент, а
   считается несравнимо быстрее — при переборе это решает. */
function pseudoVoigt(eta, fwhm, centre, w){
  const sigma = fwhm / 2.354820045;
  const half = fwhm / 2;
  const d = w - centre;
  const g = Math.exp(-(d * d) / (2 * sigma * sigma));
  const l = (half * half) / (d * d + half * half);
  return (1 - eta) * g + eta * l;
}

/* Профиль, каким его увидит матрица: среднее по пикселю. */
function pixelAveraged(eta, fwhm, centre, xs, step){
  const SUB = 20;
  return xs.map(w => {
    let a = 0;
    for (let k = 0; k < SUB; k++) a += pseudoVoigt(eta, fwhm, centre, w + (k / (SUB - 1) - 0.5) * step);
    return a / SUB;
  });
}

/* Подгонка контура к линии около указанной длины волны.
   Возвращает параметры и обе кривые для рисунка. */
function apparFitProfile(ds, lambda){
  const x = ds.x, y = ds.y;
  const step = Math.abs((x[x.length - 1] - x[0]) / (x.length - 1));

  const i0 = findIndexNearX(x, lambda);
  if (i0 < 0) return null;
  let ip = i0;
  for (let i = Math.max(0, i0 - 6); i <= Math.min(y.length - 1, i0 + 6); i++) if (y[i] > y[ip]) ip = i;

  /* Окно берём узкое — плюс-минус семь отсчётов. Шире нельзя: у ртутной
     лампы линии стоят парами (312.6 и 313.2, 365.0 и 365.5), и соседка,
     попав в окно, тянет крылья на себя. Именно на этом у меня сорвалась
     подгонка двух линий из пяти. */
  const half = 7;
  const xs = [], ys = [];
  for (let i = ip - half; i <= ip + half; i++){
    if (i < 0 || i >= x.length) continue;
    xs.push(x[i]); ys.push(y[i]);
  }
  if (xs.length < 8) return null;

  let best = null;
  for (let e = 0; e < APPAR_ETA_STEPS; e++){
    const eta = e * 0.05;
    for (let fw = step * 1.2; fw <= step * 6; fw += step / 25){
      for (let dc = -step * 0.7; dc <= step * 0.7; dc += step / 7){
        const m = pixelAveraged(eta, fw, x[ip] + dc, xs, step);
        // Амплитуда и постоянная подложка — линейно, точным решением
        let n = 0, Sm = 0, Smm = 0, Sy = 0, Smy = 0;
        for (let i = 0; i < xs.length; i++){ n++; Sm += m[i]; Smm += m[i]*m[i]; Sy += ys[i]; Smy += m[i]*ys[i]; }
        const det = n * Smm - Sm * Sm;
        if (Math.abs(det) < 1e-9) continue;
        const A = (n * Smy - Sm * Sy) / det;
        const B = (Sy - A * Sm) / n;
        if (!(A > 0)) continue;
        let ssr = 0;
        for (let i = 0; i < xs.length; i++){ const d = ys[i] - (A * m[i] + B); ssr += d * d; }
        if (!best || ssr < best.ssr) best = { ssr, eta, fwhm: fw, centre: x[ip] + dc, A, B };
      }
    }
  }
  if (!best) return null;

  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sst = 0;
  for (const v of ys) sst += (v - mean) ** 2;

  // Гладкая кривая для рисунка — на частой сетке, уже без пикселя
  const fine = [], fineY = [];
  for (let w = xs[0]; w <= xs[xs.length-1]; w += step / 20){
    fine.push(w);
    fineY.push(best.A * pseudoVoigt(best.eta, best.fwhm, best.centre, w) + best.B);
  }

  return {
    lambda: best.centre,
    eta: best.eta,
    fwhm: best.fwhm,
    r2: sst > 0 ? 1 - best.ssr / sst : 0,
    amp: best.A,
    base: best.B,
    ratio: (() => {
      // отношение ширин подогнанного контура — для сравнения с гауссом 1.822
      const wAt = (fr) => {
        let lo = 0, hi = best.fwhm * 40;
        for (let k = 0; k < 80; k++){
          const m = (lo + hi) / 2;
          if (pseudoVoigt(best.eta, best.fwhm, 0, m) > fr) lo = m; else hi = m;
        }
        return lo + hi;
      };
      return wAt(0.1) / wAt(0.5);
    })(),
    points: { x: xs, y: ys },
    curve: { x: fine, y: fineY },
    perFwhm: best.fwhm / step,
  };
}


/* ===== Hα, Hβ: ширина линии и плотность электронов =====

   Физика деконволюции вынесена в renderer/stark.js — здесь только то, что
   требует спектра на экране: найти линию, подогнать её контур и собрать
   всё, что нужно подставить в формулу.

   Ширину меряем подгонкой, а не по половине высоты напрямую. Разница
   существенна: у водородной линии крылья пологие и уходят в континуум, и
   уровень половины высоты сам зависит от того, где провести фон. Подгонка
   же ищет фон и контур вместе, поэтому не приходится выбирать «правильную»
   подставку руками. */

let hydrogenResults = [];   // снимки измерений — их берёт отчёт

/* Решение системы 3×3 методом Гаусса с выбором ведущего элемента.
   Нужно, чтобы вместе с амплитудой находить наклонный фон: под Hα
   континуум факела заметно наклонён, и постоянная подставка съезжает
   в сторону, утаскивая за собой ширину. */
function solve3(A, b){
  const M = [[...A[0], b[0]], [...A[1], b[1]], [...A[2], b[2]]];
  for (let c = 0; c < 3; c++){
    let piv = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    if (Math.abs(M[piv][c]) < 1e-12) return null;
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < 3; r++){
      if (r === c) continue;
      const f = M[r][c] / M[c][c];
      for (let k = c; k < 4; k++) M[r][k] -= f * M[c][k];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}

/* Подгонка контура водородной линии.

   От apparFitProfile отличается тремя вещами, и все три — от того, что
   линия широкая, а под ней континуум:

     окно берётся по самой линии, а не фиксированным числом отсчётов:
       у Hβ при плотности 10¹⁶ ширина втрое больше приборной, и семь
       отсчётов по сторонам легли бы внутрь её же вершины;
     фон линейный, а не постоянный;
     ширина перебирается вплоть до нескольких нанометров.  */
function hydrogenFitProfile(ds, lambda, opts){
  /* Умолчание — в теле, не в сигнатуре: скрипты вырезают функцию из этого
     файла по первой фигурной скобке после имени, и `opts = {}` в скобках
     сигнатуры они приняли бы за тело. */
  opts = opts || {};
  const x = ds.x, y = ds.yEff ?? ds.y;
  if (!x || !y || y.length < 16) return { error: 'В наборе слишком мало точек' };
  if (lambda < x[0] || lambda > x[x.length - 1]) return { error: 'Линия вне диапазона спектра' };

  const step = Math.abs((x[x.length - 1] - x[0]) / (x.length - 1));

  /* Вершину ищем в полунанометре от табличного положения: шкала могла
     быть поправлена по лампе, но и остаточный сдвиг в пару десятых
     нанометра для широкой линии не редкость. */
  const i0 = findIndexNearX(x, lambda);
  const seek = Math.max(3, Math.round(0.5 / step));
  let ip = i0;
  for (let i = Math.max(0, i0 - seek); i <= Math.min(y.length - 1, i0 + seek); i++){
    if (y[i] > y[ip]) ip = i;
  }

  const noise = apparNoise(y);
  const yc = clipView(ds, y);            // срез — по отсчётам прибора
  const ceiling = Math.max(...yc);

  /* Грубая оценка фона и ширины: она задаёт окно подгонки.

     Фон берём как нижний процентиль в паре нанометров вокруг линии, а не
     по ближайшим минимумам склонов, как это делает измерение линии лампы.
     Причина выяснилась на искусственном контуре со срезанной вершиной:
     findNearestMinimum считает минимумом первую же точку, где сосед не
     ниже, а на плоской вершине это её собственный край. Фон получался
     равен вершине, высота нулевой, и срезанная линия отвергалась со
     словами «нет выраженного пика» — правильным исходом по неправильной
     причине, из которого не видно, что линия сорвана.

     Процентиль на такое не ловится: он смотрит на весь участок, а
     соседняя яркая линия внутри окна нижнюю часть распределения
     не сдвигает. */
  const floorHalf = Math.max(8, Math.round(2.5 / step));
  const around = [];
  for (let i = Math.max(0, ip - floorHalf); i <= Math.min(y.length - 1, ip + floorHalf); i++) around.push(y[i]);
  around.sort((a, b) => a - b);
  const base0 = around[Math.floor(around.length * 0.05)];
  const amp0 = y[ip] - base0;
  if (!(amp0 > 0)) return { error: 'На месте линии нет выраженного пика' };
  if (noise > 0 && amp0 < 6 * noise){
    return { error: 'Линия не выделяется над шумом (высота ' + (amp0 / noise).toFixed(1) + ' σ)' };
  }

  const rough = widthAtFraction(x, y, ip, base0, 0.5);
  if (!(rough > 0)) return { error: 'Не удалось оценить ширину: линия сливается с соседней' };

  /* Срез вершины. Проверять его готовой looksClipped нельзя, и это
     выяснилось на искусственных контурах: та смотрит на три отсчёта по
     сторонам от вершины — мера, годная для линии лампы шириной в четыре
     отсчёта. Водородная линия шириной 0.35 нм при шаге 0.02 нм занимает
     семнадцать отсчётов, соседние с вершиной отличаются от неё на десятые
     доли процента, и любая целая линия объявлялась срезанной.

     Поэтому «плоско» меряем не отсчётами, а долей ширины: у нормального
     контура на пятой части полуширины от вершины высота падает примерно
     на 3 %, у срезанного не падает вовсе. Условие «вершина у потолка
     спектра» остаётся — без него за срез принимается любая тупая линия. */
  const kc = (ds.respFactor && ds.respFactor[ip]) || 1;   // пересчёт в отсчёты прибора
  if (yc[ip] >= ceiling * 0.98){
    const flatHalf = Math.max(1, Math.round(0.2 * rough / step));
    const tol = Math.max(ceiling * 0.002, 4 * (noise > 0 ? noise * kc : 0), amp0 * kc * 0.01);
    let flat = 0;
    for (let k = ip - flatHalf; k <= ip + flatHalf; k++){
      if (k < 0 || k >= yc.length || k === ip) continue;
      if (Math.abs(yc[k] - yc[ip]) <= tol) flat++;
    }
    if (flat >= 2 * flatHalf - 1 && flatHalf >= 1 && amp0 * kc > 20 * tol){
      return { error: 'Вершина линии срезана (насыщение) — ширина по ней завышена' };
    }
  }

  /* Окно — три полуширины в каждую сторону. Уже нельзя: подгонка тогда
     не видит крыльев и занижает лоренцеву долю, а именно она несёт
     штарковский вклад. Шире тоже нельзя — вползают соседние линии. */
  const half = Math.max(6, Math.round(3 * rough / step));
  /* Окно можно задать и руками, несимметричное — расстояние от вершины в
     нанометрах в каждую сторону (opts.window = { left, right }). Нужно
     это, когда рядом с линией стоит не линия, а горб фона: у Hβ факела на
     DualV в 1.4 нм справа лежит бугор гребёнки, симметричное окно его
     захватывает, прямая подложка на нём ломается, R² падает до 0.8 — и
     годная линия отвергается как «не линия». Сторона короче полутора
     ширин крыльев не видит; какое окно взято, видно по полю window. */
  const win = opts.window || {};
  const leftN = win.left > 0 ? Math.max(3, Math.round(win.left / step)) : half;
  const rightN = win.right > 0 ? Math.max(3, Math.round(win.right / step)) : half;
  const xs = [], ys = [];
  for (let i = ip - leftN; i <= ip + rightN; i++){
    if (i < 0 || i >= x.length) continue;
    xs.push(x[i]); ys.push(y[i]);
  }
  if (xs.length < 10) return { error: 'Слишком мало точек на линии для подгонки' };

  const xc = x[ip];
  let best = null;
  for (let e = 0; e <= 19; e++){
    const eta = e * 0.05;
    for (let fw = Math.max(step * 1.2, rough * 0.4); fw <= rough * 2.5; fw += rough / 60){
      for (let dc = -step; dc <= step; dc += step / 5){
        const m = pixelAveraged(eta, fw, xc + dc, xs, step);
        /* Амплитуда и наклонный фон — линейно, точным решением.
           Столбцы плана: контур, единица, отклонение от центра окна. */
        let s11 = 0, s12 = 0, s13 = 0, s22 = 0, s23 = 0, s33 = 0, r1 = 0, r2 = 0, r3 = 0;
        for (let i = 0; i < xs.length; i++){
          const u = m[i], v = 1, w = xs[i] - xc;
          s11 += u * u; s12 += u * v; s13 += u * w;
          s22 += v * v; s23 += v * w; s33 += w * w;
          r1 += u * ys[i]; r2 += v * ys[i]; r3 += w * ys[i];
        }
        const sol = solve3([[s11, s12, s13], [s12, s22, s23], [s13, s23, s33]], [r1, r2, r3]);
        if (!sol || !(sol[0] > 0)) continue;
        let ssr = 0;
        for (let i = 0; i < xs.length; i++){
          const d = ys[i] - (sol[0] * m[i] + sol[1] + sol[2] * (xs[i] - xc));
          ssr += d * d;
        }
        if (!best || ssr < best.ssr) best = { ssr, eta, fwhm: fw, centre: xc + dc, A: sol[0], b0: sol[1], b1: sol[2] };
      }
    }
  }
  if (!best) return { error: 'Подгонка контура не сошлась' };
  /* Ширина упёрлась в нижний предел перебора (1.2 шага) — линия уже, чем
     прибор её показывает, и её ширина не измеряется. Проверено на
     искусственных контурах с шагом EVA (0.113 нм): линия 0.12 нм выходит
     0.136, линия 0.16 — тоже 0.136, то есть число держится на пределе
     перебора, а не на данных. На Hα кампании 2026 года так выходили все
     сильные кадры EVA. */
  const fwMin = Math.max(step * 1.2, rough * 0.4);
  if (best.fwhm <= fwMin * 1.02){
    return { error: 'Линия уже шага прибора: подогнанная ширина упёрлась в нижний предел (' +
      fwMin.toFixed(3) + ' нм) — ширина не измеряется, плотность по ней не определяется' };
  }

  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  let sst = 0;
  for (const v of ys) sst += (v - mean) ** 2;
  const r2 = sst > 0 ? 1 - best.ssr / sst : 0;
  /* Контур, который модель одиночной линии описывает плохо, — не линия.
     На кампании 2026 года слабая Hα (8–12σ) на фоне полос давала «ширину»
     0.6–125 нм при R² 0.2–0.8, и по ней выходила плотность 10¹⁶–10²⁰ см⁻³ —
     подогнанный фон, выданный за измерение. У настоящих линий R² 0.98–0.999. */
  if (r2 < 0.9){
    return { error: 'Контур не похож на одиночную линию (R² ' + r2.toFixed(2) +
      '): ширина по нему — не ширина линии' };
  }

  /* Погрешность ширины оцениваем по шуму: сдвигаем ширину, пока сумма
     квадратов не вырастет на величину, отвечающую одному стандартному
     отклонению. Считать по производным нечего — параметров четыре и
     перебор всё равно уже сделан. */
  let dW = null;
  if (noise > 0){
    /* Порог «на одно стандартное отклонение»: сумма квадратов вырастает
       на свою же величину, делённую на число степеней свободы. */
    const target = best.ssr * (1 + 1 / Math.max(1, xs.length - 4));
    const ssrAt = (fw) => {
      const m = pixelAveraged(best.eta, fw, best.centre, xs, step);
      let s11 = 0, s12 = 0, s13 = 0, s22 = 0, s23 = 0, s33 = 0, r1 = 0, r2v = 0, r3 = 0;
      for (let i = 0; i < xs.length; i++){
        const u = m[i], v = 1, w = xs[i] - xc;
        s11 += u * u; s12 += u * v; s13 += u * w;
        s22 += v * v; s23 += v * w; s33 += w * w;
        r1 += u * ys[i]; r2v += v * ys[i]; r3 += w * ys[i];
      }
      const sol = solve3([[s11, s12, s13], [s12, s22, s23], [s13, s23, s33]], [r1, r2v, r3]);
      if (!sol) return Infinity;
      let s = 0;
      for (let i = 0; i < xs.length; i++){
        const d = ys[i] - (sol[0] * m[i] + sol[1] + sol[2] * (xs[i] - xc));
        s += d * d;
      }
      return s;
    };
    let w = best.fwhm;
    for (let k = 0; k < 200 && w < best.fwhm * 2; k++){
      w += best.fwhm / 400;
      if (ssrAt(w) > target){ dW = w - best.fwhm; break; }
    }
  }

  // Гладкая кривая для рисунка — уже без усреднения по пикселю
  const curveX = [], curveY = [];
  for (let w = xs[0]; w <= xs[xs.length - 1]; w += step / 20){
    curveX.push(w);
    curveY.push(best.A * pseudoVoigt(best.eta, best.fwhm, best.centre, w) + best.b0 + best.b1 * (w - xc));
  }

  return {
    ok: true,
    centre: best.centre,
    fwhm: best.fwhm,
    fwhmErr: dW,
    eta: best.eta,
    r2,
    amp: best.A,
    snr: noise > 0 ? amp0 / noise : null,
    perFwhm: best.fwhm / step,
    window: [xs[0], xs[xs.length - 1]],
    points: { x: xs, y: ys },
    curve: { x: curveX, y: curveY },
    baseline: { b0: best.b0, b1: best.b1, xc },
  };
}

/* Приборный контур на длине волны линии: ширина и доля лоренца.

   Долю лоренца берём из отношения ширин на 1/10 и 1/2 высоты, измеренного
   по линиям лампы, а не из словесного названия формы в той же таблице:
   название — огрубление того, что уже измерено числом. Берём ближайшие
   по длине волны измерения того же прибора: форма контура меняется по
   диапазону слабее ширины, поэтому усреднения по трём линиям хватает. */
function hydrogenInstrument(lambda, device, date){
  /* Доля лоренца по ближайшим трём измерениям: у кого есть η из подгонки,
     берётся она, у остальных — из отношения ширин на 1/10 и 1/2 высоты. */
  const etaOf = (list) => {
    const own = (list || []).filter(m => m.eta != null || m.ratio > 0);
    if (!own.length) return null;
    const near = own.slice().sort((a, b) => Math.abs(a.lambda - lambda) - Math.abs(b.lambda - lambda)).slice(0, 3);
    const etas = near.map(m => (m.eta != null ? Number(m.eta) : Stark.etaFromRatio(m.ratio))).filter(v => v != null && Number.isFinite(v));
    return etas.length ? etas.reduce((a, b) => a + b, 0) / etas.length : null;
  };

  /* Сначала — набор ширин своей эпохи из профиля прибора, как в пакетном
     счёте температур. Ширина прибора уходит со временем (у DualUV 0.095 нм
     по лампе 2024 года против 0.074 по линиям 2026), а у водорода она
     вычитается из измеренной напрямую, так что чужая эпоха портит
     плотность в разы. Набор берётся, если его эпоха своя или не дальше
     120 дней от даты спектра; общая таблица окна остаётся запасным путём:
     там лежат измерения без эпохи и ручное поле. */
  const prof = device && typeof deviceProfiles !== 'undefined' && deviceProfiles.get ? deviceProfiles.get(device) : null;
  if (prof && typeof CalibEpoch !== 'undefined'){
    const pk = CalibEpoch.pick(prof, date, { kind: 'fwhm' });
    if (pk && pk.measurements && pk.measurements.length && (pk.level === 'ok' || pk.level === 'near')){
      const w = CalibEpoch.widthAt(pk.measurements, lambda);
      if (w && w.fwhm > 0){
        const eta = etaOf(pk.measurements);
        return {
          fwhm: w.fwhm, eta, etaAssumed: eta == null,
          source: (pk.entry && pk.entry.source) || 'набор ширин профиля',
          epoch: pk.why, level: pk.level, outside: !!w.вне,
        };
      }
    }
  }

  const fwhm = apparWidthAt(lambda, device);
  const eta = etaOf(device ? apparMeasurements.filter(m => m.device === device) : apparMeasurements);
  /* Формы нет — считаем контур гауссовым. Для щелевого спектрометра это
     обычное приближение, и оно осторожное: гауссова приборная ширина
     вычитается квадратично, то есть отнимает у результата меньше, чем
     лоренцева. Отчёт про это скажет. */
  return { fwhm, eta, etaAssumed: eta == null, source: fwhm > 0 ? 'таблица аппаратной функции окна' : null, epoch: null, level: null };
}

/* Хватает ли отсчётов на ширину линии.

   Проверка на искусственных контурах (scripts/hydrogen-check.js) даёт
   картину такую: при четырёх отсчётах на полуширину подгонка занижает
   ширину на три процента, при семи и больше ошибка уходит в десятые доли.
   Ниже трёх отсчётов контур перестаёт быть контуром — по двум точкам
   форма не определяется, и подогнанная ширина держится на приближении, а
   не на измерении. Про это надо говорить: три процента по ширине дают
   около пяти процентов по плотности, а неразрешённая линия — что угодно. */
function hydrogenSamplingNote(fit){
  const n = fit && fit.perFwhm;
  if (!(n > 0)) return [];
  if (n < 3) return ['На ширину линии приходится ' + n.toFixed(1) +
    ' пикселя приёмника. Форма контура по такому числу точек не определяется: ширина ' +
    'получена приближением, и плотность по ней — оценка порядка величины.'];
  if (n < 5) return ['На ширину линии приходится ' + n.toFixed(1) +
    ' пикселя приёмника — на пределе. Проверка на искусственных контурах при таком ' +
    'разрешении занижает ширину примерно на 3 %.'];
  return [];
}

/* Измерение по кнопке: контур, деконволюция, плотность. */
function hydrogenMeasure(){
  const msg = $('#hydMsg');
  const ds = dataSets[Number($('#hydDs').value)] || null;
  if (!ds){
    msg.textContent = 'Не открыт ни один спектр';
    msg.className = 'status status--warn';
    return;
  }

  const which = $('#hydLine').value;
  const keys = which === 'both' ? ['Hb', 'Ha'] : [which];

  /* Газовую температуру берём вращательную из последней подгонки: она и
     есть температура тяжёлых частиц, а поле оставляем для случая, когда
     подгонки не было или температура известна иначе. */
  const typed = bzNumber($('#hydTgas').value);
  const fromFit = synthLastFit && !synthLastFit.mixture && synthLastFit.rotOk ? synthLastFit.Trot
    : (synthLastFit && synthLastFit.mixture
      ? (synthLastFit.systems.find(s => s.rotOk) || {}).Trot
      : null);
  const tgas = Number.isFinite(typed) && typed > 0 ? typed : (fromFit > 0 ? fromFit : null);
  const tgasFrom = Number.isFinite(typed) && typed > 0 ? 'задана вручную'
    : (tgas ? 'вращательная температура подгонки' : null);

  const vdw = Math.max(0, bzNumber($('#hydVdw').value) || 0);
  const device = deviceOf(ds);

  /* Окно подгонки, если задано руками: пустое поле — умолчание для
     этой стороны (три ширины линии). */
  const winL = bzNumber($('#hydWinL').value), winR = bzNumber($('#hydWinR').value);
  const window = (winL > 0 || winR > 0) ? { left: winL > 0 ? winL : null, right: winR > 0 ? winR : null } : null;

  msg.textContent = 'Считаю…';
  msg.className = 'status';

  const done = [];
  for (const key of keys){
    const L = Stark.LINES[key];
    const fit = hydrogenFitProfile(ds, L.lambda, window ? { window } : undefined);
    if (!fit.ok){ done.push({ key, line: L, error: fit.error }); continue; }

    const instr = hydrogenInstrument(fit.centre, device, ds.meta && ds.meta.date);
    const res = Stark.analyze({
      line: key,
      measuredNm: fit.fwhm,
      measuredErrNm: fit.fwhmErr,
      instrNm: instr.fwhm || 0,
      instrEta: instr.eta || 0,
      gasTempK: tgas,
      vdwNm: vdw,
    });
    done.push({ key, line: L, fit, instr, res, dsName: ds.name, device, tgas, tgasFrom, vdw, window, when: new Date().toISOString() });
  }

  hydrogenResults = done.filter(d => d.res && d.res.ok);
  hydrogenRender(done, ds);

  const good = hydrogenResults.length;
  msg.textContent = good ? (good === 1 ? 'Измерено' : 'Измерено линий: ' + good) : 'Не вышло';
  msg.className = good ? 'status status--ok' : 'status status--warn';
}

function hydrogenRender(done, ds){
  const out = $('#hydOut');
  const esc = escHtml;
  const num = (v, d = 3) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(d));

  out.innerHTML = `<div class="hint" style="margin-bottom:var(--s-2)">Спектр: <b>${esc(ds.name)}</b></div>` + done.map(d => {
    if (d.error){
      return `<div class="status status--warn" style="margin-bottom:var(--s-2)"><b>${esc(d.line.label)}</b> ${esc(d.line.lambda.toFixed(3))} нм — ${esc(d.error)}</div>`;
    }
    const r = d.res, f = d.fit;
    const head = `<b>${esc(d.line.label)}</b> ${f.centre.toFixed(3)} нм`;

    if (!r.ok){
      return `<div style="margin-bottom:var(--s-3)">${head}
        <div class="status status--warn">${esc(r.error)}</div>
        <div class="hint">измеренная ширина ${num(f.fwhm)} нм, приборная ${num(r.instr)} нм, доплеровская ${num(r.doppler)} нм</div>
        ${(r.notes || []).map(n => '<div class="hint">' + esc(n) + '</div>').join('')}</div>`;
    }

    const neStr = r.ne.toExponential(2).replace('e+', '·10<sup>').replace(/<sup>(\d+)/, '<sup>$1</sup>');
    const spread = (r.neLo && r.neHi)
      ? ` (${r.neLo.toExponential(2)} … ${r.neHi.toExponential(2)})`
      : '';

    return `<div style="margin-bottom:var(--s-3)">
      ${head} &nbsp;|&nbsp; <b>n<sub>e</sub> = ${r.ne.toExponential(2)} см⁻³</b>${spread}
      <div class="tbl-wrap"><table class="tbl" style="margin-top:var(--s-2)">
        <tr><td>Измеренная ширина (FWHM)</td><td>${num(f.fwhm)}${f.fwhmErr ? ' ± ' + num(f.fwhmErr) : ''} нм, R² = ${f.r2.toFixed(4)}${f.window ? '<div class="hint">окно подгонки ' + f.window[0].toFixed(2) + '–' + f.window[1].toFixed(2) + ' нм' + (d.window ? ' (задано руками)' : '') + '</div>' : ''}</td></tr>
        <tr><td>Приборная</td><td>${num(r.instr)} нм${d.instr.etaAssumed ? ', форма принята гауссовой' : ', η = ' + num(d.instr.eta, 2)} → гаусс ${num(r.instrGauss)} / лоренц ${num(r.instrLorentz)} нм${d.instr.source ? '<div class="hint">' + esc(d.instr.source) + (d.instr.epoch ? ' — ' + esc(d.instr.epoch) : '') + (d.instr.outside ? ' (вне измеренного участка)' : '') + '</div>' : ''}</td></tr>
        <tr><td>Доплеровская</td><td>${num(r.doppler)} нм${d.tgas ? ' при T = ' + Math.round(d.tgas) + ' К (' + esc(d.tgasFrom) + ')' : ' — температура не задана'}</td></tr>
        <tr><td>Столкновительная</td><td>${d.vdw > 0 ? num(d.vdw) + ' нм (введена)' : 'не вводилась'}</td></tr>
        <tr><td>Лоренцева часть контура</td><td>${num(r.lorentzTotal)} нм</td></tr>
        <tr><td><b>Штарковская</b></td><td><b>${num(r.stark)} нм</b></td></tr>
      </table></div>
      ${hydrogenSamplingNote(f).map(n => '<div class="status status--warn" style="margin-top:var(--s-2)">' + esc(n) + '</div>').join('')}
      ${(r.notes || []).map(n => '<div class="status status--warn" style="margin-top:var(--s-2)">' + esc(n) + '</div>').join('')}
    </div>`;
  }).join('');

  /* Две линии дают независимые оценки одной величины. Расхождение вдвое
     и больше означает, что одна из поправок неверна — чаще всего
     столкновительная у Hα, — и молчать об этом нельзя. */
  const both = done.filter(d => d.res && d.res.ok);
  if (both.length === 2){
    const [a, b] = both.map(d => d.res.ne);
    const k = Math.max(a, b) / Math.min(a, b);
    out.insertAdjacentHTML('beforeend', k > 2
      ? `<div class="status status--warn">Hα и Hβ разошлись в ${k.toFixed(1)} раза. Одна и та же плазма даёт одну плотность,
         значит неверна какая-то из поправок — обычно столкновительная у Hα. Верить следует Hβ.</div>`
      : `<div class="status status--ok">Hα и Hβ согласуются с точностью до ${k.toFixed(2)} раза — поправки подобраны непротиворечиво.</div>`);
  }
}


/* ===== Отчёт в Word =====

   Пять разделов в том порядке, в каком их читают: условия, температура
   газа по OH, расшифровка спектра, температура возбуждения, ширина
   водородных линий и плотность электронов.

   Отличие от отчётов PDF рядом не в формате, а в назначении. Те собирают
   всё, что программа умеет сказать про один вид измерения, и объясняют,
   как оно получено. Этот — заготовка раздела статьи: числа, рисунки и
   ссылки на источники, без пояснений и почти без подписей. Всё, что
   программа могла бы рассказать о методе, здесь лишнее: это напишет
   человек, и написать он должен своими словами.

   Раздела не будет, если нечего в него положить: пустая рубрика с
   прочерком хуже её отсутствия — она обещает измерение, которого не было.

   Оговорки при этом остаются. Неразрешённая линия, невычтенная поправка,
   двух отсчётов на ширину — это не пояснения к методу, а свойства самого
   числа, и молча отдать его в статью нельзя. */

/* Ширина страницы A4 за вычетом полей по 20 мм — 170 мм, это 643 точки при
   96 на дюйм. В документе рисунок занимает 620, чтобы остался воздух.

   А СТРОИТСЯ он крупнее — в том размере, под который подбиралась раскладка,
   — и уменьшается уже в документе. Причина в том, что раскладка подписей
   в overview-fig.js считается через perPx = диапазон / ширина рисунка:
   на 620 точках вместо 1000 запас справа под крайнюю подпись вырастает
   в полтора раза (у спектра до 750 нм ось уезжала до 800), и во столько же
   раздаются сами подписи в единицах оси — соседние столбики наезжают друг
   на друга. Меняя размер, мы меняем не масштаб, а вёрстку.

   Уменьшение в документе этого не делает: оно сжимает готовую картинку
   целиком, вместе с подписями и промежутками между ними. Заодно растёт
   разрешение — при построении со scale 2 на странице выходит около
   300 точек на дюйм. */
const WORD_FIG_W = 733;                        // ширина в документе: 194 мм при полях 8 мм
const WORD_DECODE = { w: 1000, h: 620 };       // расшифровка: размер из scripts/fig-overview.js
const WORD_FIT = { w: 1000, h: 470 };          // подгонка: поле шире листа не бывает, а спектру нужна ширина
const WORD_BZ = { w: 820, h: 500 };            // больцмановский график

/* Картинка в документе: ширина всегда WORD_FIG_W, высота — по пропорции
   построенного рисунка. */
function wordImage(dataUrl, built){
  return { image: {
    dataUrl,
    widthPx: WORD_FIG_W,
    heightPx: Math.round(WORD_FIG_W * built.h / built.w),
  } };
}

const wordTable = (head, rows) => ({ table: { head, rows } });

/* Ссылки на литературу в отчёте — номером [n] в таблице, список — в конце
   документа (renderer/refs.js). Нумератор свой на каждый документ: его
   заводит wordBuildReport, а скрипты — scripts/lib/report-spectrum.js. */
let wordCiter = null;
function wordCite(...ids){
  return (typeof wordCiter !== 'undefined' && wordCiter) ? wordCiter(...ids) : '';
}

function wordDeviceLabel(id){
  if (!id) return '—';
  const p = deviceProfiles.get(id);
  return p && p.label ? p.label + ' (' + id + ')' : id;
}

function wordWhen(ds){
  const d = ds.meta && ds.meta.date;
  if (!d || !d.year) return '—';
  const p2 = (v) => String(v).padStart(2, '0');
  /* У .txt и .xlsx даты в файле нет — её называет человек (ключ --дата,
     описание опыта), и времени тогда нет. */
  if (d.given) return `${p2(d.day)}.${p2(d.month)}.${d.year} (в файле даты нет — указана при разборе)`;
  return `${p2(d.day)}.${p2(d.month)}.${d.year} ${p2(d.hour)}:${p2(d.minute)}`;
}

/* --- 1. Условия эксперимента --- */
function wordConditions(dss){
  /* В разделах отчёта — только таблицы и рисунки. Строка условий и
     поправка шкалы — строками той же таблицы: поправка относится к числам
     всех разделов (длины волн в них исправленные, в файле на диске — те,
     что записал спектрометр). */
  const note = $('#repConditions') ? $('#repConditions').value.trim() : '';
  const calibText = (ds) => String((ds.calib && ds.calib.info) || 'поправка не прикладывалась').replace(/\+ -/g, '− ');
  const calib = [...new Set(dss.filter(d => d.calib && d.calib.info).map(calibText))];
  const blocks = [{ h: 1, text: 'Условия эксперимента' }];
  const exp = (ds) => { const t = reportExposure(ds); return t != null ? String(t) : '—'; };
  const acc = (ds) => ((ds.meta && ds.meta.averages) != null ? String(ds.meta.averages) : '—');
  const range = (ds) => `${ds.x[0].toFixed(1)}–${ds.x[ds.x.length - 1].toFixed(1)}`;
  /* Чувствительность прибора — тоже условие всех разделов: интенсивности
     на разных длинах волн сравнимы, только если она учтена. */
  /* Из описания калибровки в отчёт идёт её происхождение; как отклик
     сглажен и к чему приведён — в методике, раздел 1. */
  const short = (s) => String(s).split(', отклик на фотон')[0].split(': «чёрный')[0].trim();
  const respText = (ds) => ds.response && ds.response.info
    ? 'учтена: ' + short(ds.response.info)
    : ((typeof SpecResponse !== 'undefined' && SpecResponse.entry(deviceOf(ds)))
      ? 'не учтена' : 'не учтена: калибровки прибора нет');
  /* Световод — отдельной строкой: его форма есть и у приборов без калибровки. */
  const fiberText = (ds) => {
    if (ds.response && ds.response.fiber) return 'учтено: ' + short(ds.response.fiber);
    if (typeof SpecResponse === 'undefined') return 'не учтено';
    const fb = SpecResponse.fiberFor(ds, deviceOf(ds));
    return fb.ok ? 'не учтено' : 'не учтено: ' + fb.why;
  };

  if (dss.length === 1){
    const ds = dss[0];
    const rows = [
      ['Файл', ds.name.split('/').pop()],
      ['Спектрометр', wordDeviceLabel(deviceOf(ds))],
      ['Диапазон, нм', range(ds)],
      ['Экспозиция, мс', exp(ds)],
      ['Накоплений', acc(ds)],
      ['Снят', wordWhen(ds)],
    ];
    if (note) rows.push(['Условия', note]);
    if (calib.length) rows.push(['Шкала длин волн', calib.join('; ')]);
    rows.push(['Спектральная чувствительность', respText(ds)]);
    rows.push(['Пропускание световода', fiberText(ds)]);
    blocks.push(wordTable(['Параметр', 'Значение'], rows));
    return blocks;
  }

  blocks.push(wordTable(['Файл', 'Спектрометр', 'Диапазон, нм', 'Экспозиция, мс', 'Накоплений', 'Снят'],
    dss.map(ds => [ds.name.split('/').pop(), wordDeviceLabel(deviceOf(ds)), range(ds), exp(ds), acc(ds), wordWhen(ds)])));
  const extra = [];
  if (note) extra.push(['Условия', note]);
  const scaleRow = calib.length;
  /* По строке на прибор, с именем прибора: в общем документе приборов до
     четырёх, у каждого своя калибровка, и склеенные через «;» четыре
     описания читались как одно сплошное предложение. */
  const perDevice = (text) => {
    const seen = new Map();                       // прибор → строка
    for (const ds of dss) seen.set(wordDeviceLabel(deviceOf(ds)), text(ds));
    const out = [];
    for (const [dev, v] of seen) {
      if (out.length) out.push({ br: true });
      out.push(dev + ' — ' + v);
    }
    return out.length === 1 ? out[0] : out;
  };
  if (scaleRow) extra.push(['Шкала длин волн', perDevice(calibText)]);
  extra.push(['Спектральная чувствительность', perDevice(respText)]);
  extra.push(['Пропускание световода', perDevice(fiberText)]);
  if (extra.length) blocks.push(wordTable(['Параметр', 'Значение'], extra));
  return blocks;
}

/* --- 2. Температура газа по OH ---

   Данные рисунка выгружаются отдельным файлом: рисунок в статью почти
   всегда перерисовывают под её оформление, и делать это по картинке
   нельзя. В файле три колонки — измеренное с вычтенным фоном, модель и
   сам фон, — то есть ровно то, из чего рисунок построен. */
function wordFitCsv(run){
  const bl = run.baseline && run.baseline.length ? run.baseline : run.xs.map(() => 0);
  const head = ['lambda_nm', 'experiment', 'baseline', 'experiment_minus_baseline', 'model'];
  const parts = run.parts || [];
  parts.forEach((_, i) => head.push('model_part_' + (i + 1)));

  const lines = [head.join(';')];
  for (let i = 0; i < run.xs.length; i++){
    const row = [
      run.xs[i].toFixed(4),
      run.ys[i].toFixed(4),
      bl[i].toFixed(4),
      (run.ys[i] - bl[i]).toFixed(4),
      (run.model[i] - bl[i]).toFixed(4),
    ];
    for (const p of parts) row.push((p[i] - bl[i]).toFixed(4));
    lines.push(row.join(';'));
  }
  return lines.join('\r\n');
}

async function wordPublishFitData(run, stamp){
  if (!window.report || !window.report.publishData) return null;
  const safe = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
  const nice = [...new Set(String(run.systemName || run.system).split('+')
    .map((s) => sysName(s.trim())))].join(' + ');
  const rel = `${stamp}/${safe(run.label || run.dsName)} — ${safe(nice)}.csv`;
  try {
    const r = await window.report.publishData(rel, wordFitCsv(run));
    return r && r.ok ? r : { error: (r && r.error) || 'не вышло' };
  } catch (e) {
    return { error: String(e.message || e) };
  }
}

/* Почему температура компоненты не принята.

   Правило годности одно (rotOk / vibOk), но провалиться можно по трём
   разным причинам, и в отчёте они читаются по-разному. Голое «не
   определяется» сбивает с толку: компонента-то в модели участвует, её
   амплитуда подогнана и вклад посчитан — просто по этому участку её
   температура не измеряется. Поэтому пишем причину.

   determined — задаёт ли участок температуру вообще (плечо по энергии),
   T и err — само значение, share — вклад компоненты в окно. */
function synthWhyNot(determined, T, err, share){
  if (!determined) return 'в окне мало разных энергий верхних уровней';
  if (Number.isFinite(share) && share <= 0.1) return `на компоненту приходится ${(100 * share).toFixed(0)} % окна — меньше порога в 10 %`;
  const rel = (Number.isFinite(err) && T > 0) ? err / T : Infinity;
  if (!(rel < 0.3)) return Number.isFinite(err)
    ? `погрешность ${Math.round(100 * rel)} % — больше порога в 30 %`
    : 'погрешность не оценивается';
  return 'не определяется';
}

/* Ячейка таблицы: значение или «не определяется» с причиной. */
function synthCell(ok, T, err, why){
  const num = (v) => (Number.isFinite(v) ? v.toFixed(0) : '—');
  return ok ? `${num(T)} ± ${num(err)}` : 'не определяется: ' + why;
}

async function wordTemperature(stamp, runsIn){
  const runs = runsIn || (synthRuns.length ? synthRuns : (synthLastFit ? [synthLastFit] : []));
  if (!runs.length) return [];

  const blocks = [{ h: 1, text: 'Температура газа по молекулярным полосам' }];
  const num = (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  for (const run of runs){
    if (runs.length > 1) blocks.push({ h: 2, text: run.label || run.dsName });

    const dataUrl = await synthFigurePng(run, WORD_FIT.w, WORD_FIT.h, 'en', { hideExtra: true });
    blocks.push(wordImage(dataUrl, WORD_FIT));

    const rows = [];
    if (run.mixture){
      /* Сначала то, что определилось: строка «не определяется» первой читается
         как будто ничего не вышло. Внутри порядок прежний — холодная перед
         горячей. */
      /* sy.rotCell, run.rotHead, run.extraParams — готовые подписи от
         отчётов без окна (scripts/lib/method-spread.js: разброс по
         вариантам метода, оценки, холодная зона); в окне их нет. */
      const shownRot = (sy) => !!(sy.rotOk || sy.rotCell);
      const ordered = run.systems.map((sy, i) => ({ sy, i }))
        .sort((p, q) => (Number(shownRot(q.sy)) - Number(shownRot(p.sy))) || (p.i - q.i))
        .map((p) => p.sy);
      for (const sy of ordered){
        /* Вторая компонента, у которой T не определилась, в отчёт не идёт:
           её температура ничего не значит, а доля — проценты окна. */
        if (/, добавочная компонента модели$/.test(sy.name) && !shownRot(sy)) continue;
        rows.push([
          sysName(sy.label || sy.name),
          sy.rotCell || synthCell(sy.rotOk, sy.Trot, sy.errTrot, sy.rotWhy),
          synthCell(sy.vibOk, sy.Tvib, sy.errTvib, sy.vibWhy),
          (100 * sy.share).toFixed(0) + ' %',
        ]);
      }
      blocks.push(wordTable(['Система', run.rotHead || 'T вращ., К', 'T кол., К', 'Доля в окне'], rows));
    } else {
      rows.push([
        sysName(run.systemName),
        synthCell(run.rotOk, run.Trot, run.errTrot, run.rotWhy),
        synthCell(run.vibOk, run.Tvib, run.errTvib, run.vibWhy),
      ]);
      blocks.push(wordTable(['Система', 'T вращ., К', 'T кол., К'], rows));
    }

    /* Параметры, источники списков линий и ссылка на данные рисунка —
       строками таблицы: в разделе только рисунок и таблицы, статьи —
       номерами [n], список — в конце документа. */
    const keys = [...new Set(String(run.system || '').split('+'))]
      .flatMap(k => (typeof Refs !== 'undefined' && Refs.SYSTEM_REFS[k]) || []);
    const cites = keys.length ? wordCite(...new Set(keys)) : '';
    const pub = await wordPublishFitData(run, stamp);
    const params = [
      ['Участок, нм', `${run.from.toFixed(1)}–${run.to.toFixed(1)}`],
      ['Аппаратная функция, нм', `${num(run.fwhm, 3)}${run.shape === 'voigt' ? ', псевдофойгт (доля лоренцева контура 0.35)' : ''}${run.fixFwhm ? ' — в подгонке не менялась' : ''}`],
      ['Линий в расчёте', String(run.lineCount ?? '—')],
      ['R²', num(run.r2, 4)],
    ];
    if (cites) params.push(['Списки линий', cites]);
    if (run.extraParams) params.push(...run.extraParams);
    if (pub && pub.url) params.push(['Данные рисунка (эксперимент, фон, модель)', [{ link: pub.url, text: pub.name }]]);
    else if (pub && pub.error) params.push(['Данные рисунка', 'на Google Drive не выгружены: ' + pub.error]);
    blocks.push(wordTable(['Параметр', 'Значение'], params));
  }

  return blocks;
}

/* --- 3. Расшифровка спектра ---

   Один рисунок — один прибор: отсчёты разных спектрометров несопоставимы
   даже при равной экспозиции. Подписи на рисунке — на английском. */
function wordDecodeGroups(){
  return Object.keys(OverviewFig.SYSTEMS)
    .filter(k => OVERLAYS[k])
    .map(k => ({
      key: k,
      name: OverviewFig.SYSTEMS[k][0],
      color: OverviewFig.SYSTEMS[k][1],
      short: OverviewFig.SYSTEMS[k][2],
      useLabel: !!OverviewFig.SYSTEMS[k][3],
      kind: OVERLAYS[k].kind,
      lines: OVERLAYS[k].lines,
    }));
}

/* opts.veto(λ, ширина) — «эту особенность не подписывать». Нужна для
   второго порядка решётки: у приборов без отрезающего фильтра полоса из
   УФ повторяется на удвоенной длине волны, и по одному спектру её не
   отличить от настоящей. Кто и как это распознаёт — scripts/lib/report-spectrum.js
   (secondOrderVeto): по спектру соседнего прибора той же съёмки. */
async function wordDecode(dss, opts = {}){
  /* Отчёт — один спектр, и расшифровывается он, какого бы прибора ни был.
     Прежний отбор «широкий или заходящий в УФ» имел смысл, пока в один
     документ складывались спектры нескольких приборов. */
  const wide = dss;
  if (!wide.length) return [];

  /* opts.only — какие системы таблицы окна оставить (ключ --системы у
     spectrum-report.js): на грубом приборе (0804077U1, шаг 0.56 нм) таблица
     находит «канты» C₂ Swan и N₂ и синие линии Ar на пиках лантана. */
  const groups = wordDecodeGroups().filter(g => !opts.only || opts.only.includes(g.key));
  /* Спектры, названные человеком (spectrum-report.js --элементы=Zn I,W I,LaO):
     атомы — из lines/decode-lines.json, полосы — канты по Пирсу–Гейдону
     (scripts/lib/report-spectrum.js, elementGroups). Таблицы окна (OVERLAYS)
     не трогаются: в других спектрах эти линии подписываться не должны. */
  if (opts.extra && opts.extra.length) groups.push(...opts.extra);
  /* Призраки второго порядка (scripts/lib/report-spectrum.js): одна подпись
     на область, серым — это не излучение плазмы, а повтор ультрафиолета. */
  if (opts.ghosts && opts.ghosts.length){
    groups.push({
      /* Имя — для таблицы отчёта, подпись на рисунке берётся из label:
         рисунки отчёта по-английски, таблицы по-русски. */
      key: 'second_order', name: 'второй порядок решётки', short: '2-й порядок',
      color: '#8c8c8c', useLabel: true, kind: 'ghost',
      lines: opts.ghosts.map((g) => ({
        lambda: g.x,
        label: '2nd order of ' + Math.round(g.parent) + ' nm',
      })),
    });
  }
  const blocks = [{ h: 1, text: 'Расшифровка спектра' }];

  for (const ds of wide){
    /* Отнесение линий идёт по неделённым отсчётам: поиск пиков берёт одну
       оценку шума на весь спектр, а после деления на отклик она перестаёт
       годиться для краёв диапазона — у EVA на самом краю 515 нм так
       появлялся кант C₂ Swan 516.5 нм там, где стоит шум. Рисунок строится
       из того же массива, чтобы подписи отвечали тому, что на нём видно. */
    const panel = {
      name: ds.name.split('/').pop(),
      x: Array.from(ds.x),
      y: Array.from(ds.yRaw ?? ds.yEff ?? ds.y),
    };
    if (wide.length > 1) blocks.push({ h: 2, text: panel.name });

    const figOpts = opts.veto ? { veto: opts.veto } : {};
    const ranges = OverviewFig.splitRanges(panel, groups, figOpts);
    const found = [];
    for (const [k, [from, to]] of ranges.entries()){
      const f = OverviewFig.build({
        panel, groups, lang: 'en', from, to, ...figOpts,
        maxPerGroup: 8, figWidthPx: WORD_DECODE.w, figHeightPx: WORD_DECODE.h,
      });
      const dataUrl = await reportPng(f.traces, f.layout, WORD_DECODE.w, WORD_DECODE.h);
      const img = wordImage(dataUrl, WORD_DECODE);
      /* Части спектра — парами на страницу, друг под другом: две по 12 см
         помещаются на A4 при полях 8 мм. Первая из пары не отрывается от
         второй. */
      if (k % 2 === 0 && k + 1 < ranges.length) img.image.keepNext = true;
      blocks.push(img);
      for (const g of f.found) found.push(g);
    }

    /* Таблица нужна затем, что подписей на рисунке меньше, чем найденных
       линий: в столбик их влезает восемь на систему. */
    const byName = new Map();
    for (const g of found){
      const cur = byName.get(g.name) || { total: 0, lam: [] };
      cur.total += g.total || g.lines.length;
      cur.lam.push(...(g.allLambda || g.lines.map(l => l.lambda)));
      byName.set(g.name, cur);
    }
    /* opts.confirmed — Map «имя системы → подтверждённые длины волн»
       (spectrum-report.js --кадры: проверка сдвигом по слагаемым серии).
       Тогда в таблице ещё столбец — подтверждённые линии, которых на рисунке
       нет: на среднем спектре они после усреднения слабее порога (источник
       светит в немногих кадрах) или слились с соседней линией другой системы.
       На 0804077U1 так не доходило до рисунка 23 линии из 62. */
    const conf = opts.confirmed && opts.confirmed.size ? opts.confirmed : null;
    const fmt = (list) => list.slice().sort((a, b) => a - b).map(l => l.toFixed(1)).join(', ');
    if (byName.size || conf){
      const rows = [...byName.entries()].map(([name, v]) => {
        const row = [name.replace(/<\/?su[bp]>/g, ''), String(v.total), fmt(v.lam)];
        if (conf) row.push(fmt((conf.get(name) || []).filter(c => !v.lam.some(l => Math.abs(l - c) < 1e-3))) || '—');
        return row;
      });
      if (conf) for (const [name, list] of conf) if (!byName.has(name) && list.length) rows.push([name, '0', '—', fmt(list)]);
      blocks.push(wordTable(
        conf ? ['Система', 'Линий на рисунке', 'Длины волн, нм', 'Ещё найдены при разложении серии, нм']
             : ['Система', 'Линий найдено', 'Длины волн, нм'],
        rows
      ));
    }
  }

  return blocks;
}

/* --- 4. Температура возбуждения --- */
/* Больцмановский рисунок для отчёта — описание Plotly отдельно от сборки,
   чтобы тем же кодом его снимали и окно, и scripts/fig-report.js.
   f: { points: [{x: E, эВ; y; label}], slope, intercept, mode: 'atomic'|'molecular' } */
function bzFigureSpec(f, lang){
  const xs = f.points.map(p => p.x), ys = f.points.map(p => p.y);
  const xfit = [Math.min(...xs), Math.max(...xs)];
  /* Подписи без наложений — раскладка в пикселях.

     Считать в долях осей нельзя: по горизонтали и вертикали масштаб
     разный, и «квадратный» зазор выходил вытянутым. Поле рисунка —
     WORD_BZ за вычетом полей (728×428), сами данные занимают около 0.88
     поля (Plotly оставляет запас по краям), отсюда перевод.

     Занятыми считаются не только поставленные подписи, но и все маркеры:
     иначе подпись садится на соседнюю точку — так «727.3» оказывалась
     поверх своего же маркера, а «675.3» и «687.1» сливались в «675.3687.1».

     Место ищется в восьми положениях вокруг точки, затем — на удалении
     в два, три, четыре и шесть шагов с выноской к точке. Подписаны все
     точки: рисунок, где у части точек длина волны есть, а у части нет,
     читается так, будто линии разного сорта. */
  const spanX = (Math.max(...xs) - Math.min(...xs)) || 1, spanY = (Math.max(...ys) - Math.min(...ys)) || 1;
  const PX = spanX / (728 * 0.88), PY = spanY / (428 * 0.88);   // единиц оси на пиксель
  const LAB = 14;                                               // кегль подписи
  const MARKER = 8;                                             // диаметр маркера
  const pad = 3;                                                // зазор между подписями
  const boxW = (l) => (String(l).length * LAB * 0.6 + 2 * pad) * PX;
  const boxH = (LAB * 1.2 + 2 * pad) * PY;
  const gapX = (MARKER / 2 + 3) * PX, gapY = (MARKER / 2 + 3) * PY;
  const placed = xs.map((x, i) => ({                            // маркеры заняты сразу
    x0: x - (MARKER / 2 + 1) * PX, x1: x + (MARKER / 2 + 1) * PX,
    y0: ys[i] - (MARKER / 2 + 1) * PY, y1: ys[i] + (MARKER / 2 + 1) * PY,
  }));
  /* Подпись не должна выходить за рамку: Plotly оставляет по краям около
     6 % размаха, дальше идёт поле рисунка, и текст там обрезается осью. */
  const lim = {
    x0: Math.min(...xs) - 0.055 * spanX, x1: Math.max(...xs) + 0.055 * spanX,
    y0: Math.min(...ys) - 0.055 * spanY, y1: Math.max(...ys) + 0.055 * spanY,
  };
  const outside = (b) => b.x0 < lim.x0 || b.x1 > lim.x1 || b.y0 < lim.y0 || b.y1 > lim.y1;
  const hits = (b) => outside(b) || placed.some((q) => b.x0 < q.x1 && q.x0 < b.x1 && b.y0 < q.y1 && q.y0 < b.y1);
  /* Сначала отдельно стоящие точки: в гроздь подпись поставить труднее. */
  const crowd = xs.map((x, i) => xs.filter((x2, j) => j !== i
    && Math.abs(x2 - x) < 60 * PX && Math.abs(ys[j] - ys[i]) < 30 * PY).length);
  const order = f.points.map((p, i) => i).sort((a, b) => crowd[a] - crowd[b] || xs[a] - xs[b]);
  const pos = new Array(xs.length).fill('top center');
  const text = new Array(xs.length).fill('');
  const boxes = (x, y, w) => [
    ['top center',    { x0: x - w / 2, x1: x + w / 2, y0: y + gapY, y1: y + gapY + boxH }],
    ['bottom center', { x0: x - w / 2, x1: x + w / 2, y0: y - gapY - boxH, y1: y - gapY }],
    ['middle right',  { x0: x + gapX, x1: x + gapX + w, y0: y - boxH / 2, y1: y + boxH / 2 }],
    ['middle left',   { x0: x - gapX - w, x1: x - gapX, y0: y - boxH / 2, y1: y + boxH / 2 }],
    ['top right',     { x0: x + gapX, x1: x + gapX + w, y0: y + gapY, y1: y + gapY + boxH }],
    ['top left',      { x0: x - gapX - w, x1: x - gapX, y0: y + gapY, y1: y + gapY + boxH }],
    ['bottom right',  { x0: x + gapX, x1: x + gapX + w, y0: y - gapY - boxH, y1: y - gapY }],
    ['bottom left',   { x0: x - gapX - w, x1: x - gapX, y0: y - gapY - boxH, y1: y - gapY }],
  ];
  /* Сама прямая — препятствие мягкое: сначала ищем место в стороне от неё,
     и только если такого нет, ставим подпись поверх. Жёстким её делать
     нельзя — на тесном плоте она проходит через всё поле, и подписи
     уехали бы на выносках без нужды. */
  const crossesFit = (b) => {
    const yAt = (x) => f.slope * x + f.intercept;
    const ya = yAt(b.x0), yb = yAt(b.x1);
    return !(Math.max(ya, yb) < b.y0 || Math.min(ya, yb) > b.y1);
  };
  const leaders = [];                           // точки, до которых подпись ведут выноской
  for (const i of order){
    const w = boxW(f.points[i].label);
    let done = false;
    for (const soft of [true, false]){
      for (const [where, box] of boxes(xs[i], ys[i], w)){
        if (hits(box) || (soft && crossesFit(box))) continue;
        placed.push(box); text[i] = f.points[i].label; pos[i] = where;
        done = true; break;
      }
      if (done) break;
    }
    if (done) continue;
    for (const k of [2, 3, 4, 6]){
      const free = boxes(xs[i], ys[i], w).map(([, box]) => {
        const dx = ((box.x0 + box.x1) / 2 - xs[i]) * k, dy = ((box.y0 + box.y1) / 2 - ys[i]) * k;
        return { box: { x0: xs[i] + dx - w / 2, x1: xs[i] + dx + w / 2,
                        y0: ys[i] + dy - boxH / 2, y1: ys[i] + dy + boxH / 2 }, dx, dy };
      }).find((c) => !hits(c.box));
      if (!free) continue;
      placed.push(free.box);
      leaders.push({ x: xs[i], y: ys[i], dx: free.dx, dy: free.dy, label: f.points[i].label });
      break;
    }
  }
  /* Температура на поле, как у рисунка подгонки: рисунок вынимают
     в презентацию без подписи под ним. */
  const tText = Number.isFinite(f.T)
    ? (f.mode === 'atomic' ? 'T<sub>exc</sub> = ' : 'T = ') + Math.round(f.T) +
      (Number.isFinite(f.dT) ? ' ± ' + Math.round(f.dT) : '') + ' K'
    : null;
  return {
    traces: [
      { x: xs, y: ys, mode: 'markers+text', type: 'scatter', text,
        textposition: pos, marker: { size: 8, color: '#000' } },
      { x: xfit, y: xfit.map(x => f.slope * x + f.intercept), mode: 'lines', type: 'scatter',
        line: { color: '#c0392b', width: 1.6 } },
    ],
    layout: {
      margin: { l: 74, r: 18, t: 14, b: 58 },
      paper_bgcolor: '#fff', plot_bgcolor: '#fff',
      font: { family: 'Arial, Helvetica, sans-serif', color: '#000', size: 14 },
      xaxis: { title: { text: lang === 'en' ? 'Upper level energy E<sub>k</sub> (eV)' : 'E верхнего уровня, эВ', font: { size: 16 } }, showline: true, linecolor: '#000', ticks: 'outside', mirror: true, gridcolor: '#e8e8e8' },
      yaxis: { title: { text: f.mode === 'atomic' ? 'ln(I / gA)' : 'ln(I / ν⁴qS)', font: { size: 16 } }, showline: true, linecolor: '#000', ticks: 'outside', mirror: true, gridcolor: '#e8e8e8' },
      showlegend: false,
      /* Прямая идёт вниз слева направо, поэтому правый верхний угол пуст. */
      annotations: [
        ...(tText ? [{
          x: 0.98, y: 0.97, xref: 'paper', yref: 'paper', xanchor: 'right', yanchor: 'top',
          showarrow: false, text: tText, font: { size: 15, color: '#000' },
        }] : []),
        /* Выноски: смещение задаётся в пикселях (ax, ay), поэтому доли
           размаха переводятся по полю рисунка WORD_BZ за вычетом полей и
           с поправкой на запас Plotly по краям (≈ 0.88). ay вниз
           положительный, поэтому знак по ординате обратный. */
        ...leaders.map((l) => ({
          x: l.x, y: l.y, text: l.label, showarrow: true,
          ax: l.dx / PX, ay: -l.dy / PY,
          arrowhead: 0, arrowwidth: 0.8, arrowcolor: '#888', standoff: 4,
          font: { size: 14, color: '#000' }, xanchor: 'center', yanchor: 'middle',
        })),
      ],
    },
  };
}

async function wordExcitation(fitIn){
  const f = fitIn !== undefined ? fitIn : bzLastFit;
  if (!f || !Number.isFinite(f.T)) return [];

  const blocks = [{ h: 1, text: 'Температура возбуждения' }];

  const spec = bzFigureSpec(f, 'en');
  const dataUrl = await reportPng(spec.traces, spec.layout, WORD_BZ.w, WORD_BZ.h);
  blocks.push(wordImage(dataUrl, WORD_BZ));

  /* Всё, что относится к числу, — строками одной таблицы: способ меры,
     источник вероятностей переходов, проверка по общему верхнему уровню,
     устойчивость. Неустойчивый наклон или погрешность больше трети
     температуры — пометка «(оценка)» у самого числа. */
  const rough = f.robust === false || (Number.isFinite(f.dT) && f.dT > 0.35 * f.T);
  const rows = [
    ['Излучатель', spName(f.element) || '—'],
    ['Линий', String(f.n)],
    ['Размах энергий верхних уровней, эВ', f.span.toFixed(2)],
    ['R²', f.r2.toFixed(4)],
    [f.mode === 'atomic' ? 'T возб., K' : 'T, K',
      `${f.T.toFixed(0)} ± ${Number.isFinite(f.dT) ? f.dT.toFixed(0) : '?'}` + (rough ? ' (оценка)' : '')],
  ];
  if (f.mode === 'atomic'){
    rows.push(['Вероятности переходов', 'NIST ASD ' + wordCite('nist') +
      (f.accs && f.accs.length ? ', классы точности ' + f.accs.join(', ') : '')]);
  }
  if (f.branches.length){
    const w = f.branches[0];
    /* Расхождение само по себе ничего не говорит: его надо сравнивать
       с тем, насколько прямая опускается по всему участку. */
    const lams = w.lam.map(l => l.toFixed(1));
    const lamList = lams.length > 1 ? lams.slice(0, -1).join(', ') + ' и ' + lams[lams.length - 1] : lams[0];
    rows.push(['Линии с общего верхнего уровня', `${lamList} нм (${w.E.toFixed(2)} эВ): ` +
      `расхождение ${w.spread.toFixed(2)} по ln(I/gA); по всему участку прямая опускается на ${f.drop.toFixed(2)}`]);
  }
  if (f.robust === false) rows.push(['Устойчивость', (f.robustWhy || []).join('; ')]);
  blocks.push(wordTable(['Параметр', 'Значение'], rows));
  return blocks;
}

/* --- 5. Полуширина Hα, Hβ и плотность электронов --- */
/* Список измерений — параметром: документ собирается по одному спектру,
   и в него идут только измерения этого спектра. Без параметра — все. */
/* Степень десятки словами читателя: 4.91e+15 → 4.9·10¹⁵. */
function expTen(v, digits){
  if (!Number.isFinite(v)) return String.fromCharCode(0x2014);
  const e = Math.floor(Math.log10(Math.abs(v)));
  const m = v / Math.pow(10, e);
  const sup = String(e).replace(/-/g, '⁻').replace(/\d/g, (d) => '⁰¹²³⁴⁵⁶⁷⁸⁹'[+d]);
  return m.toFixed(digits == null ? 1 : digits) + '·10' + sup;
}

function wordHydrogen(resultsIn){
  return wordHydrogenOf(resultsIn || hydrogenResults);
}

function wordHydrogenOf(hydrogenResults){
  if (!hydrogenResults.length) return [];

  const num = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '—');

  /* Оговорки — коротко, в столбце «Примечание»: это свойства числа, а
     полные формулировки и их основания — в «Методике». */
  const tags = (d) => {
    const out = [];
    const n = d.fit && d.fit.perFwhm;
    if (n > 0 && n < 3) out.push('< 3 пикселей на ширину');
    else if (n > 0 && n < 5) out.push('3–5 пикселей на ширину');
    for (const t of (d.res.notes || [])){
      if (/не превышает приборную/.test(t)) out.push('не разрешена');
      else if (/Приборная ширина не задана/.test(t)) out.push('нет аппаратной функции');
      else if (/Газовая температура не задана/.test(t)) out.push('без доплера');
      else if (/столкновени/.test(t) && /не вводилась/.test(t)) out.push('без поправки на столкновения');
      else if (/держится на ней/.test(t)) out.push('держится на поправке на столкновения');
      else if (/бо́льшую часть/.test(t)) out.push('штарковская доля мала');
    }
    return out.join('; ') || '—';
  };
  const rows = hydrogenResults.map(d => [
    d.line.label,
    `${num(d.fit.fwhm)}${d.fit.fwhmErr ? ' ± ' + num(d.fit.fwhmErr) : ''}`,
    num(d.res.instr),
    num(d.res.doppler),
    d.vdw > 0 ? num(d.vdw) : '—',
    num(d.res.stark),
    expTen(d.res.ne),
    tags(d),
  ]);

  const blocks = [
    { h: 1, text: 'Ширина линий водорода и плотность электронов' },
    wordTable(['Линия', 'Измеренная, нм', 'Приборная, нм', 'Доплеровская, нм',
      'Столкновительная, нм', 'Штарковская, нм', ['n', { text: 'e', sub: true }, ', см⁻³'], 'Примечание'], rows),
  ];

  /* Входные данные числа и источники — строками второй таблицы. */
  const params = [];
  const tg = [...new Set(hydrogenResults.map(d => d.tgas
    ? Math.round(d.tgas) + ' K' + (d.tgasFrom ? ' (' + d.tgasFrom + ')' : '') : null).filter(Boolean))];
  if (tg.length) params.push(['Газовая температура', tg.join('; ')]);
  const vf = [...new Set(hydrogenResults.filter(d => d.vdw > 0)
    .map(d => (d.vdwFrom || 'задана') + (d.vdwRef ? ' ' + wordCite(d.vdwRef) : '')))];
  if (vf.length) params.push(['Столкновительная ширина', vf.join('; ')]);
  const srcs = [...new Set(hydrogenResults.map(d => d.instr && d.instr.source
    ? d.instr.source + (d.instr.epoch ? '; ' + d.instr.epoch : '') : null).filter(Boolean))];
  if (srcs.length) params.push(['Приборная ширина', srcs.join('; ')]);
  const wins = hydrogenResults.filter(d => d.window && d.fit.window)
    .map(d => `${d.line.label}: ${d.fit.window[0].toFixed(2)}–${d.fit.window[1].toFixed(2)} нм`);
  if (wins.length) params.push(['Окно подгонки', wins.join('; ')]);
  params.push(['Плотность по штарковской ширине', wordCite('gigosos2003')]);
  params.push(['Деконволюция контура Фойгта', wordCite('olivero1977', 'thompson1987')]);
  blocks.push(wordTable(['Параметр', 'Значение'], params));

  return blocks;
}

/* --- сборка --- */
/* Отчёт по видимому спектру.

   По умолчанию считается заново по тем же правилам, что в
   scripts/spectrum-report.js: OH двумя вращательными компонентами и N₂ C–B
   на 305.5–316.5 нм, Ar I своим участком, водород с заданной температурой
   газа. Документ из окна и документ из командной строки получаются
   одинаковыми, потому что собирает их один и тот же скрипт — окно только
   просит главный процесс его запустить.

   Галочка «Брать ручную подгонку и метки» переключает на прежнее поведение:
   в документ идёт то, что подобрано в этой сессии (wordBuildReportManual).
   Это нужно, когда окно подгонки выбрано руками или метки больцман-плота
   расставлены не автопоиском. */
async function wordBuildReport(){
  const manual = $('#repManual') && $('#repManual').checked;
  if (manual) return wordBuildReportManual();

  const msg = $('#repMsg'), log = $('#repLog');
  const dss = dataSets.filter(d => d.isVisible !== false);
  if (!dss.length){
    msg.textContent = 'Не открыт ни один спектр';
    msg.className = 'status status--warn';
    return;
  }
  if (typeof batch === 'undefined'){
    msg.textContent = 'запуск отчёта недоступен';
    msg.className = 'status status--error';
    return;
  }
  const btn = $('#repWord');
  btn.disabled = true;
  batchTarget = '#repLog';
  if (log) log.textContent = '';
  msg.textContent = 'считаю…';
  msg.className = 'status';
  try {
    const r = await batch.run({
      files: dss.map(d => d.name),
      conditions: ($('#repConditions').value || '').trim() || null,
      drive: true,
      gasT: Number($('#hydTgas') && $('#hydTgas').value) || 3000,
      vdw: 'авто',
      windowHb: (($('#hydWinL') && $('#hydWinL').value) && ($('#hydWinR') && $('#hydWinR').value))
        ? `${$('#hydWinL').value},${$('#hydWinR').value}` : null,
      sections: { bands: true, decode: true, excitation: true, hydrogen: true },
    });
    if (r && r.ok){ msg.textContent = 'готово'; msg.className = 'status status--ok'; }
    else { msg.textContent = (r && r.error) || 'не вышло'; msg.className = 'status status--error'; }
  } catch (e){
    msg.textContent = String(e && e.message || e);
    msg.className = 'status status--error';
  } finally { btn.disabled = false; }
}

async function wordBuildReportManual(){
  const msg = $('#repMsg');
  const dss = dataSets.filter(d => d.isVisible !== false);
  if (!dss.length){
    msg.textContent = 'Не открыт ни один спектр';
    msg.className = 'status status--warn';
    return;
  }

  msg.textContent = 'Собираю документ…';
  msg.className = 'status';

  /* Один спектр — один документ: спектры разных приборов в одном файле
     не смешиваются, а сравнение по высоте — отдельный документ
     (scripts/height-report.js). В документ спектра идёт только то, что
     посчитано по нему: подгонки — по dsName, больцман-плот — если все его
     метки стоят на этом спектре, водород — по dsName. */
  try {
    const stamp = new Date().toISOString().slice(0, 10);
    const runsAll = synthRuns.length ? synthRuns : (synthLastFit ? [synthLastFit] : []);
    const typed = $('#repTitle') && $('#repTitle').value.trim();
    const saved = [];

    for (const ds of dss){
      const title = (dss.length === 1 && typed) ? typed : reportShort(ds.name);
      /* Свой нумератор литературы на документ: [n] в таблицах, список — в конце. */
      wordCiter = (typeof Refs !== 'undefined') ? Refs.citer() : null;
      const blocks = [];
      blocks.push(...wordConditions([ds]));
      blocks.push(...await wordTemperature(stamp, runsAll.filter(r => r.dsName === ds.name)));
      blocks.push(...await wordDecode([ds]));
      blocks.push(...await wordExcitation(bzLastFit && bzLastFit.dsName === ds.name ? bzLastFit : null));
      blocks.push(...wordHydrogen(hydrogenResults.filter(d => d.dsName === ds.name)));
      if (wordCiter) blocks.push(...wordCiter.blocks());
      wordCiter = null;

      const r = await window.report.docx(title, blocks, title, dss.length === 1);
      if (r.canceled) continue;
      if (!r.ok) throw new Error(r.error || 'не удалось сохранить');
      saved.push(r.path.split(/[\\/]/).pop());
    }

    if (!saved.length){ msg.textContent = ''; return; }
    msg.textContent = 'Сохранено: ' + saved.join(', ');
    msg.className = 'status status--ok';
  } catch (e){
    msg.textContent = 'Не вышло: ' + (e.message || e);
    msg.className = 'status status--error';
  }
}

/* Отчёт по приборному контуру: рисунки и числа, которые можно отправить
   как есть. Оформление то же, что у отчёта по температуре — измерение
   точками, модель линией, оси в журнальном стиле. */
async function apparBuildReport(){
  const msg = $('#apparMsg');
  if (!apparMeasurements.length){
    msg.textContent = 'Сначала измерьте хотя бы одну линию';
    msg.className = 'status status--warn';
    return;
  }
  msg.textContent = 'Собираю отчёт…';
  msg.className = 'status';

  const esc = escHtml;
  const ax = {
    showline: true, linewidth: 1.6, linecolor: '#000', mirror: true,
    ticks: 'outside', tickwidth: 1.4, ticklen: 6, tickcolor: '#000',
    showgrid: false, zeroline: false,
    tickfont: { size: 14, color: '#000', family: 'Arial, Helvetica, sans-serif' },
  };
  const base = {
    paper_bgcolor: '#fff', plot_bgcolor: '#fff',
    font: { family: 'Arial, Helvetica, sans-serif', color: '#000' },
    showlegend: true,
    legend: { x: 0.98, y: 0.98, xanchor: 'right', yanchor: 'top', font: { size: 12 },
              bgcolor: 'rgba(255,255,255,0.85)', borderwidth: 0 },
  };

  /* Профили линий: измерение точками, подогнанный контур линией.
     Нормируем на высоту над подложкой — тогда линии разной яркости
     ложатся на один рисунок и форму видно сразу. */
  const fits = [];
  for (const m of apparMeasurements){
    const ds = dataSets.find(d => (d.name.split('/').pop()) === m.ds) ||
               dataSets.find(d => deviceOf(d) === m.device);
    if (!ds) continue;
    const f = apparFitProfile(ds, m.lambda);
    if (f && f.r2 > 0.8) fits.push(f);
  }

  let profileFig = '';
  if (fits.length){
    const traces = [];
    const colors = ['#000', '#c0392b', '#1a7f3c', '#8e44ad', '#d68910', '#2874a6'];
    fits.forEach((f, i) => {
      const c = colors[i % colors.length];
      const norm = (v) => (v - f.base) / f.amp;
      traces.push({
        type: 'scatter', mode: 'markers',
        x: f.points.x.map(w => w - f.lambda), y: f.points.y.map(norm),
        name: f.lambda.toFixed(1) + ' нм',
        marker: { size: 6, color: c, symbol: 'circle-open', line: { width: 1.4 } },
      });
      traces.push({
        type: 'scatter', mode: 'lines',
        x: f.curve.x.map(w => w - f.lambda), y: f.curve.y.map(norm),
        name: '', showlegend: false,
        line: { width: 1.5, color: c },
      });
    });
    profileFig = await reportSvg(traces, {
      ...base, width: 700, height: 440,
      margin: { l: 76, r: 16, t: 14, b: 58 },
      xaxis: { ...ax, title: { text: 'Отстройка от центра линии, нм', font: { size: 16 }, standoff: 10 } },
      yaxis: { ...ax, title: { text: 'Интенсивность, отн. ед.', font: { size: 16 }, standoff: 12 } },
    }, 700, 440);
  }

  /* Ход ширины по диапазону. Точки — измерения, линия — та самая прямая,
     которой программа пользуется при расчёте. */
  const byDev = new Map();
  for (const m of apparMeasurements){
    const k = m.device || 'прибор не записан';
    if (!byDev.has(k)) byDev.set(k, []);
    byDev.get(k).push(m);
  }
  const widthFigs = [];
  for (const [dev, list] of byDev){
    const line = apparLine(list);
    const traces = [{
      type: 'scatter', mode: 'markers', x: list.map(m => m.lambda), y: list.map(m => m.fwhm),
      name: 'измерено', marker: { size: 8, color: '#000', symbol: 'circle-open', line: { width: 1.6 } },
    }];
    if (list.some(m => m.fwhmCorrected)){
      traces.push({
        type: 'scatter', mode: 'markers',
        x: list.map(m => m.lambda), y: list.map(m => m.fwhmCorrected || m.fwhm),
        name: 'с поправкой на сетку',
        marker: { size: 8, color: '#c0392b', symbol: 'square-open', line: { width: 1.6 } },
      });
    }
    if (line){
      const lo = Math.min(...list.map(m => m.lambda));
      const hi = Math.max(...list.map(m => m.lambda));
      traces.push({
        type: 'scatter', mode: 'lines', x: [lo, hi], y: [line.a + line.b*lo, line.a + line.b*hi],
        name: 'прямая', line: { width: 1.5, color: '#2874a6', dash: 'dash' },
      });
    }
    widthFigs.push({
      dev,
      svg: await reportSvg(traces, {
        ...base, width: 700, height: 400,
        margin: { l: 82, r: 16, t: 14, b: 58 },
        xaxis: { ...ax, title: { text: 'Длина волны, нм', font: { size: 16 }, standoff: 10 } },
        yaxis: { ...ax, title: { text: 'FWHM, нм', font: { size: 16 }, standoff: 12 }, rangemode: 'tozero' },
      }, 700, 400),
      line, list,
    });
  }

  const etas = fits.map(f => f.eta).sort((a, b) => a - b);
  const etaMed = etas.length ? etas[etas.length >> 1] : null;

  const rows = apparMeasurements.map(m => `<tr>
    <td>${m.lambda.toFixed(2)}</td>
    <td>${m.fwhm.toFixed(4)}</td>
    <td>${m.fwhmCorrected ? m.fwhmCorrected.toFixed(4) : '—'}</td>
    <td>${esc(m.shape)}${m.shapeBorderline ? ' (у границы)' : ''}</td>
    <td>${m.ratio != null ? m.ratio.toFixed(2) : '—'}</td>
    <td>${m.points == null ? '—' : m.points}</td>
    <td>${esc(m.ds || '')}</td></tr>`).join('');

  const fitRows = fits.map(f => `<tr>
    <td>${f.lambda.toFixed(2)}</td>
    <td>${f.fwhm.toFixed(4)}</td>
    <td>${f.eta.toFixed(2)}</td>
    <td>${f.ratio.toFixed(2)}</td>
    <td>${f.r2.toFixed(4)}</td>
    <td>${f.perFwhm.toFixed(1)}</td></tr>`).join('');

  const html = `<!doctype html><html lang="ru"><head><meta charset="utf-8">
<title>Аппаратная функция спектрометра</title>
<style>
  @page { size: A4; margin: 16mm 14mm; }
  body { font: 11pt/1.45 "Times New Roman", Georgia, serif; color: #111; margin: 0; }
  h1 { font-size: 17pt; margin: 0 0 2mm; }
  h2 { font-size: 13pt; margin: 6mm 0 2mm; }
  .meta { color: #555; font-size: 9.5pt; margin-bottom: 4mm; }
  figure { margin: 0 0 3mm; text-align: center; page-break-inside: avoid; }
  figure svg { max-width: 145mm; }
  figcaption { font-size: 9.5pt; color: #333; text-align: left; margin-top: 1.5mm; }
  table { border-collapse: collapse; width: 100%; font-size: 10pt; margin-bottom: 3mm; }
  th, td { border: 1px solid #bbb; padding: 1.2mm 2mm; text-align: left; }
  th { background: #f0f0f0; }
  .formula { font-size: 12pt; text-align: center; margin: 3mm 0; }
  .note { font-size: 9.5pt; color: #333; }
  .warn { font-size: 9.5pt; background: #fbf6e8; border-left: 3px solid #c9a227; padding: 2mm 3mm; }
</style></head><body>
<h1>Аппаратная функция спектрометра</h1>
<div class="meta">Отчёт составлен ${esc(new Date().toLocaleString('ru-RU'))}.</div>

${etaMed != null ? `
<h2>Аппроксимация формы</h2>
<p>Приборный контур описан псевдофойгтовым профилем — взвешенной суммой
гауссова и лоренцева контуров одной ширины:</p>
<div class="formula">
  I(λ) = (1 − η)·exp[ −4·ln2·(λ−λ₀)² / w² ] + η·(w/2)² / [ (λ−λ₀)² + (w/2)² ]
</div>
<p>где w — полная ширина на половине высоты, η — доля лоренцевой части.
По измеренным линиям <b>η = ${etaMed.toFixed(2)}</b>${etas.length > 1 ? ` (разброс ${etas[0].toFixed(2)}–${etas[etas.length-1].toFixed(2)} по ${etas.length} линиям)` : ''}.</p>
<p class="note">Для сравнения: у чисто гауссова контура отношение ширин на 1/10
и 1/2 высоты равно 1.82, у лоренцева ровно 3.0. Промежуточные значения
означают, что ядро контура близко к гауссову, а крылья тяжелее — обычное
следствие аберраций и рассеянного света в спектрографе.</p>
` : ''}

${profileFig ? `<figure>${profileFig}
<figcaption>Рис. 1. Форма приборного контура. Точки — измеренные профили линий,
линии — псевдофойгтова аппроксимация. Профили совмещены по центру и нормированы
на высоту над подложкой. Модель интегрирована по пикселю приёмника.</figcaption>
</figure>` : ''}

${fits.length ? `<h2>Параметры аппроксимации по линиям</h2>
<table><thead><tr><th>λ, нм</th><th>FWHM, нм</th><th>η</th>
<th>w₁₀/w₅₀</th><th>R²</th><th>отсчётов на ширину</th></tr></thead>
<tbody>${fitRows}</tbody></table>` : ''}

${widthFigs.map((w, i) => `
<h2>Ход ширины по диапазону — ${esc(w.dev)}</h2>
<figure>${w.svg}
<figcaption>Рис. ${(profileFig ? 2 : 1) + i}. Ширина контура по длине волны.
Кружки — измерено, квадраты — с поправкой на дискретизацию, штриховая —
линейная аппроксимация, которой пользуется программа.</figcaption></figure>
${w.line ? `<div class="formula">FWHM(λ) = ${w.line.a.toFixed(4)} ${w.line.b >= 0 ? '+' : '−'} ${Math.abs(w.line.b).toExponential(3)}·λ  нм</div>` : ''}
`).join('')}

<h2>Измерения</h2>
<table><thead><tr><th>λ, нм</th><th>FWHM, нм</th><th>с поправкой</th>
<th>форма</th><th>w₁₀/w₅₀</th><th>отсчётов</th><th>спектр</th></tr></thead>
<tbody>${rows}</tbody></table>

<h2>Как измерено</h2>
<p class="note">Ширина определена по профилю линии калибровочной лампы: уровень
половины высоты отсчитывается от локальной подложки, положение склонов находится
линейной интерполяцией между отсчётами. Форма — подгонкой псевдофойгтова профиля
целиком, с интегрированием модели по пикселю приёмника.</p>
<div class="warn"><b>Оговорки.</b>
На ширину контура приходится всего два-три отсчёта, поэтому прямое измерение
ширины систематически завышено: проверено на модели, +8…14 % в этом диапазоне
ширин. Столбец «с поправкой» это учитывает, но поправка модельная — в её основе
гауссов контур. Насыщенные линии и самая яркая линия спектра для измерения
непригодны: у первых срезана вершина, у вторых половинный уровень попадает
на крылья рассеянного света.
Аппаратная функция зависит от того, как заполнена входная щель, поэтому
измеренная по лампе может отличаться от действующей при съёмке плазмы.</div>
</body></html>`;

  try {
    const res = await window.report.save(html, 'Аппаратная функция', true);
    if (res && res.ok){ msg.textContent = 'Сохранено: ' + res.path; msg.className = 'status status--ok'; }
    else if (res && res.canceled){ msg.textContent = 'Отменено'; msg.className = 'status'; }
    else { msg.textContent = 'Не удалось: ' + ((res && res.error) || '—'); msg.className = 'status status--error'; }
  } catch(e){
    msg.textContent = 'Ошибка отчёта: ' + (e && e.message || e);
    msg.className = 'status status--error';
  }
}

/* ===== init ===== */
try {
  Plotly.react('plot',[],layoutCh,{responsive:true});
  Plotly.react('plotE',[],layoutE,{responsive:true});
  setupTableListeners();
  showDirPath();
  refInit();
  apparDrawTable();
  deviceProfilesLoad();
  gdRefreshStatus();
  noteLoad(null);
  buildServerList().then(async ()=>{ await applyBackgroundIfAny(); });
  refreshPresetSelect();
  refreshMarksSelect();

  $('#modeSel').value = 'lines';
  currentMode = 'lines';
  applyModeVisibility();
  drawSlots();
  updateUnitContext();
  enableSmoothRightZoom(document.getElementById('plot'));
  enableSmoothRightZoom(document.getElementById('syPlot'));
  enableMarkDragging(document.getElementById('plot'));
  setMarksLocked(marksLocked);
  $('#marksLock').addEventListener('click', () => setMarksLocked(!marksLocked));
  buildOverlayUI();
  $('#ovAllOn').addEventListener('click', ()=>{
    Object.keys(OVERLAYS).forEach(k => overlayEnabled[k] = true);
    buildOverlayUI(); updateMarksOnly();
  });
  $('#ovAllOff').addEventListener('click', ()=>{
    Object.keys(OVERLAYS).forEach(k => overlayEnabled[k] = false);
    buildOverlayUI(); updateMarksOnly();
  });
  $('#ovHideLabels').addEventListener('change', (ev)=>{
    overlayHideLabels = !!ev.target.checked;
    updateMarksOnly();
  });

  // Больцман-плот
  $('#bzMode').addEventListener('change', bzDrawParamTable);
  $('#bzBuild').addEventListener('click', bzBuildPlot);
  $('#bzNistFill').addEventListener('click', bzFillFromNist);
  $('#bzAutoScan').addEventListener('click', bzAutoScanRun);
  $('#bzUseArea').addEventListener('change', ()=>{ bzDrawParamTable(); });
  /* Раньше здесь стоял alert на 28 строк. Самое плотное предметное знание в
     программе приходилось прочесть и закрыть, чтобы добраться до таблицы,
     которую оно описывает: какая колонка хочет см⁻¹, а какая эВ, вспомнить
     потом было неоткуда. Теперь текст остаётся на экране рядом с таблицей. */
  $('#bzFillHelp').addEventListener('click', ()=>{
    const box = $('#bzHelp');
    const open = box.hidden;
    box.hidden = !open;
    $('#bzFillHelp').setAttribute('aria-expanded', String(open));
    if (open) box.scrollIntoView({ block: 'nearest' });
  });
  bzDrawParamTable();

  $('#apparReport').addEventListener('click', apparBuildReport);
  $('#hydMeasure').addEventListener('click', hydrogenMeasure);
  $('#repWord').addEventListener('click', wordBuildReport);
  $('#syFit').addEventListener('click', synthRunFit);
  $('#syAddRun').addEventListener('click', synthAddRun);
  $('#syReport').addEventListener('click', synthBuildReport);
  $('#syPreview').addEventListener('click', synthPreview);
  $('#sySticks').addEventListener('change', () => { if (synthLastPlot) synthDrawPlot(synthLastPlot); });
  $('#syFromView').addEventListener('click', synthRangeFromView);
  $('#syFromAppar').addEventListener('click', synthFwhmFromAppar);
  $('#sySaveFwhm').addEventListener('click', synthSaveFwhm);
  $('#syDs').addEventListener('focus', fillSpectrumSelects);
  $('#hydDs').addEventListener('focus', fillSpectrumSelects);
  fillSpectrumSelects();
  synthLoadSystems();

  initStarsMode();

  if (window.__diagLog) window.__diagLog('✓ Stage 4: init completed');
} catch(e) {
  if (window.__diagLog) window.__diagLog('✗ Stage 4 FAILED: ' + (e && e.message ? e.message : e) + (e && e.stack ? ('\n' + e.stack.split('\n').slice(0,3).join('\n')) : ''), '#c00');
  console.error('Spectra init failed:', e);
  const host = document.getElementById('spec-app');
  if (host) host.insertAdjacentHTML('afterbegin',
    '<pre style="background:#fff3f3;color:#c00;border:1px solid #f3a3a3;border-radius:6px;padding:10px;white-space:pre-wrap">JS init error:\n' +
    (e && e.stack ? e.stack : (e && e.message) || String(e)) + '</pre>');
}

})();