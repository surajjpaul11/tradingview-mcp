"""Synthetic causal and accounting checks; not evidence of strategy profitability."""
import copy
import unittest
from datetime import date, timedelta

from tradingview_mcp.core.services.liquidity_stress_reversal import (
    Parameters, align_inputs, run_liquidity_stress_reversal,
)


def fixture(closes, breadth=None, vix=None):
    candles, series = [], {k: [] for k in ("breadth", "vix", "vix3m", "hy_oas")}
    for i, close in enumerate(closes):
        day = str(date(2025, 1, 6) + timedelta(days=i))
        candles.append(dict(date=day, open=close, high=close+1, low=close-1, close=close))
        values = dict(breadth=(breadth or [60]*len(closes))[i],
                      vix=(vix or [15]*len(closes))[i], vix3m=20, hy_oas=3)
        for key, value in values.items():
            series[key].append(dict(date=day, available_at=day+"T15:59:00-05:00", value=value))
    return candles, series


def params(**kw):
    return Parameters(**(dict(fast_window=2, trend_window=3, long_window=3,
                              high_window=3, breadth_window=3, volatility_window=3,
                              credit_window=2, improvement_window=1, confirmation=2,
                              washout_memory=5, cost_bps=0) | kw))


class LiquidityStressReversalTests(unittest.TestCase):
    def test_next_open_and_pending_signal(self):
        c, s = fixture([100, 100, 100, 101, 102, 110], [40, 40, 40, 50, 60, 70])
        partial = run_liquidity_stress_reversal(c[:5], s, params())
        self.assertEqual(partial['signals'][-1]['action'], 'buy')
        self.assertEqual(partial['fills'], [])
        self.assertIsNotNone(partial['pending_order'])
        full = run_liquidity_stress_reversal(c, s, params())
        self.assertEqual(full['fills'][0]['price'], 110)
        self.assertEqual(full['fills'][0]['signal_date'], c[4]['date'])
        self.assertEqual(full['fills'][0]['fill_date'], c[5]['date'])

    def test_defensive_exit_without_prior_exuberance(self):
        c, s = fixture([100,100,100,101,102,103,90,80,70],
                       [40,40,40,50,60,70,60,50,40], [15]*6+[25]*3)
        r = run_liquidity_stress_reversal(c, s, params())
        self.assertEqual(r['signals'][7]['state'], 'defensive')
        self.assertEqual(r['fills'][-1]['side'], 'sell')
        self.assertEqual(r['fills'][-1]['price'], 70)

    def test_washout_not_buy_and_recovery_failure(self):
        # Prevent the faster trend route to exercise staged recovery after warmup.
        p = params(trend_window=6, confirmation=1)
        c, s = fixture([100]*6+[90,80,85,86,87,70,69],
                       [60]*6+[10,10,40,60,60,50,40],
                       [15]*6+[30,40,15,15,15,15,15])
        r = run_liquidity_stress_reversal(c, s, p)
        self.assertEqual(r['signals'][6]['action'], 'hold')
        recovery = r['signals'][9]
        self.assertEqual(recovery['state'], 'recovery')
        self.assertEqual(recovery['target_exposure'], .5)
        self.assertEqual(recovery['recovery_floor'], 79)
        self.assertEqual(r['signals'][11]['state'], 'recovery_failed')
        self.assertEqual(r['fills'][-1]['price'], 69)

    def test_availability_and_staleness(self):
        c, s = fixture([100]*10)
        s['hy_oas'][0]['available_at'] = c[0]['date']+'T16:01:00-05:00'
        rows = align_inputs(c, s)
        self.assertIsNone(rows[0]['hy_oas'])
        self.assertEqual(rows[1]['hy_oas'], 3)
        s['breadth'] = s['breadth'][:1]
        self.assertIsNone(align_inputs(c, s)[4]['breadth'])
        self.assertEqual(run_liquidity_stress_reversal(c, s, params())['signals'][-1]['state'], 'data_unavailable')

    def test_future_data_cannot_rewrite_past(self):
        c, s = fixture([100,100,100,101,102,110,90,80], [40,40,40,50,60,70,40,20])
        first = run_liquidity_stress_reversal(c[:6], s, params())
        changed = copy.deepcopy(s)
        for key in changed:
            for row in changed[key][6:]:
                row['value'] = 99
        second = run_liquidity_stress_reversal(c, changed, params())
        self.assertEqual(first['signals'], second['signals'][:6])
        self.assertEqual(first['equity_curve'], second['equity_curve'][:len(first['equity_curve'])])

    def test_costs_and_mark_to_market_drawdown(self):
        c, s = fixture([100,100,100,101,102,110,55], [40,40,40,50,60,70,70])
        r = run_liquidity_stress_reversal(c, s, params(cost_bps=10))
        self.assertAlmostEqual(r['fills'][0]['cost'], 10000/1.001*.001)
        self.assertAlmostEqual(r['equity_curve'][-1]['cash'], 0)
        self.assertLess(r['max_drawdown_pct'], -50)
        self.assertEqual(len(r['fills']), 1)  # No fictitious end-of-data liquidation.

    def test_invalid_inputs_and_empty_history(self):
        c, s = fixture([100]*5)
        with self.assertRaises(ValueError):
            align_inputs(c[::-1], s)
        s['vix'][0]['available_at'] = c[0]['date']+'T16:00:00'
        with self.assertRaises(ValueError):
            align_inputs(c, s)
        with self.assertRaises(ValueError):
            Parameters(confirmation=0)
        with self.assertRaises(ValueError):
            Parameters(cost_bps=float('nan'))
        r = run_liquidity_stress_reversal([], {}, params())
        self.assertEqual(r['fills'], [])
        self.assertIsNone(r['evaluation_start'])


if __name__ == '__main__':
    unittest.main()
