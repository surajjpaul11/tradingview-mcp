import unittest
from datetime import date, datetime, time, timezone
from io import StringIO

from tradingview_mcp.core.services.auction_profile import candle_profile
from tradingview_mcp.core.services.auction_replay import NS, Print, read_prints, replay_session


def candles(volumes):
    return [dict(time=i*60, low=100+i, high=100+i, volume=v) for i, v in enumerate(volumes)]


class Profiles(unittest.TestCase):
    def test_ties_and_nearest_rank(self):
        p = candle_profile(candles([5, 10, 1, 10, 5]), 0, 300)
        self.assertEqual((p.poc, p.lvns, p.hvns), (101.5, (102.5,), (101.5, 103.5)))
        p = candle_profile(candles([3, 5, 3]), 0, 180)
        self.assertEqual((p.val, p.vah), (100, 102))

    def test_spread_and_boundary(self):
        p = candle_profile([dict(time=0, low=100.5, high=102, volume=90)], 0, 60)
        self.assertEqual(p.bins, ((100, 101, 30), (101, 102, 60)))
        self.assertTrue(p.estimated)

    def test_fixed_window(self):
        p = candle_profile(candles([7, 0, 3]), 0, 180, available_at=300)
        self.assertEqual(p.lvns, ())
        self.assertEqual(p, candle_profile(candles([7, 0, 3, 999]), 0, 180, available_at=300))
        with self.assertRaises(ValueError):
            candle_profile(candles([1]), 0, 60, available_at=59)
        with self.assertRaises(ValueError):
            candle_profile(candles([1]), 0, 120)
        with self.assertRaises(ValueError):
            candle_profile(candles([0]), 0, 60)


class ReplayTests(unittest.TestCase):
    day = date(2026, 7, 6)
    start = int(datetime(2026, 7, 6, 13, 30, tzinfo=timezone.utc).timestamp())

    def tape(self):
        return [Print((self.start + i*60)*NS, i, "NQU6", 100+i, 1, "buy") for i in range(5)]

    def run_tape(self, tape, **kwargs):
        return replay_session(tape, "NQU6", self.day, close=time(9, 35), **kwargs)

    def test_threshold_delta_and_aggregation(self):
        rows = "ts_ns,sequence,contract,price,size,side\n" + "".join(
            f"{self.start*NS},{i},NQU6,100.25,{n},{side}\n"
            for i, (n, side) in enumerate([(29, "buy"), (29, "buy"), (30, "sell"), (50, "unknown")], 1)
        )
        tape = self.tape()
        result = self.run_tape(tape[:1] + list(read_prints(StringIO(rows))) + tape[1:])
        self.assertEqual([t.size for t in result.large_trades], [30])
        self.assertEqual(result.unknown_volume, 50)
        self.assertEqual(result.minutes[0]["cvd"], 29)
        self.assertEqual(result.five_minutes[0], dict(time=self.start, open=100, high=104,
                         low=100, close=104, volume=143, cvd=33))
        self.assertEqual(sum(b[2] for b in result.profile.bins), 143)
        self.assertFalse(result.profile.estimated)
        self.assertEqual(self.run_tape(tape).minutes[0]["cvd"], 1)

    def test_impulse(self):
        t = self.start
        r = self.run_tape(self.tape(), impulse=(t+60, t+120, t+240))
        self.assertEqual(r.profile.bins, ((101, 102, 1),))
        self.assertEqual(r.profile.available_at, t+240)

    def test_invalid_feeds(self):
        tape = self.tape()
        for bad in (tape[1:], tape[::-1], tape[:1]+tape,
                    [Print(self.start*NS, 0, "OTHER", 100, 1, "buy")]+tape[1:],
                    [Print(t.ts_ns, 0, "NQU6", 100, 1, "unknown") for t in tape]):
            with self.assertRaises(ValueError):
                self.run_tape(bad)
        with self.assertRaises(ValueError):
            list(read_prints(StringIO("price,size\n100,1")))

    def test_winter_full_session(self):
        start = int(datetime(2026, 1, 5, 14, 30, tzinfo=timezone.utc).timestamp())
        tape = (Print((start+i*60)*NS, i, "NQH6", 100, 1, "sell") for i in range(391))
        r = replay_session(tape, "NQH6", date(2026, 1, 5))
        self.assertEqual((len(r.minutes), len(r.five_minutes), r.minutes[-1]["cvd"]), (390, 78, -390))
