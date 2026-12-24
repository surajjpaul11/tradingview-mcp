"""Run the same adjusted Yahoo simulation as Charts, without starting a server."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from tradingview_mcp.core.services.ema9_pullback_reclaim import PRESETS
from tradingview_mcp.core.services.reclaim_history import backtest_reclaim


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("symbol")
    parser.add_argument("--interval", choices=["5m", "15m"], default="5m")
    parser.add_argument("--period", choices=["1d", "5d", "1mo"], default="5d")
    parser.add_argument("--initial-capital", type=float, default=100000)
    parser.add_argument("--risk-pct", type=float, default=.25)
    parser.add_argument("--variant", choices=tuple(PRESETS), default="baseline")
    parser.add_argument("--min-rvol", type=float, help="Override the selected preset's volume threshold")
    parser.add_argument("--stop-buffer", type=float, default=.05)
    parser.add_argument("--commission-pct", type=float, default=0)
    parser.add_argument("--slippage-pct", type=float, default=0)
    parser.add_argument("--output", type=Path, help="Save fills, overlays, statistics and equity as JSON")
    args = vars(parser.parse_args())
    output = args.pop("output")
    result = backtest_reclaim(**args)
    print(json.dumps(result["stats"], indent=2))
    if output:
        output.write_text(json.dumps({"parameters": args, **result}, allow_nan=False))


if __name__ == "__main__":
    main()
