"""python3 tests/test_songs.py: the published song list, public/songs.min.json, holds nothing it shouldn't."""
import collections
import json
import os
import re
import sys
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "pipeline"))
import common as c
import matching as m
import videos

with open(os.path.join(ROOT, "public", "songs.min.json"), encoding="utf-8") as f:
    LIST = json.load(f)
SONGS = LIST["songs"]
POOL = {x["id"]: x for x in c.load("pool.json")}
VIDEO = re.compile(r"[\w-]{11}")
KEYS = set("iatfycpwovbhskq")
# Originals longer or shorter than the recording only at the end: the words were seen to start at the same second.
SAME_START = {3707769712, 1707251617, 1707251677, 2145052007, 2855747002, 2991970771}


def name(s):
    return f'{s["a"]} - {s["t"]} ({s["i"]})'


class Songs(unittest.TestCase):
    def none(self, found, what):
        self.assertFalse(found, f"{what}: {found[:10]}")

    def test_every_row_is_complete(self):
        self.assertGreater(len(SONGS), 900)
        for s in SONGS:
            self.assertLessEqual(set(s), KEYS, name(s))
            self.assertTrue(isinstance(s["i"], int) and s["a"].strip() == s["a"] != "" and s["t"].strip() == s["t"] != "", name(s))
            self.assertTrue(1950 <= s["y"] <= 2026 and 0 <= s["p"] <= 9 and re.fullmatch(r"[0-9a-f]{32}", s["c"]), name(s))
            for v in [s.get("o"), (s.get("k") or [None])[0]]:
                self.assertTrue(v is None or VIDEO.fullmatch(v), name(s))
            for a, b in s.get("b", []):
                self.assertLess(a, b, name(s))
            self.assertTrue("h" not in s or 0 <= s["h"] < len(s["b"]), name(s))

    def test_every_song_has_something_to_play(self):
        self.none([name(s) for s in SONGS if not s.get("k") and not (s.get("o") and (s.get("v", 0) >= 6000 or any(b - a >= 6000 for a, b in s.get("b", []))))], "silent")
        self.none([name(s) for s in SONGS for v in [s.get("o"), (s.get("k") or [None])[0]] if v and videos.playable(v) is not True], "can't be embedded")

    def test_clips_start_inside_the_video(self):
        for s in SONGS:
            if s.get("k"):
                v, starts = s["k"]
                self.assertTrue(starts and starts == sorted(set(starts)) or len(starts) == 2, name(s))
                self.assertTrue(all(0 <= t <= videos.info(v)["dur"] - 15 for t in starts), (name(s), starts))
            if s.get("o"):
                self.assertTrue(0 <= s.get("s", 0) <= videos.info(s["o"])["dur"] - 15, name(s))
                self.assertTrue(all(b / 1000 <= videos.info(s["o"])["dur"] for _, b in s.get("b", [])), name(s))

    def test_originals_are_as_long_as_the_recording(self):
        # else the seconds of the chorus and of the parts without singing, known from the recording, don't fit the video
        off = [s for s in SONGS if s.get("o") and abs(videos.info(s["o"])["dur"] - POOL[s["i"]]["dur"]) > 3]
        self.none([name(s) for s in off if s["i"] not in SAME_START and (POOL[s["i"]].get("ytChorus") != s["s"] or {"v", "b"} & set(s))], "another version")

    def test_nobody_appears_twice(self):
        for what, keys in (("id", [s["i"] for s in SONGS]), ("song", [(m.fold(s["a"]), m.title_variants(s["t"])[0]) for s in SONGS]),
                           ("recording", [s["o"] for s in SONGS if s.get("o")]), ("backing track", [s["k"][0] for s in SONGS if s.get("k")])):
            self.none([k for k, n in collections.Counter(keys).items() if n > 1], "twice the same " + what)
        ids = {s["i"] for s in SONGS}
        self.none([a for a, b in LIST["alias"].items() if int(a) in ids or b not in ids], "alias")

    def test_nothing_russian(self):
        self.none([name(s) for s in SONGS if re.search("[ыэъё]", " ".join([s["a"], s["t"], s.get("f", ""), s.get("q", "")]), re.I)], "Russian letters")
        self.none([name(s) for s in SONGS if m.RUSSIAN_VERSION.search(s["t"])], "Russian version")
        self.none([name(s) for s in SONGS for v in [(s.get("k") or [None])[0]] if v and m.RUSSIAN_VERSION.search(videos.info(v)["t"])], "Russian backing track")
        never = c.load("never.json")  # performers who are Russian or sing in Russian, and single songs of others
        banned = set().union(*(m.artist_names(a) for a in never["artists"]))
        self.none([name(s) for s in SONGS if s["i"] in never["songs"] or m.artist_names(s["a"]) & banned
                   or any(m.artist_names(g) & banned for g in s.get("f", "").split(","))], "never to be added")

    def test_the_list_for_old_copies_holds_nothing_removed(self):
        ids = {s["i"] for s in SONGS}
        with open(os.path.join(ROOT, "public", "songs.json"), encoding="utf-8") as f:
            self.none([x["title"] for x in json.load(f) if x["id"] not in ids], "removed from the new list")

    def test_titles_are_clean(self):
        self.none([name(s) for s in SONGS if re.search(r"\b(feat|ft)\b\.?|remaster|\blive\b(?! forever)|radio edit|remix|\(.*верс", s["t"], re.I)], "leftovers in the title")
        self.none([name(s) for s in SONGS if re.search("[a-z]", s["t"], re.I) and re.search("[а-яіїєґ]", s["t"], re.I)
                   and any(re.search("[a-z]", w, re.I) and re.search("[а-яіїєґ]", w, re.I) for w in re.findall(r"\w+", s["t"]))
                   and s["t"] != "ПоRAPалося серце"], "two alphabets in one word")

    def test_it_is_what_the_pool_says(self):
        self.none([name(s) for s in SONGS if s["i"] not in POOL or any(POOL[s["i"]].get(k) for k in ("wait", "drop", "same"))], "not in the pool")
        self.none([name(s) for s in SONGS if POOL[s["i"]]["title"] != s["t"] or POOL[s["i"]]["artist"] != s["a"] or POOL[s["i"]]["year"] != s["y"]], "older than the pool")
        checked = c.load("checked.json")
        self.none([name(s) for s in SONGS for v in [(s.get("k") or [None])[0]] if v and not isinstance(checked.get(v), (int, float))], "backing track nobody looked at")


if __name__ == "__main__":
    unittest.main()
