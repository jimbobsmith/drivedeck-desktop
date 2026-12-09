"""Tests for youtube_fixes.py: python3 -m unittest discover -s tools/upstream-sync -p 'test_*.py'"""
import importlib.util
import os
import unittest

spec = importlib.util.spec_from_file_location("youtube_fixes", os.path.join(os.path.dirname(__file__), "youtube_fixes.py"))
yf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(yf)


class IsYoutubeFix(unittest.TestCase):
    def test_block_and_playback_subjects(self):
        for subject in (
            "fix: parsing error instead of ip block message when watch page is a full captcha (#10162)",
            "Fix: SABR reload toast being offset by 1s (#10220)",
            "Handle LOGIN_REQUIRED for bot check",
            "Update PO token generation for new BotGuard",
            "Fix 403 errors on DASH streams",
        ):
            self.assertTrue(yf.is_youtube_fix(subject, []), subject)

    def test_youtube_library_bumps_only(self):
        self.assertTrue(yf.is_youtube_fix("Bump googlevideo from 5.0.1 to 5.1.0 (#10205)", ["package.json"]))
        self.assertTrue(yf.is_youtube_fix("Bump youtubei.js from 18.3.0 to 19.0.0", ["package.json"]))
        self.assertFalse(yf.is_youtube_fix("Bump electron from 45.4.1 to 45.6.0 (#10207)", ["package.json"]))
        self.assertFalse(yf.is_youtube_fix("Bump shaka-player from 5.3.5 to 5.3.6", ["package.json"]))
        self.assertFalse(yf.is_youtube_fix("Bump the eslint group with 5 updates (#10203)", ["package.json"]))

    def test_fix_in_player_code_counts(self):
        self.assertTrue(yf.is_youtube_fix("fix: seeking stalls", ["src/renderer/helpers/player/SabrSchemePlugin.js"]))
        self.assertTrue(yf.is_youtube_fix("Fix video not loading", ["src/main/poTokenGenerator.js"]))

    def test_ui_and_parsing_fixes_do_not(self):
        self.assertFalse(yf.is_youtube_fix("fix: comment threads not working when depth > 1 (#10152)", ["src/renderer/helpers/api/local.js"]))
        self.assertFalse(yf.is_youtube_fix("Fix cramped profile assignment dropdown menu (#9986)", ["src/renderer/components/x.vue"]))
        self.assertFalse(yf.is_youtube_fix("Refactor player utils", ["src/renderer/helpers/player/utils.js"]))
        self.assertFalse(yf.is_youtube_fix("Translated using Weblate (German)", ["static/locales/de.yaml"]))


class IssueBody(unittest.TestCase):
    def test_listed_round_trip(self):
        items = [{"sha": "a" * 40, "day": "2026-12-01", "subject": "fix: bot"}, {"sha": "b" * 40, "day": "2026-12-02", "subject": "Bump googlevideo"}]
        body = yf.issue_body("https://github.com/FreeTubeApp/FreeTube.git", "v0.26.0-beta", items)
        self.assertEqual(yf.listed(body), {"a" * 40, "b" * 40})
        self.assertIn("https://github.com/FreeTubeApp/FreeTube/commit/" + "a" * 40, body)
        self.assertEqual(yf.listed("no marker"), set())
        self.assertEqual(yf.listed(None), set())
        self.assertEqual(yf.listed(yf.empty_body("v0.26.0-beta")), set())


if __name__ == "__main__":
    unittest.main()
