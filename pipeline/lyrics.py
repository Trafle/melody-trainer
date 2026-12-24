"""Line timings of every song from LRCLIB, without the words: data/lines.json.

{song id: {"dur": seconds, "v": [[[ms, hash, words, title?], ...], ...]}} keeps up to three synced versions
whose length matches the album track. `hash` is a short digest of the normalized line, enough to see
which lines repeat; `title?` is 1 when the line contains the song title. The lyrics themselves are
copyrighted and stay out of this public repository.
"""
import hashlib
import os
import re
import sys
import time
import unicodedata
import urllib.parse

import common as c
import matching as m

STORE = "lines.json"
TS = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\](.*)$")


def parse(synced, title):
    want = [t for t in m.title_variants(title) if t]
    out = []
    for raw in synced.splitlines():
        stamps, rest = [], raw.strip()
        while (g := TS.match(rest)):  # one line may carry several time stamps
            stamps.append(int((int(g.group(1)) * 60 + float(g.group(2))) * 1000))
            rest = g.group(3).strip()
        text = re.sub(r"\W+", " ", unicodedata.normalize("NFKC", rest).lower()).strip()
        words = m.fold(text)
        h = hashlib.sha1(text.encode()).hexdigest()[:6] if text else ""
        hit = int(any(m.find_run(words, t) >= 0 for t in want))
        out += [[t, h, len(text.split()), hit] if text else [t, "", 0, 0] for t in stamps]
    return sorted(out)


def fetch(song, dur):
    q = urllib.parse.urlencode({"artist_name": song["artist"], "track_name": song["title"]})
    found = c.get_json("https://lrclib.net/api/search?" + q, delay=0.2)
    if found is None:
        return None
    vers = [parse(x["syncedLyrics"], song["title"]) for x in found
            if x.get("syncedLyrics") and abs((x.get("duration") or 0) - dur) <= 3]
    vers = [v for v in vers if sum(1 for ln in v if ln[1]) >= 6]
    vers.sort(key=lambda v: -sum(1 for ln in v if ln[1]))
    return {"dur": dur, "v": vers[:3]}


def main():
    import backing
    st, tracks = c.load(STORE), c.load("cache.json").get("track", {})
    pool = backing.pool()
    budget = float(os.environ.get("LYRICS_BUDGET_MIN", "40")) * 60
    t0, n = time.time(), 0
    for x in pool:
        k = str(x["id"])
        dur = (tracks.get(k) or {}).get("duration") or 0
        if k in st or not dur:
            continue
        if time.time() - t0 > budget:
            break
        r = fetch(x, dur)
        if r is None:
            continue
        st[k] = r
        n += 1
        if n % 100 == 0:
            c.dump(st, STORE, lines=True)
            print(n, round(time.time() - t0), "s", flush=True)
    c.dump(st, STORE, lines=True)
    print(f"lyrics timings: {len(st)} songs, {sum(1 for v in st.values() if v['v'])} with a synced version, new {n}")


if __name__ == "__main__":
    sys.exit(main())
