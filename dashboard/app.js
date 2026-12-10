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
  var state = { q: '', category: 'all', tab: 'pre-token', sort: 'implied', dir: -1, selected: null, hiConf: false };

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
    if (params.get('tab') === 'live') state.tab = 'live';
  }
  function writeHash() {
    var params = new URLSearchParams();
    if (state.q) params.set('q', state.q);
    if (state.category !== 'all') params.set('category', state.category);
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

  // Best value per dollar farmed: the implied value a dollar of farm capital
  // buys, so a small farm on a big-value protocol is not hidden behind the
  // ranking by absolute implied value.
  function bestValue() {
    var best = DATA.rows.slice().sort(function (a, b) {
      var av = a.farm_budget && a.farm_budget.total_usd > 0 ? a.implied_value_usd / a.farm_budget.total_usd : 0;
      var bv = b.farm_budget && b.farm_budget.total_usd > 0 ? b.implied_value_usd / b.farm_budget.total_usd : 0;
      return bv - av || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);
    }).slice(0, 5);
    return el('section', { class: 'bang' },
      el('h2', { text: 'Best value per dollar farmed' }),
      el('p', { class: 'sub', text: 'Implied value divided by the whole farm budget — where one dollar of farming buys the most implied value.' }),
      el('div', { class: 'bang-list' }, best.map(function (r, i) {
        var perDollar = r.farm_budget && r.farm_budget.total_usd > 0 ? r.implied_value_usd / r.farm_budget.total_usd : 0;
        return el('button', { class: 'bang-row', type: 'button', onclick: function () { openDetail(r.slug); } },
          el('span', { class: 'num bang-rank', text: String(i + 1) }),
          el('span', { class: 'bang-name' }, el('b', { text: r.name }), el('span', { class: 'sub', text: ' rank #' + r.rank + ' · ' + (r.category || 'Other') })),
          el('span', { class: 'num', text: fmtUsd(r.implied_value_usd) }),
          el('span', { class: 'sub', text: 'farm ≈ $' + (r.farm_budget ? r.farm_budget.total_usd : 'n/a') }),
          el('b', { class: 'num bang-val', text: fmtUsd(perDollar) + ' / $1' })
        );
      }))
    );
  }

  function catChips() {
    var top = topCategory().byCat;
    var cats = Object.keys(top).sort(function (a, b) { return top[b] - top[a]; }).slice(0, 6);
    return el('div', { class: 'cats' }, cats.map(function (c) {
      return el('button', {
        class: 'cat-chip', type: 'button',
        'aria-pressed': state.category === c ? 'true' : 'false',
        onclick: function () { state.category = state.category === c ? 'all' : c; writeHash(); render(); }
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
          el('span', { class: 'sub', text: (r.category || 'Other') + ' on ' + (r.chains && r.chains.length ? r.chains.slice(0, 2).join(', ') : 'an unnamed chain') })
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
        el('td', { text: m.category }),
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
    shell.appendChild(lede());
    if (state.tab === 'pre-token') {
      shell.appendChild(spotlight());
      shell.appendChild(bestValue());
      shell.appendChild(catChips());
    }
    shell.appendChild(controls());
    shell.appendChild(state.tab === 'pre-token' ? boardTable() : liveTable());
    if (state.tab === 'pre-token') shell.appendChild(modelPanel());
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
