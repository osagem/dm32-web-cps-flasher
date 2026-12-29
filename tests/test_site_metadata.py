# SPDX-License-Identifier: MIT
"""The fork's English pages and offline copies must not advertise the upstream Pages site in their metadata."""
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
FORK = "https://osagem.github.io/dm32-web-cps-flasher/"
UPSTREAM_SITE = "donttellmeimcute.github.io/dm32-web-cps-flasher"


class SiteMetadata(unittest.TestCase):
    def site_pages(self):
        for path in ROOT.rglob("*.html"):
            rel = path.relative_to(ROOT).as_posix()
            if any(part in rel.split("/") for part in (".git", "node_modules", "static", "downloads", "generator", "tools", "ios", "android", "electron")):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            if 'property="og:url"' in text:
                yield path, text

    def test_social_and_alternate_urls_point_to_the_fork(self):
        pages = list(self.site_pages())
        self.assertEqual(sorted(p.relative_to(ROOT).as_posix() for p, _ in pages),
                         ["en/404.html", "en/codeplug/index.html", "en/flash/index.html", "en/index.html"])
        for path, text in pages:
            rel = path.relative_to(ROOT).as_posix()
            with self.subTest(page=rel):
                self.assertNotIn(UPSTREAM_SITE, text)
                for line in text.splitlines():
                    if 'property="og:url"' in line:
                        self.assertIn(FORK, line)
                self.assertNotIn('rel="alternate"', text)
                self.assertNotIn('class="lang-switch"', text)
                self.assertNotIn("hreflang", text)

    def test_only_english_pages_are_published(self):
        top = {p.name for p in ROOT.iterdir() if p.is_dir()}
        for retired in ("codeplug", "flash", "satellite", "estadisticas", "es"):
            self.assertNotIn(retired, top)
        for lang in ("ru", "ja", "ko"):
            self.assertNotIn(lang, top)
        self.assertIn("en", top)

    def test_offline_copies_carry_no_upstream_site_url(self):
        self.assertNotIn(UPSTREAM_SITE, (ROOT / "downloads/codeplug-editor-en-ble.html").read_text(encoding="utf-8"))
        with ZipFile(ROOT / "downloads/dm32-codeplug-editor-offline.zip") as archive:
            self.assertNotIn(UPSTREAM_SITE, archive.read("codeplug-editor-en.html").decode("utf-8"))

    def test_publish_check_runs_the_metadata_test(self):
        workflow = (ROOT / ".github/workflows/publish-flasher.yml").read_text(encoding="utf-8")
        self.assertIn("-p test_site_metadata.py", workflow)


if __name__ == "__main__":
    unittest.main()
