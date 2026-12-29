#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Serve this checkout only on loopback. Web Serial requires a secure context."""
import argparse
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.request
from urllib.parse import urlsplit
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
AMSAT_TLE_URL = 'https://www.amsat.org/tle/daily-bulletin.txt'
AMSAT_TLE_ROUTE = '/data/amsat-tle.txt'
TLE_MAX_BYTES = 1000000


def looks_like_tle(text):
    lines = text.splitlines()
    return any(line.startswith('1 ') for line in lines) and any(line.startswith('2 ') for line in lines)


def fetch_tle(url, timeout=15):
    request = urllib.request.Request(url, headers={'Accept': 'text/plain',
                                                   'User-Agent': 'dm32-web-cps-flasher-local'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        body = response.read(TLE_MAX_BYTES + 1)
    if len(body) > TLE_MAX_BYTES:
        raise ValueError('bulletin exceeds %d bytes' % TLE_MAX_BYTES)
    return body.decode('utf-8')


class LocalSite(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js':'text/javascript',
                      '.json':'application/json', '.webmanifest':'application/manifest+json'}
    # The published site only has the copy fetched at deploy time; the local server pulls the
    # latest bulletin from the same URL on every request and keeps that copy as its offline fallback.
    tle_url = AMSAT_TLE_URL
    tle_cache = ROOT / 'data' / 'amsat-tle.txt'

    def log_request(self, code='-', size='-'):
        if isinstance(code, int) and code >= 400:
            super().log_request(code, size)

    def list_directory(self, path):
        self.send_error(404)

    def do_GET(self):
        if urlsplit(self.path).path == AMSAT_TLE_ROUTE:
            self.send_tle()
            return
        super().do_GET()

    def do_HEAD(self):
        if urlsplit(self.path).path == AMSAT_TLE_ROUTE:
            self.send_tle(head_only=True)
            return
        super().do_HEAD()

    def send_tle(self, head_only=False):
        try:
            text = fetch_tle(self.tle_url)
            if not looks_like_tle(text):
                raise ValueError('response is not a TLE bulletin')
        except Exception as error:
            print('AMSAT bulletin fetch failed (%s); trying %s' % (error, self.tle_cache),
                  file=sys.stderr, flush=True)
        else:
            self.store_tle(text)
            self.send_text(200, text, head_only)
            return
        try:
            cached = self.tle_cache.read_text(encoding='utf-8')
        except OSError:
            self.send_error(404, 'AMSAT bulletin is unavailable and no cached copy exists')
            return
        self.send_text(200, cached, head_only)

    def store_tle(self, text):
        directory = self.tle_cache.parent
        temporary = None
        try:
            directory.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', dir=directory,
                                             prefix='amsat-tle-', suffix='.tmp', delete=False) as handle:
                handle.write(text)
                temporary = Path(handle.name)
            os.replace(temporary, self.tle_cache)
            temporary = None
        except OSError as error:
            print('Could not update %s: %s' % (self.tle_cache, error), file=sys.stderr, flush=True)
        finally:
            if temporary is not None:
                try:
                    temporary.unlink()
                except OSError:
                    pass

    def send_text(self, status, text, head_only=False):
        body = text.encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        if not head_only:
            self.wfile.write(body)


def launch(url):
    if os.name == 'nt':
        for relative in ['Google/Chrome/Application/chrome.exe','Microsoft/Edge/Application/msedge.exe']:
            for env in ['PROGRAMFILES','PROGRAMFILES(X86)','LOCALAPPDATA']:
                if os.getenv(env):
                    browser = Path(os.environ[env])/relative
                    if browser.is_file():
                        subprocess.Popen([str(browser),url])
                        return
    webbrowser.open(url)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--no-browser',action='store_true')
    parser.add_argument('--port',type=int,default=0)
    args = parser.parse_args()
    handler = functools.partial(LocalSite,directory=str(ROOT))
    with ThreadingHTTPServer(('127.0.0.1',args.port),handler) as server:
        url = 'http://127.0.0.1:%d/flash/' % server.server_port
        print('Flasher local  '+url,flush=True)
        print('Mantén esta ventana abierta durante la instalación. Pulsa Ctrl+C para salir.',flush=True)
        if not args.no_browser:
            launch(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
