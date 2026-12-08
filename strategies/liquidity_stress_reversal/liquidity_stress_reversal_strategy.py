"""Offline CLI for SPY Liquidity & Stress Reversal. See adjacent strategy spec."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

# Support direct execution from a source checkout, as other strategy CLIs do.
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
from tradingview_mcp.core.services.liquidity_stress_reversal import (  # noqa: E402
    Parameters, run_liquidity_stress_reversal,
)


def main():
    parser = argparse.ArgumentParser(description="SPY Liquidity & Stress Reversal (research only)")
    parser.add_argument("--input", required=True, type=Path, help="Timestamped SPY/indicator JSON")
    parser.add_argument("--output", required=True, type=Path, help="Output JSON report")
    args = parser.parse_args()
    try:
        data = json.loads(args.input.read_text())
        if data.get("symbol") != "SPY" or data.get("interval") != "1d":
            raise ValueError("input must specify symbol SPY and interval 1d")
        result = run_liquidity_stress_reversal(data["candles"], data["indicators"],
                                              Parameters(**data.get("parameters", {})))
        args.output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    except (ValueError, KeyError, TypeError, OSError) as exc:
        parser.error(str(exc))
    latest = result["signals"][-1] if result["signals"] else {}
    print(f"Research report: {args.output}\nLatest state: {latest.get('state', 'no_data')}\n"
          f"Next-open action: {latest.get('action', 'hold')}\n"
          f"Target exposure: {latest.get('target_exposure', 0):.0%}")


if __name__ == "__main__":
    main()
