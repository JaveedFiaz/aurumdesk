"""Connects the MetaTrader 5 on this PC to the AurumDesk agent: delivers prices, carries out orders, keeps a backup.

Orders come only from the agent, which checks every one against the owner's limits first. They are carried out on an
Exness DEMO account only. That is looked up again right before each order, and there is no way to switch it off.
It never touches a trade it did not open itself, never signs in, and never sends the account number.
"""
import hashlib
import hmac
import http.client
import json
import os
import sys
import threading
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

    def connect(self):
        kind = http.client.HTTPSConnection if self.url.scheme == "https" else http.client.HTTPConnection
        return kind(self.url.netloc, timeout=90)

    def send(self, payload):
        body = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
        headers = {"Content-Type": "application/json", "Authorization": "Bearer " + self.token}
        try:
            if self.conn is None:
                self.conn = self.connect()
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


UNCLEAR = (mt5.TRADE_RETCODE_ERROR, mt5.TRADE_RETCODE_TIMEOUT, mt5.TRADE_RETCODE_CONNECTION)
SAYS = {mt5.TRADE_RETCODE_MARKET_CLOSED: "The market is closed.", mt5.TRADE_RETCODE_NO_MONEY: "There is not enough free margin.",
        mt5.TRADE_RETCODE_INVALID_STOPS: "The stop or target is too close to the price.", mt5.TRADE_RETCODE_REQUOTE: "The price moved away.",
        mt5.TRADE_RETCODE_PRICE_CHANGED: "The price moved away.", mt5.TRADE_RETCODE_PRICE_OFF: "There was no price.",
        mt5.TRADE_RETCODE_TRADE_DISABLED: "Trading is switched off for this account.", mt5.TRADE_RETCODE_SERVER_DISABLES_AT: "Exness does not accept orders from programs on this account.",
        mt5.TRADE_RETCODE_CLIENT_DISABLES_AT: "Algo Trading is switched off in MetaTrader 5."}


class Trader:
    """Carries out the agent's orders on the demo account and reports what MetaTrader 5 knows about them."""

    def __init__(self, token):
        self.token, self.used, self.results = token, set(), []

    def key(self, a):
        """A fingerprint, so the agent notices another account without ever learning the account number."""
        return hmac.new(self.token.encode(), ("%s@%s" % (a.login, a.server)).encode(), hashlib.sha256).hexdigest()[:16]

    @staticmethod
    def blocked(a):
        t = mt5.terminal_info()
        if t is None or not t.trade_allowed:
            return "Switch on Algo Trading in the toolbar of MetaTrader 5."
        if t.tradeapi_disabled:
            return "In MetaTrader 5, open Tools, Options, Expert Advisors and allow algorithmic trading through the Python API."
        if not a.trade_allowed:
            return "This sign-in can only look at the account. Sign in with the trading password of the demo account."
        if not a.trade_expert:
            return "Exness does not accept orders from programs on this account."
        return None

    def report(self, find):
        a = mt5.account_info()
        positions = mt5.positions_get()
        if a is None or positions is None:
            raise ConnectionError("MetaTrader 5 did not give the open trades yet.")
        ours = {f["magic"]: f for f in find}
        mine = [p for p in positions if p.magic in ours]
        out = {"key": self.key(a), "hedging": a.margin_mode == mt5.ACCOUNT_MARGIN_MODE_RETAIL_HEDGING, "blocked": self.blocked(a),
               "equity": float(a.equity), "freeMargin": float(a.margin_free), "trades": [], "results": self.results[:100],
               "positions": [{"ticket": str(p.identifier), "magic": p.magic, "volume": float(p.volume), "stop": float(p.sl), "target": float(p.tp),
                              "price": float(p.price_current), "profit": float(p.profit), "swap": float(p.swap)} for p in mine]}
        for magic, f in ours.items():
            position = f["position"] or next((str(p.identifier) for p in mine if p.magic == magic), None)
            if position is None:
                # Not open: perhaps already closed again. Without an answer nothing is said, because silence is not "no".
                recent = mt5.history_deals_get(int(time.time()) - 3 * 86400, int(time.time()) + 2 * 86400)
                if recent is None:
                    continue
                position = next((str(d.position_id) for d in recent if d.magic == magic and d.entry == mt5.DEAL_ENTRY_IN), None)
            deals = mt5.history_deals_get(position=int(position)) if position else ()
            if deals is None or (position and len(deals) == f["known"]):
                continue
            out["trades"].append({"magic": magic, "position": position, "deals": [
                {"ticket": str(d.ticket), "side": "IN" if d.entry == mt5.DEAL_ENTRY_IN else "OUT", "volume": float(d.volume), "price": float(d.price), "profit": float(d.profit),
                 "costs": float(d.commission + d.fee), "swap": float(d.swap), "reason": int(d.reason), "t": int(d.time_msc)} for d in deals][:200]})
        return out

    def carry_out(self, commands, asked_at):
        """`asked_at`: when the agent was asked, so no order can be older than that."""
        for c in commands:
            try:
                status, message = self.one(c, asked_at)
            except Exception as e:
                # Something broke around the order, so it may or may not have been placed.
                status, message = "UNCERTAIN", "%s: %s" % (type(e).__name__, e)
            self.results.append({"id": c["id"], "status": status, "message": message[:300]})
            print(time.strftime("%H:%M:%S ") + "Order %s %s: %s %s" % (c["kind"].lower(), c.get("symbol", ""), status.lower(), message), flush=True)

    def one(self, c, asked_at):
        account()  # Raises for anything but an Exness demo account.
        a = mt5.account_info()
        if a is None or a.trade_mode != mt5.ACCOUNT_TRADE_MODE_DEMO or self.key(a) != c["account"]:
            return "REJECTED", "Another account is signed in."
        blocked = self.blocked(a)
        if blocked or a.margin_mode != mt5.ACCOUNT_MARGIN_MODE_RETAIL_HEDGING:
            return "REJECTED", blocked or "This account joins trades of one market together."
        return self.open(c, asked_at) if c["kind"] == "OPEN" else self.change(c)

    def open(self, c, asked_at):
        if time.monotonic() - asked_at > 8:
            return "LATE", "The order arrived too late."
        held = mt5.positions_get()
        if held is None:
            return "REJECTED", "MetaTrader 5 did not answer."
        if c["magic"] in self.used or any(p.magic == c["magic"] for p in held):
            return "REJECTED", "This order was already carried out."
        if not c["stop"] or not mt5.symbol_select(c["symbol"], True):
            return "REJECTED", "The order has no stop or its market is not available."
        info, tick, buy = mt5.symbol_info(c["symbol"]), mt5.symbol_info_tick(c["symbol"]), c["side"] == "BUY"
        if info is None or tick is None or not info.point:
            return "REJECTED", "There was no price."
        price = tick.ask if buy else tick.bid
        moved = (price - c["price"]) * (1 if buy else -1)
        if moved > c["slip"]:
            return "REJECTED", "The price moved away."
        if (price - c["stop"]) * (1 if buy else -1) <= 0:
            return "REJECTED", "The price already reached the stop."
        self.used.add(c["magic"])
        return self.send(info, {"action": mt5.TRADE_ACTION_DEAL, "symbol": c["symbol"], "volume": float(c["volume"]), "type": mt5.ORDER_TYPE_BUY if buy else mt5.ORDER_TYPE_SELL,
                                "price": float(price), "sl": float(c["stop"]), "tp": float(c["target"]), "deviation": max(0, int((c["slip"] - max(0, moved)) / info.point)),
                                "magic": c["magic"], "comment": "AurumDesk", "type_time": mt5.ORDER_TIME_GTC})

    def change(self, c):
        p = next((p for p in mt5.positions_get() or () if str(p.identifier) == c["ticket"] and p.magic == c["magic"]), None)
        if p is None:
            return "REJECTED", "The trade is no longer open."
        info, tick = mt5.symbol_info(p.symbol), mt5.symbol_info_tick(p.symbol)
        if info is None or tick is None:
            return "REJECTED", "There was no price."
        if c["kind"] == "MODIFY":
            return self.send(None, {"action": mt5.TRADE_ACTION_SLTP, "symbol": p.symbol, "position": p.ticket, "sl": float(c["stop"]), "tp": float(c["target"]), "magic": c["magic"]})
        if abs(p.volume - c["has"]) > 1e-9 or c["volume"] > p.volume + 1e-9:
            return "REJECTED", "The trade changed in the meantime."
        buy = p.type == mt5.POSITION_TYPE_BUY
        return self.send(info, {"action": mt5.TRADE_ACTION_DEAL, "symbol": p.symbol, "volume": float(c["volume"]), "type": mt5.ORDER_TYPE_SELL if buy else mt5.ORDER_TYPE_BUY, "position": p.ticket,
                                "price": float(tick.bid if buy else tick.ask), "deviation": max(20, int(5 * (tick.ask - tick.bid) / info.point)), "magic": c["magic"], "comment": "AurumDesk", "type_time": mt5.ORDER_TIME_GTC})

    @staticmethod
    def send(info, request):
        if info is not None:
            request["type_filling"] = mt5.ORDER_FILLING_FOK if info.filling_mode & 1 else mt5.ORDER_FILLING_IOC if info.filling_mode & 2 else mt5.ORDER_FILLING_RETURN
        r = mt5.order_send(request)
        if r is None:
            return "UNCERTAIN", "MetaTrader 5 gave no answer (%s)." % (mt5.last_error(),)
        if r.retcode in (mt5.TRADE_RETCODE_DONE, mt5.TRADE_RETCODE_DONE_PARTIAL, mt5.TRADE_RETCODE_PLACED, mt5.TRADE_RETCODE_NO_CHANGES):
            return "DONE", ""
        text = SAYS.get(r.retcode, "MetaTrader 5 answered: %s (%d)." % (r.comment, r.retcode))
        return ("UNCERTAIN" if r.retcode in UNCLEAR else "REJECTED"), text


class Backup:
    """Keeps the agent's daily backup on this PC. The file is encrypted, and this program cannot open it."""
    KEEP = 14

    def __init__(self, agent, folder):
        self.agent, self.folder, self.thread = agent, folder, None

    def start(self):
        if self.thread is None or not self.thread.is_alive():
            self.thread = threading.Thread(target=self.fetch, daemon=True)
            self.thread.start()

    def fetch(self):
        part = os.path.join(self.folder, "download.part")
        try:
            os.makedirs(self.folder, exist_ok=True)
            conn = self.agent.connect()
            try:
                conn.request("GET", "/api/exness/backup", headers={"Authorization": "Bearer " + self.agent.token})
                res = conn.getresponse()
                if res.status != 200:
                    raise ConnectionError("error %d" % res.status)
                with open(part, "wb") as f:
                    while True:
                        data = res.read(1 << 16)  # Raises when the connection breaks off early.
                        if not data:
                            break
                        f.write(data)
            finally:
                conn.close()
            with open(part, "rb") as f:
                if f.read(8) != b"AURUMBK1":
                    raise ConnectionError("not a backup")
            os.replace(part, os.path.join(self.folder, time.strftime("aurumdesk-%Y-%m-%d.backup")))
            for old in sorted(n for n in os.listdir(self.folder) if n.startswith("aurumdesk-") and n.endswith(".backup"))[:-self.KEEP]:
                os.remove(os.path.join(self.folder, old))
            print(time.strftime("%H:%M:%S ") + "Backup saved in " + self.folder, flush=True)
        except Exception as e:
            print(time.strftime("%H:%M:%S ") + "The backup did not work: %s. It is tried again later." % e, flush=True)


NOTHING = {"catalogue": True, "prices": [], "candles": [], "history": None, "trading": {"find": [], "commands": []}, "backup": False}


class Reader:
    def __init__(self):
        self.clock, self.selected, self.details_at = 0, set(), 0.0
        self.wanted = NOTHING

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
    trader, backup = Trader(agent.token), Backup(agent, os.environ.get("AURUM_BACKUPS") or os.path.join(os.path.dirname(os.path.abspath(__file__)), "backups"))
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
            delivery = reader.read()
            delivery["trading"] = trader.report(reader.wanted["trading"]["find"])
            told, asked_at = len(delivery["trading"]["results"]), time.monotonic()
            # An answer that gets lost loses its orders too. The agent then finds out by looking, and nothing is sent twice.
            reader.wanted = {**NOTHING, **agent.send(delivery)}
            del trader.results[:told]
            trader.carry_out(reader.wanted["trading"]["commands"], asked_at)
            if reader.wanted["backup"]:
                backup.start()
            if reader.wanted["prices"]:
                say("Prices are arriving at the agent. Keep this window open.")
        except Problem as e:
            say(str(e))
            wait = 5
            try:
                agent.send({"problem": str(e)[:300]})
            except Exception:
                pass
            reader.wanted = NOTHING
        except (OSError, http.client.HTTPException, ValueError) as e:
            say("Waiting for the agent: %s" % (e or type(e).__name__))
            wait = 5 if not reader.wanted["trading"]["find"] else 2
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
