# Share trendline feedback from /charts

1. Select the symbol, interval, and history window. Turn on the Sloped Lines strategy if you want to correct a generated line.
2. Click **Line feedback**. Choose **Add missing line**, **Correct this line**, or **Mark as unwanted**. For the last two, click the generated line on the chart, or choose it by label and anchor dates. It appears dashed gray.
3. Choose the line's role and snap target. For an expected line, click **Draw expected line** and click two real candles. The blue line shows A and B, with exact UTC timestamps and prices beneath the chart. Use **Extend right** to project it to the last loaded candle.
4. Optionally add a reason and the as-of candle: the candle by which you expected the line to exist. This is a research annotation, not a change to strategy execution.
5. **Copy for AI** copies a short instruction and JSON. **Download JSON** creates an importable case, with candle data included by default for offline visual review. **Download PNG** is just a visual aid. Only share candle data with recipients allowed to receive it. Nothing is uploaded by this UI.

In a fresh browser, use **Line feedback → Import JSON**. A case with candle data restores the saved chart and shows the captured lines without fetching that symbol's history. Without embedded candles the chart requests the original fixed window when one was recorded, or the original range otherwise. Missing anchors are flagged, never moved to the nearest bar. Import is a read-only visual review, not an automatic strategy replay.

The version-1 JSON stores the actual and expected lines separately, the chart source and interval, UTC candle anchor timestamps (integer Unix seconds) and prices, the visible range, and replay metadata when available. Yahoo ticker symbols are provider identifiers; an exchange or timezone can be null if the feed did not provide it. Engine revision is a content hash returned by the strategy endpoint, not a Git commit. The as-of field is null unless selected. The optional candle fingerprint is SHA-256 of the UTF-8 compact JSON array of captured chart candles, with field order time/open/high/low/close/volume. Captured chart data is not a guarantee about a separate strategy run's candle input (for example, an updating live bar). Data revision and snapshot ID are independent provenance fields when provided by the API.

Run `npm run charts:build` then `node tests/chart_feedback_smoke.mjs` against a local fixture; it doesn't call market-data providers.
