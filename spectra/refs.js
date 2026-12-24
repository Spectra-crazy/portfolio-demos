'use strict';

/* Литература — один список для окна программы и для скриптов отчётов.

   Каждая ссылка проверена: DOI, названия, тома и страницы — по Crossref
   (13.09.2026; NIST — по DataCite), издание Пирса–Гейдона — по титулу PDF
   в reference/ (статья CaOH — с. 131 книги, PDF-страница 143). Ahn et al. —
   журнальная версия (J. Phys. D 59, 2026, 185207; по Crossref 14.09.2026);
   коэффициенты столкновительной ширины сверены по ней (с. 14, со ссылкой
   на книгу Грима 2012; текст — reference/ahn-2026-jphysd.pdf), препринт
   arXiv:2601.17547 v1 (24.01.2026) даёт те же числа.
   Ключ ahn2025 оставлен прежним: на него ссылается код.
   Laux, Kruger 1992 — по тексту (reference/laux-kruger-1992.pdf, 14.09.2026):
   инициалы авторов, том и страницы 9–24 сверены с колонтитулами самой статьи.
   Ссылка «примерно туда» хуже её отсутствия: где DOI нет, его нет и здесь.

   full — законный открытый полный текст, если он есть (Unpaywall,
   13.09.2026): копия у издателя в открытом доступе, препринт arXiv или
   рукопись автора в репозитории. Рукопись и препринт могут отличаться от
   журнальной версии — это сказано рядом со ссылкой. Ссылки на пиратские
   копии сюда не ставятся: отчёты уходят другим людям.

   citer() нумерует по порядку первого упоминания в документе:
     const c = citer(); c('luque1998') → '[1]'; c.blocks() → список в конце
   (пустой, если ничего не цитировалось).
   SYSTEM_REFS — откуда списки линий каждой системы полос (как LINE_SOURCES
   в synth.js, но ключами этого списка). Перечень — по файлу источников самой
   базы massiveOES (reference/massiveoes-data_sources.txt, взят из её
   репозитория 13.09.2026): авторы базы просят ссылаться на первоисточники.
   Названия статей там пересказаны; здесь они по Crossref.

   В окне файл подключается тегом script (глобальное Refs), в node —
   require; scripts/report/refs.js переадресует сюда. */

(function (root) {

  const REFS = {
    luque1998: {
      text: 'Luque J., Crosley D. R. Transition probabilities in the A²Σ⁺–X²Πi electronic system of OH // J. Chem. Phys. 1998. Vol. 109. P. 439.',
      doi: '10.1063/1.476582',
    },
    steffens1997: {
      text: 'Steffens K. L., Luque J., Jeffries J. B., Crosley D. R. Transition probabilities in OH A²Σ⁺–X²Πi: bands with v′ = 2 and 3 // J. Chem. Phys. 1997. Vol. 106. P. 6262.',
      doi: '10.1063/1.473644',
    },
    williams1996: {
      text: 'Williams L. R., Crosley D. R. Collisional vibrational energy transfer of OH (A²Σ⁺, v′ = 1) // J. Chem. Phys. 1996. Vol. 104. P. 6507.',
      doi: '10.1063/1.471371',
    },
    lifbase: {
      text: 'Luque J., Crosley D. R. LIFBASE: Database and Spectral Simulation Program (Version 1.5). SRI International Report MP 99-009, 1999.',
    },
    masseron2014: {
      text: 'Masseron T., Plez B., Van Eck S., Colin R., Daoutidis I., Godefroid M., Coheur P.-F., Bernath P., Jorissen A., Christlieb N. CH in stellar atmospheres: an extensive linelist // Astron. Astrophys. 2014. Vol. 571. A47.',
      doi: '10.1051/0004-6361/201423956',
      full: { url: 'https://www.exomol.com/data/molecules/CH/12C-1H/MoLLIST/', kind: 'набор линий, ExoMol' },
    },
    li2019: {
      text: 'Li H. Y., Tennyson J., Yurchenko S. N. ExoMol line lists – XXXII. The rovibronic spectrum of MgO // Mon. Not. R. Astron. Soc. 2019. Vol. 486. P. 2351–2365.',
      doi: '10.1093/mnras/stz912',
      full: { url: 'https://www.exomol.com/data/molecules/MgO/24Mg-16O/LiTY/', kind: 'набор линий, ExoMol' },
    },
    yurchenko2024yo: {
      text: 'Yurchenko S. N., Brady R. P., Tennyson J., Smirnov A. N., Vasilyev O. A., Solomonik V. G. ExoMol line lists – LIII: empirical rovibronic spectra of yttrium oxide // Mon. Not. R. Astron. Soc. 2024. Vol. 527. P. 4899–4912. Набор BRYTS в базе ExoMol.',
      full: { url: 'https://doi.org/10.1093/mnras/stad3225', kind: 'журнал' },
    },
    mckemmish2019: {
      text: 'McKemmish L. K., Masseron T., Hoeijmakers H. J., Pérez-Mesa V., Grimm S. L., Yurchenko S. N., Tennyson J. ExoMol molecular line lists – XXXIII. The spectrum of Titanium Oxide // Mon. Not. R. Astron. Soc. 2019. Vol. 488. P. 2836–2854. Набор Toto в базе ExoMol.',
      full: { url: 'https://doi.org/10.1093/mnras/stz1818', kind: 'журнал' },
    },
    bowesman2021: {
      text: 'Bowesman C. A., Shuai M., Yurchenko S. N., Tennyson J. A high resolution line list for AlO // Mon. Not. R. Astron. Soc. 2021. Vol. 508. P. 3181–3193. Набор ATP молекулы AlO в базе ExoMol.',
      full: { url: 'https://www.exomol.com/data/molecules/AlO/27Al-16O/ATP/', kind: 'набор линий, ExoMol' },
    },
    brooke2013: {
      text: 'Brooke J. S. A., Bernath P. F., Schmidt T. W., Bacskay G. B. Line strengths and updated molecular constants for the C2 Swan system // J. Quant. Spectrosc. Radiat. Transfer. 2013. Vol. 124. P. 11–20. Список линий взят из программы massiveOES.',
      doi: '10.1016/j.jqsrt.2013.02.025',
    },
    syme2021: {
      text: 'Syme A.-M., McKemmish L. K. Full spectroscopic model and trihybrid experimental perturbation variational line list for CN // Monthly Notices of the Royal Astronomical Society. 2021. Vol. 505. P. 4383–4395. Набор Trihybrid молекулы CN в базе ExoMol.',
      doi: '10.1093/mnras/stab1551',
      full: { url: 'https://www.exomol.com/data/molecules/CN/12C-14N/Trihybrid/', kind: 'набор линий, ExoMol' },
    },
    massiveoes: {
      text: 'Voráč J., Synek P., Procházka V., Hoder T. State-by-state emission spectra fitting for non-equilibrium plasmas: OH spectra of surface barrier discharge at argon/water interface // J. Phys. D: Appl. Phys. 2017. Vol. 50. 294002. Программа massiveOES: bitbucket.org/OES_muni/massiveoes.',
      doi: '10.1088/1361-6463/aa7570',
      full: { url: 'https://arxiv.org/abs/1703.09978', kind: 'препринт arXiv' },
    },
    pgopher: {
      text: 'Western C. M. PGOPHER: A program for simulating rotational, vibrational and electronic spectra // J. Quant. Spectrosc. Radiat. Transfer. 2017. Vol. 186. P. 221–242. Список линий NH рассчитан в версии 9.0.100 (University of Bristol, 2016).',
      doi: '10.1016/j.jqsrt.2016.04.010',
      full: { url: 'https://research-information.bris.ac.uk/files/69872101/PGOPHER_paper.pdf', kind: 'рукопись автора, репозиторий Бристольского университета, CC BY-NC-ND' },
    },
    ram2010: {
      text: 'Ram R. S., Bernath P. F. Revised molecular constants and term values for the X³Σ⁻ and A³Π states of NH // J. Mol. Spectrosc. 2010. Vol. 260. P. 115–119.',
      doi: '10.1016/j.jms.2010.01.006',
    },
    lents1973: {
      text: 'Lents J. M. An evaluation of molecular constants and transition probabilities for the NH free radical // J. Quant. Spectrosc. Radiat. Transfer. 1973. Vol. 13. P. 297–310.',
      doi: '10.1016/0022-4073(73)90061-7',
    },
    seong1994: {
      text: 'Seong J., Park J. K., Sun H. Transition dipole moments, transition probabilities, and radiative lifetimes for NH by ab initio effective valence shell Hamiltonian // Chem. Phys. Lett. 1994. Vol. 228. P. 443–450.',
      doi: '10.1016/0009-2614(94)00941-4',
    },
    nassar2004: {
      text: 'Nassar H., Pellerin S., Musiol K., Martinie O., Pellerin N., Cormier J. N₂⁺/N₂ ratio and temperature measurements based on the first negative N₂⁺ and second positive N₂ overlapped molecular emission spectra // J. Phys. D: Appl. Phys. 2004. Vol. 37. P. 1904–1916.',
      doi: '10.1088/0022-3727/37/14/005',
      full: { url: 'https://ruj.uj.edu.pl/xmlui/handle/item/261754', kind: 'рукопись авторов, репозиторий Ягеллонского университета' },
    },
    laux1992: {
      text: 'Laux C. O., Kruger C. H. Arrays of radiative transition probabilities for the N₂ first and second positive, NO beta and gamma, N₂⁺ first negative, and O₂ Schumann–Runge band systems // J. Quant. Spectrosc. Radiat. Transfer. 1992. Vol. 48. P. 9–24.',
      doi: '10.1016/0022-4073(92)90003-M',
      full: { url: 'https://doi.org/10.1016/0022-4073(92)90003-M', kind: 'открытый архив Elsevier, CC BY-NC-ND' },
    },
    faure1998: {
      text: 'Faure G., Shkol’nik S. Determination of rotational and vibrational temperatures in a discharge with liquid non-metallic electrodes in air at atmospheric pressure // J. Phys. D: Appl. Phys. 1998. Vol. 31. P. 1212–1218.',
      doi: '10.1088/0022-3727/31/10/013',
      full: { url: 'https://iopscience.iop.org/article/10.1088/0022-3727/31/10/013', kind: 'открытый доступ у издателя' },
    },
    lofthus1977: {
      text: 'Lofthus A., Krupenie P. The spectrum of molecular nitrogen // J. Phys. Chem. Ref. Data. 1977. Vol. 6. P. 113–307.',
      doi: '10.1063/1.555546',
    },
    bruggeman2014: {
      text: 'Bruggeman P. J., Sadeghi N., Schram D. C., Linss V. Gas temperature determination from rotational lines in non-equilibrium plasmas: a review // Plasma Sources Sci. Technol. 2014. Vol. 23. 023001.',
      doi: '10.1088/0963-0252/23/2/023001',
      full: { url: 'https://iopscience.iop.org/article/10.1088/0963-0252/23/2/023001', kind: 'открытый доступ у издателя' },
    },
    ochkin2006: {
      text: 'Очкин В. Н. Спектроскопия низкотемпературной плазмы. М.: Физматлит, 2006. 472 с.',
    },
    tabayashi1988: {
      text: 'Tabayashi K., Shobatake K. Dissociative excitation of water by metastable rare gas atoms: Rg(³P₀,₂) + H₂O → Rg + OH(A²Σ⁺) + H (Rg = Ar, Kr) // J. Chem. Phys. 1988. Vol. 88. P. 835–844.',
      doi: '10.1063/1.454163',
    },
    kienle1996: {
      text: 'Kienle R., Lee M. P., Kohse-Höinghaus K. A scaling formalism for the representation of rotational energy transfer in OH (A²Σ⁺) in combustion experiments // Appl. Phys. B. 1996. Vol. 63. P. 403–418.',
      doi: '10.1007/BF01828746',
    },
    tamura1998: {
      text: 'Tamura M., Berg P. A., Harrington J. E., Luque J., Jeffries J. B., Smith G. P., Crosley D. R. Collisional quenching of CH(A), OH(A), and NO(A) in low pressure hydrocarbon flames // Combust. Flame. 1998. Vol. 114. P. 502–514.',
      doi: '10.1016/S0010-2180(97)00324-6',
    },
    /* Устройство соплового СВЧ-факела, на котором сняты спектры data/Torch/. */
    sergeichev2021: {
      text: 'Sergeichev K. F., Lukina N. A., Sarimov R. M., Smirnov I. G., Simakin A. V., Dorokhov A. S., Gudkov S. V. Physicochemical properties of pure water treated by pure argon plasma jet generated by microwave discharge in opened atmosphere // Front. Phys. 2021. Vol. 8. 614684.',
      doi: '10.3389/fphy.2020.614684',
      full: { url: 'https://www.frontiersin.org/articles/10.3389/fphy.2020.614684/full', kind: 'открытый доступ у издателя' },
    },
    bruggeman2009: {
      text: 'Bruggeman P., Schram D. C., Kong M. G., Leys C. Is the rotational temperature of OH(A–X) for discharges in and in contact with liquids a good diagnostic for determining the gas temperature? // Plasma Process. Polym. 2009. Vol. 6. P. 751–762.',
      doi: '10.1002/ppap.200950014',
    },
    bruggeman2010: {
      text: 'Bruggeman P., Iza F., Guns P., Lauwers D., Kong M. G., Aranda Gonzalvo Y., Leys C., Schram D. C. Electronic quenching of OH(A) by water in atmospheric pressure plasmas and its influence on the gas temperature determination by OH(A–X) emission // Plasma Sources Sci. Technol. 2010. Vol. 19. 015016.',
      doi: '10.1088/0963-0252/19/1/015016',
      full: { url: 'https://iopscience.iop.org/article/10.1088/0963-0252/19/1/015016', kind: 'открытый доступ у издателя' },
    },
    pearse: {
      text: 'Pearse R. W. B., Gaydon A. G. The Identification of Molecular Spectra. 4th ed. London: Chapman and Hall, 1976. ISBN 0 412 14350 X.',
    },
    nist: {
      text: 'Kramida A., Ralchenko Yu., Reader J., NIST ASD Team. NIST Atomic Spectra Database (ver. 5.12). Gaithersburg, MD: National Institute of Standards and Technology, 2024. Дата обращения 10–13.09.2026.',
      doi: '10.18434/T4W30F',
    },
    aragon2008: {
      text: 'Aragón C., Aguilera J. A. Characterization of laser induced plasmas by optical emission spectroscopy: a review of experiments and methods // Spectrochim. Acta B. 2008. Vol. 63. P. 893–916.',
      doi: '10.1016/j.sab.2008.05.010',
    },
    gornushkin1999: {
      text: 'Gornushkin I. B., Anzano J. M., King L. A., Smith B. W., Omenetto N., Winefordner J. D. Curve of growth methodology applied to laser-induced plasma emission spectroscopy // Spectrochim. Acta B. 1999. Vol. 54. P. 491–503.',
      doi: '10.1016/S0584-8547(99)00004-X',
    },
    gigosos2003: {
      text: 'Gigosos M. A., González M. Á., Cardeñoso V. Computer simulated Balmer-alpha, -beta and -gamma Stark line profiles for non-equilibrium plasmas diagnostics // Spectrochim. Acta B. 2003. Vol. 58. P. 1489–1504.',
      doi: '10.1016/S0584-8547(03)00097-1',
      full: { url: 'https://uvadoc.uva.es/bitstream/handle/10324/84161/SAB58_1489_2003.pdf?sequence=1', kind: 'рукопись авторов, репозиторий Вальядолидского университета' },
    },
    olivero1977: {
      text: 'Olivero J. J., Longbothum R. L. Empirical fits to the Voigt line width: a brief review // J. Quant. Spectrosc. Radiat. Transfer. 1977. Vol. 17. P. 233–236.',
      doi: '10.1016/0022-4073(77)90161-3',
    },
    thompson1987: {
      text: 'Thompson P., Cox D. E., Hastings J. B. Rietveld refinement of Debye–Scherrer synchrotron X-ray data from Al₂O₃ // J. Appl. Cryst. 1987. Vol. 20. P. 79–83.',
      doi: '10.1107/S0021889887087090',
    },
    ahn2025: {
      text: 'Ahn J. Y., Wang J., Faruquee T. A., Simeni Simeni M. Plasma decay of nanosecond pulsed laser-produced Ar and Ar–H₂O sparks at atmospheric pressure // J. Phys. D: Appl. Phys. 2026. Vol. 59. 185207.',
      doi: '10.1088/1361-6463/ae6083',
      full: { url: 'https://iopscience.iop.org/article/10.1088/1361-6463/ae6083', kind: 'открытый доступ у издателя, CC BY' },
    },
    james1955: {
      text: 'James C. G., Sugden T. M. A new identification of the flame spectra of the alkaline-earth metals // Nature. 1955. Vol. 175. P. 333–334.',
      doi: '10.1038/175333a0',
    },
    gaydon1955: {
      text: 'Gaydon A. G. Green and orange band spectra of CaOH, CaOD and calcium oxide // Proc. R. Soc. Lond. A. 1955. Vol. 231. P. 437–445.',
      doi: '10.1098/rspa.1955.0185',
    },
  };

  /* Списки линий систем полос: вероятности переходов и постоянные — из этих
     работ, сами списки — из базы massiveOES. */
  const SYSTEM_REFS = {
    /* massiveOES называет для OH ещё Williams, Crosley 1996, но это работа
       о колебательной передаче энергии и тушении OH(A, v′=1): вероятностей
       переходов в ней нет (сверено по тексту 14.09.2026). Она цитируется
       в «Методике» там, где по делу, — о нетепловом вращении OH в аргоне. */
    OHAX: ['luque1998', 'steffens1997', 'massiveoes'],
    /* N₂ C–B (сверено по текстам 14.09.2026): Nassar 2004 и Faure 1998 —
       схема расчёта синтетического спектра (термы Будо, силы линий Ковача,
       постоянные из справочников); собственно данные — силы полос Laux,
       Kruger 1992 (у Faure, табл. 1; в самой статье это табл. III (a)–(d)
       «N₂ second positive» на с. 14: коэффициенты Эйнштейна A_v'v", силы
       осцилляторов полос в поглощении, суммы квадратов электронно-колебательных
       моментов перехода и факторы Франка–Кондона) и моменты перехода
       с факторами Франка–Кондона Hartmann, Johnson 1978 (у Nassar). */
    N2CB: ['nassar2004', 'laux1992', 'faure1998', 'massiveoes'],
    NHAX: ['pgopher', 'ram2010', 'lents1973', 'seong1994', 'massiveoes'],
    N2PlusBX: ['lifbase', 'massiveoes'],
    NOBX: ['lifbase', 'massiveoes'],
    /* CN фиолетовая — единственная система не из massiveOES: список взят
       из ExoMol (набор Trihybrid), где и положения, и силы линий из одной работы. */
    CNBX: ['syme2021'],
    CHAX: ['masseron2014'],
    CHBX: ['masseron2014'],
    MgOBX: ['li2019'],
    AlOBX: ['bowesman2021'],
    YOBX: ['yurchenko2024yo'],
    YOAX: ['yurchenko2024yo'],
    TiOCX: ['mckemmish2019'],
    TiOAX: ['mckemmish2019'],
  };

  /* Копии полных текстов на Google Диске — renderer/refs-drive.js (строит
     scripts/publish-references.js). Общий доступ к ним не открыт: ссылка
     работает под аккаунтом владельца Диска, чтобы полный текст находился
     с любого его устройства. */
  const DRIVE = (typeof module === 'object' && module.exports && typeof require === 'function')
    ? (() => { try { return require('./refs-drive.js'); } catch (e) { return {}; } })()
    : (root.RefsDrive || {});

  function citer() {
    const order = [];
    const c = (...ids) => {
      const nums = ids.map((id) => {
        if (!REFS[id]) throw new Error('нет ссылки ' + id);
        let i = order.indexOf(id);
        if (i < 0) { order.push(id); i = order.length - 1; }
        return i + 1;
      });
      return '[' + nums.join(', ') + ']';
    };
    c.count = () => order.length;
    c.blocks = () => (order.length ? [
      { h: 1, text: 'Литература' },
      ...order.map((id, i) => {
        const r = REFS[id];
        const link = r.doi ? [' ', { link: 'https://doi.org/' + r.doi, text: 'doi:' + r.doi }]
          : r.url ? [' ', { link: r.url, text: r.url }] : [];
        const full = r.full ? [` Открытый текст (${r.full.kind}): `, { link: r.full.url, text: r.full.url }] : [];
        const copy = DRIVE[id] ? [' Копия полного текста (Google Диск): ', { link: DRIVE[id], text: DRIVE[id] }] : [];
        return { p: [`${i + 1}. ${r.text}`, ...link, ...full, ...copy] };
      }),
    ] : []);
    return c;
  }

  root.Refs = { REFS, SYSTEM_REFS, citer };

})(typeof window !== 'undefined' ? window : globalThis);

if (typeof module !== 'undefined' && module.exports) {
  module.exports = (typeof window !== 'undefined' ? window : globalThis).Refs;
}
