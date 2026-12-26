"""A STAND-IN for the MetaTrader5 package, for tests only. Its account and prices are invented.

The price is read from the file named in FAKE_MT5_PRICES, for example {"XAUUSDm": 4319.8}.
"""
import json
import os
import time
from types import SimpleNamespace as N

TIMEFRAME_M1, TIMEFRAME_M5, TIMEFRAME_M15, TIMEFRAME_M30, TIMEFRAME_H1, TIMEFRAME_H4, TIMEFRAME_D1 = 60, 300, 900, 1800, 3600, 14400, 86400
ACCOUNT_TRADE_MODE_DEMO, SYMBOL_TRADE_MODE_FULL, COPY_TICKS_INFO = 0, 4, 1
CLOCK = 2 * 3600  # the broker's clock is two hours ahead
SPEC = {"XAUUSDm": (100, 0.01, 1.0, 2, 0.2), "BTCUSDm": (1, 0.01, 0.01, 2, 10.0), "EURUSDm": (100000, 0.00001, 1.0, 5, 0.0001)}
seen, ticks = {}, {k: [] for k in SPEC}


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
    return N(connected=True)


def account_info():
    return N(login=123456, trade_mode=int(os.environ.get("FAKE_MT5_REAL", "0")) * 2, company="Exness Technologies Ltd", server="Exness-MT5Trial9", currency="USD", leverage=200, balance=10000.0)


def symbol_info(name):
    size, step, value, digits, _ = SPEC[name]
    return N(name=name, path="Test\\" + name, trade_contract_size=size, volume_min=0.01, volume_max=50.0, volume_step=0.01, trade_tick_size=step, trade_tick_value=value, digits=digits,
             trade_stops_level=0, point=step, currency_profit="USD", trade_mode=4, swap_mode=1, swap_long=-30.0, swap_short=10.0, swap_rollover3days=3)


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


def copy_rates_from_pos(name, length, _start, count):
    last = int(time.time() + CLOCK) // length * length
    return [_rate(name, last - i * length, length) for i in reversed(range(count))]


def copy_rates_range(name, length, a, b):
    return [_rate(name, t, length) for t in range((a + length - 1) // length * length, min(b, int(time.time() + CLOCK)) + 1, length)]
