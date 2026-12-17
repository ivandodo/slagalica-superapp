const PAGE_LIMIT = 80;
const DEFAULT_INSPECT_WORD = 'ОСПОРЕНА';

const numFmt = new Intl.NumberFormat('sr-RS');

const PRESET_MAP = {
  all: { status: 'all', reason: 'all' },
  accepted: { status: 'accepted', reason: 'all' },
  rejected: { status: 'rejected', reason: 'all' },
  seeds: { status: 'seeds', reason: 'all' },
  ijekavian: { status: 'all', reason: 'ijekavian' },
  pfx19: { status: 'all', reason: 'pfx19' },
  oblique_or_verb: { status: 'all', reason: 'oblique_or_verb' },
  overridden: { status: 'overridden', reason: 'all' },
};

const OVERRIDE_LIST_META = [
  { key: 'whitelistWords', title: 'Одобрене речи (Whitelist)', inspectable: true },
  { key: 'blacklistWords', title: 'Забрањене речи (Blacklist)', inspectable: true },
  { key: 'blacklistPrefixes', title: 'Забрањени префикси', inspectable: false },
  { key: 'blacklistLemmas', title: 'Забрањене леме', inspectable: false },
  { key: 'seedBlacklistWords', title: 'Искључено из семена (10–12)', inspectable: true },
];

const state = {
  q: '',
  regex: false,
  status: 'all',
  pos: 'all',
  reason: 'all',
  minLen: 2,
  maxLen: 14,
  sort: 'freq',
  offset: 0,
  total: 0,
  items: [],
  selectedWord: null,
  inspectedData: null,
  overrides: null,
  hasUnsavedChanges: false,
  isRebuilding: false,
  searchAbortController: null,
  inspectAbortController: null,
  debounceTimer: null,
};

const dom = {
  kpiAccepted: document.getElementById('kpi-accepted'),
  kpiSeeds: document.getElementById('kpi-seeds'),
  kpiSeedsPill: document.getElementById('kpi-seeds-pill'),
  kpiIndexed: document.getElementById('kpi-indexed'),
  overridesCountBadge: document.getElementById('overrides-count-badge'),
  openOverridesBtn: document.getElementById('open-overrides-btn'),
  rebuildBtn: document.getElementById('rebuild-btn'),
  rebuildSpinner: document.getElementById('rebuild-spinner'),
  rebuildBtnLabel: document.getElementById('rebuild-btn-label'),
  unsavedDot: document.getElementById('unsaved-dot'),
  searchInput: document.getElementById('search-input'),
  regexToggleBtn: document.getElementById('regex-toggle-btn'),
  directInspectBtn: document.getElementById('direct-inspect-btn'),
  searchError: document.getElementById('search-error'),
  presetButtons: Array.from(document.querySelectorAll('.preset-chip[data-preset]')),
  posSelect: document.getElementById('pos-select'),
  reasonSelect: document.getElementById('reason-select'),
  minLenInput: document.getElementById('min-len-input'),
  maxLenInput: document.getElementById('max-len-input'),
  sortSelect: document.getElementById('sort-select'),
  resultsMeta: document.getElementById('results-meta'),
  prevPageBtn: document.getElementById('prev-page-btn'),
  nextPageBtn: document.getElementById('next-page-btn'),
  resultsList: document.getElementById('results-list'),
  inspectorEmpty: document.getElementById('inspector-empty'),
  inspectorContent: document.getElementById('inspector-content'),
  overridesDialog: document.getElementById('overrides-dialog'),
  closeOverridesBtn: document.getElementById('close-overrides-btn'),
  overrideAddForm: document.getElementById('override-add-form'),
  overrideListSelect: document.getElementById('override-list-select'),
  overrideValueInput: document.getElementById('override-value-input'),
  overrideNoteInput: document.getElementById('override-note-input'),
  overrideFormError: document.getElementById('override-form-error'),
  overridesSections: document.getElementById('overrides-sections'),
  toastRegion: document.getElementById('toast-region'),
};

function fmtNum(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '—';
  return numFmt.format(Number(value));
}

/**
 * Safe DOM element builder — never parses HTML strings, eliminating XSS vectors.
 */
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(props)) {
    if (val === null || val === undefined || val === false) continue;
    if (key === 'className') {
      node.className = val;
    } else if (key === 'textContent') {
      node.textContent = String(val);
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dKey, dVal] of Object.entries(val)) {
        node.dataset[dKey] = String(dVal);
      }
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key.startsWith('aria-') || key === 'role') {
      node.setAttribute(key, String(val));
    } else if (key in node && key !== 'list' && key !== 'type') {
      node[key] = val;
    } else {
      node.setAttribute(key, val === true ? '' : String(val));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
  }
  return node;
}

function showToast(message, variant = 'success') {
  const toast = el('div', {
    className: `toast toast--${variant}`,
    textContent: message,
  });
  dom.toastRegion.append(toast);
  window.setTimeout(() => {
    toast.remove();
  }, 4600);
}

function setUnsavedChanges(dirty) {
  state.hasUnsavedChanges = dirty;
  dom.unsavedDot.hidden = !dirty;
}

function normalizeOverrideKind(overrideState) {
  if (!overrideState || overrideState === 'none') return null;
  const s = String(overrideState).toLowerCase();
  if (s.includes('whitelist')) return 'whitelist';
  if (s.includes('prefix')) return 'prefix';
  if (s.includes('lemma')) return 'lemma';
  if (s.includes('seed')) return 'seed';
  if (s.includes('blacklist')) return 'blacklist';
  return s;
}

function formatOverrideLabel(overrideState) {
  const kind = normalizeOverrideKind(overrideState);
  if (kind === 'whitelist') return 'Одобрено ручно';
  if (kind === 'blacklist') return 'Забрањено ручно';
  if (kind === 'prefix') return 'Забрањен префикс';
  if (kind === 'lemma') return 'Забрањена лема';
  if (kind === 'seed') return 'Искљ. из семена';
  return overrideState ? String(overrideState) : '';
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `HTTP ${response.status}`);
    err.status = response.status;
    err.payload = data;
    throw err;
  }
  return data;
}

async function loadStats() {
  try {
    const stats = await fetchJson('/api/stats');
    dom.kpiAccepted.textContent = fmtNum(stats.acceptedCount);
    const sc = stats.seedCounts || {};
    const seedTotal = Number(sc['10'] || 0) + Number(sc['11'] || 0) + Number(sc['12'] || 0);
    dom.kpiSeeds.textContent = fmtNum(seedTotal);
    dom.kpiSeedsPill.title = `10 слова: ${fmtNum(sc['10'] || 0)} • 11 слова: ${fmtNum(sc['11'] || 0)} • 12 слова: ${fmtNum(sc['12'] || 0)}`;
    dom.kpiIndexed.textContent = fmtNum(stats.totalIndexed);

    const oc = stats.overridesCount || {};
    const totalOverrides =
      Number(oc.whitelistWords || 0) +
      Number(oc.blacklistWords || 0) +
      Number(oc.blacklistPrefixes || 0) +
      Number(oc.blacklistLemmas || 0) +
      Number(oc.seedBlacklistWords || 0);
    dom.overridesCountBadge.textContent = fmtNum(totalOverrides);
  } catch (err) {
    showToast(`Грешка при учитавању статистике: ${err.message}`, 'error');
  }
}

async function loadOverrides() {
  try {
    const data = await fetchJson('/api/overrides');
    state.overrides = data;
    if (dom.overridesDialog.open) {
      renderOverridesModal();
    }
  } catch (err) {
    showToast(`Грешка при учитавању ручних измена: ${err.message}`, 'error');
  }
}

function syncPresetHighlights() {
  let matchedPreset = null;
  for (const [presetKey, cfg] of Object.entries(PRESET_MAP)) {
    if (cfg.status === state.status && cfg.reason === state.reason) {
      matchedPreset = presetKey;
      break;
    }
  }
  for (const btn of dom.presetButtons) {
    btn.classList.toggle('is-active', btn.dataset.preset === matchedPreset);
  }
}

function buildSearchUrl() {
  const params = new URLSearchParams({
    q: state.q,
    regex: state.regex ? '1' : '0',
    status: state.status,
    pos: state.pos,
    reason: state.reason,
    min_len: String(state.minLen),
    max_len: String(state.maxLen),
    sort: state.sort,
    limit: String(PAGE_LIMIT),
    offset: String(state.offset),
  });
  return `/api/search?${params.toString()}`;
}

async function runSearch({ autoInspectFirst = false } = {}) {
  if (state.searchAbortController) {
    state.searchAbortController.abort();
  }
  const controller = new AbortController();
  state.searchAbortController = controller;

  dom.searchError.hidden = true;
  dom.searchError.textContent = '';

  try {
    const data = await fetchJson(buildSearchUrl(), { signal: controller.signal });
    state.total = Number(data.total || 0);
    state.items = Array.isArray(data.items) ? data.items : [];
    renderResults();

    if (autoInspectFirst && state.items.length > 0 && !state.selectedWord) {
      await inspectWord(state.items[0].word);
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (err.status === 400) {
      dom.searchError.textContent = err.message || 'Неисправан регуларни израз.';
      dom.searchError.hidden = false;
      state.total = 0;
      state.items = [];
      renderResults();
      return;
    }
    showToast(`Грешка претраге: ${err.message}`, 'error');
  }
}

function renderResults() {
  const total = state.total;
  const count = state.items.length;
  const start = total === 0 ? 0 : state.offset + 1;
  const end = state.offset + count;

  dom.resultsMeta.textContent =
    total === 0
      ? 'Нема резултата'
      : `Укупно: ${fmtNum(total)} (${fmtNum(start)}–${fmtNum(end)})`;

  dom.prevPageBtn.disabled = state.offset <= 0;
  dom.nextPageBtn.disabled = state.offset + PAGE_LIMIT >= total;

  dom.resultsList.replaceChildren();

  if (count === 0) {
    dom.resultsList.append(
      el('div', {
        className: 'results-empty',
        textContent: 'Нема речи за задате филтере. Пробајте дугме „Испитај“ за директну проверу облика.',
      }),
    );
    return;
  }

  const fragment = document.createDocumentFragment();
  for (const item of state.items) {
    const isSelected = state.selectedWord === item.word;
    const overrideLabel = formatOverrideLabel(item.overrideState);

    const row = el(
      'button',
      {
        type: 'button',
        role: 'option',
        className: `result-item${isSelected ? ' is-selected' : ''}`,
        'aria-selected': isSelected ? 'true' : 'false',
        dataset: { word: item.word },
        onClick: () => inspectWord(item.word),
      },
      [
        el('div', { className: 'result-main' }, [
          el('span', {
            className: `status-dot ${item.accepted ? 'status-dot--pass' : 'status-dot--fail'}`,
            'aria-hidden': 'true',
          }),
          el('span', { className: 'result-word', textContent: item.word }),
          el('span', { className: 'badge badge--len', textContent: item.length }),
          item.pos ? el('span', { className: 'badge badge--pos', textContent: item.pos }) : null,
          overrideLabel
            ? el('span', { className: 'badge badge--override', textContent: overrideLabel })
            : null,
          item.isSeed
            ? el('span', { className: 'badge badge--seed', textContent: 'Семе' })
            : item.seedExcluded
              ? el('span', { className: 'badge badge--seed-excluded', textContent: 'Искљ. семе' })
              : null,
        ]),
        el('div', { className: 'result-sub' }, [
          el('span', {
            className: 'result-lemma',
            textContent: item.lemma ? `лема: ${item.lemma}` : item.reasonLabel || '—',
          }),
          el('span', {
            className: 'result-freq',
            textContent: item.freq ? `фрекв: ${fmtNum(item.freq)}` : 'фрекв: 0',
          }),
        ]),
      ],
    );
    fragment.append(row);
  }
  dom.resultsList.append(fragment);
}

function updateSelectedRowUI() {
  const buttons = dom.resultsList.querySelectorAll('.result-item');
  for (const btn of buttons) {
    const selected = btn.dataset.word === state.selectedWord;
    btn.classList.toggle('is-selected', selected);
    btn.setAttribute('aria-selected', selected ? 'true' : 'false');
  }
}

async function inspectWord(word, { fallbackOnNotFound = false } = {}) {
  const clean = String(word || '').trim();
  if (!clean) return false;

  if (state.inspectAbortController) {
    state.inspectAbortController.abort();
  }
  const controller = new AbortController();
  state.inspectAbortController = controller;

  try {
    const data = await fetchJson(`/api/inspect?word=${encodeURIComponent(clean)}`, {
      signal: controller.signal,
    });
    if (fallbackOnNotFound && !data.found) {
      return false;
    }
    state.selectedWord = data.word || clean.toUpperCase();
    state.inspectedData = data;
    updateSelectedRowUI();
    renderInspector(data);
    return true;
  } catch (err) {
    if (err.name === 'AbortError') return false;
    showToast(`Грешка при инспекцији речи „${clean}“: ${err.message}`, 'error');
    return false;
  }
}

async function mutateOverride(payload, successMsg) {
  try {
    const res = await fetchJson('/api/overrides', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.overrides) {
      state.overrides = res.overrides;
    }
    setUnsavedChanges(true);
    showToast(successMsg, 'success');

    const tasks = [loadStats(), runSearch()];
    if (state.selectedWord) {
      tasks.push(inspectWord(state.selectedWord));
    }
    await Promise.all(tasks);
    if (dom.overridesDialog.open) {
      renderOverridesModal();
    }
    return true;
  } catch (err) {
    showToast(`Грешка при измени правила: ${err.message}`, 'error');
    return false;
  }
}

function isLemmaBlacklisted(lemma) {
  if (!lemma || !state.overrides?.blacklistLemmas) return false;
  const target = lemma.toUpperCase();
  return state.overrides.blacklistLemmas.some((item) => String(item).toUpperCase() === target);
}

function renderInspector(data) {
  dom.inspectorEmpty.hidden = true;
  dom.inspectorContent.hidden = false;
  dom.inspectorContent.replaceChildren();

  const word = data.word || state.selectedWord || '';
  const overrideKind = normalizeOverrideKind(data.overrideState);
  const whitelisted = overrideKind === 'whitelist';
  const blacklisted = overrideKind === 'blacklist';
  const lemmaBlacklisted = isLemmaBlacklisted(data.primaryLemma);
  const isSeedLength = data.length >= 10 && data.length <= 12;

  // Hero Card + 1-Click Curation Toolbar
  const curationButtons = [
    el('button', {
      type: 'button',
      className: `btn btn--whitelist${whitelisted ? ' is-active' : ''}`,
      textContent: whitelisted ? '✓ Одобрено (Whitelist)' : 'Одобри реч (Whitelist)',
      onClick: () =>
        mutateOverride(
          { action: 'add', list: 'whitelistWords', value: word },
          `Реч „${word}“ додата у Whitelist.`,
        ),
    }),
    el('button', {
      type: 'button',
      className: `btn btn--blacklist${blacklisted ? ' is-active' : ''}`,
      textContent: blacklisted ? '✗ Забрањено (Blacklist)' : 'Забрани реч (Blacklist)',
      onClick: () =>
        mutateOverride(
          { action: 'add', list: 'blacklistWords', value: word },
          `Реч „${word}“ додата у Blacklist.`,
        ),
    }),
  ];

  if (whitelisted || blacklisted) {
    curationButtons.push(
      el('button', {
        type: 'button',
        className: 'btn btn--subtle',
        textContent: 'Ресетуј ручну измену',
        onClick: () =>
          mutateOverride(
            {
              action: 'clear_word',
              list: blacklisted ? 'blacklistWords' : 'whitelistWords',
              value: word,
            },
            `Ручна измена за „${word}“ је уклоњена.`,
          ),
      }),
    );
  }

  if (data.primaryLemma) {
    curationButtons.push(
      el('button', {
        type: 'button',
        className: `btn btn--blacklist${lemmaBlacklisted ? ' is-active' : ''}`,
        textContent: lemmaBlacklisted
          ? `Уклони забрану леме (${data.primaryLemma})`
          : `Забрани целу лему (${data.primaryLemma})`,
        onClick: () =>
          mutateOverride(
            {
              action: lemmaBlacklisted ? 'remove' : 'add',
              list: 'blacklistLemmas',
              value: data.primaryLemma,
            },
            lemmaBlacklisted
              ? `Уклоњена забрана за лему „${data.primaryLemma}“.`
              : `Лема „${data.primaryLemma}“ је забрањена.`,
          ),
      }),
    );
  }

  if (isSeedLength) {
    curationButtons.push(
      el('button', {
        type: 'button',
        className: `btn btn--warn${data.seedExcluded ? ' is-active' : ''}`,
        textContent: data.seedExcluded ? 'Врати у семена' : 'Искључи из семена компјутера',
        onClick: () =>
          mutateOverride(
            {
              action: data.seedExcluded ? 'remove' : 'add',
              list: 'seedBlacklistWords',
              value: word,
            },
            data.seedExcluded
              ? `Реч „${word}“ је враћена у семена.`
              : `Реч „${word}“ је искључена из семена компјутера.`,
          ),
      }),
    );
  }

  const heroCard = el('article', { className: 'hero-card' }, [
    el('div', { className: 'hero-top' }, [
      el('div', { className: 'hero-word-block' }, [
        el('h2', { className: 'hero-word', textContent: word }),
        el('div', { className: 'hero-meta-row' }, [
          data.latWord ? el('span', { className: 'hero-lat', textContent: data.latWord }) : null,
          el('span', { className: 'meta-chip', textContent: `${data.length || word.length} слова` }),
          data.primaryLemma
            ? el('span', { className: 'meta-chip', textContent: `лема: ${data.primaryLemma}` })
            : null,
          data.primaryPos ? el('span', { className: 'badge badge--pos', textContent: data.primaryPos }) : null,
          el('span', { className: 'meta-chip', textContent: `фрекв: ${fmtNum(data.freq || 0)}` }),
          overrideKind
            ? el('span', { className: 'badge badge--override', textContent: formatOverrideLabel(data.overrideState) })
            : null,
          data.isSeed
            ? el('span', { className: 'badge badge--seed', textContent: 'Семе (10–12)' })
            : data.seedExcluded
              ? el('span', { className: 'badge badge--seed-excluded', textContent: 'Искљ. из семена' })
              : null,
        ]),
      ]),
      el(
        'div',
        { className: `verdict-banner ${data.accepted ? 'verdict-banner--pass' : 'verdict-banner--fail'}` },
        [
          el('span', {
            className: 'verdict-status',
            textContent: data.accepted ? '✓ ПРИХВАЋЕНО' : '✗ ОДБИЈЕНО',
          }),
          el('p', {
            className: 'verdict-summary',
            textContent: data.verdictSummary || (data.found ? '' : 'Реч није пронађена у индексу.'),
          }),
        ],
      ),
    ]),
    el('div', { className: 'curation-toolbar' }, curationButtons),
  ]);

  // Section A: 5-step Pipeline Trace
  const pipelineSteps = Array.isArray(data.pipeline) ? data.pipeline : [];
  const stepIcons = { pass: '✓', fail: '✗', warn: '!', info: 'i' };
  const sectionPipeline = el('section', { className: 'inspector-section' }, [
    el('h3', { className: 'section-heading' }, [
      'Ток одлучивања',
      el('span', { className: 'section-count', textContent: `${pipelineSteps.length} корака` }),
    ]),
    pipelineSteps.length === 0
      ? el('p', { className: 'empty-note', textContent: 'Нема забележених корака одлучивања.' })
      : el(
          'ol',
          { className: 'pipeline-list' },
          pipelineSteps.map((step) => {
            const st = ['pass', 'fail', 'warn', 'info'].includes(step.status) ? step.status : 'info';
            return el('li', { className: 'pipeline-step' }, [
              el('span', {
                className: `step-icon step-icon--${st}`,
                'aria-hidden': 'true',
                textContent: stepIcons[st],
              }),
              el('div', {}, [
                el('div', { className: 'step-title', textContent: step.step }),
                step.detail ? el('div', { className: 'step-detail', textContent: step.detail }) : null,
              ]),
            ]);
          }),
        ),
  ]);

  // Section B: srLex 1.3 Morphological Analyses
  const srlexRows = Array.isArray(data.srlexRows) ? data.srlexRows : [];
  const sectionSrlex = el('section', { className: 'inspector-section' }, [
    el('h3', { className: 'section-heading' }, [
      'Морфолошке анализе (srLex 1.3)',
      el('span', { className: 'section-count', textContent: `${srlexRows.length} записа` }),
    ]),
    srlexRows.length === 0
      ? el('p', { className: 'empty-note', textContent: 'Облик нема директне морфолошке анализе у srLex 1.3.' })
      : el('div', { className: 'table-scroll' }, [
          el('table', { className: 'data-table' }, [
            el('thead', {}, [
              el('tr', {}, [
                el('th', { scope: 'col', textContent: 'Облик' }),
                el('th', { scope: 'col', textContent: 'Лема' }),
                el('th', { scope: 'col', textContent: 'Врста (UPOS)' }),
                el('th', { scope: 'col', textContent: 'MSD' }),
                el('th', { scope: 'col', textContent: 'Граматичке особине (UD)' }),
                el('th', { scope: 'col', textContent: 'Фрекв.' }),
                el('th', { scope: 'col', textContent: 'Слагалица статус' }),
              ]),
            ]),
            el(
              'tbody',
              {},
              srlexRows.map((row) =>
                el('tr', {}, [
                  el('td', { textContent: row.wordform || '—' }),
                  el('td', { textContent: row.lemma || '—' }),
                  el('td', {}, [el('span', { className: 'badge badge--pos', textContent: row.upos || '—' })]),
                  el('td', { className: 'mono', textContent: row.msd || '—' }),
                  el('td', { className: 'mono', textContent: row.feats || '—' }),
                  el('td', {
                    title: row.pmw !== undefined ? `PMW: ${row.pmw}` : '',
                    textContent: fmtNum(row.freq),
                  }),
                  el('td', {}, [
                    el('span', {
                      className: `status-pill ${row.allowed ? 'status-pill--pass' : 'status-pill--fail'}`,
                      textContent: row.allowed ? '✓ Дозвољено' : '✗ Одбијено',
                    }),
                    row.ruleNote ? el('div', { className: 'rule-note', textContent: row.ruleNote }) : null,
                  ]),
                ]),
              ),
            ),
          ]),
        ]),
  ]);

  // Section C: Hunspell Origin (sr.dic + sr.aff)
  const srdicSources = Array.isArray(data.srdicSources) ? data.srdicSources : [];
  const sectionHunspell = el('section', { className: 'inspector-section' }, [
    el('h3', { className: 'section-heading' }, [
      'Hunspell порекло (sr.dic + sr.aff)',
      el('span', { className: 'section-count', textContent: `${srdicSources.length} извора` }),
    ]),
    srdicSources.length === 0
      ? el('p', { className: 'empty-note', textContent: 'Реч није изведена из sr.dic / sr.aff.' })
      : el(
          'div',
          { className: 'srdic-grid' },
          srdicSources.map((src) =>
            el('div', { className: 'srdic-card' }, [
              el('div', { className: 'srdic-stem', textContent: src.stem || '—' }),
              el('div', { className: 'srdic-tags' }, [
                src.flags ? el('span', { className: 'badge mono', textContent: `флагови: ${src.flags}` }) : null,
                src.isHeadword
                  ? el('span', { className: 'badge badge--seed', textContent: 'Основна реч' })
                  : null,
                src.viaPfx19
                  ? el('span', { className: 'badge badge--override', textContent: 'преко PFX 19 (не-)' })
                  : null,
              ]),
            ]),
          ),
        ),
  ]);

  // Section D: Word Family / Siblings
  const siblings = Array.isArray(data.siblings) ? data.siblings : [];
  const sectionSiblings = el('section', { className: 'inspector-section' }, [
    el('h3', { className: 'section-heading' }, [
      'Породица речи / Сви облици исте леме',
      el('span', { className: 'section-count', textContent: `${siblings.length} облика` }),
    ]),
    siblings.length === 0
      ? el('p', { className: 'empty-note', textContent: 'Нема других облика исте леме.' })
      : el(
          'div',
          { className: 'siblings-grid' },
          siblings.map((sib) => {
            const isCurrent = sib.word === word;
            return el(
              'button',
              {
                type: 'button',
                className: `sibling-chip ${sib.accepted ? 'sibling-chip--pass' : 'sibling-chip--fail'}${isCurrent ? ' is-current' : ''}`,
                title: sib.reasonLabel || (sib.accepted ? 'Прихваћено' : 'Одбијено'),
                onClick: () => inspectWord(sib.word),
              },
              [
                el('span', { textContent: sib.word }),
                sib.pos || sib.freq
                  ? el('span', {
                      className: 'sibling-meta',
                      textContent: [sib.pos, sib.freq ? fmtNum(sib.freq) : null].filter(Boolean).join(' · '),
                    })
                  : null,
              ],
            );
          }),
        ),
  ]);

  dom.inspectorContent.append(heroCard, sectionPipeline, sectionSrlex, sectionHunspell, sectionSiblings);
}

function renderOverridesModal() {
  const overrides = state.overrides || {};
  const notes = overrides.notes || {};
  dom.overridesSections.replaceChildren();

  for (const group of OVERRIDE_LIST_META) {
    const items = Array.isArray(overrides[group.key]) ? overrides[group.key] : [];
    const section = el('section', { className: 'override-group' }, [
      el('h2', { className: 'override-group-title' }, [
        group.title,
        el('span', { className: 'section-count', textContent: fmtNum(items.length) }),
      ]),
      items.length === 0
        ? el('p', { className: 'empty-note', textContent: 'Празна листа.' })
        : el(
            'div',
            { className: 'override-chips' },
            items.map((value) => {
              const noteText = notes[value] || notes[String(value).toUpperCase()] || '';
              return el('div', { className: 'override-chip' }, [
                group.inspectable
                  ? el('button', {
                      type: 'button',
                      className: 'override-chip-link',
                      title: 'Испитај ову реч',
                      textContent: value,
                      onClick: () => {
                        dom.overridesDialog.close();
                        inspectWord(value);
                      },
                    })
                  : el('span', { textContent: value }),
                noteText ? el('span', { className: 'override-chip-note', textContent: `(${noteText})` }) : null,
                el('button', {
                  type: 'button',
                  className: 'override-remove-btn',
                  'aria-label': `Уклони ${value}`,
                  title: 'Уклони',
                  textContent: '×',
                  onClick: () =>
                    mutateOverride(
                      { action: 'remove', list: group.key, value },
                      `Уклоњено „${value}“ из ${group.title}.`,
                    ),
                }),
              ]);
            }),
          ),
    ]);
    dom.overridesSections.append(section);
  }
}

async function handleRebuild() {
  if (state.isRebuilding) return;
  state.isRebuilding = true;
  dom.rebuildBtn.disabled = true;
  dom.rebuildBtn.setAttribute('aria-busy', 'true');
  dom.rebuildSpinner.hidden = false;
  dom.rebuildBtnLabel.textContent = 'Генерисање речника…';

  try {
    const res = await fetchJson('/api/rebuild', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    setUnsavedChanges(false);
    const seconds = (Number(res.elapsedMs || 0) / 1000).toFixed(1);
    const outPath = res.outputPath || 'public/dictionary.json';
    showToast(`Изграђен ${outPath}: ${fmtNum(res.totalWords)} речи за ${seconds}s`, 'success');
    await loadStats();
  } catch (err) {
    showToast(`Грешка при изградњи речника: ${err.message}`, 'error');
  } finally {
    state.isRebuilding = false;
    dom.rebuildBtn.disabled = false;
    dom.rebuildBtn.removeAttribute('aria-busy');
    dom.rebuildSpinner.hidden = true;
    dom.rebuildBtnLabel.textContent = 'Сачувај у public/dictionary.json';
  }
}

function scheduleSearch() {
  window.clearTimeout(state.debounceTimer);
  state.debounceTimer = window.setTimeout(() => {
    state.offset = 0;
    runSearch();
  }, 180);
}

function bindEvents() {
  dom.searchInput.addEventListener('input', () => {
    state.q = dom.searchInput.value;
    scheduleSearch();
  });

  dom.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      window.clearTimeout(state.debounceTimer);
      state.q = dom.searchInput.value;
      state.offset = 0;
      runSearch();
    } else if (e.key === 'ArrowDown' && state.items.length > 0) {
      e.preventDefault();
      const firstBtn = dom.resultsList.querySelector('.result-item');
      if (firstBtn) {
        firstBtn.focus();
        inspectWord(firstBtn.dataset.word);
      }
    }
  });

  dom.regexToggleBtn.addEventListener('click', () => {
    state.regex = !state.regex;
    dom.regexToggleBtn.setAttribute('aria-pressed', state.regex ? 'true' : 'false');
    state.offset = 0;
    runSearch();
  });

  dom.directInspectBtn.addEventListener('click', () => {
    const query = dom.searchInput.value.trim();
    if (!query) {
      dom.searchInput.focus();
      return;
    }
    inspectWord(query);
  });

  for (const btn of dom.presetButtons) {
    btn.addEventListener('click', () => {
      const cfg = PRESET_MAP[btn.dataset.preset];
      if (!cfg) return;
      state.status = cfg.status;
      state.reason = cfg.reason;
      dom.reasonSelect.value = cfg.reason;
      state.offset = 0;
      syncPresetHighlights();
      runSearch();
    });
  }

  dom.posSelect.addEventListener('change', () => {
    state.pos = dom.posSelect.value;
    state.offset = 0;
    runSearch();
  });

  dom.reasonSelect.addEventListener('change', () => {
    state.reason = dom.reasonSelect.value;
    state.offset = 0;
    syncPresetHighlights();
    runSearch();
  });

  function handleLengthChange() {
    let minLen = Number.parseInt(dom.minLenInput.value, 10);
    let maxLen = Number.parseInt(dom.maxLenInput.value, 10);
    if (Number.isNaN(minLen)) minLen = 2;
    if (Number.isNaN(maxLen)) maxLen = 14;
    minLen = Math.max(2, Math.min(14, minLen));
    maxLen = Math.max(2, Math.min(14, maxLen));
    if (minLen > maxLen) {
      maxLen = minLen;
    }
    dom.minLenInput.value = String(minLen);
    dom.maxLenInput.value = String(maxLen);
    state.minLen = minLen;
    state.maxLen = maxLen;
    state.offset = 0;
    runSearch();
  }

  dom.minLenInput.addEventListener('change', handleLengthChange);
  dom.maxLenInput.addEventListener('change', handleLengthChange);

  dom.sortSelect.addEventListener('change', () => {
    state.sort = dom.sortSelect.value;
    state.offset = 0;
    runSearch();
  });

  dom.prevPageBtn.addEventListener('click', () => {
    if (state.offset <= 0) return;
    state.offset = Math.max(0, state.offset - PAGE_LIMIT);
    runSearch();
    dom.resultsList.scrollTop = 0;
  });

  dom.nextPageBtn.addEventListener('click', () => {
    if (state.offset + PAGE_LIMIT >= state.total) return;
    state.offset += PAGE_LIMIT;
    runSearch();
    dom.resultsList.scrollTop = 0;
  });

  // Keyboard navigation (ArrowUp / ArrowDown) in the results list
  dom.resultsList.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if (state.items.length === 0) return;
    e.preventDefault();

    const currentIdx = state.items.findIndex((item) => item.word === state.selectedWord);
    let nextIdx;
    if (e.key === 'ArrowDown') {
      nextIdx = currentIdx < 0 ? 0 : Math.min(state.items.length - 1, currentIdx + 1);
    } else {
      nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1;
    }

    const targetItem = state.items[nextIdx];
    if (!targetItem) return;
    const btn = dom.resultsList.querySelectorAll('.result-item')[nextIdx];
    if (btn) {
      btn.focus();
      btn.scrollIntoView({ block: 'nearest' });
    }
    inspectWord(targetItem.word);
  });

  // Overrides <dialog> modal
  dom.openOverridesBtn.addEventListener('click', async () => {
    dom.overrideFormError.hidden = true;
    await loadOverrides();
    renderOverridesModal();
    dom.overridesDialog.showModal();
  });

  dom.closeOverridesBtn.addEventListener('click', () => {
    dom.overridesDialog.close();
  });

  // Light-dismiss backdrop fallback for browsers without closedby="any"
  dom.overridesDialog.addEventListener('click', (e) => {
    if (e.target === dom.overridesDialog) {
      dom.overridesDialog.close();
    }
  });

  dom.overrideAddForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    dom.overrideFormError.hidden = true;
    const list = dom.overrideListSelect.value;
    const value = dom.overrideValueInput.value.trim();
    const note = dom.overrideNoteInput.value.trim();
    if (!value) {
      dom.overrideFormError.textContent = 'Унесите вредност (реч, префикс или лему).';
      dom.overrideFormError.hidden = false;
      return;
    }
    const ok = await mutateOverride(
      { action: 'add', list, value, note: note || undefined },
      `Додато „${value}“ у листу правила.`,
    );
    if (ok) {
      dom.overrideValueInput.value = '';
      dom.overrideNoteInput.value = '';
      dom.overrideValueInput.focus();
    }
  });

  dom.rebuildBtn.addEventListener('click', handleRebuild);
}

async function init() {
  bindEvents();
  syncPresetHighlights();

  await Promise.all([loadStats(), loadOverrides(), runSearch()]);

  const inspectedDefault = await inspectWord(DEFAULT_INSPECT_WORD, { fallbackOnNotFound: true });
  if (!inspectedDefault && state.items.length > 0) {
    await inspectWord(state.items[0].word);
  }
}

init();
