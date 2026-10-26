#!/usr/bin/env python3
"""bi-dash data source template: prints dash/v1 JSON to stdout.

Copy to ~/.claude/bi-dash/sources/<name>.py, fill in collect(), and test with:
  python3 -I ~/.claude/bi-dash/sources/<name>.py | python3 -m json.tool

Rules: read-only, under 30 seconds, never print secrets. On failure, emit a note widget with
status "bad" (handled below) and still exit 0 so the message shows up in the pane.
"""
import json
import sys
import time


def collect():
    """Fetch data and return a list of dash/v1 widgets. Replace the body of this function."""
    # Example only: real numbers must come from a query or an API, never be made up.
    revenue = 12_500
    target = 15_000
    per_day = [("24", 3.1), ("25", 4.2), ("26", 5.2)]
    by_product = [("Product A", 7.4), ("Product B", 3.6), ("Product C", 1.5)]

    pct = revenue / target * 100
    return [
        {"type": "kpi", "group": "Summary", "title": "Revenue this month",
         "value": f"${revenue:,.0f}", "status": "info", "sub": "source: <source name>"},
        {"type": "gauge", "group": "Summary", "title": "Target progress", "percent": round(pct, 1),
         "status": "ok" if pct >= 90 else "warn" if pct >= 60 else "bad", "sub": "target $15,000"},
        {"type": "line", "group": "Trend", "title": "Revenue per day ($k)", "unit": "k",
         "points": [{"label": d, "value": v} for d, v in per_day]},
        {"type": "bar", "group": "Trend", "title": "By product ($k)", "unit": "k",
         "items": [{"label": n, "value": v} for n, v in by_product]},
        {"type": "table", "group": "Detail", "title": "Top products",
         "columns": ["Product", "Revenue ($k)"], "rows": [[n, v] for n, v in by_product]},
    ]


def main():
    try:
        widgets = collect()
    except Exception as e:  # show it in the pane instead of crashing silently
        widgets = [{"type": "note", "status": "bad", "text": f"{e.__class__.__name__}: {str(e)[:200]}"}]
    json.dump({"schema": "dash/v1", "generatedAt": int(time.time() * 1000), "widgets": widgets},
              sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
