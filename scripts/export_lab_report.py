"""Export a local, offline portfolio study. Includes the user's run metadata."""

import argparse
import json
from pathlib import Path

from tradingview_mcp.core.services.research_store import history


def export(record, destination):
    if record["state"] != "complete" or record["kind"] != "portfolio":
        raise ValueError("Choose a completed portfolio study")
    static = Path(__file__).resolve().parents[1] / "src/tradingview_mcp/ui/static"
    page = (static / "lab.html").read_text()
    script = (static / "lab.js").read_text().split("async function request(")[0]
    page = (
        page[: page.index("<main>")]
        + """<main>
    <h1>Portfolio lab · Saved study</h1>
    <p>Offline research report · Historical simulation on a fixed watchlist.
    Results depend on the sample and exclude dividends. No orders were placed.</p>
    <button id="replay" hidden></button>
    """
        + page[page.index('<div id="report"') :]
    )
    script += (
        "\nshow(" + json.dumps(record, allow_nan=False).replace("<", "\\u003c") + ");"
    )
    script += "\ndocument.getElementById('replay').hidden=true;"
    page = page.replace(
        '<script src="/static/lab.js"></script>', "<script>" + script + "</script>"
    )
    with Path(destination).open("x", encoding="utf-8") as file:
        file.write(page)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=int)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    export(history(args.run), args.output)
