"""Reads prices from the MetaTrader 5 on this PC and delivers them to the AurumDesk agent.

It only reads. There is no code here that signs in, places, changes or closes an order, and it never sends the
account number. It stops at anything but an Exness demo account.
"""
import http.client
import json
import os
import sys
import time
from urllib.parse import urlsplit

import MetaTrader5 as mt5

MAX_TICKS = 4000
LENGTHS = {"1m": mt5.TIMEFRAME_M1, "5m": mt5.TIMEFRAME_M5, "15m": mt5.TIMEFRAME_M15, "30m": mt5.TIMEFRAME_M30,
           "1h": mt5.TIMEFRAME_H1, "4h": mt5.TIMEFRAME_H4, "1d": mt5.TIMEFRAME_D1}


class Problem(Exception):
    """Something the owner can fix. Shown here and on the dashboard."""


class Agent:
    def __init__(self, url, token):
        self.url, self.token, self.conn = urlsplit(url), token, None

    def send(self, payload):
        body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
        headers = {"Content-Type": "application/json", "Authorization": "Bearer " + self.token}
        try:
            if self.conn is None:
                kind = http.client.HTTPSConnection if self.url.scheme == "https" else http.client.HTTPConnection
                self.conn = kind(self.url.netloc, timeout=90)
            self.conn.request("POST", "/api/exness/prices", body, headers)
            res = self.conn.getresponse()
            data = res.read()
        except Exception:
            self.close()
            raise
        if res.status == 200:
            return json.loads(data)
        self.close()
        try:
            text = json.loads(data)["error"]
        except Exception:
            text = "The agent answered with error %d. It may still be starting." % res.status
        if res.status in (401, 422):
            raise Problem("This file no longer fits the agent. Download it again from Settings." if res.status == 401 else text)
        raise ConnectionError(text)

    def close(self):
        if self.conn:
            self.conn.close()
        self.conn = None


def connect():
    path = os.environ.get("MT5_PATH")
    if not (mt5.initialize(path) if path else mt5.initialize()):
        raise Problem("MetaTrader 5 did not open. Install it from Exness, open it and sign in to your demo account.")


def account():
    terminal, a = mt5.terminal_info(), mt5.account_info()
    if terminal is None:
        mt5.shutdown()
        connect()
        terminal, a = mt5.terminal_info(), mt5.account_info()
    if a is None:
        raise Problem("MetaTrader 5 is open but not signed in. Sign in to your Exness demo account.")
    if a.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO:
        raise Problem("MetaTrader 5 is signed in to a real account. Sign in to your Exness demo account instead.")
    if "exness" not in (a.company + " " + a.server).lower():
        raise Problem("MetaTrader 5 is not signed in to Exness.")
    if terminal is None or not terminal.connected:
        raise Problem("MetaTrader 5 has no connection to Exness. Check the internet and the sign-in.")
    return {"demo": True, "company": a.company, "server": a.server, "currency": a.currency,
            "leverage": float(a.leverage), "balance": float(a.balance)}


def describe(s):
    return {"symbol": s.name, "path": s.path[:200], "contractSize": float(s.trade_contract_size), "minLot": float(s.volume_min),
            "maxLot": float(s.volume_max), "lotStep": float(s.volume_step), "tickSize": float(s.trade_tick_size),
            "tickValue": float(s.trade_tick_value), "digits": int(s.digits),
            "stopTicks": float(s.trade_stops_level * s.point / s.trade_tick_size) if s.trade_tick_size else 0.0,
            "currency": s.currency_profit, "tradable": s.trade_mode == mt5.SYMBOL_TRADE_MODE_FULL,
            "swap": {"mode": int(s.swap_mode), "long": float(s.swap_long), "short": float(s.swap_short),
                     "triple": int(s.swap_rollover3days), "point": float(s.point)}}


def moves(symbol, after):
    """Every price move after `after`, oldest first, and whether there are more."""
    ticks = mt5.copy_ticks_from(symbol, after // 1000, MAX_TICKS, mt5.COPY_TICKS_INFO)
    if ticks is None:
        raise ConnectionError("MetaTrader 5 did not give the missed prices of %s yet." % symbol)
    more = len(ticks) == MAX_TICKS
    out = [[int(t["time_msc"]), float(t["bid"]), float(t["ask"])] for t in ticks
           if t["time_msc"] > after and t["bid"] > 0 and t["ask"] >= t["bid"]]
    if more and out and out[0][0] != out[-1][0]:
        out = [m for m in out if m[0] < out[-1][0]]  # The last moment may continue in the next part.
    return out, more and bool(out)


def candles(rows):
    return [[int(r["time"]) * 1000, float(r["open"]), float(r["high"]), float(r["low"]), float(r["close"])] for r in rows]


class Reader:
    def __init__(self):
        self.clock, self.selected, self.details_at = 0, set(), 0.0
        self.wanted = {"catalogue": True, "prices": [], "candles": [], "history": None}

    def select(self, symbol):
        if symbol not in self.selected and mt5.symbol_select(symbol, True):
            self.selected.add(symbol)

    def read(self):
        w, out = self.wanted, {"account": account(), "quotes": [], "ticks": [], "candles": []}
        if w["catalogue"]:
            out["catalogue"] = [describe(s) for s in mt5.symbols_get() or []][:5000]
            if not out["catalogue"]:
                raise ConnectionError("MetaTrader 5 is still loading its markets.")
        latest = {}
        for p in w["prices"]:
            self.select(p["symbol"])
            t = mt5.symbol_info_tick(p["symbol"])
            if t is not None and t.bid > 0 and t.ask >= t.bid:
                latest[p["symbol"]] = t
        now = time.time() * 1000
        if latest:
            # MetaTrader writes times by the broker's clock, which differs from UTC by whole half hours.
            ahead = max(t.time_msc for t in latest.values()) - now
            half = round(ahead / 1800000) * 1800000
            if abs(ahead - half) < 60000:
                self.clock = half
        out["clock"] = self.clock
        for symbol, t in latest.items():
            out["quotes"].append({"symbol": symbol, "bid": float(t.bid), "ask": float(t.ask), "t": int(t.time_msc),
                                  "open": now + self.clock - t.time_msc < 60000})
        for p in w["prices"]:
            if p["after"] is not None:
                list_, more = moves(p["symbol"], p["after"])
                out["ticks"].append({"symbol": p["symbol"], "moves": list_, "more": more})
        for c in w["candles"]:
            rows = mt5.copy_rates_from_pos(c["symbol"], LENGTHS[c["length"]], 0, c["count"])
            if rows is not None and len(rows):
                out["candles"].append({"symbol": c["symbol"], "length": c["length"],
                                       "list": [k + [float(r["tick_volume"])] for k, r in zip(candles(rows), rows)]})
        if w["prices"] and time.monotonic() - self.details_at > 60:
            self.details_at = time.monotonic()
            infos = [mt5.symbol_info(p["symbol"]) for p in w["prices"]]
            out["details"] = [describe(s) for s in infos if s is not None][:100]
        if w["history"]:
            out["history"] = self.history(w["history"])
        return out

    def history(self, h):
        self.select(h["symbol"])
        rows = mt5.copy_rates_range(h["symbol"], mt5.TIMEFRAME_M1, h["from"] // 1000, h["to"] // 1000)
        info, answer = mt5.symbol_info(h["symbol"]), {"id": h["id"], "from": h["from"], "to": h["to"], "list": [], "error": None}
        if rows is None or info is None:
            answer["error"] = "MetaTrader 5 could not load the prices of that time."
        else:
            answer["list"] = [k + [float(r["spread"] * info.point)] for k, r in zip(candles(rows), rows) if h["from"] <= k[0] < h["to"]][:1500]
        return answer


def main():
    agent, reader = Agent(os.environ["AURUM_URL"], os.environ["AURUM_TOKEN"]), Reader()
    pause = 1.0 if agent.url.scheme == "https" else 0.5
    said, once = None, "--once" in sys.argv

    def say(text):
        nonlocal said
        if text != said:
            print(time.strftime("%H:%M:%S ") + text, flush=True)
            said = text

    say("Opening MetaTrader 5...")
    started = False
    while True:
        wait = pause
        try:
            if not started:
                connect()
                started = True
            reader.wanted = agent.send(reader.read())
            if reader.wanted["prices"]:
                say("Prices are arriving at the agent. Keep this window open.")
        except Problem as e:
            say(str(e))
            wait = 5
            try:
                agent.send({"problem": str(e)[:300]})
            except Exception:
                pass
            reader.wanted["catalogue"] = True
        except (OSError, http.client.HTTPException, ValueError) as e:
            say("Waiting for the agent: %s" % (e or type(e).__name__))
            wait = 5
        if once and reader.wanted["prices"]:
            return
        time.sleep(wait)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
    finally:
        mt5.shutdown()
