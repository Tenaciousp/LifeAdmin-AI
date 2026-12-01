#!/usr/bin/env python3
"""
Kraken adaptive spot trading bot (long-only, GBP pairs).

How it decides:
  1. Builds 14 features per closed candle (entry timeframe + higher trend timeframe).
  2. Labels every historical candle with a "triple barrier": did a long trade opened
     there finish net-profitable after fees, given ATR-based stop / take-profit / time exit?
  3. Trains an online logistic regression on those labels (bootstrap), validates it
     walk-forward on unseen recent data, then keeps learning from every new candle and
     every real fill.
  4. Enters only when expected value after fees and slippage is positive, sized by
     risk-per-trade capped by half-Kelly and allocation limits.

Safety:
  - DRY_RUN=true by default (no real orders).
  - With DRY_RUN=false, real orders only go out when the model has passed walk-forward
    validation OR has a positive forward (shadow) record. Otherwise trades are shadowed.
  - Exchange-side stop-loss after every live buy, daily loss limit, per-symbol pause
    after a losing streak, max open positions, state persisted to disk.
"""

import os
import csv
import json
import math
import time
import hmac
import base64
import hashlib
import logging
import threading
import traceback
import urllib.parse
from datetime import datetime, timezone

import numpy as np
import pandas as pd
import requests
from flask import Flask, jsonify, request


# =====================================================================
# CONFIGURATION (every value can be overridden with an env variable)
# =====================================================================
def _env_bool(name, default):
    v = os.getenv(name)
    if v is None or v.strip() == "":
        return default
    return v.strip().lower() in ("1", "true", "yes", "on")


def _env_float(name, default):
    v = os.getenv(name)
    return float(v) if v not in (None, "") else float(default)


def _env_int(name, default):
    v = os.getenv(name)
    return int(v) if v not in (None, "") else int(default)


TRADE_SYMBOLS = [s.strip().upper() for s in
                 os.getenv("TRADE_SYMBOLS", "XBTGBP,ETHGBP,SOLGBP,XRPGBP").split(",") if s.strip()]

DRY_RUN = _env_bool("DRY_RUN", True)               # True = no real orders
DRY_RUN_START_GBP = _env_float("DRY_RUN_START_GBP", 100.0)
PAUSE_ENTRIES = _env_bool("PAUSE_ENTRIES", False)  # kill switch for new entries

ENTRY_INTERVAL = _env_int("ENTRY_INTERVAL", 60)    # minutes (Kraken: 1,5,15,30,60,240,1440)
TREND_INTERVAL = _env_int("TREND_INTERVAL", 240)
LOOP_SECONDS = _env_int("LOOP_SECONDS", 60)        # exit checks run this often

# --- Risk ---
RISK_PER_TRADE = _env_float("RISK_PER_TRADE", 0.01)      # max 1% of equity lost per trade
TRADE_ALLOCATION = _env_float("TRADE_ALLOCATION", 0.25)  # max 25% of equity per position
KELLY_FRACTION = _env_float("KELLY_FRACTION", 0.5)       # half-Kelly cap
MAX_OPEN_POSITIONS = _env_int("MAX_OPEN_POSITIONS", 2)
MAX_TRADES_PER_DAY = _env_int("MAX_TRADES_PER_DAY", 3)   # per symbol
MAX_DAILY_LOSS_PCT = _env_float("MAX_DAILY_LOSS_PCT", 0.03)
MIN_TRADE_GBP = _env_float("MIN_TRADE_GBP", 5.0)
REQUIRE_UPTREND = _env_bool("REQUIRE_UPTREND", True)     # trend close > trend EMA50

# --- Costs (check your Kraken fee tier and set FEE_RATE to your taker fee) ---
FEE_RATE = _env_float("FEE_RATE", 0.004)     # per side, market orders pay taker fee
SLIPPAGE = _env_float("SLIPPAGE", 0.001)     # per side estimate
ROUND_TRIP_COST = 2 * (FEE_RATE + SLIPPAGE)

# --- Exits ---
SL_ATR_MULT = _env_float("SL_ATR_MULT", 1.5)
MIN_SL_PCT = _env_float("MIN_SL_PCT", 0.012)
MAX_SL_PCT = _env_float("MAX_SL_PCT", 0.06)
REWARD_RISK = _env_float("REWARD_RISK", 2.5)
MAX_HOLD_BARS = _env_int("MAX_HOLD_BARS", 36)            # time exit (36 x 1h = 1.5 days)
EXCHANGE_STOP = _env_bool("EXCHANGE_STOP", True)          # stop-loss order on Kraken

# --- Learning ---
MIN_EDGE = _env_float("MIN_EDGE", 0.002)                  # min expected net return per trade
LEARNING_RATE = _env_float("LEARNING_RATE", 0.05)
L2_PENALTY = _env_float("L2_PENALTY", 0.001)
BOOTSTRAP_EPOCHS = _env_int("BOOTSTRAP_EPOCHS", 3)
REAL_TRADE_WEIGHT = _env_float("REAL_TRADE_WEIGHT", 3.0)
RETRAIN_HOURS = _env_float("RETRAIN_HOURS", 24)
MIN_TRAINED_SAMPLES = _env_int("MIN_TRAINED_SAMPLES", 300)
MIN_VALIDATION_TRADES = _env_int("MIN_VALIDATION_TRADES", 8)
FORWARD_REVIEW_TRADES = _env_int("FORWARD_REVIEW_TRADES", 15)
SYMBOL_REVIEW_TRADES = _env_int("SYMBOL_REVIEW_TRADES", 8)
SYMBOL_PAUSE_HOURS = _env_float("SYMBOL_PAUSE_HOURS", 48)
WARMUP_BARS = 60

# --- Files / secrets ---
STATE_PATH = os.getenv("STATE_PATH", "bot_state.json")
TRADES_CSV = os.getenv("TRADES_CSV", "trades.csv")
STATUS_TOKEN = os.getenv("STATUS_TOKEN", "")
KRAKEN_API_KEY = os.getenv("KRAKEN_API_KEY", "")
KRAKEN_API_SECRET = os.getenv("KRAKEN_API_SECRET", "")

FEATURE_NAMES = [
    "rsi", "ema_cross", "dist_ema50", "macd_hist", "atr_pct", "ret_1", "ret_4", "ret_16",
    "bb_pos", "vol_z", "t_rsi", "t_dist_ema50", "t_ema_cross", "t_atr_pct",
]
N_FEATURES = len(FEATURE_NAMES)

logging.basicConfig(level=logging.INFO, format="[%(asctime)s] %(levelname)s: %(message)s")
log = logging.getLogger("bot")


def utcnow():
    return datetime.now(timezone.utc)


def today_str():
    return utcnow().strftime("%Y-%m-%d")


def floor_dp(value, dp):
    f = 10 ** dp
    return math.floor(value * f) / f


# =====================================================================
# KRAKEN API CLIENT
# =====================================================================
class KrakenError(Exception):
    pass


class KrakenAPI:
    BASE = "https://api.kraken.com"

    def __init__(self, key, secret):
        self.key = key
        self.secret = secret
        self.session = requests.Session()
        self._nonce_lock = threading.Lock()
        self._private_lock = threading.Lock()
        self._public_lock = threading.Lock()
        self._last_nonce = 0
        self._last_public = 0.0

    def _nonce(self):
        with self._nonce_lock:
            n = max(int(time.time() * 1000), self._last_nonce + 1)
            self._last_nonce = n
            return str(n)

    @staticmethod
    def sign(secret_b64, uri_path, post_data, nonce):
        message = uri_path.encode() + hashlib.sha256((nonce + post_data).encode()).digest()
        mac = hmac.new(base64.b64decode(secret_b64), message, hashlib.sha512)
        return base64.b64encode(mac.digest()).decode()

    def public(self, method, params=None, retries=3):
        url = f"{self.BASE}/0/public/{method}"
        last_err = None
        for attempt in range(retries):
            try:
                with self._public_lock:
                    wait = 1.0 - (time.time() - self._last_public)
                    if wait > 0:
                        time.sleep(wait)
                    self._last_public = time.time()
                r = self.session.get(url, params=params, timeout=15)
                r.raise_for_status()
                j = r.json()
                if j.get("error"):
                    raise KrakenError(j["error"])
                return j["result"]
            except Exception as e:  # noqa: BLE001
                last_err = e
                log.warning(f"[API] public {method} attempt {attempt + 1} failed: {e}")
                time.sleep(2 * (attempt + 1))
        raise KrakenError(f"public {method} failed: {last_err}")

    def private(self, method, data=None, network_retry=True):
        """network_retry=False for AddOrder: a lost response must never cause a duplicate order."""
        if not self.key or not self.secret:
            raise KrakenError("KRAKEN_API_KEY / KRAKEN_API_SECRET not set")
        path = f"/0/private/{method}"
        with self._private_lock:
            for attempt in range(3):
                payload = dict(data or {})
                payload["nonce"] = self._nonce()
                post = urllib.parse.urlencode(payload)
                headers = {
                    "API-Key": self.key,
                    "API-Sign": self.sign(self.secret, path, post, payload["nonce"]),
                    "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
                }
                try:
                    r = self.session.post(self.BASE + path, data=post, headers=headers, timeout=20)
                    r.raise_for_status()
                    j = r.json()
                except (requests.RequestException, ValueError) as e:
                    if network_retry and attempt < 2:
                        log.warning(f"[API] private {method} network error, retrying: {e}")
                        time.sleep(2 * (attempt + 1))
                        continue
                    raise KrakenError(f"private {method} network error: {e}")
                errs = j.get("error") or []
                if errs:
                    if any("Invalid nonce" in e for e in errs) and attempt < 2:
                        log.warning("[API] invalid nonce, retrying")
                        time.sleep(1 + attempt)
                        continue
                    raise KrakenError(f"{method}: {errs}")
                return j["result"]
        raise KrakenError(f"private {method} failed after retries")


# =====================================================================
# INDICATORS, FEATURES, LABELS
# =====================================================================
def parse_ohlc(rows):
    df = pd.DataFrame(rows, columns=["time", "open", "high", "low", "close", "vwap", "volume", "count"])
    df["time"] = df["time"].astype("int64")
    for c in ("open", "high", "low", "close", "vwap", "volume"):
        df[c] = df[c].astype(float)
    # Kraken's last candle is still forming: drop it so every signal uses closed data only.
    return df.iloc[:-1].reset_index(drop=True)


def add_indicators(df):
    c, h, lo, v = df["close"], df["high"], df["low"], df["volume"]
    df["ema9"] = c.ewm(span=9, adjust=False).mean()
    df["ema21"] = c.ewm(span=21, adjust=False).mean()
    df["ema50"] = c.ewm(span=50, adjust=False).mean()

    delta = c.diff()
    avg_gain = delta.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()   # Wilder RSI
    avg_loss = (-delta.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0, np.nan)
    rsi = 100 - 100 / (1 + rs)
    df["rsi"] = rsi.where(avg_loss > 0, np.where(avg_gain > 0, 100.0, 50.0))

    prev_c = c.shift(1)
    tr = pd.concat([h - lo, (h - prev_c).abs(), (lo - prev_c).abs()], axis=1).max(axis=1)
    df["atr"] = tr.ewm(alpha=1 / 14, adjust=False).mean()

    macd = c.ewm(span=12, adjust=False).mean() - c.ewm(span=26, adjust=False).mean()
    df["macd_hist"] = macd - macd.ewm(span=9, adjust=False).mean()

    ma20 = c.rolling(20).mean()
    sd20 = c.rolling(20).std()
    df["bb_pos"] = (c - (ma20 - 2 * sd20)) / (4 * sd20).replace(0, np.nan)

    vmean = v.rolling(50).mean()
    vstd = v.rolling(50).std().replace(0, np.nan)
    df["vol_z"] = ((v - vmean) / vstd).clip(-5, 5)
    return df


def build_frame(entry_df, trend_df):
    """Merge entry and trend timeframes without look-ahead and compute model features."""
    e = add_indicators(entry_df.copy())
    t = add_indicators(trend_df.copy())
    e["close_time"] = e["time"] + ENTRY_INTERVAL * 60
    t["close_time"] = t["time"] + TREND_INTERVAL * 60
    tcols = t[["close_time", "close", "rsi", "ema9", "ema21", "ema50", "atr"]].add_prefix("t_")
    m = pd.merge_asof(e.sort_values("close_time"), tcols.sort_values("t_close_time"),
                      left_on="close_time", right_on="t_close_time", direction="backward")

    c = m["close"]
    m["f_rsi"] = m["rsi"] / 100 - 0.5
    m["f_ema_cross"] = m["ema9"] / m["ema21"] - 1
    m["f_dist_ema50"] = c / m["ema50"] - 1
    m["f_macd_hist"] = m["macd_hist"] / c
    m["f_atr_pct"] = m["atr"] / c
    m["f_ret_1"] = np.log(c / c.shift(1))
    m["f_ret_4"] = np.log(c / c.shift(4))
    m["f_ret_16"] = np.log(c / c.shift(16))
    m["f_bb_pos"] = m["bb_pos"] - 0.5
    m["f_vol_z"] = m["vol_z"]
    m["f_t_rsi"] = m["t_rsi"] / 100 - 0.5
    m["f_t_dist_ema50"] = m["t_close"] / m["t_ema50"] - 1
    m["f_t_ema_cross"] = m["t_ema9"] / m["t_ema21"] - 1
    m["f_t_atr_pct"] = m["t_atr"] / m["t_close"]

    m["regime_ok"] = m["t_close"] > m["t_ema50"]
    m["sl_pct"] = (SL_ATR_MULT * m["atr"] / c).clip(MIN_SL_PCT, MAX_SL_PCT)
    m["tp_pct"] = m["sl_pct"] * REWARD_RISK

    fcols = ["f_" + n for n in FEATURE_NAMES]
    m["valid"] = m[fcols].replace([np.inf, -np.inf], np.nan).notna().all(axis=1)
    m.loc[m.index < WARMUP_BARS, "valid"] = False
    add_labels(m)
    return m


def add_labels(m):
    """Triple-barrier label: 1 if a long opened at this close ends net-profitable after costs.
    Same rule as live exits: stop-loss, take-profit, or time exit after MAX_HOLD_BARS.
    If stop and target sit inside one candle, the stop is assumed first (conservative)."""
    close = m["close"].to_numpy()
    high = m["high"].to_numpy()
    low = m["low"].to_numpy()
    slp = m["sl_pct"].to_numpy()
    tpp = m["tp_pct"].to_numpy()
    ctime = m["close_time"].to_numpy()
    n = len(m)
    ret = np.full(n, np.nan)
    exit_time = np.full(n, np.nan)
    for i in range(n - MAX_HOLD_BARS):
        if not np.isfinite(slp[i]):
            continue
        entry = close[i]
        sl = entry * (1 - slp[i])
        tp = entry * (1 + tpp[i])
        r, et = None, None
        for j in range(i + 1, i + MAX_HOLD_BARS + 1):
            if low[j] <= sl:
                r, et = -slp[i], ctime[j]
                break
            if high[j] >= tp:
                r, et = tpp[i], ctime[j]
                break
        if r is None:
            r, et = close[i + MAX_HOLD_BARS] / entry - 1, ctime[i + MAX_HOLD_BARS]
        ret[i] = r
        exit_time[i] = et
    m["gross_ret"] = ret
    m["net_ret"] = ret - ROUND_TRIP_COST
    m["label"] = np.where(np.isfinite(ret), (m["net_ret"] > 0).astype(float), np.nan)
    m["exit_time"] = exit_time
    m["resolved"] = m["valid"] & np.isfinite(ret)


def row_features(row):
    return np.array([float(row["f_" + n]) for n in FEATURE_NAMES], dtype=float)


# =====================================================================
# ONLINE LEARNING MODEL
# =====================================================================
class OnlineLogit:
    """Logistic regression with running standardisation, SGD + L2, and decaying learning rate.
    Also tracks average win / loss size in R-multiples (net return / stop distance)."""

    def __init__(self, n=N_FEATURES):
        self.n = n
        self.w = np.zeros(n)
        self.b = 0.0
        self.mean = np.zeros(n)
        self.m2 = np.ones(n)
        self.count = 0
        self.updates = 0
        self.win_r_sum, self.win_n = 0.0, 0
        self.loss_r_sum, self.loss_n = 0.0, 0

    def _norm(self, x):
        var = self.m2 / max(self.count - 1, 1) if self.count > 1 else np.ones(self.n)
        return np.clip((x - self.mean) / np.sqrt(var + 1e-12), -5, 5)

    def _update_stats(self, x):
        self.count += 1
        d = x - self.mean
        self.mean += d / self.count
        self.m2 += d * (x - self.mean)

    def predict(self, x):
        z = float(np.dot(self.w, self._norm(x)) + self.b)
        return 1.0 / (1.0 + math.exp(-max(min(z, 30), -30)))

    def learn(self, x, y, weight=1.0, r_mult=None):
        self._update_stats(x)
        xn = self._norm(x)
        p = 1.0 / (1.0 + math.exp(-max(min(float(np.dot(self.w, xn) + self.b), 30), -30)))
        lr = max(LEARNING_RATE / math.sqrt(1 + self.updates / 500), LEARNING_RATE * 0.1)
        g = (p - y) * weight
        self.w -= lr * (g * xn + L2_PENALTY * self.w)
        self.b -= lr * g
        self.updates += 1
        if r_mult is not None and np.isfinite(r_mult):
            if r_mult > 0:
                self.win_r_sum += r_mult
                self.win_n += 1
            else:
                self.loss_r_sum += -r_mult
                self.loss_n += 1

    def r_multiples(self, sl_pct, tp_pct):
        """Average win / loss in R. Falls back to the barrier geometry until 30 samples each."""
        win_r = self.win_r_sum / self.win_n if self.win_n >= 30 else (tp_pct - ROUND_TRIP_COST) / sl_pct
        loss_r = self.loss_r_sum / self.loss_n if self.loss_n >= 30 else (sl_pct + ROUND_TRIP_COST) / sl_pct
        return max(win_r, 1e-6), max(loss_r, 1e-6)

    def to_dict(self):
        return {"n": self.n, "w": self.w.tolist(), "b": self.b, "mean": self.mean.tolist(),
                "m2": self.m2.tolist(), "count": self.count, "updates": self.updates,
                "win_r_sum": self.win_r_sum, "win_n": self.win_n,
                "loss_r_sum": self.loss_r_sum, "loss_n": self.loss_n}

    @classmethod
    def from_dict(cls, d):
        m = cls(d.get("n", N_FEATURES))
        if m.n != N_FEATURES:
            return cls()
        m.w = np.array(d["w"], dtype=float)
        m.b = float(d["b"])
        m.mean = np.array(d["mean"], dtype=float)
        m.m2 = np.array(d["m2"], dtype=float)
        m.count = int(d["count"])
        m.updates = int(d["updates"])
        m.win_r_sum, m.win_n = float(d.get("win_r_sum", 0)), int(d.get("win_n", 0))
        m.loss_r_sum, m.loss_n = float(d.get("loss_r_sum", 0)), int(d.get("loss_n", 0))
        return m


def expected_value(model, p, sl_pct, tp_pct):
    """Expected net return per trade (fraction of position) and half-Kelly stake fraction."""
    win_r, loss_r = model.r_multiples(sl_pct, tp_pct)
    w, l = win_r * sl_pct, loss_r * sl_pct
    ev = p * w - (1 - p) * l
    kelly = p / l - (1 - p) / w
    return ev, max(0.0, kelly * KELLY_FRACTION)


def trade_stats(trades):
    if not trades:
        return {"n": 0, "win_rate": 0.0, "avg_net": 0.0, "total_net": 0.0, "profit_factor": 0.0, "max_dd": 0.0}
    nets = np.array([t["net_ret"] for t in trades], dtype=float)
    wins, losses = nets[nets > 0], nets[nets <= 0]
    eq = np.cumsum(nets)
    dd = float(np.max(np.maximum.accumulate(np.concatenate([[0], eq])) - np.concatenate([[0], eq])))
    pf = min(float(wins.sum() / -losses.sum()), 99.0) if losses.sum() < 0 else (99.0 if wins.size else 0.0)
    return {"n": int(nets.size), "win_rate": float((nets > 0).mean()), "avg_net": float(nets.mean()),
            "total_net": float(nets.sum()), "profit_factor": pf, "max_dd": dd}


# =====================================================================
# LIVE BROKER (real Kraken orders)
# =====================================================================
class LiveBroker:
    def __init__(self, api, pairs):
        self.api = api
        self.pairs = pairs

    def balances(self):
        return {k: float(v) for k, v in self.api.private("Balance").items()}

    def gbp(self):
        return self.balances().get("ZGBP", 0.0)

    def base_balance(self, sym, bal=None):
        bal = bal if bal is not None else self.balances()
        return bal.get(self.pairs[sym]["base"], 0.0)

    def fmt_vol(self, sym, vol):
        return f"{vol:.{self.pairs[sym]['lot_decimals']}f}"

    def fmt_price(self, sym, price):
        return f"{price:.{self.pairs[sym]['pair_decimals']}f}"

    def status(self, txid):
        o = self.api.private("QueryOrders", {"txid": txid}).get(txid, {})
        return {"status": o.get("status"), "price": float(o.get("price") or 0),
                "vol_exec": float(o.get("vol_exec") or 0), "fee": float(o.get("fee") or 0),
                "cost": float(o.get("cost") or 0)}

    def _wait_fill(self, txid, timeout=30):
        deadline = time.time() + timeout
        st = {}
        while time.time() < deadline:
            st = self.status(txid)
            if st["status"] in ("closed", "canceled", "expired"):
                break
            time.sleep(1.5)
        return st

    def market(self, sym, side, volume):
        res = self.api.private("AddOrder", {"pair": self.pairs[sym]["altname"], "type": side,
                                            "ordertype": "market", "volume": self.fmt_vol(sym, volume)},
                               network_retry=False)
        txid = res["txid"][0]
        st = self._wait_fill(txid)
        if st.get("vol_exec", 0) <= 0:
            raise KrakenError(f"{side} {sym} not filled: {st}")
        log.info(f"[ORDER] {side.upper()} {sym} {st['vol_exec']} @ {st['price']} fee {st['fee']} txid {txid}")
        return {"txid": txid, "price": st["price"], "volume": st["vol_exec"], "fee": st["fee"], "cost": st["cost"]}

    def place_stop(self, sym, volume, stop_price):
        res = self.api.private("AddOrder", {"pair": self.pairs[sym]["altname"], "type": "sell",
                                            "ordertype": "stop-loss", "price": self.fmt_price(sym, stop_price),
                                            "volume": self.fmt_vol(sym, volume)}, network_retry=False)
        txid = res["txid"][0]
        log.info(f"[ORDER] Stop-loss {sym} {volume} @ {stop_price} txid {txid}")
        return txid

    def cancel(self, txid):
        try:
            self.api.private("CancelOrder", {"txid": txid})
            return True
        except KrakenError as e:
            log.warning(f"[ORDER] cancel {txid} failed: {e}")
            return False


# =====================================================================
# TRADING BOT
# =====================================================================
def default_state():
    return {
        "version": 2,
        "positions": {},
        "trades": [],
        "model": None,
        "validation": {"trusted": False, "at": 0, "report": {}},
        "last_trained": {},
        "last_analyzed": {},
        "daily": {"date": "", "start_equity": 0.0, "realised_gbp": 0.0, "trades": {}},
        "paused_until": {},
        "paper_equity": DRY_RUN_START_GBP,
    }


class TradingBot:
    def __init__(self):
        self.api = KrakenAPI(KRAKEN_API_KEY, KRAKEN_API_SECRET)
        self.state = self._load_state()
        self.model = OnlineLogit.from_dict(self.state["model"]) if self.state.get("model") else OnlineLogit()
        self.pairs = {}
        self.broker = None
        self.signals = {}
        self.snapshot = {"status": "starting"}
        self.last_error = None
        self.prices = {}

    # ---------- persistence ----------
    def _load_state(self):
        try:
            with open(STATE_PATH) as f:
                s = json.load(f)
            base = default_state()
            base.update(s)
            log.info(f"[STATE] Loaded {STATE_PATH}: {len(base['positions'])} positions, {len(base['trades'])} trades")
            return base
        except FileNotFoundError:
            return default_state()
        except Exception as e:  # noqa: BLE001
            log.error(f"[STATE] Could not read {STATE_PATH} ({e}); starting fresh")
            return default_state()

    def save(self):
        self.state["model"] = self.model.to_dict()
        self.state["trades"] = self.state["trades"][-1000:]
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w") as f:
            json.dump(self.state, f)
        os.replace(tmp, STATE_PATH)

    def _log_trade_csv(self, t):
        new = not os.path.exists(TRADES_CSV)
        keys = ["exit_time_iso", "symbol", "mode", "reason", "entry_price", "exit_price", "volume",
                "cost_gbp", "pnl_gbp", "net_ret", "prob", "ev", "sl_pct", "tp_pct"]
        with open(TRADES_CSV, "a", newline="") as f:
            w = csv.DictWriter(f, fieldnames=keys, extrasaction="ignore")
            if new:
                w.writeheader()
            w.writerow(t)

    # ---------- market data ----------
    def load_pairs(self):
        aliases = {s: s.replace("BTC", "XBT", 1) if s.startswith("BTC") else s for s in TRADE_SYMBOLS}
        res = self.api.public("AssetPairs", {"pair": ",".join(aliases.values())})
        by_alt = {v["altname"]: (k, v) for k, v in res.items()}
        for sym, alt in aliases.items():
            if alt not in by_alt:
                log.error(f"[PAIRS] {sym} not found on Kraken; skipped")
                continue
            key, v = by_alt[alt]
            self.pairs[sym] = {"key": key, "altname": v["altname"], "base": v["base"], "quote": v["quote"],
                               "pair_decimals": int(v["pair_decimals"]), "lot_decimals": int(v["lot_decimals"]),
                               "ordermin": float(v.get("ordermin", 0) or 0), "costmin": float(v.get("costmin", 0) or 0)}
        log.info(f"[PAIRS] {self.pairs}")
        if not self.pairs:
            raise KrakenError("No valid trading pairs")

    def fetch_ohlc(self, sym, interval):
        res = self.api.public("OHLC", {"pair": self.pairs[sym]["altname"], "interval": interval})
        key = next(k for k in res if k != "last")
        return parse_ohlc(res[key])

    def fetch_prices(self):
        res = self.api.public("Ticker", {"pair": ",".join(p["key"] for p in self.pairs.values())})
        by_key = {p["key"]: s for s, p in self.pairs.items()}
        out = {}
        for k, v in res.items():
            sym = by_key.get(k)
            if sym:
                out[sym] = float(v["c"][0])
        return out

    def build_symbol_frame(self, sym):
        return build_frame(self.fetch_ohlc(sym, ENTRY_INTERVAL), self.fetch_ohlc(sym, TREND_INTERVAL))

    @staticmethod
    def horizon_done(frame):
        """Rows whose full holding window has passed (labels final, safe to learn from)."""
        latest = frame["close_time"].iloc[-1]
        return frame["resolved"] & (frame["close_time"] + MAX_HOLD_BARS * ENTRY_INTERVAL * 60 <= latest)

    # ---------- learning ----------
    def bootstrap(self):
        """Train from scratch on recent history, validate walk-forward, then retrain on everything."""
        log.info("[LEARN] Bootstrap: fetching history and training")
        parts = []
        for sym in self.pairs:
            try:
                f = self.build_symbol_frame(sym)
            except Exception as e:  # noqa: BLE001
                log.error(f"[LEARN] {sym} history failed: {e}")
                continue
            f = f[self.horizon_done(f)].copy()
            f["symbol"] = sym
            parts.append(f)
        if not parts:
            log.error("[LEARN] No history available; model unchanged")
            return
        data = pd.concat(parts).sort_values("close_time").reset_index(drop=True)
        if len(data) < 200:
            log.warning(f"[LEARN] Only {len(data)} samples; validation skipped, live trading stays off")
            self.state["validation"] = {"trusted": False, "at": time.time(), "report": {"samples": len(data)}}
            return

        split_time = data["close_time"].quantile(0.7)
        train, test = data[data["close_time"] <= split_time], data[data["close_time"] > split_time]
        probe = OnlineLogit()
        self._fit(probe, train)
        sim_trades = self.simulate(probe, test)
        report = trade_stats(sim_trades)
        report.update({"samples": int(len(data)), "train": int(len(train)), "test": int(len(test)),
                       "base_rate": float(data["label"].mean())})
        trusted = (report["n"] >= MIN_VALIDATION_TRADES and report["avg_net"] > 0
                   and report["profit_factor"] > 1.1)

        final = OnlineLogit()
        self._fit(final, data)
        for t in self.state["trades"]:       # replay real fills with extra weight
            if t.get("mode") == "live" and t.get("features"):
                final.learn(np.array(t["features"]), 1.0 if t["net_ret"] > 0 else 0.0,
                            REAL_TRADE_WEIGHT, t["net_ret"] / max(t["sl_pct"], 1e-6))
        self.model = final
        for sym in data["symbol"].unique():
            self.state["last_trained"][sym] = int(data.loc[data["symbol"] == sym, "close_time"].max())
        self.state["validation"] = {"trusted": bool(trusted), "at": time.time(), "report": report}
        log.info(f"[LEARN] Walk-forward validation: {report} -> trusted={trusted}")
        self.save()

    def _fit(self, model, rows):
        X = rows[["f_" + n for n in FEATURE_NAMES]].to_numpy(dtype=float)
        y = rows["label"].to_numpy(dtype=float)
        r = (rows["net_ret"] / rows["sl_pct"]).to_numpy(dtype=float)
        for epoch in range(BOOTSTRAP_EPOCHS):
            for i in range(len(rows)):
                model.learn(X[i], y[i], 1.0, r[i] if epoch == 0 else None)

    def simulate(self, model, rows):
        """Out-of-sample replay of the live entry rule, one position per symbol at a time."""
        trades, next_free = [], {}
        for _, row in rows.iterrows():
            sym = row["symbol"]
            if row["close_time"] < next_free.get(sym, 0):
                continue
            if REQUIRE_UPTREND and not row["regime_ok"]:
                continue
            p = model.predict(row_features(row))
            ev, _ = expected_value(model, p, row["sl_pct"], row["tp_pct"])
            if ev > MIN_EDGE:
                trades.append({"symbol": sym, "net_ret": float(row["net_ret"]), "prob": p})
                next_free[sym] = row["exit_time"]
        return trades

    def learn_online(self, sym, frame):
        done = frame[self.horizon_done(frame)]
        cursor = self.state["last_trained"].get(sym, 0)
        new = done[done["close_time"] > cursor]
        for _, row in new.iterrows():
            self.model.learn(row_features(row), float(row["label"]), 1.0, row["net_ret"] / row["sl_pct"])
        if len(new):
            self.state["last_trained"][sym] = int(new["close_time"].max())
            log.info(f"[LEARN] {sym}: learned {len(new)} new samples (total updates {self.model.updates})")

    # ---------- gating ----------
    def closed_trades(self, mode=None, sym=None):
        return [t for t in self.state["trades"]
                if (mode is None or t["mode"] == mode) and (sym is None or t["symbol"] == sym)]

    def live_allowed(self):
        if DRY_RUN or PAUSE_ENTRIES:
            return False, "dry-run" if DRY_RUN else "paused"
        if self.model.updates < MIN_TRAINED_SAMPLES:
            return False, "model under-trained"
        recent = self.closed_trades()[-FORWARD_REVIEW_TRADES:]
        fwd = trade_stats(recent)
        if len(recent) >= FORWARD_REVIEW_TRADES and fwd["avg_net"] <= 0:
            return False, f"recent {len(recent)} trades negative ({fwd['avg_net']:.4f})"
        d = self.state["daily"]
        if d["start_equity"] > 0 and d["realised_gbp"] <= -MAX_DAILY_LOSS_PCT * d["start_equity"]:
            return False, "daily loss limit hit"
        if self.state["validation"]["trusted"]:
            return True, "validated"
        if len(recent) >= FORWARD_REVIEW_TRADES and fwd["avg_net"] > 0:
            return True, "positive forward record"
        return False, "not yet validated"

    def symbol_paused(self, sym):
        return time.time() < self.state["paused_until"].get(sym, 0)

    def review_symbol(self, sym):
        recent = self.closed_trades(sym=sym)[-SYMBOL_REVIEW_TRADES:]
        if len(recent) >= SYMBOL_REVIEW_TRADES and trade_stats(recent)["avg_net"] < 0:
            self.state["paused_until"][sym] = time.time() + SYMBOL_PAUSE_HOURS * 3600
            log.warning(f"[RISK] {sym} paused for live trading {SYMBOL_PAUSE_HOURS}h (losing streak)")

    # ---------- equity / daily ----------
    def live_equity(self, prices, gbp=None):
        gbp = self.broker.gbp() if gbp is None else gbp
        pos_val = sum(p["volume"] * prices.get(s, p["entry_price"])
                      for s, p in self.state["positions"].items() if not p["shadow"])
        return gbp + pos_val

    def roll_day(self, prices):
        d = self.state["daily"]
        if d["date"] == today_str():
            return
        try:
            eq = self.live_equity(prices) if not DRY_RUN else self.state["paper_equity"]
        except Exception as e:  # noqa: BLE001
            log.error(f"[DAILY] equity fetch failed: {e}")
            eq = d.get("start_equity", 0.0)
        self.state["daily"] = {"date": today_str(), "start_equity": eq, "realised_gbp": 0.0, "trades": {}}
        log.info(f"[DAILY] New day {today_str()}, start equity £{eq:.2f}")

    # ---------- entries ----------
    def evaluate_entry(self, sym, frame, price):
        row = frame.iloc[-1]
        if not bool(row["valid"]) or price is None:
            return
        x = row_features(row)
        p = self.model.predict(x)
        sl_pct, tp_pct = float(row["sl_pct"]), float(row["tp_pct"])
        ev, kelly = expected_value(self.model, p, sl_pct, tp_pct)
        self.signals[sym] = {"candle": int(row["close_time"]), "price": price, "prob": round(p, 4),
                             "ev": round(ev, 5), "sl_pct": round(sl_pct, 4), "tp_pct": round(tp_pct, 4),
                             "uptrend": bool(row["regime_ok"]), "rsi": round(float(row["rsi"]), 1)}
        log.info(f"[SIGNAL] {sym} price={price} p={p:.3f} ev={ev:+.4f} sl={sl_pct:.3%} tp={tp_pct:.3%} "
                 f"uptrend={bool(row['regime_ok'])} rsi={row['rsi']:.1f}")

        if sym in self.state["positions"]:
            return
        if REQUIRE_UPTREND and not row["regime_ok"]:
            return
        if self.model.updates < MIN_TRAINED_SAMPLES or ev <= MIN_EDGE:
            return
        counts = self.state["daily"]["trades"]
        if counts.get(sym, 0) >= MAX_TRADES_PER_DAY:
            log.info(f"[LIMIT] {sym} daily trade limit reached")
            return

        allowed, why = self.live_allowed()
        open_live = sum(1 for q in self.state["positions"].values() if not q["shadow"])
        live = allowed and not self.symbol_paused(sym) and open_live < MAX_OPEN_POSITIONS
        pos = None
        if live:
            pos = self._open_live(sym, price, p, ev, kelly, sl_pct, tp_pct, x, row)
        if pos is None:
            pos = self._open_shadow(sym, price, p, ev, kelly, sl_pct, tp_pct, x, row)
            log.info(f"[SHADOW] {sym} paper entry @ {price} (live blocked: {why if not allowed else 'limits/size'})")
        self.state["positions"][sym] = pos
        counts[sym] = counts.get(sym, 0) + 1
        self.save()

    def _size(self, equity, cash, kelly, sl_pct):
        risk_size = equity * RISK_PER_TRADE / (sl_pct + ROUND_TRIP_COST)
        return max(0.0, min(risk_size, equity * kelly, equity * TRADE_ALLOCATION, cash * 0.98))

    def _base_position(self, sym, p, ev, sl_pct, tp_pct, x, row):
        return {"symbol": sym, "entry_time": time.time(), "candle": int(row["close_time"]), "prob": p, "ev": ev,
                "sl_pct": sl_pct, "tp_pct": tp_pct, "features": x.tolist(), "stop_txid": None}

    def _open_shadow(self, sym, price, p, ev, kelly, sl_pct, tp_pct, x, row):
        eq = self.state["paper_equity"]
        size = self._size(eq, eq, kelly, sl_pct) or eq * 0.1
        fill = price * (1 + SLIPPAGE)
        pos = self._base_position(sym, p, ev, sl_pct, tp_pct, x, row)
        pos.update({"shadow": True, "entry_price": fill, "volume": size / fill, "cost_gbp": size,
                    "entry_fee": size * FEE_RATE, "sl_price": fill * (1 - sl_pct), "tp_price": fill * (1 + tp_pct)})
        return pos

    def _open_live(self, sym, price, p, ev, kelly, sl_pct, tp_pct, x, row):
        info = self.pairs[sym]
        try:
            gbp = self.broker.gbp()
            equity = self.live_equity(self.prices, gbp)
            size = self._size(equity, gbp, kelly, sl_pct)
            volume = floor_dp(size / price, info["lot_decimals"])
            if size < max(MIN_TRADE_GBP, info["costmin"]) or volume < info["ordermin"]:
                log.warning(f"[FUNDS] {sym} size £{size:.2f} / vol {volume} below minimum "
                            f"(ordermin {info['ordermin']}, costmin {info['costmin']}, GBP £{gbp:.2f})")
                return None
            fill = self.broker.market(sym, "buy", volume)
        except Exception as e:  # noqa: BLE001
            log.error(f"[ORDER FAIL] buy {sym}: {e}")
            self.last_error = f"buy {sym}: {e}"
            return None

        entry = fill["price"]
        pos = self._base_position(sym, p, ev, sl_pct, tp_pct, x, row)
        pos.update({"shadow": False, "entry_price": entry, "volume": fill["volume"], "cost_gbp": fill["cost"],
                    "entry_fee": fill["fee"], "sl_price": entry * (1 - sl_pct), "tp_price": entry * (1 + tp_pct),
                    "buy_txid": fill["txid"]})
        log.info(f"[BUY] {sym} {fill['volume']} @ {entry} cost £{fill['cost']:.2f} "
                 f"SL {pos['sl_price']:.{info['pair_decimals']}f} TP {pos['tp_price']:.{info['pair_decimals']}f}")
        if EXCHANGE_STOP:
            self._place_stop(sym, pos)
        return pos

    def _place_stop(self, sym, pos):
        try:
            vol = floor_dp(min(pos["volume"], self.broker.base_balance(sym)), self.pairs[sym]["lot_decimals"])
            if vol >= self.pairs[sym]["ordermin"]:
                pos["stop_txid"] = self.broker.place_stop(sym, vol, pos["sl_price"])
        except Exception as e:  # noqa: BLE001
            log.error(f"[ORDER FAIL] stop-loss {sym}: {e} (bot will manage the stop itself)")

    # ---------- exits ----------
    def manage_exits(self, prices):
        for sym in list(self.state["positions"]):
            pos = self.state["positions"][sym]
            price = prices.get(sym)
            if price is None:
                continue
            try:
                if not pos["shadow"] and pos.get("stop_txid"):
                    st = self.broker.status(pos["stop_txid"])
                    if st["status"] == "closed" and st["vol_exec"] > 0:
                        self._record_exit(sym, pos, st["price"], st["vol_exec"], st["fee"], "stop_loss_exchange")
                        continue
                    if st["status"] in ("canceled", "expired"):
                        pos["stop_txid"] = None
                        self._place_stop(sym, pos)

                age_bars = (time.time() - pos["entry_time"]) / (ENTRY_INTERVAL * 60)
                reason = None
                if price >= pos["tp_price"]:
                    reason = "take_profit"
                elif price <= pos["sl_price"]:
                    reason = "stop_loss"
                elif age_bars >= MAX_HOLD_BARS:
                    reason = "time_exit"
                if reason:
                    self._close(sym, pos, price, reason)
            except Exception as e:  # noqa: BLE001
                log.error(f"[EXIT ERROR] {sym}: {traceback.format_exc()}")
                self.last_error = f"exit {sym}: {e}"

    def _close(self, sym, pos, price, reason):
        if pos["shadow"]:
            fill = price * (1 - SLIPPAGE)
            self._record_exit(sym, pos, fill, pos["volume"], pos["volume"] * fill * FEE_RATE, reason)
            return
        if pos.get("stop_txid"):
            self.broker.cancel(pos["stop_txid"])
            st = self.broker.status(pos["stop_txid"])
            if st["status"] == "closed" and st["vol_exec"] > 0:
                self._record_exit(sym, pos, st["price"], st["vol_exec"], st["fee"], "stop_loss_exchange")
                return
            pos["stop_txid"] = None
        info = self.pairs[sym]
        vol = floor_dp(min(pos["volume"], self.broker.base_balance(sym)), info["lot_decimals"])
        if vol < info["ordermin"]:
            log.warning(f"[EXIT] {sym} balance {vol} below ordermin; position removed (closed outside bot?)")
            self._record_exit(sym, pos, price, pos["volume"], 0.0, "external_close")
            return
        fill = self.broker.market(sym, "sell", vol)
        self._record_exit(sym, pos, fill["price"], fill["volume"], fill["fee"], reason)

    def _record_exit(self, sym, pos, exit_price, volume, exit_fee, reason):
        entry_total = pos["cost_gbp"] + pos["entry_fee"]
        proceeds = volume * exit_price - exit_fee
        pnl = proceeds - entry_total
        net_ret = pnl / entry_total if entry_total > 0 else 0.0
        mode = "shadow" if pos["shadow"] else "live"
        t = {"symbol": sym, "mode": mode, "reason": reason, "entry_time": pos["entry_time"],
             "exit_time": time.time(), "exit_time_iso": utcnow().isoformat(timespec="seconds"),
             "entry_price": pos["entry_price"], "exit_price": exit_price, "volume": volume,
             "cost_gbp": round(pos["cost_gbp"], 4), "pnl_gbp": round(pnl, 4), "net_ret": net_ret,
             "prob": pos["prob"], "ev": pos["ev"], "sl_pct": pos["sl_pct"], "tp_pct": pos["tp_pct"],
             "features": pos["features"]}
        self.state["trades"].append(t)
        self.state["positions"].pop(sym, None)
        if mode == "live":
            self.state["daily"]["realised_gbp"] += pnl
            # Real fills include true slippage and fees: weight them above market-derived labels.
            self.model.learn(np.array(pos["features"]), 1.0 if net_ret > 0 else 0.0,
                             REAL_TRADE_WEIGHT, net_ret / max(pos["sl_pct"], 1e-6))
        else:
            self.state["paper_equity"] += pnl
        self.review_symbol(sym)
        try:
            self._log_trade_csv(t)
        except OSError as e:
            log.warning(f"[CSV] {e}")
        log.info(f"[SELL] {mode.upper()} {sym} {reason} @ {exit_price:.6g} pnl £{pnl:+.2f} ({net_ret:+.2%})")
        self.save()

    # ---------- startup reconciliation ----------
    def reconcile(self):
        if DRY_RUN:
            return
        bal = self.broker.balances()
        for sym in list(self.state["positions"]):
            pos = self.state["positions"][sym]
            if pos["shadow"] or sym not in self.pairs:
                continue
            if pos.get("stop_txid"):
                st = self.broker.status(pos["stop_txid"])
                if st["status"] == "closed" and st["vol_exec"] > 0:
                    self._record_exit(sym, pos, st["price"], st["vol_exec"], st["fee"], "stop_loss_exchange")
                    continue
            held = self.broker.base_balance(sym, bal)
            if held < 0.5 * pos["volume"]:
                log.warning(f"[RECONCILE] {sym}: holding {held}, expected {pos['volume']}; marking closed")
                self._record_exit(sym, pos, pos["entry_price"], pos["volume"], 0.0, "external_close")
            else:
                pos["volume"] = min(pos["volume"], held)
                if EXCHANGE_STOP and not pos.get("stop_txid"):
                    self._place_stop(sym, pos)
        log.info(f"[RECONCILE] GBP £{bal.get('ZGBP', 0.0):.2f}; positions: {list(self.state['positions'])}")

    # ---------- main loop ----------
    def cycle(self):
        self.prices = self.fetch_prices()
        self.roll_day(self.prices)
        self.manage_exits(self.prices)

        if time.time() - self.state["validation"].get("at", 0) > RETRAIN_HOURS * 3600:
            self.bootstrap()

        for sym in self.pairs:
            try:
                latest_closed = (int(time.time()) // (ENTRY_INTERVAL * 60)) * ENTRY_INTERVAL * 60
                if self.state["last_analyzed"].get(sym, 0) >= latest_closed:
                    continue                                   # no new closed candle yet
                frame = self.build_symbol_frame(sym)
                self.learn_online(sym, frame)
                self.evaluate_entry(sym, frame, self.prices.get(sym))
                self.state["last_analyzed"][sym] = int(frame["close_time"].iloc[-1])
            except Exception as e:  # noqa: BLE001
                log.error(f"[CYCLE] {sym}: {traceback.format_exc()}")
                self.last_error = f"{sym}: {e}"
        self.save()
        self._publish()

    def _publish(self):
        allowed, why = self.live_allowed()
        self.snapshot = {
            "status": "running", "time": utcnow().isoformat(timespec="seconds"),
            "mode": "DRY_RUN" if DRY_RUN else "LIVE", "live_trading_allowed": allowed, "reason": why,
            "validation": self.state["validation"], "model_updates": self.model.updates,
            "positions": {s: {k: v for k, v in p.items() if k != "features"} for s, p in self.state["positions"].items()},
            "stats_all": trade_stats(self.closed_trades()), "stats_live": trade_stats(self.closed_trades("live")),
            "stats_shadow": trade_stats(self.closed_trades("shadow")),
            "paper_equity": round(self.state["paper_equity"], 2), "daily": self.state["daily"],
            "paused_until": self.state["paused_until"], "signals": self.signals,
            "recent_trades": [{k: v for k, v in t.items() if k != "features"} for t in self.state["trades"][-20:]],
            "last_error": self.last_error,
            "weights": dict(zip(FEATURE_NAMES, [round(w, 4) for w in self.model.w.tolist()])),
        }

    def run(self):
        log.info(f"[BOT] Starting. mode={'DRY_RUN' if DRY_RUN else 'LIVE'} symbols={TRADE_SYMBOLS} "
                 f"entry={ENTRY_INTERVAL}m trend={TREND_INTERVAL}m fee={FEE_RATE} round_trip={ROUND_TRIP_COST:.3%}")
        while not self.pairs:
            try:
                self.load_pairs()
            except Exception as e:  # noqa: BLE001
                log.error(f"[BOT] load_pairs failed: {e}; retrying in 60s")
                time.sleep(60)
        self.broker = LiveBroker(self.api, self.pairs)
        try:
            self.reconcile()
        except Exception as e:  # noqa: BLE001
            log.error(f"[RECONCILE] failed: {e}")
        if self.model.updates == 0:
            self.bootstrap()
        while True:
            started = time.time()
            try:
                self.cycle()
            except Exception as e:  # noqa: BLE001
                log.error(f"[BOT LOOP ERROR] {traceback.format_exc()}")
                self.last_error = str(e)
            time.sleep(max(5, LOOP_SECONDS - (time.time() - started)))


# =====================================================================
# FLASK
# =====================================================================
app = Flask(__name__)
bot = TradingBot()


@app.route("/")
def home():
    return f"Kraken adaptive bot is live ({'DRY_RUN' if DRY_RUN else 'LIVE'})."


@app.route("/health")
def health():
    return "OK"


@app.route("/status")
def status():
    if STATUS_TOKEN and request.args.get("token") != STATUS_TOKEN:
        return jsonify({"error": "unauthorised"}), 401
    return jsonify(bot.snapshot)


if __name__ == "__main__":
    threading.Thread(target=bot.run, name="bot-loop", daemon=False).start()
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", 8080)), debug=False, use_reloader=False)
