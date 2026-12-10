# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/slow-respon/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/slow-respon/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar ranks pre-token protocols by implied launch value and shows how to farm each one. It reads a sealed DefiLlama snapshot (758 protocols, 40 on the watchlist), prices every pre-token protocol from live-token comparables in the same snapshot, and writes a static offline dashboard: a Top 10 spotlight, a best-value-per-dollar strip, a sortable and filterable board, a detail view per protocol with the full model breakdown, confidence, risk and implied-value range, a 7-step farm plan (plus a risk step when the protocol's own record warns about it) with a whole-position budget, and a side-by-side comparison of any two protocols. Wrapped, staked and bridged products are set aside with the live tokens — a receipt for a token that already trades is not a launch candidate — so the board holds only protocols whose token does not exist yet.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Node.js 22.18 or later, standard library only, no network. The program writes `out/board.json`, `out/data.js`, `out/dashboard/`, `out/screenshots/` and `out/dossier.json`. Run it twice and the outputs are byte-identical.

## The model (radar-5)

Implied value is computed from the snapshot's own figures only — no protocol is ever special-cased by name:

```
multiple(category) = (n * median(mcap / TVL) of live-token peers in the same
                     category + 3 * global median) / (n + 3), clamped to
                     [0.02, 1.00] — the category median shrunk toward the
                     global median. A category with no live peer is priced
                     on the global median; with 3 peers, half on its own
                     median and half on the global one. No cliff at any
                     peer count: a category with 1 or 2 live peers still
                     says something, and the shrink keeps what it says.
implied range      = the same shrink blend applied to the category p25 and
                     p75 peer ratios (toward the global p25 and p75), so the
                     range is the spread the comparables actually support.
growthMult         = 1 + clamp(change_7d, -60, 120) / 100 * 0.6 when rising,
                         * 0.8 when falling — momentum is asymmetric: a shrinking
                         TVL discounts harder than a rising one boosts.
maturityMult       = 0.6 + min(age_days, 1095) / 1095 * 0.4   (unknown age: 365 days)
riskMult           = 1 - 0.1 * shrink, where shrink = 3 / (n + 3) is the share
                     of the multiple borrowed from the global median,
                     * 0.95 when age is unknown, * 0.97 when the 7-day change
                     is missing — floored at 0.85.
confidence         = 100 - round(25 * shrink) - 15 (unknown age)
                     - 10 (missing 7-day change)
implied            = round(tvl_usd * multiple(category) * growthMult * maturityMult * riskMult)
```

On this snapshot the global median is 0.246x; 33 categories are priced with live peers (for example Dexs 0.32x from 11 peers, Lending 0.15x from 15, RWA 0.27x from 9, Liquid Staking 0.09x from 9) and 20 categories have no live peer at all, so they are priced purely on the global median. Medians, not means: a few live tokens trade at extreme mcap/TVL ratios, and a mean would let one outlier price a whole category. The clamp keeps a launch from being valued above the value locked in the protocol. The top row is Steakhouse Financial at $868.1M implied (Risk Curators, one live peer, multiple 0.43x, confidence 81, range $572.7M–$2.00B); the board totals $3.48B across 178 rows, 70 of them at confidence 90 or above (highest 96). The multiples table shows each category's peer range (p25–p75) with the raw median marked and the shrink weight beside it, so the spread behind every multiple is visible.

The board covers all 40 watchlist protocols plus 138 pre-token protocols below the $50M floor, ranked by implied value (178 rows). Wrapped, staked and bridged products are excluded from the early radar by the watchlist's own rule — no Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking or Restaked BTC category, no whole word wrapped, staked or staking in the name, no exchange's name at the start — because their value is the token that already trades. Live-token protocols are set aside with their market caps — they are the comparables, not the candidates. "No token" always means "no token on record".

## Farm plans

Each protocol gets 7 steps derived from its own record — category family, chains, TVL and age — with a cost and a time per step: a fresh-wallet setup, the family's main action (supply + borrow for Lending, LP + swap for Dexs, margin + trade for Perps, bridge + use funds for Bridges, stake + restake for Staking, and so on), a second qualifying action, a weekly recurring action, a governance/points check, a hold period, and a safe-claim plus farm-log exit. When the protocol's own record warns — TVL down more than 10% in 7 days, or confidence under 70 — the plan adds a risk step right after the setup, before any capital moves: farm with half the capital and re-check weekly, or keep the farm small and verify the protocol first. The detail view also shows the whole-position budget — capital, gas across every step, setup minutes and hold days — so the plan states one concrete total before any money moves.

## Layout

- `main.ts` — the entrypoint: reads the snapshot, writes the board, data and dossier
- `lib/model.ts` — the model: comparable multiples, implied value, farm plans
- `dashboard/` — the offline page (`index.html`, `app.css`, `app.js`); the page recomputes each row's implied value and its range and checks them against `board.json`
- `screenshots/` — the board, a protocol detail view and a filtered view
- `vendor/makefun-board.ts` — the make.fun dossier library, as shipped in the kit

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
