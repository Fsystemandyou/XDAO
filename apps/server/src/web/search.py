"""One web search through ddgs. Reads {"query", "max", "backend"} from standard input, prints [{"title", "url", "body"}]."""

import json
import sys

from ddgs import DDGS
from ddgs.exceptions import DDGSException

sys.stdout.reconfigure(encoding="utf-8")
ask = json.loads(sys.stdin.buffer.read().decode("utf-8"))
try:
    found = DDGS(timeout=15).text(ask["query"], backend=ask["backend"], max_results=ask["max"])
except DDGSException as error:
    # The library says the same when there is nothing and when the search engine turned the request down.
    if "No results" not in str(error):
        raise
    found = []
print(json.dumps([{"title": r.get("title", ""), "url": r.get("href", ""), "body": r.get("body", "")} for r in found]))
