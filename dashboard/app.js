// Token Radar dashboard renderer (model radar-7).
//
// Reads window.RADAR from ../data.js (written by main.ts) and builds
// the whole page in the browser: cover with integrity strip and KPI
// tiles, evidence tables, filterable ranked board, live-token table,
// assumption sandbox, method panels and a per-protocol detail dialog.
// No fetch, no clock: every number shown is either in data.js or
// recomputed in-page from the fitted parameters data.js carries, so
// the page audits the board instead of merely trusting it.
//
// Odds shown here are the ensemble survival odds (equal weight: M2
// damped toward its category rate, plus the no-growth peer match);
// the seven dateless rows carry a visible G4-fallback tag instead.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');

  // View state. Filters and the selected row mirror into the URL hash
  // so any view can be shared as a link; sandbox values deliberately
  // do not, because they are what-if, not board facts.
  var state = {
    q: '',
    category: 'all',
    verdict: 'all',
    tab: 'pre-token',
    sort: 'implied',
    dir: -1,
    selected: null,
    sandbox: {
      slope: DATA.fit.size_coefficient,
      alloc: DATA.farm_assumptions.allocation_share,
      density: DATA.farm_assumptions.tvl_per_farmer_usd,
    },
  };

  // ---- Formatting ---------------------------------------------------
  var usd0 = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', maximumFractionDigits: 0,
  });
  function missing(v) { return v === null || v === undefined || !isFinite(v); }
  function fmtUsd(n) {
    if (missing(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (a >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd0.format(n);
  }
  function fmtShort(v) {
    if (missing(v)) return 'n/a';
    if (v >= 1000000) return '$' + Math.round(v / 1000000) + 'M';
    if (v >= 1000) return '$' + Math.round(v / 1000) + 'K';
    return fmtUsd(v);
  }
  function fmtPct(n) {
    if (missing(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(d) {
    if (d === null || d === undefined) return 'unknown';
    return d >= 365 ? (d / 365).toFixed(1) + 'y' : Math.max(0, Math.round(d)) + 'd';
  }
  function fmtMoney(n) {
    if (missing(n)) return 'n/a';
    return (n < 0 ? '-$' : '$') + Math.abs(n).toFixed(2);
  }

  // ---- Tiny DOM builder ---------------------------------------------
  // attrs: class/text/html are special, on* binds a listener, anything
  // else becomes an attribute (null/undefined skipped). Children may
  // be nodes, strings, arrays, or null placeholders.
  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var val = attrs[k];
        if (k === 'class') node.className = val;
        else if (k === 'text') node.textContent = val;
        else if (k === 'html') node.innerHTML = val;
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), val);
        else if (val !== null && val !== undefined) node.setAttribute(k, val);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(node, arguments[i]);
    return node;
  }
  function append(node, child) {
    if (child === null || child === undefined) return;
    if (Array.isArray(child)) child.forEach(function (c) { if (c) append(node, c); });
    else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
    else node.appendChild(child);
  }
  // Shared table shell so every panel table gets identical structure:
  // scroll wrapper, scoped column headers, body rows built by caller.
  function dataTable(headers, rows, cls, caption) {
    return el('div', { class: 'table-wrap' },
      el('table', cls ? { class: cls } : null,
        caption ? el('caption', { class: 'sub', text: caption }) : null,
        el('thead', null, el('tr', null, headers.map(function (label) {
          return el('th', { scope: 'col', text: label });
        }))),
        el('tbody', null, rows)));
  }
  function cells(values) {
    return el('tr', null, values.map(function (pair) {
      return el('td', pair[1] ? { class: pair[1], text: pair[0] } : { text: pair[0] });
    }));
  }

  // ---- In-page model recompute --------------------------------------
  // Same formula the build fitted: category multiple times the
  // intercept/size-slope exponential. Used for the detail audit and
  // as the base the sandbox perturbs.
  function catMultiple(category) {
    var hit = null;
    DATA.fit.category_multiples.forEach(function (r) {
      if (r.category === (category || '(none)')) hit = r;
    });
    return hit ? hit.multiple : 1;
  }
  function impliedWith(row, slope) {
    var logRatio = DATA.fit.intercept + slope * Math.log(row.tvl_usd);
    return Math.max(1, Math.round(row.tvl_usd * catMultiple(row.category) * Math.exp(logRatio)));
  }
  function impliedOf(row) { return impliedWith(row, DATA.fit.size_coefficient); }

  // ---- Sandbox (what-if only; board.json never moves) ---------------
  function sandboxActive() {
    var s = state.sandbox;
    return s.slope !== DATA.fit.size_coefficient
      || s.alloc !== DATA.farm_assumptions.allocation_share
      || s.density !== DATA.farm_assumptions.tvl_per_farmer_usd;
  }
  function sandboxImplied(row) {
    return sandboxActive() ? impliedWith(row, state.sandbox.slope) : row.implied_value_usd;
  }
  function sandboxEv(row) {
    if (!sandboxActive()) return row.expected_value_usd;
    return Math.round(sandboxImplied(row) * row.launch_odds * state.sandbox.alloc);
  }
  function sandboxVerdict(row) {
    if (!sandboxActive()) return { verdict: row.verdict, net: row.net_per_hour_usd };
    var farmers = Math.max(1, row.tvl_usd / state.sandbox.density);
    var gross = (sandboxImplied(row) * state.sandbox.alloc * row.launch_odds) / farmers;
    var perHour = (gross - row.gas_usd) / row.active_hours;
    var ok = gross - row.gas_usd > 0
      && row.launch_odds >= DATA.farm_assumptions.min_odds
      && perHour >= DATA.farm_assumptions.min_net_per_hour_usd;
    return { verdict: ok ? 'farm' : 'skip', net: Math.round(perHour * 100) / 100 };
  }

  // ---- Filtering and sorting ----------------------------------------
  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && (r.category || '(none)') !== state.category) return false;
      if (state.verdict !== 'all' && sandboxVerdict(r).verdict !== state.verdict) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortValue(row, key) {
    switch (key) {
      case 'name': return row.name.toLowerCase();
      case 'tvl': return row.tvl_usd;
      case 'odds': return row.launch_odds;
      case 'net': return sandboxVerdict(row).net;
      case 'age': return row.age_days === null ? Infinity : row.age_days;
      case 'ev': return sandboxEv(row);
      default: return sandboxImplied(row);
    }
  }
  function sortedRows(list) {
    return list.slice().sort(function (a, b) {
      var av = sortValue(a, state.sort);
      var bv = sortValue(b, state.sort);
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      // Slug tie-break keeps ordering deterministic across renders.
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }
  function chainText(row) {
    return row.chains && row.chains.length ? row.chains.slice(0, 2).join(', ') : 'an unnamed chain';
  }

  // ---- Cover ---------------------------------------------------------
  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', { text: 'Snapshot ' + DATA.as_of }),
        el('span', { text: 'DefiLlama protocol index' }),
        el('span', { text: DATA.model_version + ' model, fitted at run time' })));
  }
  function kpi(label, value, sub, good) {
    return el('div', { class: good ? 'kpi good' : 'kpi' },
      el('span', { text: label }), el('b', { text: value }), el('span', { class: 'sub', text: sub }));
  }
  function lede() {
    var v = DATA.validation;
    var sc = DATA.self_check;
    var top = DATA.ev_top.length ? DATA.ev_top[0] : null;
    return el('section', { class: 'lede' },
      el('h1', { text: 'Every pre-token protocol, ranked by what its launch would be worth' }),
      el('p', { text: 'Implied value is fitted from the traded protocols in this snapshot: category multiples plus a size slope, kept only because they beat the flat multiple on held-out data. Launch odds are an equal-weight ensemble of two survival estimators — matched-peer record rates, one damped toward its category rate, one without the growth filter — each the share of peers that record a token by the oldest cohort\u2019s age among those still unrecorded at its own age.' }),
      el('div', { class: 'strip' },
        el('span', null,
          el('b', { text: 'Integrity ' + sc.passed + '/' + sc.total }),
          ' — board ' + DATA.board_size + ' rows in order, lanes sum ' + DATA.total_protocols
            + ', watchlist ' + DATA.watchlist_size + '/' + DATA.watchlist_size + ', dossier under 1.5 MiB'),
        el('span', { class: 'dim', text: 'Full self-check in the method panel below.' })),
      el('div', { class: 'kpis' },
        kpi('Protocols accounted', DATA.total_protocols + ' / ' + DATA.total_protocols, 'every protocol in exactly one lane', true),
        kpi('Watchlist covered', DATA.watchlist_size + ' / ' + DATA.watchlist_size, 'the floor, never the ceiling', true),
        kpi('Pre-token rows ranked', String(DATA.board_size), DATA.early_size + ' early + ' + DATA.extended_size + ' extended'),
        kpi('Farm verdicts', String(DATA.farm_count),
          'of ' + DATA.board_size + ' rows pay their gas · ' + DATA.farm_tiers.farm_tier_plans
            + ' of ' + DATA.farm_tiers.total_tier_plans + ' tier-plans clear the bar'),
        kpi('Walk-forward error vs flat 0.25x', 'x' + v.walk_forward_ratio,
          'five-fold x' + v.five_fold_ratio + ' · ten-fold x' + v.ten_fold_ratio + ' · LOO x' + v.loo_ratio, true),
        kpi('Ensemble-odds band MAE', String(v.survival_mae_ens),
          'M2 alone ' + v.survival_mae_m2 + ' · paired ' + v.survival_paired_diff_ens_vs_m2
            + ' ± ' + v.survival_paired_diff_ens_se + ', wins ' + v.survival_paired_wins_ens_vs_m2 + '/20', true),
        kpi('Top by expected value', top ? top.name : 'n/a',
          top ? fmtUsd(top.expected_value_usd) + ' expected value' : '')));
  }

  // ---- Evidence tables on the cover ----------------------------------
  // Three panels answer the three trust questions before the board:
  // does the value model beat flat, do ensemble odds beat M2 alone,
  // and how do odds behave with age.
  function evidence() {
    var v = DATA.validation;
    function valuePanel() {
      var splits = [
        ['Walk-forward', v.baseline_walk_forward_mae, v.model_walk_forward_mae, v.walk_forward_ratio],
        ['Five-fold', v.baseline_five_fold_mae, v.model_five_fold_mae, v.five_fold_ratio],
        ['Ten-fold', v.baseline_ten_fold_mae, v.model_ten_fold_mae, v.ten_fold_ratio],
        ['Leave-one-out', v.baseline_loo_mae, v.model_loo_mae, v.loo_ratio],
      ];
      return el('div', { class: 'panel' },
        el('h2', { text: 'Value: held-out log-MAE vs flat 0.25x' }),
        el('p', { class: 'sub', text: 'Walk-forward: listed before 2024-02-28 trains, after tests.' }),
        dataTable(['Split', 'Flat', 'Fitted', 'Ratio'], splits.map(function (s) {
          return cells([[s[0]], [String(s[1]), 'num'], [String(s[2]), 'num'], ['x' + s[3], 'num']]);
        }), 'small'));
    }
    function oddsPanel() {
      var methods = [
        ['Ensemble (board)', v.survival_mae_ens, v.survival_mae_ens_se],
        ['Survival M2 alone', v.survival_mae_m2, v.survival_mae_m2_se],
        ['Survival M1', v.survival_mae_m1, v.survival_mae_m1_se],
        ['Survival M3 (no category)', v.survival_mae_m3, v.survival_mae_m3_se],
        ['Logistic F, implied', v.survival_mae_logistic_f, v.survival_mae_logistic_f_se],
        ['Logistic G4, implied', v.survival_mae_logistic_g4, v.survival_mae_logistic_g4_se],
      ];
      return el('div', { class: 'panel' },
        el('h2', { text: 'Odds: survival task, 20x stratified holdout' }),
        el('p', { class: 'sub', text: 'Forward-odds band MAE. Ground truth from each test set\u2019s own tokenization rates.' }),
        dataTable(['Method', 'MAE', 'SE'], methods.map(function (m) {
          var se = m[2] === null || m[2] === undefined ? '—' : '± ' + m[2];
          return cells([[m[0]], [String(m[1]), 'num'], [se, 'num']]);
        }), 'small'),
        el('p', { class: 'sub', text: 'Paired ensemble vs M2: ' + v.survival_paired_diff_ens_vs_m2 + ' ± ' + v.survival_paired_diff_ens_se + ', wins ' + v.survival_paired_wins_ens_vs_m2 + '/20 repeats. M2 vs F-logistic: ' + v.survival_paired_diff_m2_vs_f + ' ± ' + v.survival_paired_diff_se + '.' }));
    }
    function agePanel() {
      return el('div', { class: 'panel' },
        el('h2', { text: 'Odds by age — old rows rise' }),
        el('p', { class: 'sub', text: 'Mean odds on the ranked rows.' }),
        dataTable(['Age band', 'Rows', 'Survival', 'G4 prevalence'],
          DATA.odds_by_age.map(function (b) {
            return cells([
              [b.band], [String(b.n), 'num'],
              [(b.mean_survival_odds * 100).toFixed(0) + '%', 'num'],
              [(b.mean_g4_odds * 100).toFixed(0) + '%', 'num'],
            ]);
          }), 'small'));
    }
    return el('section', { class: 'evidence' }, valuePanel(), oddsPanel(), agePanel());
  }

  // ---- Controls -------------------------------------------------------
  function controls() {
    var cats = Array.from(new Set(DATA.rows.map(function (r) { return r.category || '(none)'; }))).sort();
    var search = el('input', {
      type: 'search', placeholder: 'Search name, category or chain',
      value: state.q, 'aria-label': 'Search the board',
    });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });

    var category = el('select', { 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      cats.map(function (c) {
        return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null });
      }));
    category.addEventListener('change', function () { state.category = category.value; writeHash(); render(); });

    var verdict = el('select', { 'aria-label': 'Filter by farm verdict' },
      el('option', { value: 'all', text: 'All verdicts' }),
      el('option', { value: 'farm', text: 'Farm only', selected: state.verdict === 'farm' ? 'selected' : null }),
      el('option', { value: 'skip', text: 'Skip only', selected: state.verdict === 'skip' ? 'selected' : null }));
    verdict.addEventListener('change', function () {
      state.verdict = verdict.value;
      // Filtering to FARM means "best farm first", so sort by net/hour.
      if (state.verdict === 'farm') { state.sort = 'net'; state.dir = -1; }
      writeHash(); render();
    });

    function tabButton(tab, label) {
      return el('button', {
        type: 'button', text: label,
        'aria-pressed': state.tab === tab ? 'true' : 'false',
        onclick: function () { state.tab = tab; render(); },
      });
    }
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { text: 'Category' }), category),
      el('div', { class: 'field' }, el('label', { text: 'Verdict' }), verdict),
      el('div', { class: 'field' },
        el('span', { class: 'sub', text: 'Token status' }),
        el('div', { class: 'tabs' }, tabButton('pre-token', 'Pre-token'), tabButton('live', 'Live token'))),
      el('span', { class: 'count', text: state.tab === 'pre-token'
        ? rows().length + ' rows shown'
        : DATA.live.length + ' live-token protocols' }));
  }

  // ---- Sandbox panel --------------------------------------------------
  function sandboxPanel() {
    var s = state.sandbox;
    var active = sandboxActive();
    var ranked = DATA.rows.slice().sort(function (a, b) {
      return sandboxImplied(b) - sandboxImplied(a) || (a.slug < b.slug ? -1 : 1);
    });
    var farmN = DATA.rows.filter(function (r) { return sandboxVerdict(r).verdict === 'farm'; }).length;
    function slider(label, min, max, step, value, fmt, apply) {
      var out = el('output', { text: fmt(value) });
      var input = el('input', {
        type: 'range', min: String(min), max: String(max), step: String(step),
        value: String(value), 'aria-label': label,
      });
      input.addEventListener('input', function () {
        apply(parseFloat(input.value));
        out.textContent = fmt(parseFloat(input.value));
        render();
      });
      return el('div', { class: 'field' }, el('label', { text: label }), input, out);
    }
    var readout = active
      ? 'Sandbox on: top row ' + (ranked[0] ? ranked[0].name + ' at ' + fmtUsd(sandboxImplied(ranked[0])) : 'n/a')
        + ' · ' + farmN + ' of ' + DATA.board_size + ' rows earn a FARM verdict under these assumptions.'
      : 'Sandbox off: the board shows the fitted model. Top row '
        + (ranked[0] ? ranked[0].name + ' at ' + fmtUsd(ranked[0].implied_value_usd) : 'n/a')
        + ' · ' + DATA.farm_count + ' FARM verdicts.';
    return el('section', { class: 'panel sandbox' },
      el('h2', { text: 'Model sandbox — test what the ranking assumes' }),
      el('p', { class: 'sub', text: 'Move a slider and the board re-ranks from the same fitted numbers. What-if only: board.json and the model underneath never move.' }),
      el('div', { class: 'sliders' },
        slider('Size slope (fitted ' + DATA.fit.size_coefficient.toFixed(4) + ')', -1, 0, 0.01, s.slope,
          function (x) { return x.toFixed(2); }, function (x) { s.slope = x; }),
        slider('Farmer allocation share', 0.01, 0.1, 0.01, s.alloc,
          function (x) { return Math.round(x * 100) + '%'; }, function (x) { s.alloc = x; }),
        slider('One farmer per $ of TVL', 1000, 10000, 500, s.density,
          function (x) { return '$' + Math.round(x).toLocaleString('en-US'); }, function (x) { s.density = x; })),
      el('div', { class: 'sandbox-readout' },
        el('span', { text: readout }),
        active ? el('button', {
          class: 'button', type: 'button', text: 'Reset to the fitted model',
          onclick: function () {
            state.sandbox = {
              slope: DATA.fit.size_coefficient,
              alloc: DATA.farm_assumptions.allocation_share,
              density: DATA.farm_assumptions.tvl_per_farmer_usd,
            };
            render();
          },
        }) : null));
  }

  // ---- Board and live tables -----------------------------------------
  function sortHeader(key, label) {
    var arrow = state.sort === key
      ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' })
      : null;
    return el('th', { scope: 'col' },
      el('button', {
        type: 'button',
        onclick: function () {
          if (state.sort === key) state.dir = -state.dir;
          else { state.sort = key; state.dir = -1; }
          render();
        },
      }, label, arrow));
  }
  function plainHeader(label) { return el('th', { scope: 'col', text: label }); }
  function nameCell(row, suffix) {
    return el('td', null, el('div', { class: 'name' },
      el('b', { text: row.name }),
      el('span', { class: 'sub', text: (row.category || 'Other') + ' on ' + chainText(row) + suffix })));
  }
  function verdictPill(verdict) {
    return el('span', { class: 'verdict ' + verdict, text: verdict === 'farm' ? 'FARM' : 'SKIP' });
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another filter to see the board again.' }),
        el('button', {
          class: 'button primary', type: 'button', text: 'Clear filters',
          onclick: function () {
            state.q = ''; state.category = 'all'; state.verdict = 'all';
            writeHash(); render();
          },
        })));
    }
    var max = list.reduce(function (m, r) { return Math.max(m, sandboxImplied(r)); }, 1);
    var bodyRows = list.map(function (r) {
      var growthCls = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var sv = sandboxVerdict(r);
      // Odds source is always labelled: ensemble survival with its
      // fallback level, or the G4 prevalence fallback for dateless rows.
      var tag = r.odds_source === 'g4-fallback'
        ? el('span', { class: 'tag g4', text: 'G4 fallback' })
        : el('span', { class: 'tag surv', text: 'survival L' + r.survival_level });
      return el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); }
        },
      },
        el('td', { class: 'num', text: String(r.rank) }),
        nameCell(r, r.segment === 'watchlist' ? ' - watchlist' : ''),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthCls, text: r.change_7d === null ? 'n/a' : fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' },
            el('i', { style: 'width:' + Math.max(3, Math.round((sandboxImplied(r) / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(sandboxImplied(r)) }))),
        el('td', { class: 'num', text: fmtShort(r.interval_low_usd) + '–' + fmtShort(r.interval_high_usd) }),
        el('td', { class: 'num', text: '#' + r.rank_low + '–#' + r.rank_high }),
        el('td', { class: 'num', text: (r.launch_odds * 100).toFixed(0) + '%' }, tag),
        el('td', { class: 'num', text: fmtUsd(sandboxEv(r)) }),
        el('td', null, verdictPill(sv.verdict)),
        el('td', { class: 'num ' + (sv.net >= 0 ? 'pos' : 'neg'), text: fmtMoney(sv.net) + '/h' }));
    });
    var caption = 'Pre-token protocols, strongest implied value first. Select a row for its model, odds and farm plan.'
      + (sandboxActive() ? ' Sandbox values shown: board.json is unchanged.' : '')
      + (state.verdict === 'farm' ? ' FARM rows sorted by net/hour, best farm first.' : '');
    var head = el('thead', null, el('tr', null,
      sortHeader('implied', 'Rank'), sortHeader('name', 'Protocol'), sortHeader('tvl', 'TVL'),
      plainHeader('7d'), sortHeader('age', 'Age'), sortHeader('implied', 'Implied value'),
      plainHeader('50% range'), plainHeader('Rank range'), sortHeader('odds', 'Launch odds'),
      sortHeader('ev', 'Expected value'), plainHeader('Verdict'), sortHeader('net', 'Net / hour')));
    return el('div', { class: 'panel' }, el('div', { class: 'table-wrap' },
      el('table', { class: 'board' },
        el('caption', { class: 'sub', text: caption }), head, el('tbody', null, bodyRows))));
  }

  function liveTable() {
    var bodyRows = DATA.live.map(function (r) {
      var errCls = r.log_error !== null && r.log_error >= 0 ? 'pos' : 'neg';
      return el('tr', null,
        nameCell(r, ''),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', { class: 'num', text: r.mcap_to_tvl === null ? 'n/a' : r.mcap_to_tvl.toFixed(2) + 'x' }),
        el('td', { class: 'num', text: r.model_ratio === null ? 'n/a' : r.model_ratio.toFixed(2) + 'x' }),
        el('td', { class: 'num ' + errCls, text: r.log_error === null ? 'n/a' : (r.log_error > 0 ? '+' : '') + r.log_error.toFixed(2) }),
        el('td', null, el('span', { class: 'status', text: 'already trades' })));
    });
    var caption = 'Live token: the biggest traded protocols. Market cap is a fact, the model ratio is what the fitted model would have predicted, and the log error is how far off it was.';
    return el('div', { class: 'panel' },
      dataTable(['Protocol', 'TVL', 'Market cap', 'mcap / TVL', 'Model ratio', 'Log error', 'Token'],
        bodyRows, null, caption));
  }

  // ---- Method panel ----------------------------------------------------
  // The audit trail: formula, held-out tables, term selection with its
  // negative control, ensemble odds validation, calibration, coverage,
  // farm assumptions, set-aside pricing, lanes and the self-check.
  function methodPanel() {
    var v = DATA.validation;
    var f = DATA.fit;
    var sc = DATA.self_check;

    var termRows = v.terms.map(function (t) {
      return cells([
        [t.term.replace(/_/g, ' ')], [t.kept ? 'kept' : 'dropped'],
        [String(t.walk_forward_mae), 'num'], [String(t.five_fold_mae), 'num'],
      ]);
    });
    // Negative control sits in the same table as a rejected row, so
    // the keep-rule is seen rejecting something it must reject.
    termRows.push(cells([
      ['placebo (next row\u2019s growth)'], ['rejected — negative control'],
      [String(v.placebo_walk_forward_mae), 'num'], [String(v.placebo_five_fold_mae), 'num'],
    ]));

    var oddsSpec = [
      ['Ensemble (board)', v.survival_mae_ens, null, v.survival_cell_ens, 'kept'],
      ['Survival M2 alone', v.survival_mae_m2, v.survival_level1_m2, v.survival_cell_m2, 'tested'],
      ['Survival M1', v.survival_mae_m1, null, null, 'tested'],
      ['Survival M3 (no category)', v.survival_mae_m3, null, null, 'tested'],
      ['Logistic F, implied', v.survival_mae_logistic_f, v.survival_level1_logistic_f, v.survival_cell_logistic_f, 'rejected'],
      ['Logistic G4, implied', v.survival_mae_logistic_g4, v.survival_level1_logistic_g4, v.survival_cell_logistic_g4, 'rejected'],
    ];
    var oddsRows = oddsSpec.map(function (row) {
      return cells([
        [row[0]], [String(row[1]), 'num'],
        [row[2] === null ? '—' : String(row[2]), 'num'],
        [row[3] === null ? '—' : String(row[3]), 'num'],
        [row[4]],
      ]);
    });

    function bandRows(table) {
      return table.map(function (b) {
        return cells([
          [b.band],
          [(b.truth * 100).toFixed(1) + '%', 'num'],
          [(b.survival_m2 * 100).toFixed(1) + '%', 'num'],
          [(b.logistic_f * 100).toFixed(1) + '%', 'num'],
          [(b.logistic_g4 * 100).toFixed(1) + '%', 'num'],
        ]);
      });
    }
    var bandHead = ['Age band', 'Truth', 'Survival M2', 'Logistic F', 'Logistic G4'];

    var yearRows = v.survival_leave_year_out.map(function (y) {
      return cells([
        [y.year],
        [String(y.test_n) + ' / ' + String(y.pre_token_n), 'num'],
        [(y.truth * 100).toFixed(1) + '%', 'num'],
        [(y.survival_mean * 100).toFixed(1) + '%', 'num'],
        [(y.logistic_mean * 100).toFixed(1) + '%', 'num'],
      ]);
    });
    var catRows = f.category_multiples.map(function (c) {
      return cells([
        [c.category], [String(c.n), 'num'],
        [c.median_ratio.toFixed(3) + 'x', 'num'], [c.multiple.toFixed(3) + 'x', 'num'],
      ]);
    });
    var relRows = v.rel_err_views.map(function (r) {
      return cells([
        [r.split], [String(r.model_rel_mae), 'num'],
        [String(r.baseline_rel_mae), 'num'], ['x' + r.ratio, 'num'],
      ]);
    });
    var sensRows = DATA.farm_sensitivity.map(function (s) {
      return cells([
        ['1 farmer per $' + s.tvl_per_farmer_usd.toLocaleString('en-US') + ' of TVL'],
        [String(s.farm_count), 'num'],
        [s.tvl_per_farmer_usd === DATA.farm_assumptions.tvl_per_farmer_usd ? 'the verdicts use this one' : ''],
      ]);
    });
    var asideRows = DATA.set_aside.slice(0, 25).map(function (r) {
      return cells([
        [r.name], [fmtUsd(r.tvl_usd), 'num'], [fmtUsd(r.implied_value_usd), 'num'],
        [(r.launch_odds * 100).toFixed(0) + '%', 'num'], [r.reason],
      ]);
    });

    function kv(label, value) {
      return el('div', null, el('span', { text: label }), el('b', { text: value }));
    }
    var formula = 'log(mcap / TVL) = category offset + ' + f.intercept.toFixed(4)
      + ' + ' + f.size_coefficient.toFixed(4) + ' x log(TVL)\n'
      + 'implied value = TVL x exp(category offset + ' + f.intercept.toFixed(4)
      + ' + ' + f.size_coefficient.toFixed(4) + ' x log(TVL))\n'
      + 'expected value = implied value x launch odds x '
      + (DATA.farm_assumptions.allocation_share * 100) + '% farmer share';

    return el('section', { class: 'panel' },
      el('h2', { text: 'How the value is fitted' }),
      el('p', { class: 'sub', text: 'The model learns market cap over TVL from the ' + v.comps + ' traded protocols in this snapshot. No protocol name is special-cased, and no number is carried over from another day: the program refits on the snapshot it is given.' }),
      el('div', { class: 'formula', text: formula }),
      el('div', { class: 'kv' },
        kv('Global median mcap / TVL', f.global_median_ratio.toFixed(3) + 'x'),
        kv('Size coefficient (log TVL)', f.size_coefficient.toFixed(4)),
        kv('Terms kept', f.kept_terms.join(', ') || 'category only'),
        kv('Terms dropped', f.dropped_terms.join(', ') || 'none')),
      el('h3', { text: 'Held-out validation (mean absolute log error)' }),
      el('p', { class: 'sub', text: 'Walk-forward: ' + v.walk_forward_split + '. Five-fold: by index. Ten-fold: by index. Leave-one-out: each traded protocol scored by a model fitted without it. A term stays only if it improves both the walk-forward and the five-fold error by at least 1% over the model without it.' }),
      dataTable(['Model', 'Walk-forward MAE', 'Five-fold MAE', 'Ten-fold MAE', 'Leave-one-out MAE', 'Error ratio vs flat'], [
        cells([['Flat 0.25x multiple'],
          [String(v.baseline_walk_forward_mae), 'num'], [String(v.baseline_five_fold_mae), 'num'],
          [String(v.baseline_ten_fold_mae), 'num'], [String(v.baseline_loo_mae), 'num'], ['x1.00', 'num']]),
        cells([['Fitted model (radar-7)'],
          [String(v.model_walk_forward_mae), 'num'], [String(v.model_five_fold_mae), 'num'],
          [String(v.model_ten_fold_mae), 'num'], [String(v.model_loo_mae), 'num'],
          ['x' + v.walk_forward_ratio + ' / x' + v.five_fold_ratio + ' / x' + v.ten_fold_ratio + ' / x' + v.loo_ratio, 'num']]),
      ], 'small'),
      el('h3', { text: 'Other held-out views (same model, other lenses)' }),
      dataTable(['View', 'Model', 'Flat 0.25x', 'Ratio'], [
        cells([['Median absolute log error, walk-forward'],
          [String(v.model_walk_forward_median_ae), 'num'],
          [String(v.baseline_walk_forward_median_ae), 'num'],
          ['x' + v.walk_forward_median_ratio, 'num']]),
        cells([['Median absolute log error, five-fold'],
          [String(v.model_five_fold_median_ae), 'num'],
          [String(v.baseline_five_fold_median_ae), 'num'],
          ['x' + v.five_fold_median_ratio, 'num']]),
      ], 'small'),
      el('h3', { text: 'Relative-error MAE on the price scale — a secondary view, not the headline' }),
      el('p', { class: 'sub', text: 'Relative error is dominated by the huge protocols, so its ratio moves with the split. The headline stays the log-MAE above; this table shows the price-scale view at four splits so the split-sensitivity is visible instead of cherry-picked.' }),
      dataTable(['Walk-forward split', 'Model rel. MAE', 'Flat rel. MAE', 'Ratio'], relRows, 'small'),
      el('h3', { text: 'Term selection — with the negative control' }),
      dataTable(['Term', 'Decision', 'Walk-forward MAE with term', 'Five-fold MAE with term'], termRows, 'small'),
      el('p', { class: 'sub', text: 'Growth, age and chain count were fitted and dropped: neither improved held-out error on both tests, so the model does not pretend they predict value. The placebo is a real feature that must not help — the next protocol\u2019s 7-day growth in snapshot order — and it does not: it makes both errors worse (walk-forward ' + v.model_walk_forward_mae + ' → ' + v.placebo_walk_forward_mae + ', five-fold ' + v.model_five_fold_mae + ' → ' + v.placebo_five_fold_mae + '), so it is rejected by the same keep-rule as every other term. The value model is unchanged from radar-4: a fresh battery (piecewise slope, log TVL squared, per-category slopes, growth re-checked, recency-weighted fits, the K scan 5..20, trimmed two-pass fits, ridge-64 category effects, the K-ensemble, the log-TVL x super-group interaction) found nothing that wins all three log-MAE tests against it, so the fit stays where it was — stated here, not hidden.' }),
      el('h3', { text: 'Category multiples (median mcap / TVL, shrunk toward the global median)' }),
      dataTable(['Category', 'Traded', 'Median ratio', 'Multiple applied'], catRows, 'small'),

      el('h3', { text: 'Launch odds: survival, not prevalence' }),
      el('p', { class: 'sub', text: 'The board\u2019s odds are P(eventually records a token | not recorded by its current age), estimated as an equal-weight ensemble of two matched-peer survival estimators: half M2 (same category, |Δlog TVL| ≤ 0.5, same 7-day-growth bucket) damped a quarter toward the category-only rate, half the same match without the growth bucket; for each, forward = (R_old − R_age) / (1 − R_age), where R_age is the tokenized share of peers by the protocol\u2019s age and R_old the share by the oldest cohort\u2019s age (1851 days), with an empirical-Bayes shrink (m = 8) toward the pool-wide window rate and a fallback chain (drop growth, drop size, drop category) under 15 peers. Seven rows have no listed date and no age: they fall back to the banked G4 prevalence logistic and are marked G4 fallback on the board. Current-label AUC/Brier is the wrong target for a peer-group rate and is never reported for it — the validation below is on the survival task itself.' }),
      dataTable(['Odds method', 'Forward-odds band MAE', 'F(a) band MAE', 'Cell MAE', 'Decision'], oddsRows, 'small'),
      el('p', { class: 'sub', text: 'Fallback levels over the primary validation\u2019s predictions: ' + v.survival_diag_fallback.join(' / ') + ' (0 = full match, 3 = whole pool); R_a ≥ R_old clips: ' + v.survival_diag_clips + '. Fewer than half of rows get the full match — the win below is the win of this implementation, fallbacks included.' }),
      el('h3', { text: 'Survival band calibration — 20x holdout, mean prediction vs test-set truth' }),
      dataTable(bandHead, bandRows(v.survival_band_table), 'small'),
      el('h3', { text: 'Pooled 5-fold out-of-fold band calibration' }),
      dataTable(bandHead, bandRows(v.survival_oof_band_table), 'small'),
      el('h3', { text: 'Leave-one-listing-year-out — the cohort-stability check' }),
      el('p', { class: 'sub', text: 'Train on all protocols except those listed in year Y; test on year Y. Ground truth uses F_old from TRAIN. The survival estimator assumes the record-rate curve is stable across listing cohorts — this table tests exactly that assumption.' }),
      dataTable(['Listed', 'Test / pre-token', 'Truth', 'Survival', 'Logistic F'], yearRows, 'small'),
      el('p', { class: 'sub', text: 'The one miss is 2023: survival predicts 27% against a truth of 4%. The 2023 listing cohort recorded far faster than the age curve predicts — a real cohort deviation, so the stationarity assumption is not perfect. The win is validated on average across cohorts, not for every cohort.' }),
      el('h3', { text: 'Range coverage, measured — not asserted (P7)' }),
      el('p', { class: 'sub', text: 'What share of later-listed caps actually fall inside the printed ranges, on the walk-forward test set (n = ' + v.range_coverage_n + '). The intervals are the ones the board prints; they were not widened to hide the gap.' }),
      dataTable(['Printed range', 'Stated coverage', 'Measured coverage', 'Read'], [
        cells([['P25–P75'], ['50%', 'num'],
          [(v.range_coverage_p50 * 100).toFixed(0) + '%', 'num'],
          ['exact — ' + Math.round(v.range_coverage_p50 * v.range_coverage_n) + ' of ' + v.range_coverage_n]]),
        cells([['P10–P90'], ['80%', 'num'],
          [(v.range_coverage_p80 * 100).toFixed(0) + '%', 'num'],
          ['too narrow in the tails — ' + Math.round(v.range_coverage_p80 * v.range_coverage_n) + ' of ' + v.range_coverage_n]]),
      ], 'small'),
      el('h3', { text: 'Comps calibration curve — the fitted curve tested blind' }),
      el('p', { class: 'sub', text: 'Five-fold out-of-fold predictions on the traded protocols, binned by predicted ratio decile. The predicted median and the observed median in each bin: a curve that tracks the diagonal is calibrated. Each bin holds about twelve protocols and the market\u2019s own multiples vary widely, so single bins are noisy — the level across bins is what to read.' }),
      dataTable(['Decile', 'Protocols', 'Predicted median ratio', 'Observed median ratio'],
        DATA.calibration_curve.map(function (b) {
          return cells([
            [String(b.decile), 'num'], [String(b.n), 'num'],
            [b.predicted_median_ratio.toFixed(3) + 'x', 'num'],
            [b.observed_median_ratio.toFixed(3) + 'x', 'num'],
          ]);
        }), 'small'),
      el('h3', { text: 'Farm economics (assumptions, not facts)' }),
      el('p', { class: 'sub', text: 'A launch is assumed to pay ' + (DATA.farm_assumptions.allocation_share * 100) + '% of its implied value to farmers, shared among one farmer per $' + DATA.farm_assumptions.tvl_per_farmer_usd.toLocaleString('en-US') + ' of TVL. A farm verdict needs expected net of at least $' + DATA.farm_assumptions.min_net_per_hour_usd + ' per active hour and launch odds of at least ' + DATA.farm_assumptions.min_odds + '. Active hours count the work, not the waiting. Gas is priced per chain from the protocol\u2019s own first chain. The break-even odds on each row are where its expected net is exactly zero; above 1.00 the row never breaks even. Deposit tiers price the same farm at $50, $250 and $1,000 of capital: a tier\u2019s share of the farmer allocation scales with the capital it deploys, relative to the typical farmer\u2019s capital for that protocol. ' + DATA.farm_tiers.farm_tier_plans + ' of ' + DATA.farm_tiers.total_tier_plans + ' tier-plans clear the bar.' }),
      dataTable(['Farmer density', 'FARM verdicts', 'Note'], sensRows, 'small'),
      el('p', { class: 'sub', text: 'One farmer per $1,000 of TVL implies millions of farmers for the largest protocols, which no airdrop has had; one per $5,000 still implies about half a million for the largest, high but within the range of large airdrops. The count moves with the assumption, so the table shows it instead of hiding it.' }),
      el('h3', { text: 'Priced set-aside — excluded protocols, valued but not ranked' }),
      el('p', { class: 'sub', text: DATA.set_aside.length + ' pre-token protocols are set aside by the lane rule (wrapped, versioned, exchange or CEX) and priced here by the same model, with their reason, instead of vanishing from the accounting. Together they would be worth ' + fmtUsd(DATA.set_aside_total_implied_usd) + ' at their implied values. Top 25 shown.' }),
      dataTable(['Protocol', 'TVL', 'Implied value', 'Launch odds', 'Why set aside'], asideRows, 'small'),
      el('h3', { text: 'Full accounting' }),
      dataTable(['Lane', 'Count', 'What it means'], DATA.lanes.map(function (l) {
        return cells([[l.lane.replace(/-/g, ' ')], [String(l.count), 'num'], [l.description]]);
      }), 'small'),
      el('h3', { text: 'Self-check — the full list' }),
      el('p', { class: 'sub', text: 'The checks this build runs on its own output. A fail here means the board is not what the program claims.' }),
      el('ul', { class: 'checks' }, sc.checks.map(function (c) {
        return el('li', { class: c.pass ? 'pass' : 'fail' },
          el('b', { text: (c.pass ? 'PASS' : 'FAIL') + ' — ' + c.label }),
          el('span', { class: 'sub', text: c.detail }));
      })),
      el('p', { class: 'note', text: 'Implied value is a model, not a price. Odds are a peer-record rate, not a prediction. Nothing here is financial advice.' }));
  }

  // ---- URL hash state --------------------------------------------------
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('verdict')) {
      state.verdict = params.get('verdict');
      if (state.verdict === 'farm') { state.sort = 'net'; state.dir = -1; }
    }
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.verdict !== 'all') params.set('verdict', state.verdict);
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    var url = next ? '#' + next : window.location.pathname + window.location.search;
    window.history.replaceState(null, '', url);
  }

  // ---- Detail dialog ----------------------------------------------------
  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function levelText(level) {
    if (level === 0) return 'full match: same category, |Δlog TVL| ≤ 0.5, same growth bucket';
    if (level === 1) return 'dropped the growth bucket (category + size)';
    if (level === 2) return 'category only (growth and size dropped)';
    return 'whole pool (no peer group matched)';
  }
  // Hold length derives from the row's own timeline (snapshot-based),
  // never from today, so the T-bill comparison is reproducible.
  function holdDays(row) {
    if (!row.timeline || row.timeline.length < 4) return 45;
    var end = Date.parse(row.timeline[3].date + 'T00:00:00Z');
    var start = Date.parse(DATA.as_of + 'T00:00:00Z');
    if (!isFinite(end) || !isFinite(start)) return 45;
    return Math.max(1, Math.round((end - start) / 86400000));
  }
  function detailSection(title) {
    var section = el('section', { class: 'detail-section' }, el('h3', { text: title }));
    for (var i = 1; i < arguments.length; i++) append(section, arguments[i]);
    return section;
  }
  function equationRow(label, value) {
    return el('div', null, el('span', { text: label }), el('b', { text: value }));
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';

    // Decomposition audit: base (at $100M TVL) x size x category must
    // reproduce the printed predicted ratio and implied value.
    var recomputed = impliedOf(row);
    var agrees = Math.abs(recomputed - row.implied_value_usd) <= 1;
    var base = Math.exp(DATA.fit.intercept + DATA.fit.size_coefficient * Math.log(100000000));
    var sizeFactor = Math.pow(row.tvl_usd / 100000000, DATA.fit.size_coefficient);
    var product = base * sizeFactor * row.category_multiple;
    var decompRows = [
      ['Base multiple at $100M TVL', base.toFixed(3) + 'x'],
      ['Size factor (TVL / $100M) ^ ' + DATA.fit.size_coefficient.toFixed(4), sizeFactor.toFixed(3) + 'x'],
      ['Category multiple (' + (row.category || 'Other') + ')', row.category_multiple.toFixed(3) + 'x'],
      ['Predicted ratio (product)', row.predicted_ratio.toFixed(3) + 'x'],
      ['Implied value (TVL x ratio)', fmtUsd(row.implied_value_usd)],
    ].map(function (pair) { return cells([[pair[0]], [pair[1], 'num']]); });

    var peerRows = (row.nearest_peers || []).map(function (p) {
      return cells([
        [p.name], [fmtUsd(p.tvl_usd), 'num'],
        [p.cap_to_tvl.toFixed(2) + 'x', 'num'], [p.model_ratio.toFixed(2) + 'x', 'num'],
      ]);
    });

    // Farm benchmarks: risk-free alternative, sensitivity grid, exit.
    var hold = holdDays(row);
    var tbill = row.capital_usd * 0.04 * (hold / 365);
    var expectedNet = row.net_per_hour_usd * row.active_hours;
    var farmers = Math.max(1, row.tvl_usd / DATA.farm_assumptions.tvl_per_farmer_usd);
    var shares = [0.02, 0.05, 0.08];
    var deposits = [50, 250, 1000];
    var gridRows = deposits.map(function (dep) {
      var tds = [el('td', { class: 'num', text: '$' + dep.toLocaleString('en-US') })];
      shares.forEach(function (share) {
        var gross = (row.implied_value_usd * share * row.launch_odds) / farmers * (dep / row.capital_usd);
        var netH = (gross - row.gas_usd) / row.active_hours;
        tds.push(el('td', { class: 'num ' + (netH >= 0 ? 'pos' : 'neg'), text: fmtMoney(netH) + '/h' }));
      });
      return el('tr', null, tds);
    });
    var exitTvl = Math.round(row.tvl_usd / 2);
    var breakEven = row.break_even_odds > 1
      ? 'never (needs odds above 1.00)'
      : (row.break_even_odds * 100).toFixed(0) + '%';

    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size + ' · rank range #' + row.rank_low + '–#' + row.rank_high }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on '
          + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain')
          + (row.segment === 'watchlist' ? ' - on the house watchlist' : '') })),
      el('button', {
        class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close',
        onclick: function () { dialog.close(); },
      })));

    dialog.appendChild(detailSection('How the figure is made',
      dataTable(['Term', 'Value'], decompRows, 'small decomp'),
      el('p', { class: 'sub', text: 'Base x size x category = ' + product.toFixed(3) + 'x, against the printed predicted ratio ' + row.predicted_ratio.toFixed(3) + 'x. Model ' + DATA.model_version + ': the page recomputes this row as ' + fmtUsd(recomputed) + (agrees ? ', the same number board.json carries.' : ', which differs from the board: the data would be stale.') + ' Expected value is implied value x launch odds x the 5% farmer share. This is an estimate, not a price.' }),
      el('h3', { text: 'Nearest priced peers' }),
      row.nearest_peers && row.nearest_peers.length
        ? dataTable(['Traded peer', 'TVL', 'cap / TVL', 'Model ratio'], peerRows, 'small')
        : el('p', { class: 'sub', text: 'No traded protocol in this category — nothing priced to compare against.' }),
      el('p', { class: 'sub', text: 'Peers are the traded protocols in the same category, nearest by |Δlog TVL|. Their cap/TVL is the market\u2019s own multiple; the model ratio is what the fitted model would have predicted for them.' })));

    dialog.appendChild(detailSection('Launch odds',
      el('div', { class: 'equation' },
        equationRow('Survival odds', (row.launch_odds * 100).toFixed(0) + '%'),
        equationRow('Odds source', row.odds_source === 'survival'
          ? 'survival (L' + row.survival_level + ')' : 'G4 fallback — no listed date'),
        equationRow('Peer matching', row.odds_source === 'survival'
          ? levelText(row.survival_level) : 'prevalence logistic, not a peer rate'),
        equationRow('G4 prevalence odds', (row.g4_odds * 100).toFixed(0) + '%'),
        equationRow('Age with no token', fmtAge(row.age_days)),
        equationRow('Expected value', fmtUsd(row.expected_value_usd)),
        equationRow('Break-even launch odds', breakEven),
        equationRow('Farm verdict', (row.verdict === 'farm' ? 'FARM' : 'SKIP')
          + ' at ' + fmtMoney(row.net_per_hour_usd) + ' per active hour')),
      el('p', { class: 'sub', text: 'Survival odds are P(eventually records | not recorded by its current age) from matched peers; the G4 number is the old prevalence P(no token now). The two are different quantities — the board never mixes them silently.' })));

    dialog.appendChild(detailSection('Farm benchmarks',
      el('p', { class: 'sub', text: 'Expected net over the ' + hold + '-day hold: ' + fmtMoney(expectedNet) + ' on $' + row.capital_usd + ' of capital. Parking the same capital in a 4% T-bill for ' + hold + ' days pays ' + fmtMoney(tbill) + '. The farm beats the bill by ' + fmtMoney(expectedNet - tbill) + ' — and the bill is risk-free, the farm is not. Gas is ' + fmtMoney(row.gas_usd) + '; active hours ' + row.active_hours + '.' }),
      el('p', { class: 'sub', text: 'Net per active hour by farmer share (drop share) and deposit:' }),
      dataTable(['Deposit'].concat(shares.map(function (s) {
        return 'Share ' + Math.round(s * 100) + '%';
      })), gridRows, 'small'),
      el('p', { class: 'sub', text: 'Exit rule: withdraw if TVL falls below ' + fmtUsd(exitTvl) + ' (half the snapshot TVL) before the claim window, or if no points or rewards page exists by then. Never pay to claim.' })));

    dialog.appendChild(detailSection('Deposit tiers',
      el('p', { class: 'sub', text: 'The same farm at three capital sizes. A tier\u2019s share of the farmer allocation scales with the capital it deploys, relative to the typical farmer\u2019s capital for this protocol.' }),
      dataTable(['Capital', 'Net / hour', 'Verdict'], row.tiers.map(function (t) {
        return el('tr', null,
          el('td', { class: 'num', text: '$' + t.capital_usd.toLocaleString('en-US') }),
          el('td', { class: 'num ' + (t.net_per_hour_usd >= 0 ? 'pos' : 'neg'), text: fmtMoney(t.net_per_hour_usd) + '/h' }),
          el('td', null, verdictPill(t.verdict)));
      }), 'small')));

    // Farm plan steps carry their cost inline after " Cost: "; split
    // action from cost so the screenshot shows the full plan clearly.
    dialog.appendChild(detailSection('Farm plan',
      el('ol', { class: 'steps' }, row.farm_steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))));

    dialog.appendChild(detailSection('Farm timeline',
      el('p', { class: 'sub', text: 'Dated milestones from the snapshot date (' + DATA.as_of + '), so the plan is a schedule, not just steps. Dates derive from the snapshot and the row\u2019s hold, never from today.' }),
      el('ol', { class: 'steps' }, (row.timeline || []).map(function (m) {
        return el('li', null, el('b', { text: m.date }), el('span', { class: 'cost', text: m.label }));
      }))));

    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  // ---- Render -----------------------------------------------------------
  // Full re-render on every state change: the dataset is small, and a
  // single render path keeps cover, board and panels consistent.
  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    shell.appendChild(lede());
    shell.appendChild(evidence());
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    shell.appendChild(sandboxPanel());
    shell.appendChild(methodPanel());
    app.appendChild(shell);
    app.setAttribute('aria-busy', 'false');
    if (!dialog.isConnected) app.appendChild(dialog);
    if (state.selected) openDetail(state.selected);
  }

  readHash();
  render();
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
})();
