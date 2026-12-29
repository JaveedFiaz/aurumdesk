"""A STAND-IN for the MetaTrader5 package, for tests only. Its account and prices are invented.

The price is read from the file named in FAKE_MT5_PRICES, for example {"XAUUSDm": 4319.8}.
"""
import json
import os
import time
from types import SimpleNamespace as N

TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_M30, TIMEFRAME_H1, TIMEFRAME_H4, TIMEFRAME_D1 = 60, 300, 900, 1800, 3600, 14400, 86400
TRADE_ACTION_DEAL, TRADE_ACTION_SLTP, ORDER_TIME_GTC, ORDER_FILLING_FOK, ORDER_FILLING_IOC, ORDER_FILLING_RETURN = 1, 6, 0, 0, 1, 2
ORDER_TYPE_BUY, ORDER_TYPE_SELL, POSITION_TYPE_BUY, DEAL_ENTRY_IN, ACCOUNT_MARGIN_MODE_RETAIL_HEDGING = 0, 1, 0, 0, 2
TRADE_RETCODE_REQUOTE, TRADE_RETCODE_PLACED, TRADE_RETCODE_DONE, TRADE_RETCODE_DONE_PARTIAL, TRADE_RETCODE_ERROR, TRADE_RETCODE_TIMEOUT = 10004, 10008, 10009, 10010, 10011, 10012
TRADE_RETCODE_INVALID_STOPS, TRADE_RETCODE_TRADE_DISABLED, TRADE_RETCODE_MARKET_CLOSED, TRADE_RETCODE_NO_MONEY, TRADE_RETCODE_PRICE_CHANGED, TRADE_RETCODE_PRICE_OFF = 10016, 10017, 10018, 10019, 10020, 10021
TRADE_RETCODE_NO_CHANGES, TRADE_RETCODE_SERVER_DISABLES_AT, TRADE_RETCODE_CLIENT_DISABLES_AT, TRADE_RETCODE_CONNECTION = 10025, 10026, 10027, 10031
ACCOUNT_TRADE_MODE_DEMO, SYMBOL_TRADE_MODE_FULL, COPY_TICKS_INFO = 0, 4, 1
CLOCK = 2 * 3600  # the broker's clock is two hours ahead
SPEC = {"XAUUSDm": (100, 0.01, 1.0, 2, 0.2), "BTCUSDm": (1, 0.01, 0.01, 2, 10.0), "EURUSDm": (100000, 0.00001, 1.0, 5, 0.0001)}
seen, ticks = {}, {k: [] for k in SPEC}
positions, deals, requests = {}, [], []  # `requests`: every order that was sent
answer = None  # a test can put a function here that answers instead


def _refresh():
    with open(os.environ["FAKE_MT5_PRICES"]) as f:
        prices = json.load(f)
    for k, bid in prices.items():
        if seen.get(k) != bid or not ticks[k] or time.time() + CLOCK - ticks[k][-1]["time_msc"] / 1000 > 20:
            seen[k] = bid
            ticks[k].append({"time_msc": int((time.time() + CLOCK) * 1000), "bid": bid, "ask": round(bid + SPEC[k][4], 5)})
    return prices


def initialize(*_):
    return True


def shutdown():
    pass


def terminal_info():
    return N(connected=True, trade_allowed=os.environ.get("FAKE_MT5_ALGO", "1") == "1", tradeapi_disabled=False)


def account_info():
    return N(login=123456, trade_mode=int(os.environ.get("FAKE_MT5_REAL", "0")) * 2, company="Exness Technologies Ltd", server="Exness-MT5Trial9", currency="USD", leverage=200, balance=10000.0, equity=10000.0 + sum(d.profit for d in deals) + sum(p.profit for p in positions_get()),
             margin_free=9000.0, margin_mode=2, trade_allowed=True, trade_expert=True)


def symbol_info(name):
    size, step, value, digits, _ = SPEC[name]
    return N(name=name, path="Test\\" + name, trade_contract_size=size, volume_min=0.01, volume_max=50.0, volume_step=0.01, trade_tick_size=step, trade_tick_value=value, digits=digits,
             trade_stops_level=0, point=step, currency_profit="USD", trade_mode=4, swap_mode=1, swap_long=-30.0, swap_short=10.0, swap_rollover3days=3, filling_mode=1)


def symbols_get():
    _refresh()  # fails until the test has written a price
    return [symbol_info(k) for k in SPEC]


def symbol_select(name, _on):
    return name in SPEC


def symbol_info_tick(name):
    _refresh()
    return N(**ticks[name][-1])


def copy_ticks_from(name, since, count, _flags):
    return [t for t in ticks[name] if t["time_msc"] >= since * 1000][:count]


def _rate(name, t, length):
    mid, step = _refresh()[name], SPEC[name][1]
    wave = ((t // length) % 7 - 3) * mid * 0.0004
    now = t // length == int(time.time() + CLOCK) // length
    close = mid if now else round(mid + wave, 5)
    open_ = round(mid + ((t // length - 1) % 7 - 3) * mid * 0.0004, 5)
    return {"time": t, "open": open_, "high": max(open_, close) + 20 * step, "low": min(open_, close) - 20 * step, "close": close, "tick_volume": 10, "spread": 20}


_loading = set()


def copy_rates_from_pos(name, length, _start, count):
    # Like the real one: the first answer holds only the newest candles, while the rest is loading.
    if (name, length) not in _loading:
        _loading.add((name, length))
        count = min(count, 2)
    last = int(time.time() + CLOCK) // length * length
    return [_rate(name, last - i * length, length) for i in reversed(range(count))]


def copy_rates_range(name, length, a, b):
    return [_rate(name, t, length) for t in range((a + length - 1) // length * length, min(b, int(time.time() + CLOCK)) + 1, length)]


def last_error():
    return (1, "Success")


def _result(p, price, volume):
    size, step, value = SPEC[p.symbol][:3]
    return round((price - p.price_open) * (1 if p.type == 0 else -1) / step * value * volume, 2)


def positions_get():
    for p in positions.values():
        t = symbol_info_tick(p.symbol)
        p.price_current = t.bid if p.type == 0 else t.ask
        p.profit = _result(p, p.price_current, p.volume)
        hit = [(r, x) for r, x in ((4, p.sl), (5, p.tp)) if x and (p.price_current - x) * (1 if p.type == 0 else -1) * (1 if r == 5 else -1) >= 0]
        if hit:
            _deal(p, 1, p.volume, p.price_current, hit[0][0])
    for k in [k for k, p in positions.items() if p.volume <= 0]:
        del positions[k]
    return tuple(N(**vars(p)) for p in positions.values())


def _deal(p, entry, volume, price, reason):
    deals.append(N(ticket=7000 + len(deals), position_id=p.identifier, magic=p.magic, entry=entry, volume=volume, price=price, profit=0.0 if entry == 0 else _result(p, price, volume),
                   commission=0.0, fee=0.0, swap=0.0, reason=reason, time_msc=int((time.time() + CLOCK) * 1000)))
    if entry:
        p.volume = round(p.volume - volume, 2)


def history_deals_get(*_, position=None):
    return tuple(d for d in deals if position is None or d.position_id == position)


def order_send(r):
    requests.append(r)
    if answer:
        return answer(r)
    if r["action"] == TRADE_ACTION_SLTP:
        if any(type(r[k]) is not float for k in ("sl", "tp")):
            return None  # as the real package does
        positions[r["position"]].sl, positions[r["position"]].tp = r["sl"], r["tp"]
    elif "position" in r:
        _deal(positions[r["position"]], 1, r["volume"], r["price"], 3)
    else:
        n = 5000 + len(requests)
        positions[n] = N(ticket=n, identifier=n, magic=r["magic"], symbol=r["symbol"], type=r["type"], volume=r["volume"], price_open=r["price"], price_current=r["price"], sl=r["sl"], tp=r["tp"], profit=0.0, swap=0.0)
        _deal(positions[n], 0, r["volume"], r["price"], 3)
    return N(retcode=TRADE_RETCODE_DONE, comment="done")
