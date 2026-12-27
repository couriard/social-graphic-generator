#!/usr/bin/env python3
"""Static file server for local development that never lets the browser
cache a response.

Why this exists: `python3 -m http.server` sends a `Last-Modified` header
but no `Cache-Control` header. With no explicit cache policy, browsers
fall back to heuristic caching (RFC 7234 4.2.2) for CSS/JS -- especially
ES module graphs loaded via <script type="module"> -- so a normal page
reload can silently keep serving a stale module even after the file on
disk has changed. Only a hard/cache-busted reload (or clearing site
data) was guaranteed to pick up new code. This is the root cause behind
bugs that seem to come back after a fix, but not on a truly fresh load.

This is a drop-in replacement for `python3 -m http.server <port>`: same
directory-serving behaviour, same CLI (`python3 dev-server-nocache.py
[port]`, default 4321), but every response carries headers that forbid
any caching, so every reload -- normal or hard -- always re-fetches
every file from disk.
"""
import http.server
import sys


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4321
    http.server.test(HandlerClass=NoCacheHandler, port=port)
