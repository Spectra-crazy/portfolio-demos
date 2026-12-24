'use strict';

/* Обзорный рисунок «расшифровка спектра» — в том виде, в каком его печатают
   в статьях по оптической эмиссионной спектроскопии.

   Отличие от рабочего графика программы: подписи не стоят над своими
   линиями, а собраны в столбики по системам. У каждой системы свой цвет,
   от каждой линии к своей строке идёт пунктирная выноска, справа от
   столбика — скобка и название системы.

   Так делают потому, что в УФ линии стоят вплотную: подписи над ними
   сливаются в кашу — ровно та беда, из-за которой в отчётной картинке
   программы подписи приходится разводить по горизонтали. Столбик решает
   задачу иначе: он вообще уходит из тесноты в пустое место над спектром.

   Один рисунок — один прибор. Каналы разных спектрометров в одну картинку
   не сводятся: отсчёты у них несопоставимы даже при одинаковой экспозиции,
   у каждого своя решётка, своя дифракционная эффективность и своя
   чувствительность приёмника. Две кривые рядом означали бы отношение
   интенсивностей, которого никто не измерял. */

(function (root) {

  /* Какие системы искать и как их подписывать.

     Названия — в том виде, в каком их пишут в статьях: система с указанием
     электронного перехода у молекул, спектроскопический символ у атомов.
     В интерфейсе программы названия русские и короткие, для рисунка они
     не годятся, поэтому здесь своя таблица. */
  /* Полное обозначение, цвет, короткое имя и — необязательно — признак
     «подписывать каждую линию её собственным именем».

     Полное обозначение стоит один раз, у первой линии системы; короткое
     повторяется при каждой подписи, чтобы «751 nm» не читалось как голое
     число. Признак нужен водороду: его линии называют Hα, Hβ, Hγ, и «H I»
     для них — не то, что пишут в статьях. */
  /* Обозначения термов набраны разметкой, которую понимает Plotly:
     мультиплетность надстрочная, симметрия относительно центра (g/u)
     подстрочная, знак отражения (±) надстрочный. Линейная запись «B2Σu+»
     для статьи не годится.

     Знаки ± проверены по источникам: у фиолетовой системы CN оба состояния
     Σ⁺, у первой отрицательной N₂⁺ — B²Σ_u⁺ и X²Σ_g⁺. У состояний с Λ ≠ 0
     (то есть Π) знак отражения не указывается вовсе. */
  const up = (n) => '<sup>' + n + '</sup>';
  const dn = (n) => '<sub>' + n + '</sub>';
  const WANTED = {
    oh_ax:     ['OH (A' + up(2) + 'Σ' + up('+') + '→X' + up(2) + 'Π)', '#1565c0', 'OH'],
    n2_sps:    ['N₂ (C' + up(3) + 'Π' + dn('u') + '→B' + up(3) + 'Π' + dn('g') + ')',
                '#c62828', 'N₂'],
    n2p_fns:   ['N₂' + up('+') + ' (B' + up(2) + 'Σ' + dn('u') + up('+') +
                '→X' + up(2) + 'Σ' + dn('g') + up('+') + ')',
                '#00838f', 'N₂' + up('+')],
    nh_ax:     ['NH (A' + up(3) + 'Π→X' + up(3) + 'Σ' + up('−') + ')', '#00695c', 'NH'],
    cn_violet: ['CN (B' + up(2) + 'Σ' + up('+') + '→X' + up(2) + 'Σ' + up('+') + ')',
                '#6a1b9a', 'CN'],
    c2_swan:   ['C₂ Swan (d' + up(3) + 'Π' + dn('g') + '→a' + up(3) + 'Π' + dn('u') + ')',
                '#2e7d32', 'C₂'],
    no_gamma:  ['NO γ (A' + up(2) + 'Σ' + up('+') + '→X' + up(2) + 'Π)', '#ad1457', 'NO'],
    h_balmer:  ['H',      '#0d47a1', 'H', true],
    o_i:       ['O',      '#0288d1', 'O'],
    n_i:       ['N',      '#558b2f', 'N'],
    /* Не «4p→4s»: после пополнения из NIST в таблице и переходы
       с высоких уровней, дающие линии 540–580 нм. */
    ar_i:      ['Ar',     '#ef6c00', 'Ar'],
    /* Ионные линии аргона: в СВЧ-факеле мощностью киловатт они есть,
       и без них оставался неподписанным участок 450–500 нм. */
    ar_ii:     ['Ar' + up('+'), '#bf360c', 'Ar' + up('+')],
    na_d:      ['Na',     '#5d4037', 'Na'],
  };

  const AXIS = {
    /* По ординате — сырые отсчёты приёмника, ничего не нормировано
       и не приведено к экспозиции. «Counts» это и говорит, а «a.u.»
       обещало бы условные единицы, которых мы не вводили. */
    ru: { x: 'Длина волны, нм', y: 'Отсчёты', nm: 'нм' },
    en: { x: 'Wavelength (nm)', y: 'Counts', nm: 'nm' },
  };

  /* ---------- поиск линий ---------- */

  /* Шум по вторым разностям, медианой по кускам: на куске с линией
     оценка завышена, медиана их отбрасывает. */
  function noiseOf(ys) {
    const est = [];
    for (let a = 1; a < ys.length - 1; a += 25) {
      const b = Math.min(ys.length - 1, a + 25);
      let s2 = 0, c = 0;
      for (let i = a; i < b; i++) { const d = ys[i-1] - 2*ys[i] + ys[i+1]; s2 += d*d; c++; }
      if (c >= 8) est.push(Math.sqrt(s2 / c / 6));
    }
    if (!est.length) return null;
    est.sort((a, b) => a - b);
    return est[est.length >> 1] || null;
  }

  /* Высота линии над МЕСТНЫМ фоном. Отсчитывать от нуля нельзя: под
     полосой лежит континуум, и тогда сильной называется любая линия,
     стоящая на подставке. */
  function peakAt(xs, ys, lam, halfNm) {
    let i0 = 0, best = Infinity;
    for (let i = 0; i < xs.length; i++) {
      const d = Math.abs(xs[i] - lam);
      if (d < best) { best = d; i0 = i; }
    }
    if (best > halfNm) return null;

    const step = Math.abs((xs[xs.length-1] - xs[0]) / (xs.length - 1)) || 1;
    const win = Math.max(2, Math.round(halfNm / step));
    let iPk = i0;
    for (let i = Math.max(0, i0 - win); i <= Math.min(ys.length-1, i0 + win); i++)
      if (ys[i] > ys[iPk]) iPk = i;

    const wide = win * 4;
    const side = [];
    for (let i = Math.max(0, iPk - wide); i <= Math.min(ys.length-1, iPk + wide); i++)
      if (Math.abs(i - iPk) > win) side.push(ys[i]);
    if (!side.length) return null;
    side.sort((a, b) => a - b);
    const base = side[Math.floor(side.length * 0.25)];

    return { x: xs[iPk], y: ys[iPk], amp: ys[iPk] - base };
  }

  /* Ширина особенности на половине высоты — чтобы отличить линию от полосы.

     Атомная линия не может быть заметно шире аппаратной функции. Широкий
     бугор её изображать не должен: на нём всегда найдётся местный максимум
     в допуске 0.6 нм от табличной длины волны, и подпись встанет на пустом
     месте. Так на 80V в спектре факела бугор шириной 4.7 нм подписался
     «Ar II 472.7» — а это второй порядок полосы NO γ (0,1) 236.3 нм:
     решётка без отрезающего фильтра повторяет 220–260 нм в 440–520 нм,
     и ширина при этом удваивается (2.2 → 4.7 нм). */
  function widthAt(xs, ys, i0, base) {
    const half = base + (ys[i0] - base) / 2;
    let l = i0; while (l > 0 && ys[l] > half) l--;
    let r = i0; while (r < xs.length - 1 && ys[r] > half) r++;
    return Math.abs(xs[r] - xs[l]);
  }

  /* Аппаратная ширина по самому спектру: медиана ширин заметных пиков.
     Профиль прибора для этого не нужен — а он есть не у всех вызовов
     рисунка, и у 80V набора ширин нет вовсе.

     Берётся именно медиана, а не самые узкие пики: у 80V четверть самых
     узких даёт 0.27 нм — это два пикселя, то есть выбросы шума, а не
     линии, и порог по ним отрезал бы настоящие линии аргона шириной
     0.6–0.7 нм. Медиана по сильным пикам у 80V — 0.68–0.71 нм, ровно
     аппаратный контур. В спектре из одних полос медиана велика, порог
     получается мягким — оценка ошибается в безопасную сторону.
     Если сильных пиков меньше пяти, возвращается null и отбора нет. */
  const widthCache = new WeakMap();
  function selfWidth(panel) {
    if (widthCache.has(panel)) return widthCache.get(panel);
    const n = noiseOf(panel.y), xs = panel.x, ys = panel.y;
    let w = null;
    if (n > 0) {
      const ws = [];
      for (let i = 1; i < ys.length - 1; i++) {
        if (!(ys[i] > ys[i-1] && ys[i] >= ys[i+1])) continue;
        const side = [];
        for (let k = Math.max(0, i - 40); k <= Math.min(ys.length - 1, i + 40); k++)
          if (Math.abs(k - i) > 6) side.push(ys[k]);
        if (!side.length) continue;
        side.sort((a, b) => a - b);
        const base = side[Math.floor(side.length * 0.25)];
        if (!(ys[i] - base > 20 * n)) continue;
        ws.push(widthAt(xs, ys, i, base));
      }
      if (ws.length >= 5) {
        ws.sort((a, b) => a - b);
        const step = Math.abs((xs[xs.length - 1] - xs[0]) / (xs.length - 1)) || 0;
        w = Math.max(ws[Math.floor(ws.length / 2)], 2 * step);
      }
    }
    widthCache.set(panel, w);
    return w;
  }

  /* Какие линии системы действительно видны.

     Атомные линии шире maxWidths аппаратных ширин не берутся: ширину
     даёт fwhmAt(λ), если её передали, иначе — сам спектр (selfWidth). */
  /* Живой участок спектра: у некоторых приборов первые и последние пиксели
     мёртвые — отсчёты около нуля, а на границе спектр выходит на рабочий
     уровень скачком. Такой скачок — не линия и не кант. */
  function liveEdges(ys, n) {
    const live = (v) => Math.abs(v) > 5 * n;
    let a = 0, b = ys.length - 1;
    while (a < ys.length && !live(ys[a])) a++;
    while (b > a && !live(ys[b])) b--;
    return { a, b };
  }

  function present(panel, group, { minSigma = 8, tolNm = 0.6, fwhmAt = null, maxWidths = 3, veto = null } = {}) {
    const n = noiseOf(panel.y);
    if (!(n > 0)) return [];
    const edges = liveEdges(panel.y, n);
    /* Призрак второго порядка — широкий бугор: его «высота над соседним
       минимумом» мала, и порог 8σ для линий к нему неприменим. Область
       уже подтверждена совпадением формы (secondOrderRegions), здесь
       остаётся поставить подпись. */
    const ghost = group.kind === 'ghost';
    const out = [];
    for (const l of group.lines) {
      if (l.lambda < panel.x[0] || l.lambda > panel.x[panel.x.length-1]) continue;
      const p = peakAt(panel.x, panel.y, l.lambda, tolNm);
      if (!p || (!ghost && !(p.amp > minSigma * n))) continue;
      let i0 = 0; for (let i = 0; i < panel.x.length; i++) if (panel.x[i] === p.x) { i0 = i; break; }
      /* Три пикселя от края живого участка: там стоит скачок, а не линия. */
      if (!ghost && (i0 <= edges.a + 2 || i0 >= edges.b - 2)) continue;
      const wFeat = widthAt(panel.x, panel.y, i0, p.y - p.amp);
      if (group.kind === 'atom') {
        const w = fwhmAt ? fwhmAt(p.x) : selfWidth(panel);
        if (w > 0 && wFeat > maxWidths * w) continue;
      }
      /* Внешний запрет: например, особенность опознана как второй порядок
         полосы из ультрафиолета (scripts/lib/report-spectrum.js). */
      if (!ghost && veto && veto(p.x, wFeat, p.amp)) continue;
      /* Одна линия не должна попасть в список дважды: у тесных дублетов
         оба члена подтягиваются к одному максимуму. */
      if (out.some((o) => Math.abs(o.x - p.x) < tolNm)) continue;
      out.push({ ...p, lambda: l.lambda, label: l.label, miss: Math.abs(p.x - l.lambda) });
    }
    return out.sort((a, b) => a.lambda - b.lambda);
  }

  /* Каждый наблюдаемый пик — ровно одной системе.

     Без этого рисунок врёт: 515.3 нм попадает и в Cu I, и в C₂ Swan,
     и в Ar I, и все три подписи тянутся к одному пику. Отдаём той
     системе, у которой табличная длина волны ближе к наблюдаемой;
     при равенстве — той, у которой в этом спектре больше линий: набор
     из десятка совпадений весит больше одиночного попадания. */
  function assign(found, tolNm) {
    const claims = new Map();          // x пика → список претендентов
    for (const g of found)
      for (const l of g.lines) {
        let key = null;
        for (const k of claims.keys()) if (Math.abs(k - l.x) < tolNm) { key = k; break; }
        if (key === null) { key = l.x; claims.set(key, []); }
        claims.get(key).push({ g, l });
      }

    const keep = new Set();
    for (const [, list] of claims) {
      list.sort((a, b) => (a.l.miss - b.l.miss) || (b.g.lines.length - a.g.lines.length));
      keep.add(list[0].l);
    }
    for (const g of found) g.lines = g.lines.filter((l) => keep.has(l));
    return found.filter((g) => g.lines.length);
  }

  /* Какие линии выносить в подписи.

     Отбор ОБЩИЙ по яркости, а не по стольку-то на систему. Разница
     принципиальная: у аргона в красной части восемнадцать линий, у азота
     шесть. При отборе «не больше N на систему» азот проходил целиком,
     а аргон обрезался — и на рисунке оказывались подписаны линии N I
     высотой 800 отсчётов, тогда как линии Ar I высотой 11000 оставались
     безымянными. Именно это и бросалось в глаза: слабое подписано,
     сильное нет.

     Одна оговорка: каждой найденной системе достаётся хотя бы её
     сильнейшая линия. Расшифровка обязана назвать всё, что светит,
     иначе слабая, но настоящая система пропадёт с рисунка совсем.
     Остальные места раздаются по яркости, кто бы их ни занял.

     Сколько всего линий у системы нашлось — сказано в её подписи. */
  function trim(found, budget) {
    /* Длины волн всех найденных линий запоминаем до отбора: на рисунке
       подписей меньше, чем линий, а таблица под ним обязана назвать все. */
    for (const g of found) { g.total = g.lines.length; g.allLambda = g.lines.map((l) => l.lambda); }

    const keep = new Set();
    const rest = [];
    for (const g of found) {
      const byAmp = g.lines.slice().sort((a, b) => b.amp - a.amp);
      keep.add(byAmp[0]);
      for (let i = 1; i < byAmp.length; i++) rest.push(byAmp[i]);
    }
    rest.sort((a, b) => b.amp - a.amp);
    for (const l of rest) {
      if (keep.size >= budget) break;
      keep.add(l);
    }

    for (const g of found) g.lines = g.lines.filter((l) => keep.has(l));
    return found;
  }

  /* ---------- раскладка подписей ----------

     Главное правило: НИ ОДНА выноска не должна пересечь другую.

     Пересечение возникает так: подпись стоит правее своей линии, значит
     от линии идёт короткий горизонтальный отрезок; если при этом строки
     расставлены не по порядку длин волн, вертикальная выноска соседа
     проходит сквозь этот отрезок. Столбики по системам, как в статьях,
     этим и плохи: у нас Ar 416, 420, 426 нм стоят между CN 388 и H 434,
     и любая группировка ломает порядок.

     Поэтому строки идут строго по возрастанию длины волны, а подпись
     стоит сразу справа от своей линии. Тогда выноска соседа справа
     всегда ниже и правее, а соседа слева — выше и левее; пересечься
     нечему. Принадлежность системе несёт цвет и название.

     Строки при этом не тратятся впустую: в одну строку кладём столько
     подписей, сколько влезает по горизонтали, — жадно слева направо. */

  /* Ширина текста в единицах оси. Оценка грубая (моноширинное
     приближение), но подписи короткие и одинаковые по виду. */
  function textW(text, span, figW, fontPx) {
    /* Разметку в счёт не берём: <sub>u</sub> занимает на экране один
       символ, а в строке одиннадцать. Иначе места под подпись
       отводилось бы втрое больше нужного.

       0.62, а не 0.56: занижённая оценка приводила к тому, что крайняя
       подпись не помещалась в отведённое правое поле и обрезалась. */
    const plain = String(text).replace(/<[^>]+>/g, '');
    return plain.length * fontPx * 0.62 * (span / figW);
  }

  /* Строки заполняются ПО ПОРЯДКУ, сверху вниз, а не «в первую свободную».

     Разница решающая. «В первую свободную» кажется экономнее, но ломает
     планарность: подпись 434 нм не влезала в строку 2 и уходила в строку 0,
     то есть ВЫШЕ подписей 426 и 428 нм, — а её вертикальная выноска идёт
     снизу до своей строки и проходит сквозь их текст. Именно это и было
     видно на рисунке.

     При заполнении по порядку номер строки не убывает с длиной волны.
     Тогда у соседа справа строка не выше моей, его выноска до неё
     не дотягивается, и пересечься нечему. Строк уходит немного больше —
     это и есть цена отсутствия пересечений. */
  function packRows(items, { span, figW, fontPx, gap }) {
    let row = 0, end = -Infinity;
    for (const it of items) {
      const w = textW(it.text, span, figW, fontPx);
      it.w = w;
      if (it.x < end + gap) { row++; end = -Infinity; }
      end = it.x + w;
      it.row = row;
    }
    return row + 1;
  }

  /* ---------- сборка ---------- */

  /* Правый край оси — с запасом под крайнюю подпись.

     Место под неё нельзя взять в поле рисунка: увеличив поле, мы сужаем
     область графика, отчего подпись в единицах оси становится шире —
     и снова не влезает. Замкнутый круг, из-за него Hα и упиралась в край.

     Поэтому расширяем сам диапазон оси. Он перестаёт совпадать с концом
     данных, и справа появляется пустая полоска — это честнее обрезанной
     подписи. Считаем итерациями: расширение меняет масштаб, масштаб
     меняет нужное расширение; трёх проходов хватает. */
  function rightEdge(opts, from, to0) {
    let to = to0;
    for (let k = 0; k < 3; k++) {
      const span = to - from;
      const perPx = span / (opts.figWidthPx || 1000);
      let need = to0;
      for (const g of opts.groups) {
        const lines = present(opts.panel, g, opts).filter((l) => l.lambda >= from && l.lambda <= to0);
        for (const l of lines) {
          /* Длиннее из двух имён: у первого появления системы на рисунке
             пишется полное обозначение перехода («OH (A²Σ⁺→X²Π)»), а не
             короткое, и оценка по короткому пускала подпись за край.
             Длина волны — с десятой: у близких линий она так и пишется. */
          const shortName = g.useLabel && l.label ? l.label : (g.short || g.name);
          const longName = g.useLabel && l.label ? l.label : [g.name, g.short || ''].sort((a, b) => b.replace(/<[^>]+>/g, '').length - a.replace(/<[^>]+>/g, '').length)[0];
          const short = longName.replace(/<[^>]+>/g, '').length >= shortName.replace(/<[^>]+>/g, '').length ? longName : shortName;
          const text = l.lambda.toFixed(1) + ' nm  ' + short;
          const w = text.replace(/<[^>]+>/g, '').length * 13 * 0.62 * perPx;
          /* Отступ тот же, что при отрисовке (16 px под отвод буквой «Г»),
             плюс запас: без него «656 nm Hα» упиралась в рамку и α
             сливалась с ней. */
          need = Math.max(need, l.x + perPx * 16 + w + perPx * 14);
        }

        /* Серия из двух и более линий подписывается скобой, и над ней
           один раз стоит полное имя системы. Оно бывает шире самой серии
           («CN (B²Σ⁺→X²Σ⁺)» над тремя соседними линиями), и тогда при
           отрисовке прижимается к левому краю скобы и уходит вправо.
           Не учтя этого, мы обрезали бы имя рамкой. */
        if (lines.length >= 2) {
          const wName = g.name.replace(/<[^>]+>/g, '').length * 13 * 0.62 * perPx;
          const a = lines[0].x, b = lines[lines.length - 1].x;
          const left = Math.max(a, (a + b) / 2 - wName / 2);
          need = Math.max(need, left + wName + perPx * 14);
        }
      }
      if (need <= to + 1e-9) break;
      to = need;
    }
    return to;
  }

  function build(opts) {
    const L = AXIS[opts.lang === 'en' ? 'en' : 'ru'];
    const panel = opts.panel;
    const tolNm = opts.tolNm || 0.6;
    const maxPerGroup = opts.maxPerGroup || 8;
    const figW = opts.figWidthPx || 1000;

    const from = opts.from != null ? opts.from : panel.x[0];
    const to0 = opts.to != null ? opts.to : panel.x[panel.x.length - 1];
    /* padRightNm — добавка к правому краю по измерению уже нарисованных
       подписей (scripts/lib/report-figs.js): оценка ширины текста по числу
       символов неточна, а обрезанная подпись — брак рисунка. */
    const to = rightEdge(opts, from, to0) + (Number(opts.padRightNm) || 0);
    const span = to - from;

    let peak = 0;
    for (let i = 0; i < panel.x.length; i++)
      if (panel.x[i] >= from && panel.x[i] <= to0 && panel.y[i] > peak) peak = panel.y[i];

    let base = [];
    for (const g of opts.groups) {
      /* Отбираем по диапазону КАРТИНКИ, а не спектра: широкий спектр
         режется на части, и линии чужой половины иначе попадают в обе. */
      const lines = present(panel, g, { ...opts, tolNm })
        .filter((l) => l.lambda >= from && l.lambda <= to0);
      if (lines.length) base.push({
        name: g.name, short: g.short, useLabel: g.useLabel, color: g.color, lines,
      });
    }
    base = assign(base, tolNm);

    const LAB = 13;                     // кегль подписей
    /* Столбик со скобкой занимает строку на каждую линию и не
       уплотняется — расплата за то, что имя системы пишется один раз.
       Поэтому строк нужно больше: высота уменьшена, доля поля поднята. */
    const ROW = 0.030;                  // высота строки в долях верха оси
    const LIMIT = 0.60;                 // сколько поля отдаём подписям

    /* Сколько строк занимает скоба: имя системы, планка и повёрнутые
       длины волн под ней. От числа линий в серии это не зависит — в том
       и смысл скобы, что серия из десяти стоит столько же, сколько из
       двух. А вот от длины подписи зависит: подпись повёрнута на 90°,
       и «384.8 нм» свисает на треть ниже, чем «736 нм».

       Раньше на скобу отводилось 4 строки при нужных пяти-шести, и
       разница свисала в чужие строки: на спектре EVA имя «N I» вставало
       прямо посреди оранжевых «735 нм / 737 нм / 738 нм».

       1.85 строки уходит на имя и планку, дальше идёт сам текст, а 0.31 —
       половина кегля следующей подписи, которой уже не во что упираться.
       Считается всё в пикселях, поэтому зависит от высоты рисунка, а от
       масштаба по ординате — нет. */
    const rowsPerChar = (LAB * 0.62) / (ROW * Math.max(120, (opts.figHeightPx || 620) - 70));
    const braceRowsFor = (chars) => Math.max(4, Math.ceil(1.85 + chars * rowsPerChar - 0.31));
    const braceChars = (items) => Math.max(...items.map((it) => it.lam.length));

    /* Подбираем общее число подписей: сколько влезет в отведённые строки. */
    const most = base.reduce((n, g) => n + g.lines.length, 0);
    let found = null, rows = 0;
    for (let budget = most; budget >= base.length; budget--) {
      const copy = base.map((g) => ({ ...g, lines: g.lines.slice() }));
      trim(copy, budget);

      /* Имя системы — при КАЖДОЙ подписи, а не только при первой.

         Сперва имя стояло отдельным блоком сверху, и «C₂ Swan» висело
         в четырёх строках от своей единственной подписи «517 nm». Перенёс
         имя к первой линии группы — стало хуже по-другому: остальные
         подписи превратились в голые числа, и «751 nm» уже ничего не
         говорит, принадлежность держится на одном лишь цвете.

         Теперь у каждой подписи короткое имя, а полное обозначение
         перехода — один раз, у первой линии системы:

             697 nm  Ar I (4p→4s)
             738 nm  Ar I
             742 nm  N I

         Подписи длиннее, значит их влезает меньше. Это осознанный
         размен: рисунок должен читаться без легенды. */
      const labels = [];
      for (const g of copy) {
        g.lines.forEach((l) => {
          /* У водорода подписывают саму линию — Hα, Hβ, Hγ, — а не атом:
             «656 nm H I» в статье не пишут. Там, где в таблице линий
             стоит принятое обозначение, берём его вместо имени системы. */
          /* nmDecimals: 1 — для отчётов, где по подписи линию ищут в таблицах
             (письмо А. А. Летунова: «подписываете скупо»); в окне — целые. */
          labels.push({
            g, l, x: l.x,
            lam: l.lambda.toFixed(opts.nmDecimals || 0) + ' ' + L.nm,
            own: g.useLabel && l.label ? l.label : null,
          });
        });
      }
      labels.sort((a, b) => a.x - b.x);

      /* Соседние линии, округлившиеся до одного целого (800.6 и 801.5 —
         обе «801 nm»), показываем с десятой долей: две одинаковые подписи
         подряд читаются как ошибка. */
      for (let i = 0; i < labels.length && !opts.nmDecimals; i++) {
        const p = labels[i - 1], n = labels[i + 1];
        const same = (o) => o && o.lambda0 === undefined && Math.round(o.l.lambda) === Math.round(labels[i].l.lambda);
        if (same(p) || same(n)) labels[i].lam = labels[i].l.lambda.toFixed(1) + ' ' + L.nm;
      }

      /* Подряд идущие линии одной системы объединяются в столбик
         с общей скобкой — так рисуют в статьях, и это заметно чище,
         чем повторять «Ar I» у каждой из восьми подписей.

         Условие «подряд» здесь обязательно: если между линиями системы
         затесалась чужая, её вертикальная выноска пересечёт горизонтали
         столбика. Поэтому объединяем только сплошные серии и только
         когда столбик помещается до следующей чужой линии. */
      const perPx0 = span / figW;
      const wOf = (t) => String(t).replace(/<[^>]+>/g, '').length * LAB * 0.62 * perPx0;

      const blocks = [];
      for (const it of labels) {
        const last = blocks[blocks.length - 1];
        if (last && last.g === it.g && !it.own && !last.items[0].own) last.items.push(it);
        else blocks.push({ g: it.g, items: [it] });
      }

      /* Серия рисуется скобой НАД своими линиями: выноски вертикальные,
         длины волн подписаны вертикально, сверху планка и имя системы.

         Прежний вариант — столбик сбоку — тянул от каждой линии длинную
         горизонталь вправо, и группа из десяти линий превращалась
         в лестницу буквой «Г» на пол-рисунка. Скоба сверху занимает
         три-четыре строки независимо от числа линий, и место ей нужно
         не справа, а над самой серией: поэтому объединяются и те группы,
         для которых столбик сбоку не помещался (549–561 нм). */
      const laid = [];
      for (const b of blocks) {
        if (b.items.length >= 2) laid.push({ kind: 'brace', g: b.g, items: b.items });
        else for (const it of b.items) laid.push({ kind: 'one', g: b.g, it });
      }

      /* Строки назначаются по порядку, сверху вниз: номер строки не
         убывает с длиной волны, поэтому выноска соседа справа никогда
         не дотягивается до чужой строки. */
      let row = 0, end = -Infinity;
      const gap = perPx0 * 16;
      const seenName = new Set();
      /* Самая правая линия из уже размещённых. Их выноски идут снизу вверх
         до своей строки, а значит пересекают все строки НИЖЕ неё. Всё, что
         ляжет ниже, обязано начинаться правее — иначе выноска пройдёт
         сквозь текст. У одиночных подписей это выходит само собой: они
         отсортированы по длине волны и растут вправо. У скобы не выходит —
         её имя стоит по центру серии и может уехать влево. */
      let leaderMax = -Infinity;
      for (const e of laid) {
        if (e.kind === 'brace') {
          /* Скоба занимает свои строки целиком: имя системы, планка
             и вертикальные подписи. Делить их с чужими подписями нельзя —
             планка пройдёт сквозь чужой текст. */
          if (end > -Infinity) row++;
          e.row0 = row;
          e.rows = braceRowsFor(braceChars(e.items));
          e.guard = leaderMax > -Infinity ? leaderMax + perPx0 * 10 : -Infinity;
          seenName.add(e.g);
          row += e.rows - 1;
          end = Infinity;
          for (const it of e.items) leaderMax = Math.max(leaderMax, it.l.x);
        } else {
          leaderMax = Math.max(leaderMax, e.it.l.x);
          const it = e.it;
          /* Полное обозначение перехода — при первом появлении системы
             на рисунке, дальше короткое имя. У скобы полное написано
             над планкой, поэтому она тоже считается появлением. */
          const firstTime = !seenName.has(e.g);
          seenName.add(e.g);
          it.text = it.lam + '  ' + (it.own || (firstTime ? e.g.name : (e.g.short || e.g.name)));
          const w = wOf(it.text);
          if (it.x < end + gap) { row++; end = -Infinity; }
          end = it.x + w;
          it.row = row;
        }
      }
      rows = row + 1;

      found = copy; found.laid = laid;
      if ((rows + 1) * ROW <= LIMIT) break;
    }

    /* Всё, что должно выглядеть одинаково на любом масштабе — зазоры,
       отступы, длина отвода, — считаем в пикселях и переводим в единицы
       оси. В долях диапазона они «дышат»: на узком куске 376–400 нм
       отступ текста от выноски раздувался до заметного разрыва,
       и подпись выглядела оторванной от своей линии. */
    const perPx = span / figW;

    const share = Math.min(LIMIT, (rows + 1) * ROW);
    const yMax = peak / (1 - share);
    const rowH = yMax * ROW;
    /* Сколько единиц оси приходится на пиксель по вертикали — нужно,
       чтобы отвести место под подпись, повёрнутую на 90°. Поля сверху
       и снизу вычитаем: они не принадлежат полю графика. */
    const perYpx = yMax / Math.max(120, (opts.figHeightPx || 620) - 70);
    const yOf = (row) => yMax - (row + 0.7) * rowH;

    const shapes = [], annotations = [];

    for (const e of found.laid) {
      if (e.kind === 'one') {
        const it = e.it, y = yOf(it.row);
        /* Короткий отвод к подписи буквой «Г». Раньше его не было вовсе:
           отвод длиной в семь пикселей пунктир рисовал одной точкой,
           и она читалась как оборванная чёрточка. Двенадцати пикселей
           хватает на три точки — линия видна как линия. */
        shapes.push({
          type: 'path',
          path: `M ${it.l.x} ${it.l.y} L ${it.l.x} ${y} L ${it.x + perPx * 12} ${y}`,
          line: { color: e.g.color, width: 1.1, dash: 'dot' },
          layer: 'below',
        });
        annotations.push({
          x: it.x + perPx * 16, y, text: it.text,
          showarrow: false, xanchor: 'left', yanchor: 'middle',
          font: { size: LAB, color: e.g.color },
        });
        continue;
      }

      /* Скоба над серией: вертикальные выноски, вертикальные подписи,
         планка и имя системы один раз. */
      const yName = yOf(e.row0);
      const yBar = yOf(e.row0 + 0.9);
      /* Высота повёрнутой подписи — по самой длинной в этой серии, той же
         мерой, какой ей отводились строки. Фиксированное «999 нм» врало на
         треть там, где стоит «384.8 нм», и подписи свисали ниже отведённого
         вместе с концами выносок. */
      const hText = braceChars(e.items) * LAB * 0.62 * perYpx;
      const yTop = yBar - rowH * 0.25;          // низ планки, верх подписей
      const yBottom = yTop - hText;             // низ вертикальных подписей

      /* Подписи внутри серии разводим по горизонтали.

         Повёрнутая подпись занимает по ширине около четырнадцати
         пикселей, а линии 800.6 и 801.5 нм отстоят на полтора — их
         подписи сливались в кашу. Если линии стоят теснее, чем нужно
         тексту, раскладываем подписи равномерно вокруг середины серии,
         а выноску доводим до своей подписи наклонным отрезком. Так же
         сделано в статейных рисунках. */
      const step = perPx * 14;
      /* Расталкиваем по одной, слева направо: подпись встаёт либо над
         своей линией, либо на шаг правее предыдущей — смотря что дальше.
         Проверка «широка ли серия целиком» тут не годится: серия
         795–852 нм широкая, а пары 800.6/801.5 и 841/842 внутри неё
         всё равно сливались. */
      let prev = -Infinity;
      const labX = e.items.map((it) => {
        const x = Math.max(it.l.x, prev + step);
        prev = x;
        return x;
      });
      /* Если группа уехала вправо, сдвигаем её целиком назад к середине
         серии — иначе подписи отрываются от своих линий. */
      const drift = (labX[labX.length - 1] - e.items[e.items.length - 1].l.x) / 2;
      for (let i = 0; i < labX.length; i++) labX[i] -= drift;

      /* Но не левее чужих выносок, проходящих сквозь строки скобы: сдвиг
         к середине мог занести первую подпись за них. */
      if (e.guard > -Infinity && labX[0] < e.guard) {
        const back = e.guard - labX[0];
        for (let i = 0; i < labX.length; i++) labX[i] += back;
      }

      e.items.forEach((it, i) => {
        const lx = labX[i];
        shapes.push({
          type: 'path',
          /* Ломаная кончается заметно ниже подписи: при зазоре
             в 0.15 строки наклонный отрезок заезжал на цифры соседней
             подписи — было видно на паре 800.6 / 801.5 нм. */
          path: `M ${it.l.x} ${it.l.y} L ${it.l.x} ${yBottom - rowH * 1.0} L ${lx} ${yBottom - rowH * 0.5}`,
          line: { color: e.g.color, width: 1.1, dash: 'dot' },
          layer: 'below',
        });
        annotations.push({
          x: lx, y: yTop, text: it.lam, textangle: -90,
          showarrow: false, xanchor: 'center', yanchor: 'top',
          font: { size: LAB, color: e.g.color },
        });
      });

      const x0 = labX[0], x1 = labX[labX.length - 1];
      const t = rowH * 0.35;
      shapes.push({
        type: 'path',
        path: `M ${x0} ${yBar - t} L ${x0} ${yBar} L ${x1} ${yBar} L ${x1} ${yBar - t}`,
        line: { color: e.g.color, width: 1.2 },
      });
      /* Имя системы над планкой. По центру серии — только если оно туда
         помещается; иначе прижимаем к левому краю скобы.

         Центрировать вслепую нельзя: «CN (B²Σ⁺→X²Σ⁺)» шириной в два
         десятка нанометров над скобой шириной в три вылезало половиной
         влево — прямо на выноски подписей, стоящих строкой выше. Вправо
         вылезать безопасно: всё, что правее, лежит НИЖЕ строкой, и его
         выноски до строк скобы не достают. */
      const wName = textW(e.g.name, span, figW, LAB);
      const cName = Math.max((x0 + x1) / 2, x0 + wName / 2);
      annotations.push({
        x: cName, y: yName, text: e.g.name,
        showarrow: false, xanchor: 'center', yanchor: 'middle',
        font: { size: LAB, color: e.g.color },
      });
    }

    const axis = {
      showline: true, mirror: true, ticks: 'outside', linewidth: 1,
      linecolor: '#000', tickcolor: '#000', zeroline: false, showgrid: false,
      tickfont: { size: 15, color: '#000' },
    };

    /* Кривая рисуется только в своём куске спектра, до to0, а не до to.

       Правый край оси растянут под текст подписей (rightEdge), и если
       вести кривую до него, в этот запас попадает начало следующей
       картинки — без подписей, потому что линии там отданы ей. На EVA
       так выходила самая яркая линия спектра: разрез лёг на 649 нм, ось
       дотянулась до 663, и Hα 656.3 оказывалась на первой картинке
       нарисованной, а подписанной — на второй. */
    const tx = [], ty = [];
    for (let i = 0; i < panel.x.length; i++) {
      if (panel.x[i] < from || panel.x[i] > to0) continue;
      tx.push(panel.x[i]); ty.push(panel.y[i]);
    }

    /* Отметки над пиками, которые не подписаны (opts.markers — длины волн):
       в отчёте так помечены пики, не опознанные расшифровкой, чтобы
       неподписанный пик не читался ни как «забыли», ни как «опознан». */
    const mk = { x: [], y: [] };
    for (const x of opts.markers || []) {
      if (x < from || x > to0) continue;
      const p = peakAt(panel.x, panel.y, x, tolNm);
      if (!p) continue;
      mk.x.push(p.x); mk.y.push(p.y + perYpx * 9);
    }
    const traces = [{
      type: 'scatter', mode: 'lines', x: tx, y: ty,
      line: { width: 1.4, color: '#1a237e' }, hoverinfo: 'skip', showlegend: false,
    }];
    if (mk.x.length) traces.push({
      type: 'scatter', mode: 'markers', x: mk.x, y: mk.y, hoverinfo: 'skip', showlegend: false,
      marker: { symbol: 'triangle-down', size: 9, color: '#9e9e9e', line: { width: 0 } },
    });

    return {
      found,
      traces,
      layout: {
        shapes, annotations, showlegend: false,
        xaxis: { ...axis, range: [from, to], title: { text: L.x, font: { size: 17 }, standoff: 8 } },
        /* Подпись ординаты можно передать: у сводного спектра пробы (сумма
           кадров, каждый поделён на экспозицию) это уже не «Отсчёты». */
        yaxis: { ...axis, range: [0, yMax], title: { text: opts.yTitle || L.y, font: { size: 17 }, standoff: 10 } },
        margin: { l: 84, r: 16, t: 14, b: 62 },
        paper_bgcolor: '#fff', plot_bgcolor: '#fff',
        font: { family: 'Arial, Helvetica, sans-serif', color: '#000' },
      },
    };
  }

  /* Где разрезать широкий спектр на две картинки.

     Рисунок 371–920 нм читается плохо при любой раскладке: полтора
     десятка систем на одном листе не помещаются. Режем по самому
     широкому пустому промежутку в средней трети — так линии одной
     системы не расходятся по разным картинкам. */
  function splitRanges(panel, groups, opts = {}) {
    const from = panel.x[0], to = panel.x[panel.x.length - 1];
    const span = to - from;

    const lam = [];
    for (const g of groups)
      for (const l of present(panel, g, opts)) lam.push(l.lambda);
    lam.sort((a, b) => a - b);
    if (lam.length < 4) return [[from, to]];

    /* Делим по двум разным поводам.

       ШИРОКИЙ спектр — 371–920 нм у 80V: подписи в нём и поместились бы,
       но участок 550–920 на общем рисунке сжат до трети ширины, и разглядеть
       там что-либо нельзя.

       ТЕСНЫЙ — 376–528 нм у DualV: диапазон невелик, а линий три десятка,
       и в отведённые под подписи строки влезает вдвое меньше. Остальные
       просто не подписываются, причём молча. Порог — примерно столько
       подписей, сколько строк отдано под них (LIMIT / ROW = 20).

       Раньше был только первый повод, и тесный спектр оставался одним
       рисунком с потерянными подписями. */
    const wide = span >= (opts.minSpan || 260);
    const crowded = lam.length > (opts.maxLabels || 18);
    if (!wide && !crowded) return [[from, to]];

    /* Где резать. У широкого спектра — в средней трети по длине волны:
       части выходят соразмерными, и каждая читается сама по себе.

       У тесного так нельзя: у DualV все линии стоят в 376–430 нм, и разрез
       по середине диапазона оставил бы всю тесноту слева, а справа отдал бы
       пустоту. Поэтому целимся в медиану САМИХ ЛИНИЙ — тогда подписи делятся
       поровну, ради чего деление и затевалось.

       В обоих случаях само место подтягиваем к самому широкому промежутку
       между линиями поблизости: разрез посреди серии разорвал бы скобу. */
    let lo, hi;
    if (wide) {
      lo = from + span * 0.3;
      hi = from + span * 0.7;
    } else {
      const median = lam[Math.floor(lam.length / 2)];
      lo = Math.max(from + span * 0.15, median - span * 0.12);
      hi = Math.min(to - span * 0.15, median + span * 0.12);
    }

    let bestGap = 0, cut = wide ? (from + to) / 2 : Math.min(hi, Math.max(lo, lam[Math.floor(lam.length / 2)]));
    for (let i = 1; i < lam.length; i++) {
      const mid = (lam[i-1] + lam[i]) / 2;
      if (mid < lo || mid > hi) continue;
      const gap = lam[i] - lam[i-1];
      if (gap > bestGap) { bestGap = gap; cut = mid; }
    }
    return [[from, cut], [cut, to]];
  }

  root.OverviewFig = { build, present, noiseOf, assign, splitRanges, selfWidth, SYSTEMS: WANTED };

})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = (typeof window !== 'undefined' ? window : globalThis).OverviewFig;
}
