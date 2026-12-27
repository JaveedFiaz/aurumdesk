"""Tests of the program for the PC against the stand-in for MetaTrader 5 in e2e/fake-mt5. No real account is involved."""
import json
import os
import sys
import tempfile
import time
import unittest
from types import SimpleNamespace as N

here = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [here, os.path.join(here, "..", "e2e", "fake-mt5")]
os.environ["FAKE_MT5_PRICES"] = os.path.join(tempfile.mkdtemp(), "prices.json")
import MetaTrader5 as mt5  # noqa: E402
import exness_prices as app  # noqa: E402


def price(gold):
    with open(os.environ["FAKE_MT5_PRICES"], "w") as f:
        json.dump({"XAUUSDm": gold}, f)


class Orders(unittest.TestCase):
    def setUp(self):
        mt5.positions.clear(), mt5.deals.clear(), mt5.requests.clear()
        mt5.answer = None
        os.environ.pop("FAKE_MT5_REAL", None), os.environ.pop("FAKE_MT5_ALGO", None)
        price(4320.0)
        self.t = app.Trader("token")
        self.key = self.t.key(mt5.account_info())

    def order(self, **o):
        return {"id": "a", "kind": "OPEN", "account": self.key, "magic": 77, "symbol": "XAUUSDm", "side": "BUY", "volume": 0.02, "stop": 4311, "target": 4345, "price": 4320.2, "slip": 2.25, **o}

    def run_(self, c, age=0.0):
        self.t.carry_out([c], time.monotonic() - age)
        r = self.t.results.pop()
        return r["status"], r["message"]

    def test_open_follow_and_close(self):
        self.assertEqual(self.run_(self.order())[0], "DONE")
        r = mt5.requests[0]
        self.assertEqual((r["sl"], r["tp"], r["magic"], r["volume"], type(r["sl"])), (4311.0, 4345.0, 77, 0.02, float))
        rep = self.t.report([{"magic": 77, "position": None, "known": 0}])
        ticket = rep["trades"][0]["position"]
        self.assertEqual((len(rep["positions"]), [d["side"] for d in rep["trades"][0]["deals"]]), (1, ["IN"]))
        base = {"id": "p:x", "account": self.key, "magic": 77, "ticket": ticket}
        self.assertEqual(self.run_({**base, "kind": "MODIFY", "stop": 4319, "target": 4345})[0], "DONE")
        self.assertEqual(self.run_({**base, "kind": "CLOSE", "has": 0.02, "volume": 0.01})[0], "DONE")
        self.assertEqual(self.run_({**base, "kind": "CLOSE", "has": 0.02, "volume": 0.01})[0], "REJECTED")  # out of date
        self.assertEqual(self.run_({**base, "kind": "CLOSE", "has": 0.01, "volume": 0.01})[0], "DONE")
        rep = self.t.report([{"magic": 77, "position": ticket, "known": 1}])
        self.assertEqual((rep["positions"], len(rep["trades"][0]["deals"])), ([], 3))
        self.assertEqual(self.t.report([{"magic": 77, "position": ticket, "known": 3}])["trades"], [])

    def test_never_on_a_real_or_another_account(self):
        self.assertEqual(self.run_(self.order(account="0" * 16))[0], "REJECTED")
        os.environ["FAKE_MT5_REAL"] = "1"
        self.run_(self.order())
        with self.assertRaises(app.Problem):
            app.account()
        self.assertEqual(mt5.requests, [])

    def test_never_twice_late_or_without_a_stop(self):
        self.assertEqual(self.run_(self.order(), age=9)[0], "LATE")
        self.assertEqual(self.run_(self.order(stop=0))[0], "REJECTED")
        self.assertEqual(self.run_(self.order())[0], "DONE")
        self.assertEqual(self.run_(self.order())[0], "REJECTED")
        self.t.used.clear()  # as after a restart of the program
        self.assertEqual(self.run_(self.order())[0], "REJECTED")
        self.assertEqual(len(mt5.requests), 1)

    def test_price_that_moved_away(self):
        price(4324.0)
        self.assertEqual(self.run_(self.order()), ("REJECTED", "The price moved away."))
        price(4310.0)
        self.assertEqual(self.run_(self.order(magic=78)), ("REJECTED", "The price already reached the stop."))
        self.assertEqual(mt5.requests, [])

    def test_unclear_answers(self):
        for n, (reply, status) in enumerate([(None, "UNCERTAIN"), (N(retcode=10012, comment="timeout"), "UNCERTAIN"), (N(retcode=10031, comment=""), "UNCERTAIN"), (N(retcode=10019, comment=""), "REJECTED"), (N(retcode=10018, comment=""), "REJECTED")]):
            mt5.answer = lambda _r, reply=reply: reply
            self.assertEqual(self.run_(self.order(magic=100 + n))[0], status)

        def broken(_):
            raise OSError("pipe")
        mt5.answer = broken
        self.assertEqual(self.run_(self.order(magic=200))[0], "UNCERTAIN")

    def test_only_its_own_trades(self):
        self.run_(self.order(magic=5))
        other = str(next(iter(mt5.positions)))
        self.assertEqual(self.t.report([{"magic": 77, "position": None, "known": 0}])["positions"], [])
        self.assertEqual(self.run_({"id": "p:x", "kind": "CLOSE", "account": self.key, "magic": 77, "ticket": other, "has": 0.02, "volume": 0.02})[0], "REJECTED")
        self.assertEqual(len(mt5.requests), 1)

    def test_algo_trading_off(self):
        os.environ["FAKE_MT5_ALGO"] = "0"
        self.assertIn("Algo Trading", self.t.report([])["blocked"])
        self.assertEqual(self.run_(self.order())[0], "REJECTED")

    def test_account_number_is_not_sent(self):
        self.assertNotIn("123456", json.dumps(self.t.report([])) + json.dumps(app.account()))


if __name__ == "__main__":
    unittest.main()
