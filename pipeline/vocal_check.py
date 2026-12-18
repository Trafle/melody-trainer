"""Second opinion on where the singing is, for every song in public/songs.json.
LRCLIB often has several synced versions of a song (different uploaders); one may start the lyrics late
or leave out an ad-lib. For each song, look at all versions whose length matches the album track and
keep the most cautious answer: the EARLIEST first sung line, and only the vocal-free breaks that every
version agrees on. Results go to data/vocal_check.json; build_pool.py and apply step use them."""
import json, os, re, sys, time, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

PATH = os.path.join(bp.DATA, "vocal_check.json")
out = json.load(open(PATH)) if os.path.exists(PATH) else {}
bp.load_cache()
# Every track with a known first-vocal time (the pool's candidates), not just the published list.
songs = [dict(bp.cache["track"][k], artist=bp.cache["track"][k]["artist"]) for k, v in bp.cache["lrclib"].items()
         if v is not None and bp.cache["track"].get(k)]
cur = {str(x["id"]): x for x in json.load(open(bp.OUT_PATH, encoding="utf-8"))}
songs.sort(key=lambda x: str(x["id"]) not in cur)  # published songs first
ADLIB = re.compile(r"^\(.*\)$|^\[.*\]$")

def first_ms(synced):
    for line in synced.splitlines():
        m = bp.TS.match(line.strip())
        if m and m.group(3).strip():
            return int((int(m.group(1)) * 60 + float(m.group(2))) * 1000)
    return None

def hook_flags(synced, breaks):
    """1 for each break that follows a chorus line (the most repeated lyric lines): the instrumental
    right after a chorus is usually the song's signature riff, the most recognizable part."""
    lines = []
    for line in synced.splitlines():
        m = bp.TS.match(line.strip())
        if m:
            lines.append((int((int(m.group(1)) * 60 + float(m.group(2))) * 1000), re.sub(r"\W+", " ", m.group(3).lower()).strip()))
    lines.sort()
    counts = {}
    for _, txt in lines:
        if txt:
            counts[txt] = counts.get(txt, 0) + 1
    top = max(counts.values()) if counts else 0
    chorus = {k for k, c in counts.items() if c >= 2 and c >= 0.6 * top}
    flags = []
    for s, _ in breaks:
        prev = [txt for t, txt in lines if t < s and txt]
        flags.append(1 if prev and prev[-1] in chorus else 0)
    return flags


def overlap(a, b):
    res = []
    for s1, e1 in a:
        for s2, e2 in b:
            s, e = max(s1, s2), min(e1, e2)
            if e - s >= 5000:
                res.append([s, e])
    return res

t0 = time.time()
for i, x in enumerate(songs):
    k = str(x["id"])
    if k in out and "lines" in out[k]:
        continue
    t = bp.cache["track"].get(k)
    if not t:
        continue
    if time.time() - t0 > float(os.environ.get("VC_BUDGET_MIN", "80")) * 60:
        break
    title = cur[k]["title"] if k in cur else x["title"]
    found = bp.get_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
        {"artist_name": x["artist"], "track_name": title}), delay=0.25)
    if found is None:
        continue
    vers = [c for c in found if c.get("syncedLyrics") and abs((c.get("duration") or 0) - t["duration"]) <= 3]
    firsts = [f for f in (first_ms(c["syncedLyrics"]) for c in vers) if f is not None]
    breaks = None
    for c in vers:
        f = first_ms(c["syncedLyrics"])
        if f is None:
            continue
        b = bp.lrc_breaks(c["syncedLyrics"], f)
        breaks = b if breaks is None else overlap(breaks, b)
    breaks = breaks or []
    hooks = hook_flags(vers[0]["syncedLyrics"], breaks) if vers and breaks else []
    # How much singing there is (most lines in any version): near-instrumental tracks have only a few.
    lines = max([sum(1 for l in c["syncedLyrics"].splitlines() if (m := bp.TS.match(l.strip())) and m.group(3).strip())
                 for c in vers] or [0])
    out[k] = {"n": len(firsts), "earliest": min(firsts) if firsts else None,
              "latest": max(firsts) if firsts else None, "breaks": breaks, "hooks": hooks, "lines": lines,
              "instrumental": any(c.get("instrumental") for c in found)}
    if i % 25 == 0:
        json.dump(out, open(PATH, "w"), separators=(",", ":"), sort_keys=True)
        print(i, round(time.time() - t0), "s", flush=True)
json.dump(out, open(PATH, "w"), separators=(",", ":"), sort_keys=True)
print("done", len(out))
