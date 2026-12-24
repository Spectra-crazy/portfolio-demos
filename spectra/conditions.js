/* Разбор свободного описания условий опыта.

   Человек пишет как привык: «СВЧ-разряд в аргоне 1.2 л/мин, атмосферное
   давление, оливин на подложке, снято 22.06.2026 на 80V». Отсюда берётся
   то, от чего зависит счёт:
     газ          — от него поправка на столкновения для водорода (формула
                    есть только для аргона, для остальных газов поправка
                    не вводится, и отчёт так и говорит);
     давление     — туда же, столкновительная ширина пропорциональна ему;
     T газа       — только если названа явно («T газа 2000 K», «температура
                    газа ~1500 °C»); просто «2000 K» без слова «газ» не берём:
                    в описании бывают и другие температуры;
     дата съёмки  — у .txt и .xlsx её нет, а по ней выбираются шкала и
                    ширина прибора своей эпохи;
     прибор       — у .txt его нет вовсе.
   Разбор — правилами, а не языковой моделью: каждое извлечённое значение
   можно проверить глазами по тексту, и перед счётом оно показывается.

   Работает и в окне (window.Conditions), и в node (require). */

(function (root) {
  'use strict';

  const GASES = [
    /* Кириллицу \w и \b в JS не видят: русские слова — корнем без границ.
       «Ar I», «Ar II», «Ar⁺» — это линии, а не газ. */
    { key: 'Ar', label: 'аргон', re: /аргон|\bargon\b|\bAr\b(?!\s*(?:I|II|\+|⁺))/i },
    { key: 'He', label: 'гелий', re: /гели[йяие]|\bhelium\b|\bHe\b(?!\s*(?:I|II))/i },
    { key: 'N2', label: 'азот', re: /азот|\bnitrogen\b|\bN\s*[2₂]\b/i },
    { key: 'air', label: 'воздух', re: /воздух|\bair\b/i },
    { key: 'H2', label: 'водород', re: /водород|\bhydrogen\b|\bH\s*[2₂]\b/i },
    { key: 'O2', label: 'кислород', re: /кислород|\boxygen\b|\bO\s*[2₂]\b/i },
    { key: 'CO2', label: 'углекислый газ', re: /углекисл|\bCO\s*[2₂]\b/i },
    { key: 'CH4', label: 'метан', re: /метан|\bmethane\b|\bCH\s*[4₄]\b/i },
  ];

  /* Приборы: имя в тексте → серийный номер профиля. */
  const DEVICES = [
    { re: /\b80\s*V\b|\b80[_ ]?up\b/i, id: '0802080U1', label: '80V' },
    { re: /\b81\s*V?\b(?=[^\d])|\b81[_ ]?down\b/i, id: '0802081U1', label: '81_down' },
    { re: /\bEVA\b/i, id: '2109525U1', label: 'EVA' },
    { re: /\bDual\s*UV\b/i, id: '2109527U2', label: 'DualUV' },
    { re: /\bDual\s*V\b/i, id: '2109528U2', label: 'DualV' },
  ];

  const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];

  const num = (s) => Number(String(s).replace(',', '.'));
  const NUM = '(\\d+(?:[.,]\\d+)?)';
  const END = '(?![а-яёa-z])';                     // конец слова, понятный и кириллице

  /* Давление → бары. */
  const P_UNITS = [
    { re: new RegExp(NUM + '\\s*(?:атм|atm)' + END, 'i'), k: 1.01325 },
    { re: new RegExp(NUM + '\\s*(?:мбар|mbar)' + END, 'i'), k: 1e-3 },
    { re: new RegExp(NUM + '\\s*(?:бар|bar)' + END, 'i'), k: 1 },
    { re: new RegExp(NUM + '\\s*(?:торр?|torr|мм\\s*рт\\.?\\s*ст\\.?)', 'i'), k: 1.01325 / 760 },
    { re: new RegExp(NUM + '\\s*(?:МПа|MPa)' + END), k: 10 },
    { re: new RegExp(NUM + '\\s*(?:кПа|kPa)' + END, 'i'), k: 1e-2 },
    { re: new RegExp(NUM + '\\s*(?:Па|Pa)' + END), k: 1e-5 },
  ];

  function parse(text) {
    const s = String(text || '');
    const out = { text: s.trim(), gas: null, gases: [], P: null, T: null, date: null, device: null, found: [] };
    if (!out.text) return out;

    /* Газы — все упомянутые; основной — с наибольшим расходом, если расходы
       даны («аргон 1.2 л/мин, азот 0.3 л/мин»), иначе первый по тексту. */
    for (const g of GASES) {
      const m = g.re.exec(s);
      if (!m) continue;
      const after = s.slice(m.index, m.index + 40);
      const flow = new RegExp(NUM + '\\s*(?:л\\s*/\\s*мин|l\\s*/\\s*min|slm|l per min)', 'i').exec(after);
      out.gases.push({ key: g.key, label: g.label, at: m.index, flow: flow ? num(flow[1]) : null });
    }
    if (out.gases.length) {
      const withFlow = out.gases.filter((g) => g.flow != null);
      out.gas = withFlow.length
        ? withFlow.reduce((a, b) => (b.flow > a.flow ? b : a))
        : out.gases.reduce((a, b) => (b.at < a.at ? b : a));
      out.found.push(`газ: ${out.gas.label}` + (out.gases.length > 1 ? ` (в описании ещё: ${out.gases.filter((g) => g !== out.gas).map((g) => g.label).join(', ')})` : ''));
    }

    if (/атмосферн[а-яё]*\s+давлен|давлени[а-яё]*\s+атмосферн|atmospheric pressure/i.test(s)) {
      out.P = { bar: 1.01325, text: 'атмосферное' };
    } else {
      for (const u of P_UNITS) {
        const m = u.re.exec(s);
        if (m) { out.P = { bar: num(m[1]) * u.k, text: m[0].trim() }; break; }
      }
    }
    if (out.P) out.found.push(`давление: ${out.P.text} = ${+out.P.bar.toPrecision(3)} бар`);

    /* T газа — только рядом со словом «газ»: «T газа 2000 K», «температура
       газа около 1500 °C», «газовая температура ~3000 K», «Tg = 2500 K». */
    const tre = new RegExp('(?:T\\s*газа|температур[а-яё]*\\s+газа|газов[а-яё]*\\s+температур[а-яё]*|T_?g(?:as)?\\b)[^\\d]{0,20}' + NUM + '\\s*(K|К|°\\s*[CС]|[CС]' + END + ')', 'i');
    const tm = tre.exec(s);
    if (tm) {
      const v = num(tm[1]);
      const K = /°|C|С/.test(tm[2]) ? v + 273.15 : v;
      out.T = { K: Math.round(K), text: tm[0].trim() };
      out.found.push(`T газа: ${out.T.K} K («${out.T.text}»)`);
    }

    let dm = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(s);
    if (dm) out.date = `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
    else if ((dm = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s))) out.date = dm[0];
    else if ((dm = /\b(\d{1,2})\s+([а-яё]+)\s+(\d{4})/i.exec(s))) {
      const mi = MONTHS.findIndex((p) => dm[2].toLowerCase().startsWith(p));
      if (mi >= 0) out.date = `${dm[3]}-${String(mi + 1).padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
    }
    if (out.date) out.found.push(`дата съёмки: ${out.date}`);

    /* Названо несколько приборов — берём упомянутый первым. */
    const hits = DEVICES.map((d) => ({ d, m: d.re.exec(s) })).filter((h) => h.m).sort((a, b) => a.m.index - b.m.index);
    if (hits.length) out.device = { id: hits[0].d.id, label: hits[0].d.label };
    if (out.device) out.found.push(`прибор: ${out.device.label} (${out.device.id})`);

    return out;
  }

  /* Ключи spectrum-report.js по разобранному описанию. Явно заданное
     (explicit) важнее разобранного. */
  function reportArgs(c, explicit = {}) {
    const a = {};
    const T = explicit.T || (c.T && c.T.K);
    if (T) a.T = T;
    const gas = explicit.gas || (c.gas && c.gas.key);
    /* Формула столкновительной ширины (Ahn et al., по Гриму) — только для
       аргона. Для других газов поправка не вводится: Stark.analyze тогда
       сам пишет, что плотность — верхняя граница. */
    if (gas === 'Ar') a.vdw = 'авто';
    const P = explicit.P || (c.P && c.P.bar);
    if (P) a.P = +P.toPrecision(4);
    const date = explicit.date || c.date;
    if (date) a.date = date;
    const dev = explicit.device || (c.device && c.device.id);
    if (dev) a.device = dev;
    return a;
  }

  const api = { parse, reportArgs, GASES, DEVICES };
  root.Conditions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
