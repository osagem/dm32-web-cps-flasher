# SPDX-License-Identifier: MIT
"""The local dev server fetches the latest AMSAT bulletin and falls back to its cached copy."""
import functools
import http.server
import importlib.util
from pathlib import Path
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("serve_flasher", ROOT / "tools/serve_flasher.py")
serve_flasher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(serve_flasher)

BULLETIN = (
    "SB KEPS @ AMSAT\n"
    "ISS\n"
    "1 25544U 98067A   26322.30200954  .00012483  00000+0  23055-3 0  9993\n"
    "2 25544  51.6316 257.4339 0007387  38.9132 321.2387 15.49454822595647\n"
)


class Upstream(http.server.BaseHTTPRequestHandler):
    body = BULLETIN
    status = 200
    hits = 0

    def do_GET(self):
        type(self).hits += 1
        body = self.body.encode("utf-8") if type(self).status == 200 else b"unavailable"
        self.send_response(type(self).status)
        self.send_header("Content-Type", "text/plain")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


class ServeFlasherTleTest(unittest.TestCase):
    def setUp(self):
        Upstream.body = BULLETIN
        Upstream.status = 200
        Upstream.hits = 0
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        roots = Path(self.tmp.name)
        self.site_dir = roots / "site"
        self.site_dir.mkdir()
        (self.site_dir / "index.html").write_text("ok", encoding="utf-8")
        self.cache = roots / "cache" / "amsat-tle.txt"
        self.upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        self.addCleanup(self.upstream.server_close)
        self.addCleanup(self.upstream.shutdown)
        threading.Thread(target=self.upstream.serve_forever, daemon=True).start()
        handler = type("TleSite", (serve_flasher.LocalSite,), {
            "tle_url": "http://127.0.0.1:%d/daily-bulletin.txt" % self.upstream.server_port,
            "tle_cache": self.cache,
        })
        self.server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(handler, directory=str(self.site_dir)))
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.server.server_port

    def get(self, path):
        with urllib.request.urlopen(self.base + path, timeout=5) as response:
            return response.status, response.headers, response.read().decode("utf-8")

    def test_serves_the_latest_bulletin_from_the_url_and_caches_it(self):
        status, headers, body = self.get("/data/amsat-tle.txt")
        self.assertEqual((status, body), (200, BULLETIN))
        self.assertTrue(headers["Content-Type"].startswith("text/plain"))
        self.assertEqual(self.cache.read_text(encoding="utf-8"), BULLETIN)
        Upstream.body = BULLETIN.replace("26322.30200954", "26323.30200954")
        _, _, refreshed = self.get("/data/amsat-tle.txt")
        self.assertIn("26323.30200954", refreshed)
        self.assertEqual(Upstream.hits, 2)

    def test_falls_back_to_the_cached_copy_when_the_fetch_fails(self):
        self.cache.parent.mkdir(parents=True)
        self.cache.write_text(BULLETIN, encoding="utf-8")
        Upstream.status = 503
        status, _, body = self.get("/data/amsat-tle.txt")
        self.assertEqual((status, body), (200, BULLETIN))

    def test_rejects_a_non_tle_response_without_overwriting_the_cache(self):
        self.cache.parent.mkdir(parents=True)
        self.cache.write_text(BULLETIN, encoding="utf-8")
        Upstream.body = "<html>maintenance</html>"
        status, _, body = self.get("/data/amsat-tle.txt")
        self.assertEqual((status, body), (200, BULLETIN))
        self.assertEqual(self.cache.read_text(encoding="utf-8"), BULLETIN)

    def test_reports_404_when_neither_fetch_nor_cache_works(self):
        Upstream.status = 503
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.get("/data/amsat-tle.txt")
        self.assertEqual(caught.exception.code, 404)

    def test_static_files_are_still_served(self):
        status, _, body = self.get("/index.html")
        self.assertEqual((status, body), (200, "ok"))

    def test_a_cache_write_failure_still_serves_the_fetched_bulletin(self):
        # data/amsat-tle.txt cannot be written: the request must still return what was fetched.
        self.cache = Path(self.tmp.name) / "readonly"
        self.cache.write_text("not a directory", encoding="utf-8")
        self.cache = self.cache / "amsat-tle.txt"
        handler = type("TleSiteNoCache", (serve_flasher.LocalSite,), {
            "tle_url": "http://127.0.0.1:%d/daily-bulletin.txt" % self.upstream.server_port,
            "tle_cache": self.cache,
        })
        server = http.server.ThreadingHTTPServer(
            ("127.0.0.1", 0), functools.partial(handler, directory=str(self.site_dir)))
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        with urllib.request.urlopen("http://127.0.0.1:%d/data/amsat-tle.txt" % server.server_port, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.read().decode("utf-8"), BULLETIN)

    def test_head_falls_back_to_the_cached_copy_without_a_body(self):
        self.cache.parent.mkdir(parents=True)
        self.cache.write_text(BULLETIN, encoding="utf-8")
        Upstream.status = 503
        request = urllib.request.Request(self.base + "/data/amsat-tle.txt", method="HEAD")
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Content-Length"], str(len(BULLETIN.encode("utf-8"))))
            self.assertEqual(response.read(), b"")

    def test_rejects_an_oversized_bulletin_and_keeps_the_cache(self):
        self.cache.parent.mkdir(parents=True)
        self.cache.write_text(BULLETIN, encoding="utf-8")
        Upstream.body = BULLETIN + ("\n" + "x" * 1000000)
        status, _, body = self.get("/data/amsat-tle.txt")
        self.assertEqual((status, body), (200, BULLETIN))
        self.assertEqual(self.cache.read_text(encoding="utf-8"), BULLETIN)

    def test_head_fetches_like_get_without_a_body(self):
        request = urllib.request.Request(self.base + "/data/amsat-tle.txt", method="HEAD")
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Content-Length"], str(len(BULLETIN.encode("utf-8"))))
            self.assertTrue(response.headers["Content-Type"].startswith("text/plain"))
            self.assertEqual(response.read(), b"")
        self.assertEqual(self.cache.read_text(encoding="utf-8"), BULLETIN)
        self.assertEqual(Upstream.hits, 1)


if __name__ == "__main__":
    unittest.main()
