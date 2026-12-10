// Token Radar dashboard (model radar-5). It reads window.RADAR (written beside
// dashboard/ by main.ts) and renders the ranked board, a Top 10 spotlight, a
// best-value-per-dollar strip, a filterable sortable table, a per-protocol
// detail drawer with the model's own inputs, confidence, risk and implied-value
// range, the protocol's farm plan and farm budget, a two-protocol comparison,
// and the full methodology. No network: every byte it shows is in data.js.
// The page recomputes each row's implied value and its range from the
// snapshot figures (impliedOf, impliedRangeOf) and says whether they match
// the numbers board.json carries, so the page's code and the board's data are
// visibly the same arithmetic.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null, hiConf: false, bvSort: 'perDollar', bvDir: -1, bvAll: false, explorer: null, exSort: 'implied', exDir: -1 };

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }
  function fmtMult(n) { return (Math.round(n * 10000) / 10000).toFixed(2) + 'x'; }

  // The model in one function: comparable multiple x growth x maturity x risk.
  // row.base_multiple is the category's effective multiple — its own median
  // shrunk toward the global median (shrink_k live peers' worth of weight on
  // the global one) — computed by lib/model.ts computeMultiples from this
  // snapshot. Momentum is asymmetric (a falling TVL discounts harder than a
  // rising one boosts) and the risk haircut prices what the snapshot does not
  // say: a multiple borrowed from the global median, an unknown age, a
  // missing 7-day change. The haircut and the confidence penalty both scale
  // with the borrowed share (shrink), so a thin category is discounted
  // smoothly instead of at a cliff.
  function modelFactors(row, model) {
    var growth = Math.min(model.growth_cap, Math.max(model.growth_floor, row.change_7d === null || row.change_7d === undefined ? 0 : row.change_7d));
    var growthMult = 1 + (growth / 100) * (growth >= 0 ? model.momentum_up : model.momentum_down);
    var age = row.age_days === null || row.age_days === undefined ? model.unknown_age_days : row.age_days;
    var maturity = model.maturity_floor + (Math.min(Math.max(age, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
    var shrink = model.shrink_k / (row.multiple_sample + model.shrink_k);
    var risk = 1 - (1 - model.fallback_haircut) * shrink;
    if (row.age_days === null || row.age_days === undefined) risk *= model.unknown_age_haircut;
    if (row.change_7d === null || row.change_7d === undefined) risk *= model.missing_growth_haircut;
    risk = Math.max(model.risk_floor, risk);
    return { growthMult: growthMult, maturity: maturity, risk: risk, shrink: shrink };
  }
  function impliedOf(row, model) {
    var f = modelFactors(row, model);
    return Math.max(1, Math.round(row.tvl_usd * row.base_multiple * f.growthMult * f.maturity * f.risk));
  }
  // The implied-value range: the same shrink blend applied to the category's
  // p25 and p75 peer ratios (toward the global p25 and p75), so the range is
  // the spread the comparables actually support. A category with no live
  // peer is priced on the global p25/p75 outright.
  function impliedRangeOf(row, model) {
    var mult = multipleRowFor(row);
    var n = row.multiple_sample;
    var k = model.shrink_k;
    var gP25 = DATA.global_p25 === null || DATA.global_p25 === undefined ? DATA.global_multiple : DATA.global_p25;
    var gP75 = DATA.global_p75 === null || DATA.global_p75 === undefined ? DATA.global_multiple : DATA.global_p75;
    var catP25 = mult && mult.p25 !== null && mult.p25 !== undefined ? mult.p25 : gP25;
    var catP75 = mult && mult.p75 !== null && mult.p75 !== undefined ? mult.p75 : gP75;
    var p25 = (n * catP25 + k * gP25) / (n + k);
    var p75 = (n * catP75 + k * gP75) / (n + k);
    var f = modelFactors(row, model);
    var scale = f.growthMult * f.maturity * f.risk;
    return {
      low: Math.max(1, Math.round(row.tvl_usd * p25 * scale)),
      high: Math.max(1, Math.round(row.tvl_usd * p75 * scale))
    };
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  // ---- Protocol Dossier: one protocol, read end to end ----
  // A dossier is the row's own numbers turned into prose and tables: what the
  // value is, what could move it, what a farm costs, where the protocol sits
  // among its own category's peers, and what the value would be if the
  // snapshot's inputs moved. Every sentence is computed from the row and the
  // multiples table — nothing is asserted that the snapshot does not say.
  function perDollar(row) {
    return row.farm_budget && row.farm_budget.total_usd > 0 ? row.implied_value_usd / row.farm_budget.total_usd : 0;
  }
  function perDollarLow(row) {
    return row.farm_budget && row.farm_budget.total_usd > 0 ? row.implied_low_usd / row.farm_budget.total_usd : 0;
  }
  function perDollarHigh(row) {
    return row.farm_budget && row.farm_budget.total_usd > 0 ? row.implied_high_usd / row.farm_budget.total_usd : 0;
  }

  // The verdict: the row's case in plain sentences, each one traceable to a
  // number the board already shows.
  function dossierVerdict(row) {
    var sentences = [];
    sentences.push(row.name + ' is rank #' + row.rank + ' of ' + DATA.board_size + ' pre-token protocols, at ' + fmtUsd(row.implied_value_usd) + ' implied value — the comparables support a range of ' + fmtUsd(row.implied_low_usd) + ' to ' + fmtUsd(row.implied_high_usd) + '.');
    if (row.multiple_fallback) {
      sentences.push('Its category, ' + (row.category || 'Other') + ', has no live-token peer, so the whole multiple is borrowed from the global median of ' + fmtMult(DATA.global_multiple) + '.');
    } else if (row.multiple_sample === 1) {
      sentences.push("Its category has a single live-token peer, so the multiple of " + fmtMult(row.base_multiple) + " is mostly the global median of " + fmtMult(DATA.global_multiple) + " with one peer's say in it.");
    } else {
      sentences.push('Its category has ' + row.multiple_sample + ' live-token peers, and the multiple of ' + fmtMult(row.base_multiple) + ' is priced from them, shrunk toward the global median of ' + fmtMult(DATA.global_multiple) + '.');
    }
    if (row.change_7d === null || row.change_7d === undefined) {
      sentences.push('No 7-day change is on record, so momentum is assumed flat.');
    } else if (row.change_7d >= 0) {
      sentences.push('TVL rose ' + row.change_7d.toFixed(1) + '% in the last 7 days, which lifts the value through the asymmetric momentum factor.');
    } else {
      sentences.push('TVL fell ' + Math.abs(row.change_7d).toFixed(1) + '% in the last 7 days, which discounts the value harder than a rise would lift it.');
    }
    if (row.age_days === null || row.age_days === undefined) {
      sentences.push('Its age is unknown, so the model prices it as a year old and takes a haircut for the missing fact.');
    } else {
      sentences.push('It has run ' + fmtAge(row.age_days) + ' with no token on record.');
    }
    sentences.push('A farm costs about $' + (row.farm_budget ? row.farm_budget.total_usd : 'n/a') + ' all in, which buys about ' + fmtUsd(perDollar(row)) + ' of implied value per $1 farmed — ' + fmtUsd(perDollarLow(row)) + ' to ' + fmtUsd(perDollarHigh(row)) + ' across the peer range.');
    sentences.push('The farm takes about ' + (row.farm_budget ? row.farm_budget.setup_minutes : 'n/a') + ' minutes to set up and a hold of ' + (row.farm_budget ? row.farm_budget.hold_days : 'n/a') + ' days, so the position is counted in more than one snapshot.');
    return sentences;
  }

  // What to watch next: the one check that would change this row's case the
  // most, picked from the row's own gaps.
  function dossierWatch(row) {
    if (row.multiple_fallback) return 'Watch the category: the first live-token peer in ' + (row.category || 'Other') + ' would reprice this row from the global median to its own comparables.';
    if (row.multiple_sample <= 2) return 'Watch the category: one more live-token peer would move the multiple off the global median and tighten the range.';
    if (row.change_7d === null || row.change_7d === undefined) return 'Watch the 7-day change: the first recorded move in TVL would replace the assumed-flat momentum with a real one.';
    if (row.age_days === null || row.age_days === undefined) return 'Watch the launch date: a confirmed age would remove the unknown-age haircut and lift the value.';
    if (row.change_7d < -10) return 'Watch the 7-day change: the TVL fall is the live risk — a second week down would deepen the discount, a recovery would lift it.';
    if (row.confidence < 85) return 'Watch the confidence: it is the share of the value the snapshot actually supports, and every gap it prices is a fact to confirm on the protocol’s own page.';
    return 'Watch the category’s live peers: they are what price this row, and a peer launching a token is the fastest way its multiple moves.';
  }

  // The risks this row actually carries, each with the number behind it and
  // the plain-language reason. A factor only appears when the row's own record
  // triggers it — a clean row shows a single line saying so.
  function riskFactors(row) {
    var factors = [];
    var shrink = modelFactors(row, DATA.model).shrink;
    var ageHaircut = Math.round((1 - DATA.model.unknown_age_haircut) * 100);
    var growthHaircut = Math.round((1 - DATA.model.missing_growth_haircut) * 100);
    if (row.multiple_fallback) {
      factors.push({ level: 'high', title: 'Priced on the global median', reason: 'No live-token peer in ' + (row.category || 'Other') + ' — the whole multiple is borrowed, so the value rests on the market average, not on this category’s own comparables.', figure: fmtMult(DATA.global_multiple) + ' global', action: 'Check the category’s live peers first; a peer would reprice the row.' });
    } else if (row.multiple_sample <= 2) {
      factors.push({ level: 'med', title: 'Thin category — ' + row.multiple_sample + (row.multiple_sample === 1 ? ' live peer' : ' live peers'), reason: 'Most of the multiple is borrowed from the global median (' + Math.round(shrink * 100) + '%), so one peer moving reprices the whole category.', figure: row.multiple_sample + ' peer' + (row.multiple_sample === 1 ? '' : 's'), action: 'Read the peer’s own numbers before trusting the multiple.' });
    }
    if (row.age_days === null || row.age_days === undefined) {
      factors.push({ level: 'med', title: 'Age unknown', reason: 'The model assumes a year old and takes a ' + ageHaircut + '% haircut — a protocol that launched yesterday and one that ran three years are priced the same here.', figure: 'assumed 365d', action: 'Confirm the launch date on the protocol’s own page.' });
    }
    if (row.change_7d === null || row.change_7d === undefined) {
      factors.push({ level: 'med', title: 'No 7-day change on record', reason: 'Momentum is assumed flat and a ' + growthHaircut + '% haircut applies — the snapshot says nothing about whether TVL is growing or shrinking.', figure: 'assumed flat', action: 'Check the TVL trend on the protocol’s own dashboard.' });
    } else if (row.change_7d < -10) {
      factors.push({ level: 'high', title: 'TVL falling fast', reason: 'TVL fell ' + Math.abs(row.change_7d).toFixed(1) + '% in 7 days — the farm plan already says to farm with half the usual capital and re-check weekly.', figure: fmtPct(row.change_7d) + ' in 7d', action: 'Farm with half capital and re-check the 7-day change weekly.' });
    } else if (row.change_7d < 0) {
      factors.push({ level: 'low', title: 'TVL slipping', reason: 'TVL fell ' + Math.abs(row.change_7d).toFixed(1) + '% in 7 days — a small discount, not a warning on its own.', figure: fmtPct(row.change_7d) + ' in 7d', action: 'Note the slip in the farm log and watch the next week.' });
    }
    if (row.confidence < 70) {
      factors.push({ level: 'high', title: 'Low confidence — ' + row.confidence + ' / 100', reason: 'The value rests mostly on borrowed evidence: a thin category, an unknown age or a missing 7-day change. Verify the protocol on its own page before committing capital.', figure: row.confidence + ' / 100', action: 'Keep the farm small and verify the protocol first.' });
    } else if (row.confidence < 85) {
      factors.push({ level: 'low', title: 'Confidence ' + row.confidence + ' / 100', reason: 'Part of the multiple is borrowed from the global median — the value is an estimate with visible error bars, not a quote.', figure: row.confidence + ' / 100', action: 'Treat the range, not the point estimate, as the price.' });
    }
    var spread = row.implied_low_usd > 0 ? row.implied_high_usd / row.implied_low_usd : 1;
    if (spread >= 3) {
      factors.push({ level: 'med', title: 'Wide peer range', reason: 'The comparables support ' + fmtUsd(row.implied_low_usd) + ' to ' + fmtUsd(row.implied_high_usd) + ' — a ' + spread.toFixed(1) + 'x spread, so the point estimate is the middle of a wide argument, not a tight price.', figure: spread.toFixed(1) + 'x spread', action: 'Size the farm on the low end of the range, not the point.' });
    }
    if (row.tvl_usd < DATA.floor_usd) {
      factors.push({ level: 'low', title: 'Below the watchlist floor', reason: 'TVL of ' + fmtUsd(row.tvl_usd) + ' is under the $' + Math.round(DATA.floor_usd / 1e6) + 'M watchlist floor — the early radar’s find, not a watchlist name, so it is smaller and less watched.', figure: fmtUsd(row.tvl_usd) + ' TVL', action: 'Expect less coverage and slower confirmation.' });
    }
    var catTotal = 0;
    DATA.rows.forEach(function (r) { if ((r.category || 'Other') === (row.category || 'Other')) catTotal += r.implied_value_usd; });
    if (catTotal > 0 && row.implied_value_usd / catTotal > 0.5) {
      factors.push({ level: 'low', title: 'Dominates its category', reason: row.name + ' is ' + Math.round(row.implied_value_usd / catTotal * 100) + '% of the ' + (row.category || 'Other') + ' total on the board — the category’s multiple is priced from live peers, but the board’s value in it is mostly this one protocol.', figure: Math.round(row.implied_value_usd / catTotal * 100) + '% of category', action: 'Compare it with the category’s other rows before sizing the farm.' });
    }
    if (factors.length === 0) {
      factors.push({ level: 'low', title: 'No material risk factor', reason: 'Priced from its own live peers, with a known age and a known 7-day change — the snapshot supports this row about as well as it supports any row on the board.', figure: row.confidence + ' / 100', action: 'Farm the plan as written.' });
    }
    return factors;
  }

  // How the farm budget splits: what to start with when the row's own record
  // warns about it, and what a dollar buys across the whole peer range.
  function sizingRows(row) {
    var b = row.farm_budget;
    var startCapital = b ? b.capital_usd : 0;
    var startNote = 'full size';
    if ((row.change_7d !== null && row.change_7d !== undefined && row.change_7d < -10) || (row.confidence !== null && row.confidence !== undefined && row.confidence < 70)) {
      startCapital = Math.round((b ? b.capital_usd : 0) / 2);
      startNote = 'half size — the plan says so';
    }
    return [
      { label: 'Start capital', value: b ? '$' + startCapital : 'n/a', note: startNote },
      { label: 'Full capital', value: b ? '$' + b.capital_usd : 'n/a', note: 'the family’s main action' },
      { label: 'Gas, all steps', value: b ? '≈ $' + b.gas_usd : 'n/a', note: 'first transaction to exit' },
      { label: 'Setup time', value: b ? b.setup_minutes + ' min' : 'n/a', note: 'about an hour, once' },
      { label: 'Hold', value: b ? b.hold_days + ' days' : 'n/a', note: 'so the activity counts twice' },
      { label: 'Total to farm', value: b ? '≈ $' + b.total_usd : 'n/a', note: 'capital plus gas' },
      { label: 'Implied per $1 farmed', value: fmtUsd(perDollar(row)) + ' / $1', note: 'point estimate' },
      { label: 'Per $1 across the range', value: fmtUsd(perDollarLow(row)) + ' – ' + fmtUsd(perDollarHigh(row)) + ' / $1', note: 'p25–p75 peers' }
    ];
  }

  // The protocol's own category, ranked: where this row sits among its peers.
  // The current row is always in the list, even when it is not a top-five peer.
  function peerRows(row) {
    var peers = DATA.rows.filter(function (r) { return (r.category || 'Other') === (row.category || 'Other'); });
    peers.sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); });
    var top = peers.slice(0, 5);
    if (top.filter(function (r) { return r.slug === row.slug; }).length === 0) top.push(row);
    top.sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); });
    return { list: top, total: peers.length };
  }

  // The implied value with one input moved, through the same arithmetic the
  // board uses — so a sensitivity is a recomputation, never a guess.
  function impliedWith(row, tvl, growth, multiple) {
    return impliedOf({ tvl_usd: tvl, base_multiple: multiple, change_7d: growth, age_days: row.age_days, multiple_sample: row.multiple_sample }, DATA.model);
  }
  function sensitivityRows(row) {
    var mult = multipleRowFor(row);
    var rows = [
      { label: 'TVL +10%', value: impliedWith(row, row.tvl_usd * 1.1, row.change_7d, row.base_multiple), note: 'the protocol grows a tenth' },
      { label: 'TVL −10%', value: impliedWith(row, row.tvl_usd * 0.9, row.change_7d, row.base_multiple), note: 'the protocol shrinks a tenth' },
      { label: '7-day change at +10%', value: impliedWith(row, row.tvl_usd, 10, row.base_multiple), note: 'momentum turns up' },
      { label: '7-day change at −10%', value: impliedWith(row, row.tvl_usd, -10, row.base_multiple), note: 'momentum turns down' }
    ];
    if (mult && mult.median !== null && mult.median !== undefined && !row.multiple_fallback) {
      rows.push({ label: 'Own peers only, no shrink', value: impliedWith(row, row.tvl_usd, row.change_7d, mult.median), note: 'the raw category median of ' + fmtMult(mult.median) + ', unshrunk' });
    }
    return rows;
  }

  // The category's own pricing, in one place: its multiple, its raw median,
  // its peer range and how much of it is borrowed from the global median.
  function categoryContext(row) {
    var mult = multipleRowFor(row);
    if (!mult) return null;
    return {
      category: mult.category,
      multiple: mult.multiple,
      median: mult.median,
      sample: mult.sample,
      fallback: mult.fallback,
      p25: mult.p25,
      p75: mult.p75,
      shrink: mult.shrink,
      boardCount: DATA.rows.filter(function (r) { return (r.category || 'Other') === (row.category || 'Other'); }).length
    };
  }

  // The dossier at a glance: one strip with the numbers a reader checks
  // first — confidence, what a dollar buys, how wide the range is, and how
  // many risk factors the row carries at each severity.
  function dossierSummary(row) {
    var risks = riskFactors(row);
    var high = risks.filter(function (f) { return f.level === 'high'; }).length;
    var med = risks.filter(function (f) { return f.level === 'med'; }).length;
    var low = risks.filter(function (f) { return f.level === 'low'; }).length;
    var spread = row.implied_low_usd > 0 ? row.implied_high_usd / row.implied_low_usd : 1;
    return el('div', { class: 'dos-summary' },
      el('div', null, el('span', { text: 'Confidence' }), el('b', { class: 'num', text: row.confidence + ' / 100' })),
      el('div', null, el('span', { text: 'Per $1 farmed' }), el('b', { class: 'num', text: fmtUsd(perDollar(row)) + ' / $1' })),
      el('div', null, el('span', { text: 'Range width' }), el('b', { class: 'num', text: spread.toFixed(1) + 'x' })),
      el('div', null, el('span', { text: 'Risk factors' }), el('b', { class: 'num', text: high + ' high · ' + med + ' med · ' + low + ' low' }))
    );
  }

  // The dossier itself: verdict, what to watch, risk factors with an action
  // each, farm sizing, sensitivity, the category's pricing, and the peers.
  function dossierSection(row) {
    var verdict = dossierVerdict(row);
    var risks = riskFactors(row);
    var sizing = sizingRows(row);
    var peers = peerRows(row);
    var sens = sensitivityRows(row);
    var ctx = categoryContext(row);
    var section = el('section', { class: 'detail-section dossier' },
      el('h3', { text: 'Protocol dossier — the whole case for ' + row.name }),
      dossierSummary(row),
      el('div', { class: 'verdict' }, verdict.map(function (s) { return el('p', { text: s }); })),
      el('p', { class: 'watch' }, el('b', { text: 'What to watch: ' }), dossierWatch(row)),
      el('h4', { text: 'Risk factors — what could move the number' }),
      el('ul', { class: 'risk-list' }, risks.map(function (f) {
        return el('li', { class: 'risk ' + f.level },
          el('span', { class: 'risk-dot', 'aria-hidden': 'true' }),
          el('div', { class: 'risk-body' },
            el('b', { text: f.title }),
            el('span', { text: f.reason }),
            el('span', { class: 'risk-action', text: 'Do: ' + f.action })
          ),
          el('span', { class: 'risk-fig num', text: f.figure })
        );
      })),
      el('h4', { text: 'Farm sizing — what the position costs' }),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'dos-table' },
          el('tbody', null, sizing.map(function (s) {
            return el('tr', null,
              el('td', { text: s.label }),
              el('td', { class: 'num', text: s.value }),
              el('td', { class: 'sub', text: s.note })
            );
          }))
        )
      ),
      el('h4', { text: 'Sensitivity — what the value would be if the inputs moved' }),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'dos-table' },
          el('thead', null, el('tr', null,
            el('th', { scope: 'col', text: 'If' }),
            el('th', { scope: 'col', class: 'num', text: 'Implied value' }),
            el('th', { scope: 'col', text: 'Reads as' })
          )),
          el('tbody', null, sens.map(function (s) {
            var delta = s.value - row.implied_value_usd;
            return el('tr', null,
              el('td', { text: s.label }),
              el('td', { class: 'num', text: fmtUsd(s.value) + (delta === 0 ? '' : ' (' + (delta > 0 ? '+' : '') + fmtUsd(delta) + ')') }),
              el('td', { class: 'sub', text: s.note })
            );
          }))
        )
      ),
      el('p', { class: 'sub', text: 'Today’s value is ' + fmtUsd(row.implied_value_usd) + '. A sensitivity is the same arithmetic with one input moved — it shows which input the value is most exposed to, not a forecast.' })
    );
    if (ctx) {
      section.appendChild(el('h4', { text: 'Category pricing — ' + ctx.category }));
      section.appendChild(el('div', { class: 'table-wrap' },
        el('table', { class: 'dos-table' },
          el('tbody', null, [
            el('tr', null, el('td', { text: 'Effective multiple' }), el('td', { class: 'num', text: fmtMult(ctx.multiple) }), el('td', { class: 'sub', text: ctx.fallback ? 'global median — no live peers' : 'shrunk toward global' })),
            el('tr', null, el('td', { text: 'Raw category median' }), el('td', { class: 'num', text: ctx.median === null || ctx.median === undefined ? 'n/a' : fmtMult(ctx.median) }), el('td', { class: 'sub', text: 'the typical live peer' })),
            el('tr', null, el('td', { text: 'Peer range (p25–p75)' }), el('td', { class: 'num', text: (ctx.p25 === null || ctx.p25 === undefined || ctx.p75 === null || ctx.p75 === undefined) ? 'n/a' : fmtMult(ctx.p25) + ' – ' + fmtMult(ctx.p75) }), el('td', { class: 'sub', text: 'the spread behind the multiple' })),
            el('tr', null, el('td', { text: 'Borrowed from global' }), el('td', { class: 'num', text: Math.round((ctx.shrink || 0) * 100) + '%' }), el('td', { class: 'sub', text: 'share of the multiple from the global median' })),
            el('tr', null, el('td', { text: 'Live peers' }), el('td', { class: 'num', text: String(ctx.sample) }), el('td', { class: 'sub', text: ctx.boardCount + ' pre-token protocols in this category on the board' }))
          ])
        )
      ));
      section.appendChild(el('button', { class: 'button', type: 'button', text: 'Open ' + ctx.category + ' in Category Explorer', onclick: function () { openExplorer(ctx.category); } }));
    }
    section.appendChild(el('h4', { text: 'Peers in ' + (row.category || 'Other') + ' — where it sits' }));
    section.appendChild(el('p', { class: 'sub', text: peers.total + ' pre-token protocol' + (peers.total === 1 ? '' : 's') + ' in this category on the board, strongest first.' }));
    section.appendChild(el('div', { class: 'table-wrap' },
      el('table', { class: 'dos-table' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', class: 'num', text: 'Rank' }),
          el('th', { scope: 'col', text: 'Protocol' }),
          el('th', { scope: 'col', class: 'num', text: 'Implied' }),
          el('th', { scope: 'col', class: 'num', text: 'Multiple' }),
          el('th', { scope: 'col', class: 'num', text: 'Conf.' }),
          el('th', { scope: 'col', class: 'num', text: 'Per $1' })
        )),
        el('tbody', null, peers.list.map(function (p) {
          return el('tr', { 'data-selected': p.slug === row.slug ? 'true' : 'false' },
            el('td', { class: 'num', text: '#' + p.rank }),
            el('td', null, el('b', { text: p.name }), p.slug === row.slug ? el('span', { class: 'sub', text: ' — this protocol' }) : null),
            el('td', { class: 'num', text: fmtUsd(p.implied_value_usd) }),
            el('td', { class: 'num', text: fmtMult(p.base_multiple) }),
            el('td', { class: 'num', text: String(p.confidence) }),
            el('td', { class: 'num', text: fmtUsd(perDollar(p)) + ' / $1' })
          );
        }))
      )
    ));
    var bestPd = null;
    var bestPdVal = -1;
    DATA.rows.forEach(function (r) {
      if ((r.category || 'Other') !== (row.category || 'Other')) return;
      var pd = perDollar(r);
      if (pd > bestPdVal) { bestPdVal = pd; bestPd = r; }
    });
    if (bestPd) {
      section.appendChild(el('p', { class: 'sub', text: 'Best value in this category is ' + bestPd.name + ' at ' + fmtUsd(bestPdVal) + ' implied per $1 farmed' + (bestPd.slug === row.slug ? ' — this protocol.' : ' — rank #' + bestPd.rank + '.') }));
    }
    section.appendChild(el('p', { class: 'sub', text: 'A dossier is the row’s own numbers, read end to end — not a recommendation and not a prediction that a token launches.' }));
    return section;
  }

  // Best value per dollar farmed — the full ranking, not just a Top 5 strip:
  // every row's implied value divided by its whole farm budget, sortable, so
  // a small farm on a big-value protocol is not hidden behind the ranking by
  // absolute implied value.
  function bestValueRows() {
    return DATA.rows.slice().sort(function (a, b) {
      var av, bv;
      if (state.bvSort === 'implied') { av = a.implied_value_usd; bv = b.implied_value_usd; }
      else if (state.bvSort === 'confidence') { av = a.confidence; bv = b.confidence; }
      else { av = perDollar(a); bv = perDollar(b); }
      if (av < bv) return -state.bvDir;
      if (av > bv) return state.bvDir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }
  function bvSortHeader(key, label) {
    return el('th', { scope: 'col', class: 'num' },
      el('button', { type: 'button', onclick: function () { if (state.bvSort === key) state.bvDir = -state.bvDir; else { state.bvSort = key; state.bvDir = -1; } render(); } },
        label,
        state.bvSort === key ? el('span', { 'aria-hidden': 'true', text: state.bvDir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }
  function bestValueTable() {
    var sorted = bestValueRows();
    var shown = state.bvAll ? sorted : sorted.slice(0, 10);
    var tbody = el('tbody');
    shown.forEach(function (r, i) {
      tbody.appendChild(el('tr', {
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(i + 1) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: 'rank #' + r.rank + ' · ' + (r.category || 'Other') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) }),
        el('td', { class: 'num', text: r.farm_budget ? '≈ $' + r.farm_budget.total_usd : 'n/a' }),
        el('td', { class: 'num' }, el('b', { text: fmtUsd(perDollar(r)) + ' / $1' })),
        el('td', { class: 'num', text: String(r.confidence) })
      ));
    });
    return el('section', { class: 'bang' },
      el('h2', { text: 'Best value per dollar farmed — the full ranking' }),
      el('p', { class: 'sub', text: 'Implied value divided by the whole farm budget, for every row — where one dollar of farming buys the most implied value. Select a row for its dossier.' }),
      el('div', { class: 'panel' },
        el('div', { class: 'table-wrap bv-wrap' },
          el('table', { class: 'bv-table' },
            el('caption', { class: 'sub', text: 'All ' + DATA.rows.length + ' pre-token rows, best value first. The range is the p25–p75 peer spread behind the point estimate.' }),
            el('thead', null, el('tr', null,
              el('th', { scope: 'col', class: 'num', text: 'Value' }),
              el('th', { scope: 'col', text: 'Protocol' }),
              bvSortHeader('implied', 'Implied value'),
              el('th', { scope: 'col', class: 'num', text: 'Implied range' }),
              el('th', { scope: 'col', class: 'num', text: 'Farm total' }),
              bvSortHeader('perDollar', 'Per $1 farmed'),
              bvSortHeader('confidence', 'Conf.')
            )),
            tbody
          )
        )
      ),
      el('button', { class: 'button bv-toggle', type: 'button', text: state.bvAll ? 'Show top 10 only' : 'Show all ' + DATA.rows.length + ' rows', onclick: function () { state.bvAll = !state.bvAll; render(); } })
    );
  }

  // Best value by category: the single best per-dollar farm in each of the
  // biggest categories, so a reader who only trusts one corner of the market
  // can still find its best farm.
  function bestValueByCategory() {
    var byCat = {};
    DATA.rows.forEach(function (r) {
      var c = r.category || 'Other';
      var pd = perDollar(r);
      if (!byCat[c] || pd > byCat[c].pd) byCat[c] = { row: r, pd: pd, total: (byCat[c] ? byCat[c].total : 0) + r.implied_value_usd };
      else byCat[c].total += r.implied_value_usd;
    });
    var cats = Object.keys(byCat).sort(function (a, b) { return byCat[b].total - byCat[a].total; }).slice(0, 6);
    var tbody = el('tbody');
    cats.forEach(function (c) {
      var best = byCat[c];
      var r = best.row;
      tbody.appendChild(el('tr', {
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', null, el('button', { class: 'cat-link', type: 'button', onclick: function (e) { e.stopPropagation(); openExplorer(c); }, onkeydown: function (e) { e.stopPropagation(); } }, c)),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: 'rank #' + r.rank + ' · ' + fmtUsd(best.total) + ' category total' })
        )),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) }),
        el('td', { class: 'num' }, el('b', { text: fmtUsd(best.pd) + ' / $1' }))
      ));
    });
    return el('section', { class: 'bang' },
      el('h2', { text: 'Best value by category' }),
      el('p', { class: 'sub', text: 'The best per-dollar farm inside each of the six biggest categories by total implied value.' }),
      el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', { class: 'bv-table' },
            el('thead', null, el('tr', null,
              el('th', { scope: 'col', text: 'Category' }),
              el('th', { scope: 'col', text: 'Best farm' }),
              el('th', { scope: 'col', class: 'num', text: 'Implied value' }),
              el('th', { scope: 'col', class: 'num', text: 'Implied range' }),
              el('th', { scope: 'col', class: 'num', text: 'Per $1 farmed' })
            )),
            tbody
          )
        )
      )
    );
  }

  // Widest ranges: where the comparables disagree most. A wide peer range
  // means the point estimate is the middle of a wide argument — the rows
  // where the model is least sure, and where one more peer would move the
  // value the most.
  function widestRanges() {
    var sorted = DATA.rows.slice().sort(function (a, b) {
      var as = a.implied_low_usd > 0 ? a.implied_high_usd / a.implied_low_usd : 1;
      var bs = b.implied_low_usd > 0 ? b.implied_high_usd / b.implied_low_usd : 1;
      return bs - as || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
    }).slice(0, 10);
    var tbody = el('tbody');
    sorted.forEach(function (r) {
      var spread = r.implied_low_usd > 0 ? r.implied_high_usd / r.implied_low_usd : 1;
      tbody.appendChild(el('tr', {
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: '#' + r.rank }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.category || 'Other') + ' · ' + r.multiple_sample + (r.multiple_sample === 1 ? ' live peer' : ' live peers') })
        )),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_low_usd) + ' – ' + fmtUsd(r.implied_high_usd) }),
        el('td', { class: 'num' }, el('b', { text: spread.toFixed(1) + 'x' })),
        el('td', { class: 'num', text: String(r.confidence) })
      ));
    });
    return el('section', { class: 'bang' },
      el('h2', { text: 'Widest ranges — where the comparables disagree most' }),
      el('p', { class: 'sub', text: 'The ten rows whose peer range is widest relative to the point estimate. A wide range is not a bad protocol — it is a thin one, and the value to watch is the range, not the point.' }),
      el('div', { class: 'panel' },
        el('div', { class: 'table-wrap' },
          el('table', { class: 'bv-table' },
            el('thead', null, el('tr', null,
              el('th', { scope: 'col', class: 'num', text: 'Rank' }),
              el('th', { scope: 'col', text: 'Protocol' }),
              el('th', { scope: 'col', class: 'num', text: 'Implied value' }),
              el('th', { scope: 'col', class: 'num', text: 'Implied range' }),
              el('th', { scope: 'col', class: 'num', text: 'Spread' }),
              el('th', { scope: 'col', class: 'num', text: 'Conf.' })
            )),
            tbody
          )
        )
      )
    );
  }

  // ---- Category Explorer: one category, read end to end ----
  // Clicking any category name or badge opens a dedicated view for that
  // category: its aggregate numbers, every protocol in it as bars, and the
  // full sortable table. Every number is the board's own data, read one
  // category at a time — the explorer adds no new data, it reads the data
  // the board already carries, one category at a time.
  function categoryRows(cat) {
    return DATA.rows.filter(function (r) { return (r.category || 'Other') === cat; });
  }
  function medianOf(values) {
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    if (sorted.length === 0) return null;
    var mid = Math.floor(sorted.length / 2);
    if (sorted.length % 2 === 1) return sorted[mid];
    return Math.round((sorted[mid - 1] + sorted[mid]) / 2);
  }
  // The category's aggregates, all computed from its own rows: how many
  // protocols, the total implied value and its share of the board, the
  // median confidence, the best per-dollar farm, the confidence spread, the
  // widest peer range in it, and the multiple that prices it.
  function categoryStats(cat) {
    var list = categoryRows(cat);
    var total = totalImplied(list);
    var boardTotal = totalImplied(DATA.rows);
    var best = null;
    var bestPd = -1;
    var hi = 0, mid = 0, low = 0;
    var widest = null;
    var widestSpread = 1;
    list.forEach(function (r) {
      var pd = perDollar(r);
      if (pd > bestPd) { bestPd = pd; best = r; }
      if (r.confidence >= 90) hi++;
      else if (r.confidence >= 75) mid++;
      else low++;
      var spread = r.implied_low_usd > 0 ? r.implied_high_usd / r.implied_low_usd : 1;
      if (spread > widestSpread) { widestSpread = spread; widest = r; }
    });
    var mult = null;
    (DATA.multiples || []).forEach(function (m) { if (m.category === cat) mult = m; });
    var totalTvl = 0, totalCapital = 0, totalGas = 0, totalCost = 0;
    list.forEach(function (r) {
      totalTvl += r.tvl_usd;
      if (r.farm_budget) { totalCapital += r.farm_budget.capital_usd; totalGas += r.farm_budget.gas_usd; totalCost += r.farm_budget.total_usd; }
    });
    return {
      category: cat,
      count: list.length,
      total: total,
      share: boardTotal > 0 ? total / boardTotal : 0,
      medianConf: medianOf(list.map(function (r) { return r.confidence; })),
      best: best,
      bestPd: bestPd,
      hiConf: hi,
      midConf: mid,
      lowConf: low,
      widest: widest,
      widestSpread: widestSpread,
      multiple: mult,
      totalTvl: totalTvl,
      totalCapital: totalCapital,
      totalGas: totalGas,
      totalCost: totalCost,
      categoryPerDollar: totalCost > 0 ? total / totalCost : 0
    };
  }
  function openExplorer(cat) {
    if (typeof dialog !== 'undefined' && dialog.open) dialog.close();
    state.selected = null;
    state.explorer = cat;
    state.exSort = 'implied';
    state.exDir = -1;
    writeHash();
    render();
    window.scrollTo(0, 0);
  }
  function closeExplorer() {
    state.explorer = null;
    writeHash();
    render();
    window.scrollTo(0, 0);
  }

  // Implied value per protocol, as bars: the shape of the category at a
  // glance — whether one protocol dominates it or the value is spread out.
  // Bars are scaled to the strongest protocol in the category, and selecting
  // one opens its dossier, exactly like a row of the board table.
  function explorerBars(cat) {
    var list = categoryRows(cat).slice().sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); });
    var max = list.length ? list[0].implied_value_usd : 1;
    return el('div', { class: 'ex-bars' }, list.map(function (r) {
      return el('div', {
        class: 'ex-bar-row', tabindex: '0', role: 'button',
        'aria-label': r.name + ', implied value ' + fmtUsd(r.implied_value_usd),
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('span', { class: 'ex-bar-rank num', text: '#' + r.rank }),
        el('span', { class: 'ex-bar-name', text: r.name }),
        el('span', { class: 'ex-bar-track', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(2, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
        el('span', { class: 'ex-bar-val num', text: fmtUsd(r.implied_value_usd) })
      );
    }));
  }
  function exSortHeader(key, label) {
    return el('th', { scope: 'col', class: 'num' },
      el('button', { type: 'button', onclick: function () { if (state.exSort === key) state.exDir = -state.exDir; else { state.exSort = key; state.exDir = -1; } render(); } },
        label,
        state.exSort === key ? el('span', { 'aria-hidden': 'true', text: state.exDir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }
  function explorerRows(cat) {
    var key = state.exSort;
    return categoryRows(cat).slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'multiple') { av = a.base_multiple; bv = b.base_multiple; }
      else if (key === 'confidence') { av = a.confidence; bv = b.confidence; }
      else if (key === 'perDollar') { av = perDollar(a); bv = perDollar(b); }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.exDir;
      if (av > bv) return state.exDir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }
  function explorerTable(cat) {
    var list = explorerRows(cat);
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      tbody.appendChild(el('tr', {
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub', text: (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') + ' · ' + fmtAge(r.age_days) })
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + growthClass, text: growth }),
        el('td', { class: 'num', text: fmtMult(r.base_multiple) }),
        el('td', { class: 'num', text: String(r.confidence) }),
        el('td', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'num' }, el('b', { text: fmtUsd(perDollar(r)) + ' / $1' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap ex-wrap' },
        el('table', { class: 'ex-table' },
          el('caption', { class: 'sub', text: 'All ' + list.length + ' pre-token protocols in ' + cat + ', strongest implied value first. Select a row for its dossier.' }),
          el('thead', null, el('tr', null,
            exSortHeader('implied', 'Rank'),
            exSortHeader('name', 'Protocol'),
            exSortHeader('tvl', 'TVL'),
            exSortHeader('growth', '7d'),
            exSortHeader('multiple', 'Multiple'),
            exSortHeader('confidence', 'Conf.'),
            exSortHeader('implied', 'Implied value'),
            exSortHeader('perDollar', 'Per $1 farmed')
          )),
          tbody
        )
      )
    );
  }
  // The explorer itself: back to the board, the aggregates, the bars and
  // the full table — one category, read end to end.
  function explorerSection(cat) {
    var stats = categoryStats(cat);
    var mult = stats.multiple;
    var top = categoryRows(cat).slice().sort(function (a, b) { return a.rank - b.rank; })[0];
    return el('section', { class: 'explorer' },
      el('button', { class: 'button ex-back', type: 'button', text: '← Back to board', onclick: function () { closeExplorer(); } }),
      el('h2', { text: cat + ' — Category Explorer' }),
      el('p', { class: 'sub', text: stats.count + ' pre-token protocol' + (stats.count === 1 ? '' : 's') + ' in this category, ' + Math.round(stats.share * 100) + '% of the board’s total implied value. Every number here is the board’s own data, read one category at a time.' }),
      el('div', { class: 'ex-facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Protocols' }), el('b', { text: String(stats.count) })),
        el('div', { class: 'fact' }, el('span', { text: 'Total implied value' }), el('b', { text: fmtUsd(stats.total) })),
        el('div', { class: 'fact' }, el('span', { text: 'Median confidence' }), el('b', { text: (stats.medianConf === null ? 'n/a' : stats.medianConf + ' / 100') })),
        el('div', { class: 'fact' }, el('span', { text: 'Best value in category' }), el('b', { text: stats.best ? fmtUsd(stats.bestPd) + ' / $1' : 'n/a' })),
        el('div', { class: 'fact' }, el('span', { text: 'Category multiple' }), el('b', { text: mult ? fmtMult(mult.multiple) + ' · ' + mult.sample + (mult.sample === 1 ? ' live peer' : ' live peers') : 'n/a' })),
        el('div', { class: 'fact' }, el('span', { text: 'Share of board total' }), el('b', { text: Math.round(stats.share * 100) + '%' }))
      ),
      el('p', { class: 'sub', text: (stats.best ? 'Best value is ' + stats.best.name + ' at ' + fmtUsd(stats.bestPd) + ' implied per $1 farmed. ' : '') + 'Confidence runs ' + stats.hiConf + ' at 90 or above, ' + stats.midConf + ' between 75 and 89, and ' + stats.lowConf + ' below 75' + (stats.widest ? ' — the widest peer range is ' + stats.widest.name + ' at ' + stats.widestSpread.toFixed(1) + 'x.' : '.') }),
      el('h3', { text: 'Farming this category — what the whole category costs' }),
      el('p', { class: 'sub', text: 'Farming every protocol in the category, one position each, at the plan’s own sizes. The category total is the sum of the farm budgets, not a bulk discount — each farm is its own wallet, its own steps, its own hold.' }),
      el('div', { class: 'table-wrap' },
        el('table', { class: 'dos-table' },
          el('tbody', null, [
            el('tr', null, el('td', { text: 'Total TVL in category' }), el('td', { class: 'num', text: fmtUsd(stats.totalTvl) }), el('td', { class: 'sub', text: 'value locked across its ' + stats.count + ' protocols' })),
            el('tr', null, el('td', { text: 'Total capital to farm it all' }), el('td', { class: 'num', text: '$' + stats.totalCapital }), el('td', { class: 'sub', text: 'the plan’s capital, one farm each' })),
            el('tr', null, el('td', { text: 'Total gas, all farms' }), el('td', { class: 'num', text: '≈ $' + stats.totalGas }), el('td', { class: 'sub', text: 'every step of every farm, at the plan’s own gas' })),
            el('tr', null, el('td', { text: 'Total to farm the category' }), el('td', { class: 'num', text: '≈ $' + stats.totalCost }), el('td', { class: 'sub', text: 'capital plus gas, the whole category' })),
            el('tr', null, el('td', { text: 'Implied per $1, whole category' }), el('td', { class: 'num', text: fmtUsd(stats.categoryPerDollar) + ' / $1' }), el('td', { class: 'sub', text: 'the category total divided by the category farm total' }))
          ])
        )
      ),
      el('p', { class: 'sub', text: 'A category is not a basket: the farms are separate positions, each with its own risk factors and its own hold. Farm the best rows first, not the whole list at once.' }),
      el('h3', { text: 'Implied value per protocol — the shape of the category' }),
      el('p', { class: 'sub', text: 'Bars are scaled to the strongest protocol in this category' + (top ? ', ' + top.name + ' at ' + fmtUsd(top.implied_value_usd) + '.' : '.') + ' A category where one bar dwarfs the rest is priced by one name; a flat row of bars is priced by the crowd. Select a bar for its dossier.' }),
      explorerBars(cat),
      el('h3', { text: 'All protocols in ' + cat }),
      explorerTable(cat),
      el('p', { class: 'note', text: 'The explorer adds no new data: the aggregates, the bars and the table are the same rows, the same multiples and the same farm budgets the board already carries, read one category at a time. Select a row for its dossier.' })
    );
  }

  // ---- Farm plan: the same derivation main.ts writes to board.json ----
  // Category family, chains, TVL and age decide the action, the capital, the
  // hold and every cost and time. No name is special-cased.
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function capitalFor(p) {
    if (p.tvl_usd >= 5e9) return 250;
    if (p.tvl_usd >= 1e9) return 150;
    if (p.tvl_usd >= 1e8) return 100;
    return 50;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }
  function familyOf(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'lending';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0 || c.indexOf('liquidity manager') >= 0) return 'dex';
    if (c.indexOf('bridge') >= 0) return 'bridge';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'staking';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('options') >= 0 || c.indexOf('basis') >= 0) return 'perps';
    if (c.indexOf('prediction') >= 0) return 'prediction';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('risk') >= 0) return 'curator';
    if (c.indexOf('stable') >= 0) return 'stable';
    if (c.indexOf('rwa') >= 0) return 'rwa';
    if (c.indexOf('insurance') >= 0) return 'insurance';
    if (c.indexOf('payment') >= 0) return 'payments';
    if (c === 'chain') return 'chain';
    return 'default';
  }
  function coreAction(f, p, capital, chain) {
    var name = p.name;
    if (f === 'lending') return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' as a lender and keep the supply position open.';
    if (f === 'dex') return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' in a balanced pair and keep the position open.';
    if (f === 'bridge') return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ', then use the bridged funds inside its app instead of bridging straight back.';
    if (f === 'staking') return 'Stake $' + capital + " of the chain's staking asset through " + name + ' on ' + chain + ' and keep the receipt token in the same wallet.';
    if (f === 'perps') return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedged position with low leverage.';
    if (f === 'prediction') return 'Fund $' + capital + ' on ' + name + ' and place one small position on a market you have actually read.';
    if (f === 'curator') return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the vault shares in the farming wallet.';
    if (f === 'stable') return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + ' and hold it in the farming wallet.';
    if (f === 'rwa') return 'Mint $' + capital + ' of the yield-bearing asset through ' + name + ' on ' + chain + ' and hold it to accrue yield.';
    if (f === 'insurance') return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy active in the farming wallet.';
    if (f === 'payments') return 'Route $' + capital + ' of payments through ' + name + ' on ' + chain + ' for a real purchase or transfer you already need.';
    if (f === 'chain') return 'Use $' + capital + ' on ' + name + ' itself: fund the wallet, pay for one real transaction, and keep the balance on the chain.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function secondAction(f, p, capital, chain) {
    var name = p.name;
    if (f === 'lending') return 'Borrow a small amount against the supply, about $' + Math.round(capital / 4) + ' of USDC, then repay it in full within the week.';
    if (f === 'dex') return 'Swap a small amount, about $' + Math.round(capital / 5) + ", through " + name + "'s own router on " + chain + ' instead of another exchange.';
    if (f === 'bridge') return 'Bridge a second, smaller amount back or onward through ' + name + ' a week later, so the wallet shows repeat use.';
    if (f === 'staking') return 'Delegate or restake the receipt token once more through ' + name + ' so the position compounds instead of sitting idle.';
    if (f === 'perps') return 'Close the first position, then open a second one in the opposite direction with the same small size to show real trading.';
    if (f === 'prediction') return 'Place a second position on a different market on ' + name + ', sized smaller than the first, and let it resolve.';
    if (f === 'curator') return 'Deposit a second, smaller tranche into a different ' + name + ' vault on ' + chain + ' to show you use more than one strategy.';
    if (f === 'stable') return 'Swap a small part of the stable balance through ' + name + ' on ' + chain + ' and return it, to show the asset actually moves.';
    if (f === 'rwa') return 'Reinvest the first yield payout into the same ' + name + ' asset on ' + chain + ' instead of withdrawing it.';
    if (f === 'insurance') return 'Renew or top up the cover by a small amount on ' + name + ' so the policy spans a second period.';
    if (f === 'payments') return 'Make a second payment through ' + name + ' on ' + chain + ' a week later, for a different recipient or purpose.';
    if (f === 'chain') return 'Use a second app built on ' + name + ' with a small amount, so the wallet is active on the chain beyond one transfer.';
    return 'Use a second feature of ' + name + ' on ' + chain + ' once, such as a swap, a vote or a second deposit, with a small amount.';
  }
  function weeklyAction(f, p) {
    var name = p.name;
    if (f === 'lending') return 'Each week, adjust the supply or borrow on ' + name + ' slightly and check the interest the position earned.';
    if (f === 'dex') return 'Each week, rebalance the pool position on ' + name + ' or claim the fees it earned, and keep the liquidity in place.';
    if (f === 'bridge') return 'Each week, move a small amount through ' + name + ' for a real need instead of one large bridge and nothing after.';
    if (f === 'staking') return 'Each week, check the staking rewards on ' + name + ' and restake them instead of claiming them to an exchange.';
    if (f === 'perps') return 'Each week, open and close one small trade on ' + name + ' with the same low size, and never raise the leverage.';
    if (f === 'prediction') return 'Each week, resolve or settle one market position on ' + name + ' and place one fresh, small position.';
    if (f === 'curator') return 'Each week, check the vault performance on ' + name + ' and add a small top-up only when the strategy still fits.';
    if (f === 'stable') return 'Each week, check the peg and the yield on ' + name + ' and keep the stable balance in the farming wallet.';
    if (f === 'rwa') return 'Each week, check the yield accrued on the ' + name + ' asset and keep the position compounding.';
    if (f === 'insurance') return 'Each week, check that the ' + name + ' policy is still active and note its expiry date in the farm log.';
    if (f === 'payments') return 'Each week, route one real payment through ' + name + ' rather than batching everything into a single day.';
    if (f === 'chain') return 'Each week, make one real transaction on ' + name + ' so the wallet stays active across snapshots.';
    return 'Each week, make one qualifying action on ' + name + ', such as a deposit, a swap or a vote.';
  }
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }
  function farmSteps(p) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(p.age_days);
    var f = familyOf(p);
    var gas = capital >= 150 ? 8 : 4;
    // Risk steps, right after the safety step and before any capital moves:
    // a TVL that fell more than 10% in 7 days, or a confidence under 70.
    var riskSteps = [];
    if (p.change_7d !== null && p.change_7d !== undefined && p.change_7d < -10) {
      riskSteps.push({ text: 'TVL fell ' + Math.abs(p.change_7d).toFixed(1) + '% in the last 7 days — farm with half the usual capital and re-check the 7-day change weekly before adding more.', cost: 'about $' + Math.round(capital / 2) + ' of capital to start', time: '5 minutes to check, weekly' });
    }
    if (p.confidence !== null && p.confidence !== undefined && p.confidence < 70) {
      riskSteps.push({ text: 'Confidence is ' + p.confidence + ' out of 100 — the multiple is mostly borrowed from the global median, so keep this farm small and verify the protocol on its own page before committing capital.', cost: 'no fee to check', time: '10 minutes' });
    }
    return [
      { text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.', cost: 'under $3 of gas for the first transaction', time: '5 minutes' }
    ].concat(riskSteps, [
      { text: coreAction(f, p, capital, chain), cost: '$' + capital + ' of capital and about $' + gas + ' of gas', time: '15 minutes to set up' },
      { text: secondAction(f, p, capital, chain), cost: 'about $' + Math.max(2, Math.round(capital / 20)) + ' of gas', time: '10 minutes' },
      { text: weeklyAction(f, p), cost: 'about $2 of gas a week', time: '10 minutes a week' },
      { text: "Open the protocol's own points, governance or rewards page and vote or verify the position once, so the wallet is linked to its activity.", cost: 'no fee to check, about $1 of gas to vote', time: '10 minutes' },
      { text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.', cost: 'the $' + capital + ' stays in the position', time: hold + ' days' },
      { text: 'Before you withdraw, check the points page and claim only from the link the protocol itself publishes, then write the wallet, dates and every transaction in a farm log.', cost: 'no fee to check, and never pay to claim', time: '15 minutes' }
    ]).map(stepText);
  }

  // ---- State from the hash: #p=<slug> opens a detail, #category=<name> filters ----
  function readHash() {
    var hash = window.location.hash.replace(/^#/, '');
    if (!hash) return;
    var params = new URLSearchParams(hash);
    if (params.get('q')) state.q = params.get('q');
    if (params.get('p')) state.selected = params.get('p');
    if (params.get('category')) state.category = params.get('category');
    if (params.get('explorer')) state.explorer = params.get('explorer');
    if (params.get('tab') === 'live') state.tab = 'live';
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
    if (state.explorer) params.set('explorer', state.explorer);
    if (state.tab === 'live') params.set('tab', 'live');
    if (state.selected) params.set('p', state.selected);
    var next = params.toString();
    if (next) window.history.replaceState(null, '', '#' + next);
    else window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function totalImplied(list) { return list.reduce(function (s, r) { return s + r.implied_value_usd; }, 0); }
  function topCategory() {
    var byCat = {};
    DATA.rows.forEach(function (r) {
      var c = r.category || 'Other';
      byCat[c] = (byCat[c] || 0) + r.implied_value_usd;
    });
    var best = null, bestVal = -1;
    Object.keys(byCat).forEach(function (c) { if (byCat[c] > bestVal) { best = c; bestVal = byCat[c]; } });
    return { name: best, value: bestVal, byCat: byCat };
  }

  function rows() {
    var q = state.q.trim().toLowerCase();
    return DATA.rows.filter(function (r) {
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.hiConf && r.confidence < 75) return false;
      if (!q) return true;
      var hay = [r.name, r.slug, r.category, (r.chains || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  function sortedRows(list) {
    var key = state.sort;
    return list.slice().sort(function (a, b) {
      var av, bv;
      if (key === 'name') { av = a.name.toLowerCase(); bv = b.name.toLowerCase(); }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -Infinity : a.change_7d; bv = b.change_7d === null ? -Infinity : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? Infinity : a.age_days; bv = b.age_days === null ? Infinity : b.age_days; }
      else if (key === 'multiple') { av = a.base_multiple; bv = b.base_multiple; }
      else if (key === 'confidence') { av = a.confidence; bv = b.confidence; }
      else { av = a.implied_value_usd; bv = b.implied_value_usd; }
      if (av < bv) return -state.dir;
      if (av > bv) return state.dir;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  }

  function header() {
    return el('header', { class: 'top' },
      el('div', { class: 'brand' }, el('span', { class: 'mark' }), el('span', { class: 'brand-name', text: 'Token Radar' })),
      el('div', { class: 'top-meta' },
        el('span', null, 'Snapshot ', el('b', { text: DATA.as_of })),
        el('span', null, 'DefiLlama protocol index'),
        el('span', null, el('b', { text: DATA.model_version }), ' model')
      )
    );
  }

  function lede() {
    var top = topCategory();
    return el('section', { class: 'lede' },
      el('div', null,
        el('h1', { text: DATA.watchlist_size + ' watchlist protocols, ranked by implied value' }),
        el('p', null,
          'The watchlist is the floor: every protocol with at least ', el('b', { text: '$' + Math.round(DATA.floor_usd / 1e6) + 'M' }),
          ' of TVL and no token on record. The early radar adds ', el('b', { text: String(DATA.early_size) }),
          ' pre-token protocols below that floor, priced from the same live-token comparables. ',
          'Implied value is a model, not a promise — and never a claim that a token will launch.'
        )
      ),
      el('div', { class: 'facts' },
        el('div', { class: 'fact' }, el('span', { text: 'Watchlist covered' }), el('b', { text: DATA.watchlist_size + ' / ' + DATA.watchlist_size })),
        el('div', { class: 'fact' }, el('span', { text: 'Pre-token rows scored' }), el('b', { text: String(DATA.board_size) })),
        el('div', { class: 'fact' }, el('span', { text: 'Total implied value' }), el('b', { text: fmtUsd(totalImplied(DATA.rows)) })),
        el('div', { class: 'fact' }, el('span', { text: 'Top category by implied value' }), el('b', { text: (top.name || '—') + ' · ' + fmtUsd(top.value) })),
        el('div', { class: 'fact' }, el('span', { text: 'Global comparable multiple' }), el('b', { text: fmtMult(DATA.global_multiple) })),
        el('div', { class: 'fact' }, el('span', { text: 'Live-token protocols set aside' }), el('b', { text: String(DATA.live_size) }))
      )
    );
  }

  function spotlight() {
    var top10 = DATA.rows.slice().sort(function (a, b) { return a.rank - b.rank; }).slice(0, 10);
    return el('section', { class: 'spot' },
      el('h2', { text: 'Spotlight — the Top 10 to farm first' }),
      el('div', { class: 'spot-grid' }, top10.map(function (r) {
        var perDollar = r.farm_budget && r.farm_budget.total_usd > 0 ? r.implied_value_usd / r.farm_budget.total_usd : 0;
        return el('button', { class: 'spot-card', type: 'button', onclick: function () { openDetail(r.slug); } },
          el('span', { class: 'rank' + (r.rank <= 3 ? ' r' + r.rank : ''), text: '#' + r.rank }),
          el('span', { class: 'nm', text: r.name }),
          el('span', { class: 'cat', text: (r.category || 'Other') + ' · ' + fmtAge(r.age_days) }),
          el('span', { class: 'val', text: fmtUsd(r.implied_value_usd) }),
          el('span', { class: 'tvl', text: 'TVL ' + fmtUsd(r.tvl_usd) + ' · ' + fmtMult(r.base_multiple) }),
          el('span', { class: 'tvl', text: '≈ ' + fmtUsd(perDollar) + ' implied per $1 farmed' })
        );
      }))
    );
  }

  // The old Top-5 strip is replaced by bestValueTable (the full ranking) and
  // bestValueByCategory, defined with the dossier code above.

  function catChips() {
    var top = topCategory().byCat;
    var cats = Object.keys(top).sort(function (a, b) { return top[b] - top[a]; }).slice(0, 6);
    return el('div', { class: 'cats' }, cats.map(function (c) {
      return el('button', {
        class: 'cat-chip', type: 'button',
        'aria-pressed': state.explorer === c ? 'true' : 'false',
        onclick: function () { openExplorer(c); }
      }, c + ' ', el('b', { text: fmtUsd(top[c]) }));
    }));
  }

  function controls() {
    var categories = Array.from(new Set(DATA.rows.map(function (r) { return r.category || 'Other'; }))).sort();
    var search = el('input', { type: 'search', id: 'q', placeholder: 'Search name, category or chain', value: state.q, 'aria-label': 'Search the board' });
    search.addEventListener('input', function () { state.q = search.value; writeHash(); render(); });
    var select = el('select', { id: 'category', 'aria-label': 'Filter by category' },
      el('option', { value: 'all', text: 'All categories' }),
      categories.map(function (c) { return el('option', { value: c, text: c, selected: c === state.category ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { state.category = select.value; writeHash(); render(); });
    var pre = el('button', { type: 'button', 'aria-pressed': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token', onclick: function () { state.tab = 'pre-token'; render(); } });
    var live = el('button', { type: 'button', 'aria-pressed': state.tab === 'live' ? 'true' : 'false', text: 'Live token', onclick: function () { state.tab = 'live'; render(); } });
    var hiConf = el('input', { type: 'checkbox', id: 'hi-conf', checked: state.hiConf ? 'checked' : null, 'aria-label': 'High confidence only' });
    hiConf.addEventListener('change', function () { state.hiConf = hiConf.checked; render(); });
    return el('div', { class: 'controls' },
      el('div', { class: 'field' }, el('label', { for: 'q', text: 'Search' }), search),
      el('div', { class: 'field' }, el('label', { for: 'category', text: 'Category' }), select),
      el('div', { class: 'field' }, el('span', { class: 'sub', text: 'Token status' }), el('div', { class: 'tabs' }, pre, live)),
      el('label', { class: 'check', for: 'hi-conf' }, hiConf, ' High confidence only (≥ 75)'),
      el('span', { class: 'count', text: state.tab === 'pre-token' ? rows().length + ' rows shown' : DATA.live.length + ' live-token protocols' })
    );
  }

  function sortHeader(key, label) {
    return el('th', { scope: 'col' },
      el('button', { type: 'button', onclick: function () { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = -1; } render(); } },
        label,
        state.sort === key ? el('span', { 'aria-hidden': 'true', text: state.dir < 0 ? ' v' : ' ^' }) : null
      )
    );
  }

  function boardTable() {
    var list = sortedRows(rows());
    if (list.length === 0) {
      return el('div', { class: 'panel' }, el('div', { class: 'empty' },
        el('h2', { text: 'No protocol matches that filter' }),
        el('p', { text: 'Clear the search or pick another category to see the board again.' }),
        el('button', { class: 'button primary', type: 'button', text: 'Clear filters', onclick: function () { state.q = ''; state.category = 'all'; state.hiConf = false; writeHash(); render(); } })
      ));
    }
    var max = Math.max.apply(null, list.map(function (r) { return r.implied_value_usd; })) || 1;
    var tbody = el('tbody');
    list.forEach(function (r) {
      var growth = r.change_7d === null ? 'n/a' : fmtPct(r.change_7d);
      var growthClass = r.change_7d === null ? '' : r.change_7d >= 0 ? 'pos' : 'neg';
      var tr = el('tr', {
        'data-selected': state.selected === r.slug ? 'true' : 'false',
        tabindex: '0',
        onclick: function () { openDetail(r.slug); },
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDetail(r.slug); } }
      },
        el('td', { class: 'num', text: String(r.rank) }),
        el('td', null, el('div', { class: 'name' },
          el('b', { text: r.name }),
          el('span', { class: 'sub' },
            el('button', { class: 'cat-link', type: 'button', onclick: function (e) { e.stopPropagation(); openExplorer(r.category || 'Other'); }, onkeydown: function (e) { e.stopPropagation(); } }, r.category || 'Other'),
            ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain')
          )
        )),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num' }, el('div', { class: 'mom' },
          el('span', { class: 'mom-bar ' + growthClass, 'aria-hidden': 'true' }, el('i', { style: 'width:' + (r.change_7d === null ? 0 : Math.min(100, Math.round(Math.abs(r.change_7d) / 120 * 100))) + '%' })),
          el('span', { class: growthClass, text: growth })
        )),
        el('td', { class: 'num', text: fmtAge(r.age_days) }),
        el('td', { class: 'num', text: fmtMult(r.base_multiple) }),
        el('td', { class: 'num', text: String(r.confidence) }),
        el('td', null, el('div', { class: 'implied' },
          el('div', { class: 'bar', 'aria-hidden': 'true' }, el('i', { style: 'width:' + Math.max(3, Math.round((r.implied_value_usd / max) * 100)) + '%' })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) })
        )),
        el('td', null, el('span', { class: 'status', text: 'no token' }))
      );
      tbody.appendChild(tr);
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Pre-token protocols, strongest implied value first. Select a row for its model and farm plan.' }),
          el('thead', null, el('tr', null,
            sortHeader('implied', 'Rank'),
            sortHeader('name', 'Protocol'),
            sortHeader('tvl', 'TVL'),
            sortHeader('growth', '7d'),
            sortHeader('age', 'Age'),
            sortHeader('multiple', 'Multiple'),
            sortHeader('confidence', 'Conf.'),
            sortHeader('implied', 'Implied value'),
            el('th', { scope: 'col', text: 'Token' })
          )),
          tbody
        )
      )
    );
  }

  function liveTable() {
    var tbody = el('tbody');
    DATA.live.forEach(function (r) {
      tbody.appendChild(el('tr', null,
        el('td', { class: 'num', text: 'live' }),
        el('td', null, el('div', { class: 'name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') }))),
        el('td', { class: 'num', text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'num ' + (r.change_7d !== null && r.change_7d >= 0 ? 'pos' : 'neg'), text: fmtPct(r.change_7d) }),
        el('td', { class: 'num', text: fmtUsd(r.mcap_usd) }),
        el('td', null, el('span', { class: 'status live', text: 'already trades' }))
      ));
    });
    return el('div', { class: 'panel' },
      el('div', { class: 'table-wrap' },
        el('table', null,
          el('caption', { class: 'sub', text: 'Token live: these protocols already trade, so their market cap is a fact, not a model. They are set aside from the pre-token ranking — and they are the comparables that price it.' }),
          el('thead', null, el('tr', null, el('th', { scope: 'col', text: 'Status' }), el('th', { scope: 'col', text: 'Protocol' }), el('th', { scope: 'col', text: 'TVL' }), el('th', { scope: 'col', text: '7d' }), el('th', { scope: 'col', text: 'Market cap' }), el('th', { scope: 'col', text: 'Token' }))),
          tbody
        )
      )
    );
  }

  function multiplesTable() {
    var rows = (DATA.multiples || []).slice().sort(function (a, b) { return b.multiple - a.multiple || (a.category < b.category ? -1 : 1); });
    var tbody = el('tbody');
    rows.forEach(function (m) {
      var range = (m.p25 === null || m.p25 === undefined || m.p75 === null || m.p75 === undefined)
        ? el('span', { class: 'sub', text: 'no live peers' })
        : el('div', { class: 'range-bar', title: 'Peer mcap/TVL from ' + fmtMult(m.p25) + ' to ' + fmtMult(m.p75) },
          el('i', { style: 'left:' + (m.p25 * 100).toFixed(1) + '%;width:' + Math.max(2, (m.p75 - m.p25) * 100).toFixed(1) + '%' }),
          m.median === null || m.median === undefined ? null : el('b', { style: 'left:' + (m.median * 100).toFixed(1) + '%' }));
      var source = m.fallback
        ? 'global median — no live peers'
        : 'category median · ' + Math.round((m.shrink || 0) * 100) + '% toward global';
      tbody.appendChild(el('tr', null,
        el('td', null, el('button', { class: 'cat-link', type: 'button', onclick: function () { openExplorer(m.category); } }, m.category)),
        el('td', { class: 'num', text: fmtMult(m.multiple) }),
        el('td', { class: 'num', text: String(m.sample) }),
        el('td', null, range),
        el('td', { class: 'sub', text: source })
      ));
    });
    return el('div', { class: 'mult-wrap' },
      el('table', { class: 'mult-table' },
        el('thead', null, el('tr', null,
          el('th', { scope: 'col', text: 'Category' }),
          el('th', { scope: 'col', class: 'num', text: 'Multiple' }),
          el('th', { scope: 'col', class: 'num', text: 'Live peers' }),
          el('th', { scope: 'col', text: 'Peer range (p25–p75)' }),
          el('th', { scope: 'col', text: 'Source' })
        )),
        tbody
      )
    );
  }

  function modelPanel() {
    var m = DATA.model;
    return el('section', { class: 'panel model' },
      el('h2', { text: 'How implied value is computed — model ' + DATA.model_version }),
      el('p', { class: 'sub', text: 'One function scores every row. No protocol name is special-cased, and no row is hand-picked.' }),
      el('div', { class: 'formula' },
        el('div', null, el('b', { text: 'implied = round( tvl_usd x multiple(category) x growthMult x maturityMult x riskMult )' })),
        el('div', { text: 'multiple(category) = (n x category median + ' + m.shrink_k + ' x global median) / (n + ' + m.shrink_k + '), clamped to [' + m.multiple_min + ', ' + m.multiple_max + '] — the category median shrunk toward the global median ' + fmtMult(DATA.global_multiple) + '. A category with no live peer is priced on the global median; with ' + m.shrink_k + ' peers, half on its own median and half on the global one.' }),
        el('div', { text: 'implied range = the same shrink blend applied to the category p25 and p75 peer ratios (toward the global p25 ' + fmtMult(DATA.global_p25 === null || DATA.global_p25 === undefined ? DATA.global_multiple : DATA.global_p25) + ' and p75 ' + fmtMult(DATA.global_p75 === null || DATA.global_p75 === undefined ? DATA.global_multiple : DATA.global_p75) + '), so the range is the spread the comparables actually support.' }),
        el('div', { text: 'growthMult = 1 + clamp(change_7d, ' + m.growth_floor + ', ' + m.growth_cap + ') / 100 x ' + m.momentum_up + ' when rising, x ' + m.momentum_down + ' when falling — momentum is asymmetric: a shrinking TVL discounts harder.' }),
        el('div', { text: 'maturityMult = ' + m.maturity_floor + ' + min(age_days, ' + m.maturity_days + ') / ' + m.maturity_days + ' x ' + m.maturity_range + '   (unknown age: ' + m.unknown_age_days + ' days)' }),
        el('div', { text: 'riskMult = 1 - (1 - ' + m.fallback_haircut + ') x shrink, where shrink = ' + m.shrink_k + ' / (n + ' + m.shrink_k + ') is the share of the multiple borrowed from the global median; then x ' + m.unknown_age_haircut + ' when age is unknown, x ' + m.missing_growth_haircut + ' when the 7-day change is missing — floored at ' + m.risk_floor + '.' }),
        el('div', { text: 'confidence = 100 - round(25 x shrink) - 15 (unknown age) - 10 (missing 7-day change). The multiple’s penalty is proportional to how much of it is borrowed, not a flat 25 for any thin category.' })
      ),
      el('h3', { text: 'Comparable multiples by category' }),
      multiplesTable(),
      el('p', { class: 'note' },
        el('b', { text: 'Why medians. ' }),
        'A few live tokens trade at extreme mcap/TVL ratios; a mean would let one outlier price a whole category. The median is the typical live protocol. ',
        el('b', { text: 'Why the clamp. ' }),
        'Above 1.00x, a launch would be worth more than the value locked in the protocol — no comparable supports that. ',
        el('b', { text: 'Why shrink. ' }),
        'Most categories have too few live peers to price from on their own, and a hard cutoff would price a category with two peers exactly like one with none. The shrink keeps what a thin category’s peers say, weighted by how many of them there are, and the table shows the weight beside every multiple. ',
        el('b', { text: 'Floor and early rows. ' }),
        'The watchlist (TVL at or above $' + Math.round(DATA.floor_usd / 1e6) + 'M, no token on record, not a wrapped, staked or bridged product) is the floor; the early radar adds ' + DATA.early_size + ' pre-token protocols below it by TVL, held to the same rule — a bridge, a liquid-staking receipt or any other wrapped or staked product of a token that already trades is set aside, never ranked as a launch. ',
        el('b', { text: 'Live tokens. ' }),
        'Protocols whose token already trades are set aside with their market caps and never ranked — they are the comparables, not the candidates. “No token” always means “no token on record”. ',
        el('b', { text: 'Confidence and peer range. ' }),
        'Every row carries a confidence score out of 100: a row priced from many of its own live peers, with a known age and a known 7-day change, scores near 100; the multiple’s penalty is round(25 x shrink) — the share of the multiple borrowed from the global median — an unknown age costs 15, a missing 7-day change 10. The multiples table shows each category’s peer range (p25–p75) with the raw median marked, so the spread behind every multiple is visible.'
      ),
      el('p', { class: 'note' },
        el('b', { text: 'How to read a dossier. ' }),
        'Select any row and the drawer opens its dossier: the verdict in plain sentences, what to watch next, the risk factors with an action each, the farm sizing, what the value would be if the inputs moved, the category’s pricing, and the row’s peers in its own category. Every line of it is computed from the row and the multiples table — the dossier adds no new data, it reads the data the board already carries, end to end. ',
        el('b', { text: 'Sensitivity. ' }),
        'Each sensitivity is the same arithmetic with one input moved — TVL up or down a tenth, the 7-day change at plus or minus ten percent, or the raw category median with no shrink — so it shows which input the value is most exposed to, not a forecast. ',
        el('b', { text: 'Best value. ' }),
        'The full ranking divides every row’s implied value by its whole farm budget, so a small farm on a big-value protocol is not hidden behind the ranking by absolute value. Best value by category does the same inside each of the six biggest categories by total implied value. ',
        el('b', { text: 'Category Explorer. ' }),
        'Any category name or badge on the board opens its explorer: the category’s aggregates, every protocol in it as bars, and the full sortable table — the same board data, read one category at a time.'
      )
    );
  }

  var dialog = el('dialog', { class: 'detail', id: 'detail', 'aria-labelledby': 'detail-title' });
  dialog.addEventListener('close', function () { state.selected = null; writeHash(); });

  function multipleRowFor(row) {
    var found = null;
    (DATA.multiples || []).forEach(function (m) { if (m.category === (row.category || 'Other')) found = m; });
    return found;
  }

  // ---- Compare two protocols, side by side, from the Top 20 ----
  var compareSlug = null;
  function compareSection(row) {
    var top = DATA.rows.slice().sort(function (a, b) { return a.rank - b.rank; }).slice(0, 20).filter(function (r) { return r.slug !== row.slug; });
    var select = el('select', { 'aria-label': 'Compare with another protocol' },
      el('option', { value: '', text: 'Pick a protocol to compare…' }),
      top.map(function (r) { return el('option', { value: r.slug, text: '#' + r.rank + ' ' + r.name, selected: compareSlug === r.slug ? 'selected' : null }); })
    );
    select.addEventListener('change', function () { compareSlug = select.value || null; openDetail(row.slug); });
    var section = el('section', { class: 'detail-section' },
      el('h3', { text: 'Compare — two protocols, side by side' }),
      el('div', { class: 'field' }, select)
    );
    if (compareSlug) {
      var other = DATA.rows.filter(function (r) { return r.slug === compareSlug; })[0];
      if (other) {
        var cmpRows = [
          ['Implied value', fmtUsd(row.implied_value_usd), fmtUsd(other.implied_value_usd)],
          ['Implied range', fmtUsd(row.implied_low_usd) + ' – ' + fmtUsd(row.implied_high_usd), fmtUsd(other.implied_low_usd) + ' – ' + fmtUsd(other.implied_high_usd)],
          ['TVL', fmtUsd(row.tvl_usd), fmtUsd(other.tvl_usd)],
          ['Category multiple', fmtMult(row.base_multiple), fmtMult(other.base_multiple)],
          ['7-day change', fmtPct(row.change_7d), fmtPct(other.change_7d)],
          ['Growth multiplier', String(row.growth_multiplier), String(other.growth_multiplier)],
          ['Maturity multiplier', String(row.maturity_multiplier), String(other.maturity_multiplier)],
          ['Risk multiplier', String(row.risk_multiplier), String(other.risk_multiplier)],
          ['Confidence', row.confidence + ' / 100', other.confidence + ' / 100'],
          ['Farm total', row.farm_budget ? '≈ $' + row.farm_budget.total_usd : 'n/a', other.farm_budget ? '≈ $' + other.farm_budget.total_usd : 'n/a']
        ];
        var tbody = el('tbody');
        cmpRows.forEach(function (c) {
          tbody.appendChild(el('tr', null, el('td', { text: c[0] }), el('td', { class: 'num', text: c[1] }), el('td', { class: 'num', text: c[2] })));
        });
        section.appendChild(el('div', { class: 'table-wrap' },
          el('table', { class: 'cmp-table' },
            el('thead', null, el('tr', null, el('th', { scope: 'col', text: '' }), el('th', { scope: 'col', text: row.name }), el('th', { scope: 'col', text: other.name }))),
            tbody
          )
        ));
        section.appendChild(el('button', { class: 'button', type: 'button', text: 'Clear comparison', onclick: function () { compareSlug = null; openDetail(row.slug); } }));
      }
    }
    return section;
  }

  function openDetail(slug) {
    var row = DATA.rows.filter(function (r) { return r.slug === slug; })[0];
    if (!row) return;
    if (state.selected !== slug) compareSlug = null;
    state.selected = slug;
    writeHash();
    dialog.textContent = '';
    var steps = farmSteps(row);
    var recomputed = impliedOf(row, DATA.model);
    var range = impliedRangeOf(row, DATA.model);
    var mult = multipleRowFor(row);
    var shrinkPct = Math.round(modelFactors(row, DATA.model).shrink * 100);
    var rangeOk = Math.abs(range.low - row.implied_low_usd) <= 1 && Math.abs(range.high - row.implied_high_usd) <= 1;
    dialog.appendChild(el('div', { class: 'detail-head' },
      el('div', null,
        el('span', { class: 'brand-name', text: 'Rank ' + row.rank + ' of ' + DATA.board_size }),
        el('h2', { id: 'detail-title', text: row.name }),
        el('p', { class: 'sub', text: (row.category || 'Other') + ' on ' + (row.chains && row.chains.length ? row.chains.join(', ') : 'an unnamed chain') })
      ),
      el('button', { class: 'close', type: 'button', 'aria-label': 'Close details', text: 'Close', onclick: function () { dialog.close(); } })
    ));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Implied value — model breakdown' }),
      el('div', { class: 'equation' },
        el('div', null, el('span', { text: 'TVL' }), el('b', { class: 'num', text: fmtUsd(row.tvl_usd) })),
        el('div', null, el('span', { text: 'Category multiple (' + (row.category || 'Other') + ')' }), el('b', { class: 'num', text: fmtMult(row.base_multiple) })),
        el('div', null, el('span', { text: 'Comparable peers' }), el('b', { class: 'num', text: mult ? (mult.sample + (mult.fallback ? ' — priced on the global median' : (mult.sample === 1 ? ' live peer · ' : ' live peers · ') + shrinkPct + '% toward global')) : String(row.multiple_sample) })),
        el('div', null, el('span', { text: 'Seven-day growth' }), el('b', { class: 'num', text: fmtPct(row.change_7d) })),
        el('div', null, el('span', { text: 'Growth multiplier' }), el('b', { class: 'num', text: String(row.growth_multiplier) })),
        el('div', null, el('span', { text: 'Age with no token' }), el('b', { class: 'num', text: fmtAge(row.age_days) })),
        el('div', null, el('span', { text: 'Maturity multiplier' }), el('b', { class: 'num', text: String(row.maturity_multiplier) })),
        el('div', null, el('span', { text: 'Risk multiplier' }), el('b', { class: 'num', text: String(row.risk_multiplier) })),
        el('div', null, el('span', { text: 'Confidence' }), el('b', { class: 'num', text: row.confidence + ' / 100' })),
        el('div', null, el('span', { text: 'Implied value' }), el('b', { class: 'num', text: fmtUsd(row.implied_value_usd) })),
        el('div', null, el('span', { text: 'Implied range (p25–p75 peers)' }), el('b', { class: 'num', text: fmtUsd(row.implied_low_usd) + ' – ' + fmtUsd(row.implied_high_usd) }))
      ),
      el('p', { class: 'sub', text: 'Model ' + DATA.model_version + ': the page recomputes this row as ' + fmtUsd(recomputed) + ' (range ' + fmtUsd(range.low) + ' – ' + fmtUsd(range.high) + ')' + (Math.abs(recomputed - row.implied_value_usd) <= 1 && rangeOk ? ', the same numbers board.json carries.' : ', which differ from the board: the data would be stale.') + ' This is an estimate, not a price, and not a prediction that a token launches.' })
    ));
    dialog.appendChild(dossierSection(row));
    dialog.appendChild(el('section', { class: 'detail-section' },
      el('h3', { text: 'Farm plan — ' + steps.length + ' steps' }),
      el('ol', { class: 'steps' }, steps.map(function (s) {
        var at = s.indexOf(' Cost: ');
        var action = at >= 0 ? s.slice(0, at) : s;
        var tail = at >= 0 ? s.slice(at + 1) : '';
        return el('li', null, el('b', { text: action }), el('span', { class: 'cost', text: tail }));
      }))
    ));
    var budget = row.farm_budget;
    if (budget) {
      dialog.appendChild(el('section', { class: 'detail-section' },
        el('h3', { text: 'Farm budget — the whole position' }),
        el('div', { class: 'budget' },
          el('div', null, el('span', { text: 'Capital' }), el('b', { class: 'num', text: fmtUsd(budget.capital_usd) })),
          el('div', null, el('span', { text: 'Gas, all steps' }), el('b', { class: 'num', text: '≈ $' + budget.gas_usd })),
          el('div', null, el('span', { text: 'Setup time' }), el('b', { class: 'num', text: budget.setup_minutes + ' min' })),
          el('div', null, el('span', { text: 'Hold' }), el('b', { class: 'num', text: budget.hold_days + ' days' })),
          el('div', null, el('span', { text: 'Total to farm' }), el('b', { class: 'num', text: '≈ $' + budget.total_usd }))
        ),
        el('p', { class: 'sub', text: 'Capital plus the gas of every step, for the full hold. A farm is a concrete amount before it is a hope.' })
      ));
    }
    dialog.appendChild(compareSection(row));
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
  }

  function render() {
    app.textContent = '';
    var shell = el('div', { class: 'shell' });
    shell.appendChild(header());
    if (state.explorer) {
      shell.appendChild(explorerSection(state.explorer));
    } else {
      shell.appendChild(lede());
      if (state.tab === 'pre-token') {
        shell.appendChild(spotlight());
        shell.appendChild(bestValueTable());
        shell.appendChild(bestValueByCategory());
        shell.appendChild(widestRanges());
        shell.appendChild(catChips());
      }
      shell.appendChild(controls());
      shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    }
    if (state.tab === 'pre-token' || state.explorer) shell.appendChild(modelPanel());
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
