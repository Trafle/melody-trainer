"""python3 tests/test_matching.py: which YouTube titles count as the backing track or the recording of a song.

Nearly every line is a mistake that was really made once.
"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "pipeline"))
import backing
import chorus
import finalize
import matching as m
import originals
import videos


def song(artist, title, year=2010, **more):
    return {"id": 1, "artist": artist, "title": title, "year": year, "region": "ua", "rank": 1, "dur": 200, **more}


class BackingTracks(unittest.TestCase):
    def yes(self, s, title, channel="Karaoke Channel"):
        self.assertTrue(m.judge(title, channel, s)[0], (title, m.judge(title, channel, s)))

    def no(self, s, title, channel="Karaoke Channel", why=None):
        ok, reason = m.judge(title, channel, s)
        self.assertFalse(ok, title)
        if why:
            self.assertTrue(reason.startswith(why), (title, reason))

    def test_any_alphabet_and_order(self):
        self.yes(song("Океан Ельзи", "Обійми"), "Okean Elzy - Obijmy (Karaoke)")
        self.yes(song("Океан Ельзи", "Обійми"), "ОКЕАН ЕЛЬЗИ ОБІЙМИ КАРАОКЕ")
        self.yes(song("MELOVIN", "Вітрила"), "MÉLOVIN — Вітрила [мінус]")
        self.yes(song("Христина Соловій", "Тримай"), "Тримай - Соловій Христина (караоке)")
        self.yes(song("Плач Єремії", "Вона"), "Плач Еремии - Вона (минус)")
        self.yes(song("P!nk", "So What"), "Pink - So What (Karaoke Version)")
        self.yes(song("БЕЗ ОБМЕЖЕНЬ", "24/02"), "Без Обмежень - 24 02 (караоке)")
        self.yes(song("Go_A", "ШУМ", aka="SHUM"), "Go_A - Shum (Instrumental)")

    def test_a_similar_name_is_another_song(self):
        self.no(song("Скрябін", "Не треба"), "Скрябін - Мовчати (караоке)", why="title")
        self.no(song("KOZAK SIROMAHA", "Сіромаха"), "KOZAK SIROMAHA - Засвіт встали козаченьки (мінус)", why="title")
        # "ВВ" and the preposition "в" fold to the same letter
        self.no(song("Воплі Відоплясова", "Любов"), "TARABAROVA - Ми вірим в любов (караоке)", why="other-artist")
        self.yes(song("Воплі Відоплясова", "Весна"), "ВВ - Весна (караоке)")
        self.no(song("Друга Ріка", "Три хвилини"), "Три хвилини караоке - Хтось Інший", why="other-artist")
        self.yes(song("Мандри", "Не спи, моя рідна земля"), "Мінус НЕ СПИ МОЯ РІДНА ЗЕМЛЯ")

    def test_only_the_arrangement_of_the_record(self):
        s = song("Скрябін", "Старі фотографії")
        for word in ("live", "remix", "ремікс", "акустика", "на гітарі гітара", "piano", "8D", "slowed", "nightcore", "cover", "demo", "with lead vocals", "з вокалом", "плюс"):
            self.no(s, f"Скрябін - Старі фотографії ({word}) караоке", why="version")
        self.no(s, "Скрябін - Старі фотографії", "Скрябін", why="not-instrumental")
        self.no(s, "Скрябін - Старі фотографії (karaoke)", "VovaArt", why="channel")
        # the same words are fine when they belong to the song or the artist
        self.yes(song("Oasis", "Live Forever"), "Oasis - Live Forever (Karaoke Version)")
        self.yes(song("Pianoboy", "Вітчизна"), "Pianoboy - Вітчизна (Instrumental)")

    def test_nothing_russian(self):
        s = song("Rammstein", "Sonne")
        self.no(s, "Rammstein - Sonne на русском (караоке)", why="russian")
        self.no(s, "Rammstein - Sonne (Russian version) karaoke", why="russian")
        self.no(s, "Rammstein - Sonne (karaoke)", "Щас спою", why="channel")
        self.assertGreater(m.penalty("Скрябин - Мовчати минусовка", ""), m.penalty("Скрябін - Мовчати мінус", ""))

    def test_guide_melodies_and_backing_singers_come_last(self):
        plain = m.penalty("Hurts - Stay (Karaoke Version)", "ZZang KARAOKE")
        self.assertGreater(m.penalty("Hurts - Stay (Melody) (Karaoke Version)", "ZZang KARAOKE"), plain)
        self.assertGreater(m.penalty("Hurts - Stay (with backing vocals) Karaoke", ""), plain)
        self.assertGreater(m.penalty("Hurts - Stay (Female Key) Karaoke", ""), plain)

    def test_extra_words_next_to_the_title(self):
        self.assertTrue(m.longer_title("Скрябін - Нікому то не треба (караоке)", "", song("Скрябін", "Не треба")))
        self.assertFalse(m.longer_title("Скрябін - Не треба (караоке)", "", song("Скрябін", "Не треба")))


class Picking(unittest.TestCase):
    def setUp(self):
        self.old = (videos._store, backing._index, backing._hits, backing._words, backing._titles)
        videos._store, backing._titles = {}, None

    def tearDown(self):
        videos._store, backing._index, backing._hits, backing._words, backing._titles = self.old

    def pick(self, vids, checked=None, **more):
        """vids: {id: (title, channel, seconds, why it can't be played or "")}"""
        load = backing.c.load
        videos._store = {v: {"t": t, "c": ch, "dur": d, "views": 1000, "day": 9999, **({"why": w} if w else {})} for v, (t, ch, d, w) in vids.items()}
        backing.c.load = lambda name, default=None: {backing.INDEX: {}, backing.HITS: {v: [x[0], x[1]] for v, x in vids.items()}}.get(name, {})
        backing._titles = None
        try:
            best = backing.pick(song("Скрябін", "Мовчати", **more), checked or {})
        finally:
            backing.c.load = load
        return best and best["vid"]

    def test_only_what_the_app_can_play(self):
        self.assertEqual(self.pick({"a": ("Скрябін - Мовчати караоке", "KaraFun", 200, "no-embed"), "b": ("Скрябін - Мовчати караоке", "Інший", 205, "")}), "b")
        self.assertIsNone(self.pick({"a": ("Скрябін - Мовчати караоке", "KaraFun", 200, "no-embed")}))

    def test_the_length_must_fit_unless_somebody_looked(self):
        vids = {"a": ("Скрябін - Мовчати караоке", "Х", 260, "")}
        self.assertIsNone(self.pick(vids))
        self.assertEqual(self.pick(vids, {"a": 31.5}), "a")

    def test_what_was_seen_by_eye_wins(self):
        vids = {"a": ("Скрябін - Мовчати караоке", "Х", 200, ""), "b": ("Скрябін - Мовчати (мінус)", "Y", 207, "")}
        self.assertEqual(self.pick(vids), "a")
        self.assertEqual(self.pick(vids, {"a": "voice"}), "b")
        self.assertEqual(self.pick({**vids, "c": ("Movchaty beat", "Z", 230, "")}, back="c"), "c")
        self.assertEqual(self.pick({**vids, "c": ("Movchaty beat", "Z", 230, "gone")}, back="c"), "a")

    def test_the_artists_own_instrumental_is_best(self):
        self.assertEqual(self.pick({"a": ("Скрябін - Мовчати караоке", "Х", 200, ""), "b": ("Мовчати (Instrumental)", "Скрябін - Topic", 200, "")}), "b")


class Originals(unittest.TestCase):
    def test_studio_recordings_only(self):
        s = song("Coldplay", "Fix You", 2005)
        for t in ("Coldplay - Fix You (Official Video)", "Fix You (Remastered 2015)", "Coldplay - Fix You (Lyrics)"):
            self.assertTrue(m.judge_original(t, "Coldplay", s)[0], t)
        for t in ("Coldplay - Fix You (Live 2012)", "Coldplay - Fix You (Trafalgar Square 2016)", "Coldplay - Fix You (Isolated Vocals)", "Coldplay - Fix You (Instrumental)",
                  "Coldplay - Fix You (Fred Falke Remix)", "Coldplay - Fix You (Demo)", "Coldplay - Fix You на русском", "Coldplay - Yellow"):
            self.assertFalse(m.judge_original(t, "Coldplay", s)[0], t)
        self.assertFalse(m.judge_original("Fix You", "Some Cover Band", s)[0])

    def test_a_guest_may_be_the_uploader(self):
        s = song("Артем Пивоваров", "Маніфест", 2021, feat="KALUSH")
        self.assertTrue(m.judge_original("Маніфест (Official Video)", "KALUSH", s)[0])


class Recordings(unittest.TestCase):
    """originals.py against a small YouTube: what is in the artist's channel, and what a search finds."""

    def setUp(self):
        self.old = (videos._store, originals.c.yt_get, videos.c.yt_get, originals.SEARCHES)
        videos._store = {"old": {"t": "Скрябін - Люди як кораблі", "c": "Скрябін - Topic", "ch": "UCtopic", "dur": 200, "day": 9999},
                         "kar": {"t": "Скрябін - Мовчати (караоке)", "c": "Скрябін Караоке", "ch": "UCkaraoke", "dur": 200, "day": 9999}}
        self.asked, self.left = [], 99
        self.tube = {"rec": ("Мовчати", "Скрябін - Topic", 201), "clip": ("Скрябін - Мовчати (Official Video)", "Скрябін", 260),
                     "live": ("Мовчати (Live)", "Скрябін - Topic", 200), "web": ("Гурт &quot;Скрябін&quot; - Мовчати", "Хтось", 200)}
        originals.c.yt_get = self.youtube

    def tearDown(self):
        videos._store, originals.c.yt_get, videos.c.yt_get, originals.SEARCHES = self.old

    def youtube(self, resource, **q):
        if len(self.asked) >= self.left:
            raise originals.c.QuotaExceeded("403")
        self.asked.append((resource, q.get("playlistId") or q.get("q") or q.get("id")))
        if resource == "playlistItems":
            return {"items": [{"snippet": {"title": t, "videoOwnerChannelTitle": ch, "resourceId": {"videoId": v}}} for v, (t, ch, _) in self.tube.items() if v != "web"]}
        if resource == "search":
            return {"items": [{"id": {"videoId": "web"}, "snippet": {"title": self.tube["web"][0], "channelTitle": self.tube["web"][1]}}]}
        return {"items": [{"id": v, "snippet": {"title": self.tube[v][0], "channelTitle": self.tube[v][1], "channelId": "UCx"},
                           "contentDetails": {"duration": f"PT{self.tube[v][2]}S"}, "status": {"embeddable": True}} for v in q["id"].split(",")]}

    def test_from_the_artists_uploads(self):
        self.assertEqual(originals.find([song("Скрябін", "Мовчати")]), {1: "rec"})
        self.assertEqual([r for r, _ in self.asked], ["playlistItems", "videos"])
        self.assertEqual(self.asked[0][1], "UUtopic")

    def test_a_search_only_when_asked(self):
        del self.tube["rec"]
        self.assertEqual(originals.find([song("Скрябін", "Мовчати")]), {})
        originals.SEARCHES = 1
        self.assertEqual(originals.find([song("Скрябін", "Мовчати")]), {1: "web"})

    def test_the_quota_runs_out(self):
        self.left = 2
        other = {**song("Невідомий", "Щось"), "id": 2}
        originals.SEARCHES = 5
        self.assertEqual(originals.find([song("Скрябін", "Мовчати"), other]), {1: "rec"})


class Choruses(unittest.TestCase):
    """Songs are made of lines [ms, hash, words, holds the title]; 4 s each."""

    def lines(self, plan, gap=()):
        out, t = [], 12000
        for n, block in enumerate(plan.split()):
            if n in gap:
                t += 6000
            for k in range(4):
                key = block if block.isupper() else f"{block}{n}"
                out.append([t, f"{key}{k}", 6, int(block == "C" and k == 0)])
                t += 4000
        return {"dur": t // 1000 + 30, "v": [out]}

    def at(self, plan, n, gap=()):
        """Second at which block n of the plan starts."""
        return 12 + 16 * n + 6 * sum(g <= n for g in gap)

    def test_the_block_that_comes_back(self):
        got = chorus.pick(self.lines("v C v C b C"))
        self.assertEqual(got["starts"], [self.at("", 1), self.at("", 3)])

    def test_not_the_pre_chorus_that_comes_back_too(self):
        plan, gap = "v P C v P C", (2, 5)
        got = chorus.pick(self.lines(plan, gap))
        self.assertEqual(got["starts"][0], self.at(plan, 2, gap))

    def test_no_chorus_at_all(self):
        got = chorus.pick(self.lines("v w x y"))
        self.assertFalse(got["sure"])
        self.assertEqual(got["starts"], [12])

    def test_a_backing_track_starts_a_bit_before_the_first_word(self):
        x = song("A", "B", cover="", vocalMs=1000)
        back = {"vid": "k", "dur": 206, "kind": "karaoke", "c": "Х"}
        self.assertEqual(finalize.row(x, back, [40.0, 100.0], {"k": 5.0})["k"], ["k", [43.5, 103.5]])
        self.assertEqual(finalize.row(x, back, [0.5], {"k": -3})["k"], ["k", [0]])
        self.assertIsNone(finalize.row(x, {}, [40.0], {}))


if __name__ == "__main__":
    unittest.main()
