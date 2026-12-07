#!/usr/bin/env python3
"""
Trading 212 adaptive ETF pie.

Each month:
  1. Downloads daily adjusted prices for a universe of UK-listed UCITS ETFs (Yahoo Finance).
  2. Builds momentum / volatility / trend features per ETF, ranked across the universe.
  3. Learns (time-decayed ridge regression, refit every month) which features predicted
     next-month return relative to the other ETFs.
  4. Walk-forward backtest: the learned allocation versus a non-learned baseline
     (inverse-volatility + trend filter) versus buy-and-hold of the core global ETF,
     after trading costs. The learned weights are used only if they beat the baseline
     out of sample; otherwise the pie gets the baseline weights.
  5. Applies risk caps and turnover smoothing, then updates the Trading 212 pie targets.

Safety: DRY_RUN=true by default (computes and displays, never calls the pie update).
"""

import os
import json
import math
import time
import base64
import logging
import threading
import traceback
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests
from flask import Flask, jsonify, request


# =====================================================================
# CONFIGURATION
# =====================================================================
def _env_bool(name, default):
    v = os.getenv(name)
    return default if v in (None, "") else v.strip().lower() in ("1", "true", "yes", "on")


def _env_float(name, default):
    v = os.getenv(name)
    return float(v) if v not in (None, "") else float(default)


def _env_int(name, default):
    v = os.getenv(name)
    return int(v) if v not in (None, "") else int(default)


# Universe: Yahoo symbol (price data), ISIN (maps to the Trading 212 ticker), group.
# "core" = global equity anchor, "risk" = equity/sector/region, "defensive" = bonds/gold.
# Verify each ISIN matches the fund you intend; unmatched ISINs are dropped with a log line.
# Override the whole list with UNIVERSE_JSON (same structure).
DEFAULT_UNIVERSE = [
    {"name": "Vanguard FTSE All-World",          "yahoo": "VWRL.L", "isin": "IE00B3RBWM25", "group": "core"},
    {"name": "Vanguard S&P 500",                 "yahoo": "VUSA.L", "isin": "IE00B3XXRP09", "group": "risk"},
    {"name": "Invesco EQQQ Nasdaq-100",          "yahoo": "EQQQ.L", "isin": "IE0032077012", "group": "risk"},
    {"name": "iShares Core FTSE 100",            "yahoo": "ISF.L",  "isin": "IE0005042456", "group": "risk"},
    {"name": "Vanguard FTSE 250",                "yahoo": "VMID.L", "isin": "IE00BKX55Q28", "group": "risk"},
    {"name": "Vanguard FTSE Dev Europe ex UK",   "yahoo": "VERX.L", "isin": "IE00BKX55S42", "group": "risk"},
    {"name": "Vanguard FTSE Japan",              "yahoo": "VJPN.L", "isin": "IE00B95PGT31", "group": "risk"},
    {"name": "iShares Core MSCI Pacific ex-Japan", "yahoo": "CPXJ.L", "isin": "IE00B52MJY50", "group": "risk"},
    {"name": "iShares Core MSCI EM IMI",         "yahoo": "EMIM.L", "isin": "IE00BKM4GZ66", "group": "risk"},
    {"name": "Vanguard FTSE All-World High Div", "yahoo": "VHYL.L", "isin": "IE00B8GKDB10", "group": "risk"},
    {"name": "iShares S&P 500 Info Tech",        "yahoo": "IITU.L", "isin": "IE00B3WJKG14", "group": "risk"},
    {"name": "iShares Global Clean Energy",      "yahoo": "INRG.L", "isin": "IE00B1XNHC34", "group": "risk"},
    {"name": "iShares UK Property",              "yahoo": "IUKP.L", "isin": "IE00B1TXLS18", "group": "risk"},
    {"name": "iShares Physical Gold",            "yahoo": "SGLN.L", "isin": "IE00B4ND3602", "group": "defensive"},
    {"name": "iShares Core UK Gilts",            "yahoo": "IGLT.L", "isin": "IE00B1FZSB30", "group": "defensive"},
    {"name": "iShares UK Gilts 0-5yr",           "yahoo": "IGLS.L", "isin": "IE00B4WXJK79", "group": "defensive"},
]
UNIVERSE = json.loads(os.getenv("UNIVERSE_JSON")) if os.getenv("UNIVERSE_JSON") else DEFAULT_UNIVERSE

DRY_RUN = _env_bool("DRY_RUN", True)
MONTH_KEY = "last_dry_run_month" if DRY_RUN else "last_live_run_month"
T212_ENV = os.getenv("T212_ENV", "demo").lower()           # "demo" or "live"
def _secret(name):
    """Environment variable first, then a Render Secret File of the same name."""
    val = os.getenv(name, "").strip()
    if val:
        return val
    for path in (f"/etc/secrets/{name}", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", name)):
        try:
            with open(path) as f:
                val = f.read().strip()
            if val:
                return val
        except OSError:
            pass
    return ""


T212_API_KEY = _secret("T212_API_KEY")
T212_API_SECRET = _secret("T212_API_SECRET")
PIE_NAME = os.getenv("PIE_NAME", "Adaptive ETF Pie")
PIE_ICON = os.getenv("PIE_ICON", "Coins")
STATUS_TOKEN = os.getenv("STATUS_TOKEN", "")
STATE_PATH = os.getenv("STATE_PATH", "pie_state.json")

# --- Portfolio construction ---
RISK_TOP_N = _env_int("RISK_TOP_N", 6)              # risk ETFs held at once
TILT = _env_float("TILT", 0.6)                      # strength of the learned tilt
MAX_WEIGHT = _env_float("MAX_WEIGHT", 0.25)
MIN_WEIGHT = _env_float("MIN_WEIGHT", 0.03)
CORE_MIN = _env_float("CORE_MIN", 0.15)             # core global ETF floor
DEFENSIVE_RISK_ON = _env_float("DEFENSIVE_RISK_ON", 0.15)
DEFENSIVE_RISK_OFF = _env_float("DEFENSIVE_RISK_OFF", 0.60)
SMOOTHING = _env_float("SMOOTHING", 0.5)            # 0 = jump to new target, 1 = never move
MIN_TURNOVER = _env_float("MIN_TURNOVER", 0.05)     # skip rebalances smaller than 5% one-way
COST_PER_TURNOVER = _env_float("COST_PER_TURNOVER", 0.002)  # spread + FX estimate per unit traded

# --- Learning / validation ---
HALF_LIFE_MONTHS = _env_float("HALF_LIFE_MONTHS", 36)
RIDGE_LAMBDA = _env_float("RIDGE_LAMBDA", 5.0)
MIN_TRAIN_ROWS = _env_int("MIN_TRAIN_ROWS", 150)
MIN_ASSETS = _env_int("MIN_ASSETS", 6)
MIN_OOS_MONTHS = _env_int("MIN_OOS_MONTHS", 36)
SHARPE_MARGIN = _env_float("SHARPE_MARGIN", 0.10)
ALLOW_CORE_ONLY = _env_bool("ALLOW_CORE_ONLY", True)   # hold only the core ETF when it has beaten both
DD_TOLERANCE = _env_float("DD_TOLERANCE", 0.05)

# --- Schedule (UK time): first weekdays of the month, after 10:00 ---
RUN_DAY_MAX = _env_int("RUN_DAY_MAX", 7)
RUN_HOUR = _env_int("RUN_HOUR", 10)
UK = ZoneInfo("Europe/London")

FEATURES = ["mom_1", "mom_3", "mom_6", "mom_12_1", "vol_3m", "trend_10m", "dd_6m"]

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s")
log = logging.getLogger("pie")


# =====================================================================
# MARKET DATA
# =====================================================================
def fetch_yahoo(symbol):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    # Explicit period: with range=max Yahoo silently returns monthly bars.
    params = {"period1": 0, "period2": int(time.time()), "interval": "1d", "events": "div,split"}
    r = requests.get(url, params=params, headers={"User-Agent": "Mozilla/5.0"}, timeout=30)
    r.raise_for_status()
    res = r.json()["chart"]["result"][0]
    ind = res["indicators"]
    px = ind["adjclose"][0]["adjclose"] if ind.get("adjclose") else ind["quote"][0]["close"]
    s = pd.Series(px, index=pd.to_datetime(res["timestamp"], unit="s").normalize(), dtype=float)
    return clean_prices(s.dropna())


def clean_prices(s):
    """Fix pence/pound unit glitches common on LSE data (isolated 100x jumps)."""
    s = s[~s.index.duplicated(keep="last")].sort_index()
    med = s.rolling(21, center=True, min_periods=5).median()
    ratio = s / med
    s = s.where(ratio < 30, s / 100).where(ratio > 1 / 30, s * 100)
    return s[s > 0]


def load_prices(universe, fetcher=fetch_yahoo):
    prices = {}
    for u in universe:
        try:
            s = fetcher(u["yahoo"])
            if len(s) > 300:
                prices[u["yahoo"]] = s
                log.info(f"[DATA] {u['yahoo']}: {len(s)} days from {s.index[0].date()}")
            else:
                log.warning(f"[DATA] {u['yahoo']}: too little history ({len(s)} days), skipped")
        except Exception as e:  # noqa: BLE001
            log.error(f"[DATA] {u['yahoo']} failed: {e}")
        time.sleep(0.5)
    if not prices:
        raise RuntimeError("No price data downloaded for any ETF")
    return pd.DataFrame(prices).sort_index()


# =====================================================================
# FEATURES AND LEARNING
# =====================================================================
def build_panel(daily):
    """Month-end feature panel. Features are cross-sectionally z-scored so the model learns
    relative strength, which is what a pie allocation needs."""
    monthly = daily.resample("ME").last()
    rets = daily.pct_change(fill_method=None)
    vol = rets.rolling(63, min_periods=40).std().resample("ME").last() * math.sqrt(252)
    peak = daily.rolling(126, min_periods=60).max().resample("ME").last()
    feats = {
        "mom_1": monthly / monthly.shift(1) - 1,
        "mom_3": monthly / monthly.shift(3) - 1,
        "mom_6": monthly / monthly.shift(6) - 1,
        "mom_12_1": monthly.shift(1) / monthly.shift(12) - 1,
        "vol_3m": vol,
        "trend_10m": monthly / monthly.rolling(10).mean() - 1,
        "dd_6m": monthly / peak - 1,
    }
    fwd = monthly.shift(-1) / monthly - 1                     # next-month return
    rows = []
    for f, df in feats.items():
        z = df.sub(df.mean(axis=1), axis=0).div(df.std(axis=1).replace(0, np.nan), axis=0)
        rows.append(z.stack(future_stack=True).rename(f))
    panel = pd.concat(rows, axis=1)
    panel["fwd_ret"] = fwd.stack(future_stack=True)
    panel["fwd_excess"] = fwd.sub(fwd.mean(axis=1), axis=0).stack(future_stack=True)
    panel.index.names = ["date", "asset"]
    return panel, monthly, vol


def fit_ridge(train, asof):
    """Time-decayed ridge regression: recent months weigh more, so the model adapts."""
    X = train[FEATURES].to_numpy()
    y = train["fwd_excess"].to_numpy()
    age = (asof - train.index.get_level_values("date")).days.to_numpy() / 30.44
    w = 0.5 ** (age / HALF_LIFE_MONTHS)
    Xw = X * w[:, None]
    A = X.T @ Xw + RIDGE_LAMBDA * np.eye(X.shape[1])
    return np.linalg.solve(A, Xw.T @ y)


# =====================================================================
# PORTFOLIO CONSTRUCTION
# =====================================================================
def cap_weights(w, cap, floor):
    w = w[w > 0]
    for _ in range(20):
        w = w / w.sum()
        over = w > cap + 1e-12
        if not over.any():
            break
        excess = (w[over] - cap).sum()
        w[over] = cap
        under = ~over
        if w[under].sum() <= 0:
            break
        w[under] += excess * w[under] / w[under].sum()
    w = w[w >= floor]
    return w / w.sum()


def construct(scores, vol, groups, risk_on, learned, core):
    """scores: predicted excess return per asset (ignored when learned=False)."""
    defensive = [a for a in vol.index if groups[a] == "defensive"]
    risk = [a for a in vol.index if groups[a] != "defensive"]
    def_share = (DEFENSIVE_RISK_ON if risk_on else DEFENSIVE_RISK_OFF) if defensive else 0.0
    inv = 1.0 / vol.clip(lower=0.02)
    out = pd.Series(dtype=float)

    def bucket(assets, share, top_n=None):
        if not assets or share <= 0:
            return pd.Series(dtype=float)
        if learned:
            s = scores.reindex(assets).fillna(0)
            z = (s - s.mean()) / (s.std() if s.std() > 0 else 1)
            chosen = list(z.sort_values(ascending=False).index[:top_n]) if top_n else assets
            raw = inv[chosen] * np.exp(TILT * z[chosen])
        else:
            raw = inv[assets]
        return raw / raw.sum() * share

    risk_w = bucket(risk, 1 - def_share, RISK_TOP_N)
    if core in vol.index:
        floor = CORE_MIN * (1 - def_share) / (1 - DEFENSIVE_RISK_ON)
        if risk_w.get(core, 0) < floor:
            risk_w = risk_w.drop(core, errors="ignore")
            risk_w = risk_w / risk_w.sum() * (1 - def_share - floor) if risk_w.sum() > 0 else risk_w
            risk_w[core] = floor
    out = pd.concat([risk_w, bucket(defensive, def_share)])
    return cap_weights(out.groupby(level=0).sum(), MAX_WEIGHT, MIN_WEIGHT)


def smooth(new, prev):
    if prev is None or prev.empty:
        return new, 1.0
    idx = new.index.union(prev.index)
    n, p = new.reindex(idx).fillna(0), prev.reindex(idx).fillna(0)
    target = (1 - SMOOTHING) * n + SMOOTHING * p
    target = target[target >= MIN_WEIGHT * 0.5]
    target = target / target.sum()
    turnover = (target.reindex(idx).fillna(0) - p).abs().sum() / 2
    if turnover < MIN_TURNOVER:
        return p[p > 0], 0.0
    return target, float(turnover)


# =====================================================================
# WALK-FORWARD BACKTEST
# =====================================================================
def perf(rets):
    r = pd.Series(rets).dropna()
    if r.empty:
        return {}
    eq = (1 + r).cumprod()
    years = len(r) / 12
    cagr = eq.iloc[-1] ** (1 / years) - 1
    vol = r.std() * math.sqrt(12)
    dd = float((eq / eq.cummax() - 1).min())
    return {"months": int(len(r)), "cagr": float(cagr), "vol": float(vol),
            "sharpe": float(r.mean() * 12 / vol) if vol > 0 else 0.0, "max_dd": dd,
            "best_month": float(r.max()), "worst_month": float(r.min()),
            "positive_months": float((r > 0).mean())}


def run_analysis(daily, universe, prev_live=None):
    groups = {u["yahoo"]: u["group"] for u in universe}
    core = next((u["yahoo"] for u in universe if u["group"] == "core"), None)
    panel, monthly, vol = build_panel(daily)
    dates = monthly.index
    rec = {"learned": [], "baseline": [], "core": []}
    curve = []
    w_prev = {"learned": None, "baseline": None}
    turnover = {"learned": [], "baseline": []}
    coefs, last = None, None

    for i, t in enumerate(dates[:-1]):
        cur = panel.xs(t, level="date") if t in panel.index.get_level_values("date") else None
        if cur is None:
            continue
        ok = cur[FEATURES].notna().all(axis=1) & vol.loc[t].reindex(cur.index).notna()
        assets = list(cur.index[ok])
        if len(assets) < MIN_ASSETS:
            continue
        train = panel.loc[panel.index.get_level_values("date") < t].dropna(subset=FEATURES + ["fwd_excess"])
        if len(train) < MIN_TRAIN_ROWS:
            continue
        coefs = fit_ridge(train, t)
        scores = pd.Series(cur.loc[assets, FEATURES].to_numpy() @ coefs, index=assets)
        risk_on = bool(core in monthly and monthly[core].loc[:t].tail(10).mean() < monthly[core].loc[t]) \
            if core else True
        v = vol.loc[t, assets]
        nxt = monthly.iloc[i + 1] / monthly.iloc[i] - 1
        row = {"date": t.strftime("%Y-%m")}
        for kind in ("learned", "baseline"):
            target = construct(scores, v, groups, risk_on, kind == "learned", core)
            w, to = smooth(target, w_prev[kind])
            w_prev[kind] = w
            turnover[kind].append(to)
            r = float((w * nxt.reindex(w.index).fillna(0)).sum() - to * COST_PER_TURNOVER)
            rec[kind].append(r)
            row[kind] = r
        if core and pd.notna(nxt.get(core)):
            rec["core"].append(float(nxt[core]))
            row["core"] = float(nxt[core])
        curve.append(row)
        last = {"t": t, "scores": scores, "vol": v, "risk_on": risk_on}

    if last is None:
        raise RuntimeError("Not enough data to train and test")

    # Latest month: the decision for the live pie (uses the month just closed).
    t = dates[-1]
    cur = panel.xs(t, level="date")
    ok = cur[FEATURES].notna().all(axis=1) & vol.loc[t].reindex(cur.index).notna()
    assets = list(cur.index[ok])
    train = panel.dropna(subset=FEATURES + ["fwd_excess"])
    coefs = fit_ridge(train, t)
    scores = pd.Series(cur.loc[assets, FEATURES].to_numpy() @ coefs, index=assets)
    risk_on = bool(monthly[core].tail(10).mean() < monthly[core].iloc[-1]) if core else True
    v = vol.loc[t, assets]

    stats = {k: perf(rec[k]) for k in rec}
    for k in ("learned", "baseline"):
        stats[k]["annual_turnover"] = float(np.mean(turnover[k]) * 12) if turnover[k] else 0.0
    recent = {k: perf(rec[k][-36:]) for k in ("learned", "baseline", "core")}
    L, B = stats["learned"], stats["baseline"]
    trusted = (L.get("months", 0) >= MIN_OOS_MONTHS
               and L["sharpe"] >= B["sharpe"] + SHARPE_MARGIN
               and L["max_dd"] >= B["max_dd"] - DD_TOLERANCE
               and recent["learned"].get("sharpe", -9) >= recent["baseline"].get("sharpe", 9) - SHARPE_MARGIN)
    use = "learned" if trusted else "baseline"
    C, U = stats["core"], stats[use]
    if (ALLOW_CORE_ONLY and core in v.index and C.get("months", 0) >= MIN_OOS_MONTHS
            and C["sharpe"] >= U["sharpe"] + SHARPE_MARGIN
            and recent["core"].get("sharpe", -9) >= recent[use].get("sharpe", 9) - SHARPE_MARGIN):
        use = "core"     # simple buy-and-hold of the core ETF has been the better risk-adjusted choice
    if use == "core":
        target = pd.Series({core: 1.0})
    else:
        target = construct(scores, v, groups, risk_on, use == "learned", core)
    final, to = smooth(target, prev_live)
    return {
        "asof": daily.index[-1].strftime("%Y-%m-%d"), "decision": use, "trusted": bool(trusted), "risk_on": risk_on,
        "stats": stats, "recent_36m": recent, "curve": curve,
        "target_raw": {a: round(float(x), 4) for a, x in target.items()},
        "target": {a: round(float(x), 4) for a, x in final.items()},
        "turnover": round(to, 4), "scores": {a: round(float(x), 5) for a, x in scores.items()},
        "coefficients": dict(zip(FEATURES, [round(float(c), 5) for c in coefs])),
        "assets_with_data": sorted(daily.columns.tolist()),
    }


# =====================================================================
# TRADING 212 API
# =====================================================================
class T212Error(Exception):
    pass


class T212:
    def __init__(self, env, key, secret):
        self.base = "https://live.trading212.com" if env == "live" else "https://demo.trading212.com"
        if secret:
            token = base64.b64encode(f"{key}:{secret}".encode()).decode()
            self.headers = {"Authorization": f"Basic {token}"}
        else:
            self.headers = {"Authorization": key}       # legacy single-key auth
        self.s = requests.Session()
        self._last = 0.0

    def _call(self, method, path, body=None, min_gap=5.5):
        wait = min_gap - (time.time() - self._last)
        if wait > 0:
            time.sleep(wait)
        self._last = time.time()
        r = self.s.request(method, self.base + path, headers=self.headers, json=body, timeout=30)
        if r.status_code == 429:
            time.sleep(30)
            return self._call(method, path, body, min_gap)
        if r.status_code >= 400:
            raise T212Error(f"{method} {path} -> {r.status_code}: {r.text[:300]}")
        return r.json() if r.text else {}

    def instruments(self):
        return self._call("GET", "/api/v0/equity/metadata/instruments", min_gap=50)

    def pies(self):
        return self._call("GET", "/api/v0/equity/pies", min_gap=30)

    def pie(self, pie_id):
        return self._call("GET", f"/api/v0/equity/pies/{pie_id}")

    def create_pie(self, body):
        return self._call("POST", "/api/v0/equity/pies", body)

    def update_pie(self, pie_id, body):
        return self._call("POST", f"/api/v0/equity/pies/{pie_id}", body)


def map_isins(instruments, universe):
    """ISIN -> Trading 212 ticker, preferring the GBP/GBX line to avoid FX fees."""
    by_isin = {}
    for ins in instruments:
        by_isin.setdefault(ins.get("isin"), []).append(ins)
    out = {}
    for u in universe:
        cands = by_isin.get(u["isin"], [])
        if not cands:
            log.warning(f"[T212] {u['name']} ({u['isin']}) not found on Trading 212; excluded")
            continue
        cands.sort(key=lambda i: (i.get("currencyCode") not in ("GBX", "GBP"), i.get("ticker", "")))
        out[u["yahoo"]] = {"ticker": cands[0]["ticker"], "currency": cands[0].get("currencyCode")}
    return out


def to_instrument_shares(weights, mapping):
    shares = {mapping[a]["ticker"]: w for a, w in weights.items() if a in mapping}
    total = sum(shares.values())
    shares = {k: round(v / total, 3) for k, v in shares.items()}
    diff = round(1.0 - sum(shares.values()), 3)
    top = max(shares, key=shares.get)
    shares[top] = round(shares[top] + diff, 3)
    return shares


# =====================================================================
# APP
# =====================================================================
class PieManager:
    def __init__(self):
        self.state = self._load()
        self.lock = threading.Lock()
        self.last_error = None
        self.running = False

    def _load(self):
        try:
            with open(STATE_PATH) as f:
                return json.load(f)
        except FileNotFoundError:
            return {"last_run_month": "", "pie_id": None, "live_weights": {}, "analysis": None, "runs": [],
                    "ticker_map": {}, "ticker_map_at": 0}
        except Exception as e:  # noqa: BLE001
            log.error(f"[STATE] unreadable ({e}); starting fresh")
            return {"last_run_month": "", "pie_id": None, "live_weights": {}, "analysis": None, "runs": [],
                    "ticker_map": {}, "ticker_map_at": 0}

    def save(self):
        self.state["runs"] = self.state["runs"][-60:]
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w") as f:
            json.dump(self.state, f)
        os.replace(tmp, STATE_PATH)

    def analyse(self, fetcher=fetch_yahoo):
        daily = load_prices(UNIVERSE, fetcher)
        prev = pd.Series(self.state.get("live_weights") or {}, dtype=float)
        a = run_analysis(daily, UNIVERSE, prev if not prev.empty else None)
        a["computed_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        self.state["analysis"] = a
        log.info(f"[MODEL] decision={a['decision']} trusted={a['trusted']} risk_on={a['risk_on']} "
                 f"learned={a['stats']['learned']} baseline={a['stats']['baseline']}")
        log.info(f"[MODEL] target weights: {a['target']}")
        return a

    def ticker_map(self, api):
        if time.time() - self.state.get("ticker_map_at", 0) > 7 * 86400 or not self.state.get("ticker_map"):
            self.state["ticker_map"] = map_isins(api.instruments(), UNIVERSE)
            self.state["ticker_map_at"] = time.time()
        return self.state["ticker_map"]

    def find_or_create_pie(self, api, shares):
        if self.state.get("pie_id"):
            return self.state["pie_id"], False
        for p in api.pies():
            info = api.pie(p["id"])
            if (info.get("settings") or {}).get("name") == PIE_NAME:
                self.state["pie_id"] = p["id"]
                return p["id"], False
        body = {"name": PIE_NAME, "icon": PIE_ICON, "dividendCashAction": "REINVEST", "instrumentShares": shares}
        res = api.create_pie(body)
        pie_id = (res.get("settings") or {}).get("id") or res.get("id")
        self.state["pie_id"] = pie_id
        log.info(f"[T212] Created pie '{PIE_NAME}' id={pie_id}")
        return pie_id, True

    def run(self, force=False, fetcher=fetch_yahoo):
        with self.lock:
            self.running = True
            entry = {"at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "dry_run": DRY_RUN}
            try:
                a = self.analyse(fetcher)
                entry.update({"decision": a["decision"], "turnover": a["turnover"], "weights": a["target"]})
                if a["turnover"] == 0.0 and self.state.get("live_weights") and not force:
                    entry["action"] = "no change (below minimum turnover)"
                elif DRY_RUN:
                    entry["action"] = "dry run: pie not updated"
                else:
                    api = T212(T212_ENV, T212_API_KEY, T212_API_SECRET)
                    mapping = self.ticker_map(api)
                    shares = to_instrument_shares(a["target"], mapping)
                    pie_id, created = self.find_or_create_pie(api, shares)
                    if not created:
                        api.update_pie(pie_id, {"name": PIE_NAME, "icon": PIE_ICON,
                                                "dividendCashAction": "REINVEST", "instrumentShares": shares})
                    self.state["live_weights"] = {k: v for k, v in a["target"].items() if k in mapping}
                    entry.update({"action": "pie created" if created else "pie updated", "pie_id": pie_id,
                                  "instrument_shares": shares})
                    log.info(f"[T212] {entry['action']} ({T212_ENV}): {shares}")
                # Dry and live runs are tracked apart, so a dry run never blocks the live monthly run.
                self.state[MONTH_KEY] = datetime.now(UK).strftime("%Y-%m")
                self.last_error = None
            except Exception as e:  # noqa: BLE001
                log.error(f"[RUN] {traceback.format_exc()}")
                entry["action"] = f"error: {e}"
                self.last_error = str(e)
            finally:
                self.state["runs"].append(entry)
                self.save()
                self.running = False
            return entry

    def scheduler(self):
        log.info(f"[APP] Scheduler started. DRY_RUN={DRY_RUN} env={T212_ENV} pie='{PIE_NAME}' "
                 f"key_set={bool(T212_API_KEY)} secret_set={bool(T212_API_SECRET)}")
        if not self.state.get("analysis"):
            try:
                self.analyse()
                self.save()
            except Exception as e:  # noqa: BLE001
                log.error(f"[APP] initial analysis failed: {e}")
                self.last_error = str(e)
        while True:
            now = datetime.now(UK)
            due = (now.strftime("%Y-%m") != self.state.get(MONTH_KEY) and now.day <= RUN_DAY_MAX
                   and now.weekday() < 5 and now.hour >= RUN_HOUR)
            if due:
                self.run()
            time.sleep(1800)


app = Flask(__name__)
manager = PieManager()


def _authorised():
    return not STATUS_TOKEN or request.args.get("token") == STATUS_TOKEN


@app.route("/")
def home():
    return f"Trading 212 adaptive pie ({'DRY_RUN' if DRY_RUN else 'LIVE ' + T212_ENV})."


@app.route("/health")
def health():
    return "OK"


@app.route("/status")
def status():
    if not _authorised():
        return jsonify({"error": "unauthorised"}), 401
    names = {u["yahoo"]: u["name"] for u in UNIVERSE}
    groups = {u["yahoo"]: u["group"] for u in UNIVERSE}
    return jsonify({"mode": "DRY_RUN" if DRY_RUN else "LIVE", "env": T212_ENV, "pie_name": PIE_NAME,
                    "pie_id": manager.state.get("pie_id"), "running": manager.running,
                    "last_run_month": manager.state.get(MONTH_KEY), "last_error": manager.last_error,
                    "live_weights": manager.state.get("live_weights"), "analysis": manager.state.get("analysis"),
                    "runs": manager.state.get("runs", [])[-12:], "names": names, "groups": groups,
                    "ticker_map": manager.state.get("ticker_map")})


@app.route("/run-now", methods=["POST"])
def run_now():
    if not STATUS_TOKEN or request.args.get("token") != STATUS_TOKEN:
        return jsonify({"error": "set STATUS_TOKEN and pass ?token="}), 401
    if manager.running:
        return jsonify({"error": "already running"}), 409
    threading.Thread(target=manager.run, kwargs={"force": True}, daemon=True).start()
    return jsonify({"started": True})


@app.route("/dashboard")
def dashboard():
    return DASHBOARD_HTML, 200, {"Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store"}


DASHBOARD_HTML = r"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Adaptive ETF Pie</title>
<style>
:root{--bg:#f4f6f8;--card:#fff;--ink:#14181f;--muted:#5d6876;--line:#e3e7ec;--pos:#0f8a5f;--neg:#c8372d;
--a:#5b4fd6;--b:#b7791f;--c:#2f80c2;--chip:#eef0f4}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#161b22;--ink:#e6edf3;--muted:#8b97a5;--line:#262d36;
--pos:#3fb984;--neg:#f0675c;--a:#8b80ff;--b:#e3a54a;--c:#58a6ff;--chip:#1f2630}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header{display:flex;flex-wrap:wrap;gap:10px;align-items:center;justify-content:space-between;padding:16px;border-bottom:1px solid var(--line);background:var(--card)}
h1{font-size:18px;margin:0}h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin:0 0 10px}
.wrap{max-width:1200px;margin:0 auto;padding:16px;display:grid;gap:16px}
.two{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(340px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;min-width:0}
.badge{display:inline-block;padding:3px 10px;border-radius:999px;font-weight:600;font-size:12px;background:var(--chip)}
.b-live{background:var(--neg);color:#fff}.b-dry{background:var(--a);color:#fff}.b-ok{background:var(--pos);color:#fff}.b-no{background:var(--b);color:#fff}
.pos{color:var(--pos)}.neg{color:var(--neg)}.muted{color:var(--muted)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:7px 8px;text-align:right;border-bottom:1px solid var(--line);white-space:nowrap}
th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:600;font-size:12px}
.scroll{overflow-x:auto}.meta{color:var(--muted);font-size:12px}.err{border-color:var(--neg);color:var(--neg);display:none}
.wbar{height:8px;border-radius:4px;background:var(--a)}svg text{fill:var(--muted);font-size:11px}.empty{color:var(--muted);text-align:center;padding:12px}
</style></head><body>
<header><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h1>Adaptive ETF Pie</h1>
<span id="mode" class="badge">…</span><span id="decision" class="badge">…</span><span id="regime" class="badge">…</span></div>
<div class="meta" id="updated">loading…</div></header>
<div class="wrap">
<div id="error" class="card err"></div>
<div style="display:grid;gap:16px">
 <div class="card"><h2>Target pie weights</h2><div class="scroll"><table id="weights"></table></div><div class="meta" id="turn"></div></div>
 <div class="card"><h2>Walk-forward backtest (after costs)</h2><div class="scroll"><table id="stats"></table></div>
 <div class="meta" style="margin-top:8px" id="why"></div></div>
</div>
<div class="card"><h2>Growth of £100, out of sample</h2><div id="curve"></div></div>
<div class="two">
 <div class="card"><h2>What the model learned (feature coefficients)</h2><div class="scroll"><table id="coefs"></table></div></div>
 <div class="card"><h2>Monthly runs</h2><div class="scroll"><table id="runs"></table></div></div>
</div></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const pct=(x,d=1)=>(x==null||isNaN(x))?"–":(x*100).toFixed(d)+"%";
const sign=x=>x>0?"pos":x<0?"neg":"";
function table(el,head,rows,empty){el.innerHTML="<thead><tr>"+head.map(h=>"<th>"+h+"</th>").join("")+"</tr></thead><tbody>"+
 (rows.length?rows.join(""):'<tr><td colspan="'+head.length+'" class="empty">'+empty+"</td></tr>")+"</tbody>";}
const LINES=[["learned","var(--a)","Learned"],["baseline","var(--b)","Baseline"],["core","var(--c)","Core buy & hold"]];
function curve(rows){const el=$("curve");if(!rows.length){el.innerHTML='<div class="empty">No backtest yet</div>';return;}
 const W=Math.max(el.clientWidth,280),H=240,P={l:48,r:10,t:10,b:36};const series={};
 LINES.forEach(([k])=>{let v=100;series[k]=[100,...rows.map(r=>v*=1+(r[k]||0))];});
 const all=Object.values(series).flat(),mn=Math.min(...all),mx=Math.max(...all),n=rows.length;
 const X=i=>P.l+i*(W-P.l-P.r)/n,Y=v=>P.t+(mx-v)*(H-P.t-P.b)/((mx-mn)||1);
 const paths=LINES.map(([k,c])=>'<path fill="none" stroke="'+c+'" stroke-width="2" d="'+series[k].map((v,i)=>(i?"L":"M")+X(i).toFixed(1)+" "+Y(v).toFixed(1)).join(" ")+'"/>').join("");
 const ticks=[mx,(mx+mn)/2,mn].map(v=>'<text x="'+(P.l-6)+'" y="'+(Y(v)+4)+'" text-anchor="end">£'+v.toFixed(0)+"</text>").join("");
 const yrs=rows.map((r,i)=>[r.date,i]).filter(([d])=>d.endsWith("-01")).filter((_,j,a)=>a.length<12||j%2==0)
  .map(([d,i])=>'<text x="'+X(i)+'" y="'+(H-20)+'" text-anchor="middle">'+d.slice(0,4)+"</text>").join("");
 const legend=LINES.map(([k,c,l],j)=>'<text x="'+(P.l+j*150)+'" y="'+(H-4)+'"><tspan fill="'+c+'">●</tspan> '+l+" £"+series[k][n].toFixed(0)+"</text>").join("");
 el.innerHTML='<svg width="'+W+'" height="'+H+'">'+ticks+yrs+paths+legend+"</svg>";}
let snap=null;
function render(s){snap=s;const a=s.analysis;
 $("mode").textContent=s.mode==="LIVE"?"LIVE · "+s.env:"DRY RUN";$("mode").className="badge "+(s.mode==="LIVE"?"b-live":"b-dry");
 const e=$("error");e.style.display=s.last_error?"block":"none";e.textContent=s.last_error?"Last error: "+s.last_error:"";
 if(!a){$("updated").textContent=s.running?"first analysis running…":"no analysis yet";return;}
 $("decision").textContent={learned:"Using learned weights",baseline:"Using baseline weights",core:"Using core ETF only"}[a.decision]||a.decision;$("decision").className="badge "+(a.trusted?"b-ok":"b-no");
 $("regime").textContent=a.risk_on?"Trend: risk-on":"Trend: risk-off";$("regime").className="badge "+(a.risk_on?"b-ok":"b-no");
 $("updated").textContent="data to "+a.asof+" · computed "+new Date(a.computed_at).toLocaleString()+(s.pie_id?" · pie id "+s.pie_id:"");
 const live=s.live_weights||{},keys=[...new Set([...Object.keys(a.target),...Object.keys(live)])].sort((x,y)=>(a.target[y]||0)-(a.target[x]||0));
 const tm=s.ticker_map||{};
 table($("weights"),["ETF","Group","T212 ticker","Target","Current","Change",""],keys.map(k=>{const t=a.target[k]||0,c=live[k]||0,d=t-c;
  return "<tr><td>"+esc(s.names[k]||k)+'<div class="meta">'+esc(k)+"</div></td><td>"+esc(s.groups[k])+"</td><td>"+esc((tm[k]||{}).ticker||"–")+"</td><td><b>"+pct(t)+"</b></td><td>"+pct(c)+
  '</td><td class="'+sign(d)+'">'+(d>0?"+":"")+pct(d)+'</td><td style="width:90px"><div class="wbar" style="width:'+(t*300)+'%"></div></td></tr>';}),"No weights");
 $("turn").textContent="One-way turnover for this rebalance: "+pct(a.turnover)+" (skipped when below the minimum).";
 const st=a.stats;table($("stats"),["","Months","CAGR","Volatility","Sharpe","Max drawdown","Turnover/yr"],LINES.map(([k,,l])=>{const x=st[k]||{};
  return "<tr><td>"+l+"</td><td>"+(x.months||"–")+'</td><td class="'+sign(x.cagr)+'">'+pct(x.cagr)+"</td><td>"+pct(x.vol)+"</td><td>"+(x.sharpe??0).toFixed(2)+
  '</td><td class="neg">'+pct(x.max_dd)+"</td><td>"+(x.annual_turnover!=null?pct(x.annual_turnover,0):"–")+"</td></tr>";}),"");
 $("why").textContent=a.decision==="core"?"Holding the core global ETF alone beat both the learned and baseline allocations on risk-adjusted return out of sample (full period and last 36 months), so the pie holds only that ETF. Set ALLOW_CORE_ONLY=false to always use a diversified allocation.":a.trusted?"The learned allocation beat the baseline out of sample (Sharpe margin and drawdown checks passed), so the pie uses it.":
  "The learned allocation did not beat the baseline by the required margin out of sample, so the pie uses the baseline (inverse volatility with trend filter). The model keeps learning each month.";
 curve(a.curve||[]);
 const names={mom_1:"1-month momentum",mom_3:"3-month momentum",mom_6:"6-month momentum",mom_12_1:"12-1 month momentum",vol_3m:"3-month volatility",trend_10m:"Distance from 10-month average",dd_6m:"Drawdown from 6-month high"};
 table($("coefs"),["Feature","Coefficient","Effect"],Object.entries(a.coefficients).sort((x,y)=>Math.abs(y[1])-Math.abs(x[1])).map(([k,v])=>
  "<tr><td>"+esc(names[k]||k)+'</td><td class="'+sign(v)+'">'+v.toFixed(4)+"</td><td>"+(v>0?"higher is better":"lower is better")+"</td></tr>"),"");
 table($("runs"),["When","Decision","Turnover","Action"],(s.runs||[]).slice().reverse().map(r=>"<tr><td>"+esc(new Date(r.at).toLocaleDateString())+"</td><td>"+esc(r.decision||"–")+"</td><td>"+pct(r.turnover)+"</td><td>"+esc(r.action)+"</td></tr>"),"No runs yet");}
async function tick(){try{const r=await fetch("status"+location.search,{cache:"no-store"});
 if(r.status===401){$("updated").textContent="unauthorised: open /dashboard?token=YOUR_STATUS_TOKEN";return;}render(await r.json());}
 catch(e){$("updated").textContent="connection lost ("+e.message+")";}}
window.addEventListener("resize",()=>snap&&snap.analysis&&curve(snap.analysis.curve||[]));tick();setInterval(tick,60000);
</script></body></html>
"""


if __name__ == "__main__":
    threading.Thread(target=manager.scheduler, name="scheduler", daemon=False).start()
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", 8080)), debug=False, use_reloader=False)
