"""Pick the best backing track (instrumental or karaoke video) for every song: data/backing.json.

Candidates come from data/karaoke_index.json (upload lists of karaoke channels, 1 quota unit per 50
videos) and from YouTube searches (100 units each, INST_SEARCHES per run) for songs the index misses.
matching.py decides whether a title fits the song, videos.py whether the app can play the video.

  python pipeline/backing.py                 refresh the index, check videos, search, pick
  python pipeline/backing.py --offline       only pick again from what is already known
"""
import collections
import math
import os
import re
import sys

import common as c
import matching as m
import videos

INDEX, OUT, HITS = "karaoke_index.json", "backing.json", "search_hits.json"
SEARCHES = int(os.environ.get("INST_SEARCHES", "90"))
INDEX_UNITS = int(os.environ.get("INDEX_UNITS", "400"))
RETRY_DAYS = 30      # search again for a song that had no result this long ago
MAX_PAGES = 400      # YouTube lists at most 20,000 uploads per channel
SHORTER, LONGER = 12, 25  # seconds a karaoke version may be shorter / longer than the album track
# Channels whose tracks sound closest to the record.
GOOD_CHANNELS = {"Vocal Minus Tracks": 0.6, "Zoom Karaoke Official": 0.5, "KaraokeOnVEVO": 0.3, "Караоке Club UA": 0.3,
                 "СпівОКЕй": 0.3, "KONOVSHII": 0.3}
_index = _hits = _words = _titles = None


def pool():
    """Every song we want in the game, playable or not. data/pool.json is edited by hand."""
    return [x for x in c.load("pool.json") if not x.get("drop")]


def _load():
    """Word index over all known video titles: folded word -> video ids."""
    global _index, _hits, _words, _titles
    if _titles is not None:
        return
    _index, _hits = c.load(INDEX), c.load(HITS)
    _titles, _words = {}, collections.defaultdict(list)
    for ch in _index.values():
        for v, t in ch.get("videos", {}).items():
            _titles[v] = (t, (ch.get("name") or "").strip())
    for v, (t, name) in _hits.items():
        _titles.setdefault(v, (t, name))
    for v, (t, _) in _titles.items():
        for w in set(m.fold(t)):
            _words[w].append(v)


def candidates(song):
    """Known videos whose title fits the song."""
    _load()
    seen, out = set(), []
    for tv in m.title_variants(song["title"]):
        lists = [_words.get(w, []) for w in tv]
        for v in min(lists, key=len) if lists else []:
            if v not in seen:
                seen.add(v)
                t, ch = _titles[v]
                if m.judge(t, ch, song)[0]:
                    out.append((v, t, ch))
    return out


def all_candidates(songs):
    return [x for s in songs for x in candidates(s)]


def score(song, vid, title, chan, seen=False):
    """Higher is better; None when the video can't be used. `seen`: somebody looked at it and it fits."""
    i = videos.info(vid)
    if not i.get("dur") or i.get("why"):
        return None
    title, chan = i.get("t") or title, (i.get("c") or chan).strip()
    if not m.judge(title, chan, song)[0]:
        return None  # renamed since it was indexed
    diff = i["dur"] - song["dur"]
    if not seen and not -SHORTER <= diff <= LONGER:
        return None  # another arrangement, or extra footage
    s = 0.12 * -max(0, abs(diff) - 3)
    s += 2.5 if official(song, title, chan) else GOOD_CHANNELS.get(chan, 0)
    s += 0.25 * math.log10(i.get("views", 0) + 10)
    s -= m.penalty(title, chan)
    s -= 0.8 * min(2, len(m.longer_title(title, chan, song)))
    return s


def official(song, title, chan):
    """The artist's own instrumental: same master, so the lyric timings hold exactly."""
    return m.has_artist(chan, song["artist"]) and not re.search(r"karaoke|караоке", chan, re.I)


def pick(song, checked):
    """The best video. `checked` holds what was seen by looking: a text says why a video is unusable, a number that it fits.

    A video id in the song's `back` was chosen by hand and wins as long as it can be played.
    """
    best = None
    if song.get("back") and videos.playable(song["back"]):
        best = (0, song["back"])
    for v, t, ch in [] if best else candidates(song):
        if isinstance(checked.get(v), str):
            continue
        s = score(song, v, t, ch, v in checked)
        if s is not None and (best is None or s > best[0]):
            best = (s, v)
    if not best:
        return None
    i = videos.info(best[1])
    return {"vid": best[1], "dur": i["dur"], "t": i["t"], "c": i["c"].strip(),
            "kind": "official" if official(song, i["t"], i["c"]) else "karaoke", "score": round(best[0], 2)}


# ---------- network ----------
def refresh_index():
    """New uploads of the known channels, newest first, until a page holds nothing new."""
    _load()
    day = videos.today()
    for key, ch in sorted(_index.items(), key=lambda kv: kv[1].get("day", -1)):
        if ch.get("skip") or day - ch.get("day", -999) < 7 or c.units > INDEX_UNITS:
            continue
        if not ch.get("up"):
            ref = {"id": key} if key.startswith("UC") else {"forHandle": key}
            items = c.yt_get("channels", part="contentDetails,snippet", **ref).get("items", [])
            if not items:
                ch["skip"] = "not found"
                continue
            ch["name"], ch["up"] = items[0]["snippet"]["title"], items[0]["contentDetails"]["relatedPlaylists"]["uploads"]
        vids, page, new = ch.setdefault("videos", {}), None, 0
        for _ in range(MAX_PAGES):
            d = c.yt_get("playlistItems", part="snippet", playlistId=ch["up"], maxResults=50, **({"pageToken": page} if page else {}))
            fresh = {it["snippet"]["resourceId"]["videoId"]: it["snippet"]["title"] for it in d.get("items", [])}
            added = {v: t for v, t in fresh.items() if v not in vids}
            vids.update(added)
            new += len(added)
            page = d.get("nextPageToken")
            if not page or not added:
                break
        ch["day"] = day
        print("index", ch.get("name"), "+", new, "=", len(vids), flush=True)


def search(song):
    word = "караоке мінус" if song["region"] == "ua" else "karaoke instrumental"
    d = c.yt_get("search", part="snippet", q=f'{song["artist"]} {song["title"]} {word}', type="video",
                 videoEmbeddable="true", videoSyndicated="true", regionCode="UA", maxResults=25)
    hits = {}
    for it in d.get("items", []):
        t, ch = it["snippet"]["title"], it["snippet"]["channelTitle"]
        if m.judge(t, ch, song)[0]:
            hits[it["id"]["videoId"]] = [t, ch]
    return hits


def main():
    global _titles
    offline = "--offline" in sys.argv
    songs = sorted(pool(), key=lambda x: (x["region"] == "world", -x["rank"]))
    checked = c.load("checked.json")
    out, day, searched = c.load(OUT), videos.today(), 0
    _load()
    try:
        if not offline:
            refresh_index()
            c.dump(_index, INDEX, lines=True)
            _titles = None
            _load()
            videos.check([v for v, _, _ in all_candidates(songs)] + [x[k] for x in songs for k in ("yt", "back") if x.get(k)])
    except c.QuotaExceeded:
        print("YouTube quota reached while indexing")
    for x in songs:
        k = str(x["id"])
        r = pick(x, checked)
        old = out.get(k, {})
        out[k] = dict(r or {}, **({"tried": old["tried"]} if "tried" in old else {}))
    todo = [x for x in songs if not out[str(x["id"])].get("vid") and day - out[str(x["id"])].get("tried", -999) >= RETRY_DAYS]
    if not offline and c.YT_KEY:
        for x in todo:
            if searched >= SEARCHES:
                break
            try:
                hits = search(x)
                searched += 1
                out[str(x["id"])]["tried"] = day
                _hits.update(hits)
                videos.check(hits, save=False)
            except c.QuotaExceeded:
                print("YouTube quota reached while searching")
                break
        c.dump(_hits, HITS, lines=True)
        c.dump(videos.store(), videos.STORE, lines=True)
        _titles = None
        _load()
        for x in todo:
            r = pick(x, checked)
            if r:
                out[str(x["id"])].update(r)
    c.dump(out, OUT, lines=True)
    have = [x for x in songs if out[str(x["id"])].get("vid")]
    print(f"backing tracks: {len(have)} of {len(songs)} songs (ua {sum(x['region'] == 'ua' for x in have)}, "
          f"world {sum(x['region'] == 'world' for x in have)}), searches {searched}, quota units {c.units}")


if __name__ == "__main__":
    sys.exit(main())
