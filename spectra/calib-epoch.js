'use strict';

/* Какую поправку шкалы прикладывать к этому спектру.

   Шкала спектрометра уходит со временем, и поправка — не свойство прибора
   навсегда, а свойство прибора в тот месяц, когда её сняли. Профиль же
   хранил ровно одну `calib` и прикладывал её ко всему подряд. Это не
   мелочь: у DualUV лампа января 2024 года и съёмки июня 2026 расходятся
   на 0.04 нм в противоположные стороны, и «калиброванный» спектр 2026 года
   оказывался хуже сырого.

   Поэтому поправок в профиле может быть несколько, у каждой своя эпоха, и
   выбирается та, в чью эпоху попадает сам спектр. Дату спектр приносит
   с собой: в заголовке .raw8 записано, когда его сняли.

   Когда подходящей нет, выбор всё равно делается — но говорится вслух,
   насколько он натянут. Молча приложить поправку двухлетней давности
   хуже, чем не приложить ничего: сырую шкалу человек хотя бы не считает
   выверенной.

   Файл общий для окна и для скриптов: в окне подключается тегом script,
   в node — обычным require. Второй копии этих правил быть не должно —
   тогда окно и пакетный счёт разошлись бы в третьем знаке, а именно там
   всё и происходит. */

(function (root) {

  const DAY = 86400000;
  /* Сколько дней разрыва считать приемлемым. Шкала уходит на десятые доли
     нанометра за годы, а не за недели: месяц-другой — это ещё та же эпоха,
     а полгода уже нет. Число не из теории, а из наблюдения: между двумя
     файлами лампы одного дня расхождение 0.012 нм, между лампой 2024 года
     и данными 2026 — 0.04 нм. */
  const NEAR_DAYS = 120;

  /* Дата в виде числа. Принимает и {year, month, day} из заголовка .raw8,
     и строку «2026-06-25», и Date. */
  function stamp(d) {
    if (!d) return null;
    if (d instanceof Date) return Number.isFinite(d.getTime()) ? d.getTime() : null;
    if (typeof d === 'number') return Number.isFinite(d) ? d : null;
    if (typeof d === 'string') {
      const t = Date.parse(d.length <= 10 ? d + 'T12:00:00Z' : d);
      return Number.isFinite(t) ? t : null;
    }
    if (typeof d === 'object' && d.year) {
      return Date.UTC(d.year, (d.month || 1) - 1, d.day || 1, d.hour || 12, d.minute || 0);
    }
    return null;
  }

  const asDay = (t) => (t == null ? null : new Date(t).toISOString().slice(0, 10));
  /* В профиле дата хранится по ISO (по ней идёт сортировка и сравнение),
     а читателю показывается по-русски. */
  const asRuDay = (t) => (t == null ? null : new Date(t).toLocaleDateString('ru-RU'));

  /* Все поправки профиля одним списком, с нормализованной эпохой.

     Старый профиль хранит поправку в поле `calib`, а эпохи у неё нет:
     `calib.date` — это когда её записали в профиль, а не когда сняли лампу.
     Выдавать одно за другое нельзя, поэтому у таких поправок эпоха остаётся
     неизвестной, и выбор их берёт последними. */
  /* Чем именно занимаемся: поправкой шкалы или аппаратной функцией.
     Правила выбора у них одни и те же — эпоха, разрыв, отказ от чужой, —
     поэтому и код один. Отличаются только имена полей в профиле. */
  const KINDS = {
    calib: { key: 'calibs', payload: 'calib', legacy: 'calib', legacySource: 'лампа' },
    fwhm: { key: 'fwhmSets', payload: 'measurements', legacy: 'fwhm', legacySource: 'лампа' },
  };

  function list(profile, kindName) {
    if (!profile) return [];
    const kind = KINDS[kindName || 'calib'];
    const out = [];
    for (const c of (profile[kind.key] || [])) {
      if (!c || !c[kind.payload]) continue;
      const from = stamp(c.epoch && c.epoch.from);
      const to = stamp(c.epoch && c.epoch.to) || from;
      out.push({ ...c, from, to: to || from });
    }

    /* Старое поле профиля — та же величина, только без эпохи. Выбрасывать
       её нельзя: это чья-то работа, а неизвестная эпоха — повод пометить,
       а не удалить. */
    const old = profile[kind.legacy];
    const hasOld = kind.legacy === 'fwhm'
      ? Array.isArray(old) && old.length
      : !!old;
    if (hasOld) {
      const same = out.some((c) => {
        const p = c[kind.payload];
        return kind.legacy === 'fwhm' ? p === old : (p && old && p.id === old.id);
      });
      if (!same) {
        /* У набора ширин эпоха может быть выведена из самих измерений:
           у каждого записана дата спектра, по которому оно снято. Так
           старый список, накопленный в окне, получает эпоху сам собой,
           без отдельной миграции. */
        let from = null, to = null;
        if (kindName === 'fwhm' && Array.isArray(old)) {
          const days = old.map((m) => stamp(m.date)).filter((v) => v != null).sort();
          if (days.length) { from = days[0]; to = days[days.length - 1]; }
        }
        out.push({
          [kind.payload]: old, source: kind.legacySource,
          from, to: to || from, legacy: true,
        });
      }
    }
    out.sort((a, b) => (a.from || Infinity) - (b.from || Infinity));
    return out;
  }

  /* Насколько спектр далёк от эпохи поправки, в днях. Внутри эпохи — ноль. */
  function distance(entry, t) {
    if (t == null || entry.from == null) return null;
    if (t >= entry.from && t <= entry.to) return 0;
    return Math.round((t < entry.from ? entry.from - t : t - entry.to) / DAY);
  }

  /* Выбор поправки для спектра, снятого в момент date.

     Возвращает { calib, entry, gap, level, why }:
       level = 'ok'    — спектр внутри эпохи поправки;
               'near'  — рядом с ней, разрыв меньше NEAR_DAYS;
               'far'   — поправка есть, но не той эпохи;
               'none'  — прикладывать нечего.
     Решение «прикладывать или нет» остаётся за вызывающим: окну важно
     не соврать, пакетному счёту — не молчать. */
  function pick(profile, date, { nearDays = NEAR_DAYS, kind = 'calib' } = {}) {
    const k = KINDS[kind];
    const what = kind === 'fwhm' ? 'аппаратной функции' : 'поправок';
    const one = kind === 'fwhm' ? 'ближайший набор ширин снят' : 'ближайшая поправка снята';
    const all = list(profile, kind);
    const nothing = { calib: null, measurements: null, entry: null, gap: null, level: 'none' };
    if (!all.length) return { ...nothing, why: `${what} в профиле нет` };

    const wrap = (entry, extra) => ({
      calib: kind === 'calib' ? entry[k.payload] : null,
      measurements: kind === 'fwhm' ? entry[k.payload] : null,
      value: entry[k.payload],
      entry, ...extra,
    });

    const t = stamp(date);
    if (t == null) {
      /* Дата неизвестна — текстовая выгрузка без заголовка. Берём последнюю
         по времени, но именно как догадку. */
      const last = all[all.length - 1];
      return wrap(last, {
        gap: null, level: 'far',
        why: 'у спектра нет даты съёмки — взято последнее по времени из профиля',
      });
    }

    let best = null, bestGap = Infinity;
    for (const e of all) {
      const g = distance(e, t);
      if (g == null) continue;
      if (g < bestGap) { bestGap = g; best = e; }
    }
    if (!best) {
      const last = all[all.length - 1];
      return wrap(last, {
        gap: null, level: 'unknown',
        why: 'эпоха не указана — неизвестно, к каким спектрам это относится',
      });
    }

    /* «21 дн.» — обрубок; читателю пишем слово целиком. */
    const days = (n) => {
      const t2 = n % 100, o = n % 10;
      if (t2 >= 11 && t2 <= 14) return 'дней';
      return o === 1 ? 'день' : (o >= 2 && o <= 4 ? 'дня' : 'дней');
    };
    const level = bestGap === 0 ? 'ok' : (bestGap <= nearDays ? 'near' : 'far');
    const epoch = best.from === best.to ? asRuDay(best.from) : `${asRuDay(best.from)} … ${asRuDay(best.to)}`;
    const why = bestGap === 0
      ? `эпоха ${epoch}`
      : `${one} ${epoch} — это ${bestGap} ${days(bestGap)} от даты спектра`;
    return wrap(best, { gap: bestGap, level, why });
  }

  /* Добавить поправку в профиль, не потеряв прежние.
     Одна эпоха — одна поправка: повторный расчёт по тем же дням заменяет
     старую запись, а не копится рядом с ней. */
  function add(profile, entry, { kind = 'calib' } = {}) {
    const k = KINDS[kind];
    const p = profile || {};
    const from = asDay(stamp(entry.epoch && entry.epoch.from));
    const to = asDay(stamp(entry.epoch && entry.epoch.to)) || from;
    const rec = { ...entry, epoch: { from, to } };

    /* Прежняя запись из старого поля не пропадает: она снята чьим-то
       трудом, и то, что у неё неизвестна эпоха, — повод её пометить,
       а не выбросить. */
    /* Для ширин копию старого списка в наборы не кладём: он и так виден
       через legacy-путь, а эпоху list() выводит из дат самих измерений.
       Копия же только раздваивала бы один и тот же набор — один раз
       с эпохой, другой без. */
    const old = kind === 'fwhm' ? null : p[k.legacy];
    const hasOld = !!old;
    const sameMeasurement = kind === 'calib' && old && rec.lamp && rec.lamp.file &&
      String(old.file || '').endsWith(String(rec.lamp.file));
    const known = (p[k.key] || []).some((c) => {
      const v = c[k.payload];
      return kind === 'fwhm' ? v === old : (v && old && v.id === old.id);
    });
    if (hasOld && !sameMeasurement && !known) {
      p[k.key] = (p[k.key] || []);
      p[k.key].push({
        [k.payload]: old,
        source: k.legacySource,
        lamp: p.lamp || null,
        epoch: { from: null, to: null },
        note: 'эпоха неизвестна: записано до того, как это стало привязываться ко времени',
      });
    }

    p[k.key] = (p[k.key] || []).filter((c) => {
      const f = asDay(stamp(c.epoch && c.epoch.from));
      const t = asDay(stamp(c.epoch && c.epoch.to)) || f;
      return !(f === from && t === to && (c.source || '') === (rec.source || ''));
    });
    p[k.key].push(rec);
    p[k.key].sort((a, b) => String(a.epoch.from).localeCompare(String(b.epoch.from)));

    /* Со шкалой старое поле держим свежим: его читают прежние версии
       программы, и оно же запас, когда у спектра нет даты.

       С аппаратной функцией — наоборот, не трогаем. Поле `fwhm` в профиле
       не просто копия: это зеркало таблицы измерений в окне, программа
       переписывает его после каждой правки таблицы. Подменив его набором
       из другой эпохи, мы бы получили обратное смешение — окно вернуло бы
       в файл общий список из измерений 2024 и 2026 годов, и разделение по
       эпохам, ради которого всё делается, исчезло бы за один клик. */
    if (kind !== 'fwhm') p[k.legacy] = p[k.key][p[k.key].length - 1][k.payload];
    p.updated = new Date().toISOString();
    return p;
  }

  /* Аппаратная ширина на длине волны по набору измерений.

     Одна точка — постоянная ширина: судить о наклоне не по чему.
     Две и больше — прямая FWHM(λ) методом наименьших квадратов, как это
     делает таблица в окне. Экстраполяцию за края набора не запрещаем, но
     сообщаем: у решётки ширина меняется по диапазону, и вынесенное далеко
     значение — уже догадка. */
  function widthAt(measurements, lambda) {
    const pts = (measurements || [])
      .map((m) => [Number(m.lambda), Number(m.fwhmCorrected != null ? m.fwhmCorrected : m.fwhm)])
      .filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y) && y > 0);
    if (!pts.length) return null;
    if (pts.length === 1) return { fwhm: pts[0][1], тип: 'постоянная', вне: false };

    const n = pts.length;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const d = n * sxx - sx * sx;
    const lo = Math.min(...pts.map((p) => p[0])), hi = Math.max(...pts.map((p) => p[0]));
    if (Math.abs(d) < 1e-9) {
      return { fwhm: sy / n, тип: 'постоянная', вне: lambda < lo || lambda > hi };
    }
    const a = (n * sxy - sx * sy) / d;
    const b = (sy - a * sx) / n;
    return { fwhm: a * lambda + b, тип: 'прямая', вне: lambda < lo || lambda > hi, участок: [lo, hi] };
  }

  /* Прикладывать ли выбранную поправку.

     Чужая эпоха — это отказ, а не предупреждение: поправка, снятая через
     годы после съёмки, вносит ошибку больше той, что убирает, и спектр
     после неё выглядит выверенным, хотя стал хуже. Неизвестная эпоха —
     дело другое: так выглядят все поправки, снятые до этой правки, и
     отказывать по ней значило бы сломать уже сделанную работу. Их
     прикладываем, но говорим, что эпоха не проверена. */
  function applies(level) {
    return level === 'ok' || level === 'near' || level === 'unknown';
  }

  root.CalibEpoch = { list, pick, add, applies, widthAt, stamp, distance, NEAR_DAYS };

})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = (typeof window !== 'undefined' ? window : globalThis).CalibEpoch;
}
