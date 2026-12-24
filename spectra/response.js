'use strict';

/* Спектральная чувствительность тракта: деление спектра на отклик прибора
   и на пропускание световода.

   Отсчёты спектрометра — это свет, умноженный на чувствительность тракта,
   а она меняется по длине волны: у DualUV от 220 до 320 нм — втрое. Модели
   полос и больцман-плот сравнивают интенсивности на разных длинах волн,
   поэтому спектр делится на относительный отклик на фотон R(λ) и на форму
   пропускания световода τ(λ):

       y′(λ) = y(λ) / [R(λ) · τ(λ)].

   R — калибровка прибора (renderer/response-data.js, строит
   scripts/build-response.js; ВНИИОФИ 2022, все пять приборов: DualUV,
   DualV, EVA, 80_up, 81_down). τ — форма пропускания
   нашего синего световода 600 мкм, снятая лампой для DualUV, DualV, EVA и 80V
   (renderer/fiber-data.js, строит scripts/fiber-transmission.js); делится,
   если спектр снят не в период, когда синего световода в тракте не было
   (notFor: гиротронная кампания), и дата съёмки известна. Оба множителя
   нормированы на медиану по диапазону, так что исправленный спектр остаётся
   в масштабе отсчётов.

   Исходные отсчёты сохраняются в ds.yRaw, множители — в ds.respFactor:
   срез вершины ищется по отсчётам прибора (clipView в app.js), потому что
   потолок АЦП общий для пикселей только в них. Вне снятого диапазона
   множитель берётся крайним.

   Файл общий для окна и для скриптов: в окне — тегом script после
   response-data.js и fiber-data.js, в node — require. */

(function (root) {
  const node = typeof module === 'object' && module.exports;
  const DATA = node ? require('./response-data.js') : root.SpecResponseData;
  const FIBER = node
    ? (() => { try { return require('./fiber-data.js'); } catch (e) { return null; } })()
    : (root.SpecFiberData || null);

  function entry(device) {
    return (DATA && device && DATA[device]) || null;
  }

  function fiberEntry(device) {
    const b = FIBER && FIBER.blue;
    return (b && device && b.devices && b.devices[device]) || null;
  }

  /* Стоял ли синий световод, когда снят спектр: форма снята для прибора,
     дата известна и не попадает в период без него. */
  function fiberFor(ds, device) {
    const b = FIBER && FIBER.blue;
    const e = fiberEntry(device);
    if (!e) return { ok: false, why: 'форма пропускания для прибора не снята' };
    const d = ds && ds.meta && ds.meta.date;
    if (!d || !d.year) return { ok: false, why: 'дата съёмки неизвестна' };
    const p2 = (v) => String(v).padStart(2, '0');
    const iso = `${d.year}-${p2(d.month)}-${p2(d.day)}`;
    const off = (b.notFor || []).find((p) => iso >= p.from && iso <= p.to);
    if (off) return { ok: false, why: off.why };
    return { ok: true, entry: e, info: b.info };
  }

  /* Значение на сетке from + k·step с линейной интерполяцией; вне сетки —
     крайнее. */
  function at(e, lambda) {
    const v = e.values, n = v.length - 1;
    const i = (lambda - e.from) / e.step;
    if (!(i > 0)) return v[0];
    if (i >= n) return v[n];
    const k = Math.floor(i), t = i - k;
    return v[k] * (1 - t) + v[k + 1] * t;
  }

  /* Поделить спектр на отклик прибора и пропускание световода.
     opts: { response, fiber } — что учитывать (по умолчанию — всё, что
     есть); без opts берутся прежние. Повторный вызов считает заново от
     исходных отсчётов — после поправки шкалы, например. Если учитывать
     нечего, возвращаются исходные отсчёты. */
  function apply(ds, device, opts) {
    if (!ds || !ds.y) return false;
    const o = opts || (ds.response && ds.response.opts) || {};
    const want = { response: o.response !== false, fiber: o.fiber !== false };
    const e = want.response ? entry(device) : null;
    const fb = want.fiber ? fiberFor(ds, device) : null;
    const fe = fb && fb.ok ? fb.entry : null;
    if (!e && !fe) { remove(ds); return false; }
    if (!ds.yRaw) ds.yRaw = ds.y.slice();
    const x = ds.xOrig || ds.x;
    const f = Array.from(ds.yRaw, (_, i) => {
      const L = x[Math.min(i, x.length - 1)];
      return (e ? at(e, L) : 1) * (fe ? at(fe, L) : 1);
    });
    ds.respFactor = f;
    ds.y = Array.from(ds.yRaw, (v, i) => v / f[i]);
    ds.response = { device, info: e ? e.info : null, fiber: fe ? fb.info : null, opts: want };
    return true;
  }

  /* Вернуть исходные отсчёты. */
  function remove(ds) {
    if (!ds || !ds.yRaw) return false;
    ds.y = ds.yRaw;
    delete ds.yRaw;
    ds.respFactor = null;
    ds.response = null;
    return true;
  }

  const api = {
    entry, fiberEntry, fiberFor, at, apply, remove,
    devices: () => Object.keys(DATA || {}),
    fiberDevices: () => Object.keys((FIBER && FIBER.blue && FIBER.blue.devices) || {}),
  };
  if (node) module.exports = api;
  else root.SpecResponse = api;
})(typeof self !== 'undefined' ? self : this);
