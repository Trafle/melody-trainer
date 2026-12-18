"""Keep only original studio recordings by the original artist (Ihor, 2026-12-18).

For every published song (then every other candidate with lyric timings), look on Deezer for other
recordings with the same title. A song is NOT an original when:
  * its title carries a remake marker ("The Final Countdown 2025", "re-recorded", "remake", ...), or
  * another artist released a recording with the same title at least 2 years earlier AND it is the same
    song (that artist is credited on our track, or the lyrics match), i.e. ours is a cover/remake, or
  * the same artist released a different recording (other ISRC) of it at least 2 years earlier,
    i.e. ours is a re-recording; then "orig" names the original so the pool can use it instead.
Results go to data/originals.json: {id: {"ok": bool, "why": str, "orig": id|None}}.
Runs in GitHub Actions (Deezer and LRCLIB are reachable there)."""
import json, os, re, sys, time, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

PATH = os.path.join(bp.DATA, "originals.json")
VERSION = 4  # bump to recheck everything
out = json.load(open(PATH)) if os.path.exists(PATH) else {}
bp.load_cache()
BUDGET = float(os.environ.get("ORIG_BUDGET_MIN", "70")) * 60

REMAKE = re.compile(r"re-?record|rework|remake|ремейк|redux|reloaded|reimagined|new version|нова версія|"
                    r"anniversary|\b2\.0\b|tribute|cover|taylor's version", re.I)
YEAR_SUFFIX = re.compile(r"^(.*\S)\s+[-–(\[]?\s*(19|20)\d\d\s*[)\]]?$")


def year_of(t):
    d = (t or {}).get("date") or ""
    return int(d[:4]) if d[:4].isdigit() else 0


def words(text):
    text = re.sub(r"\[[\d:.]+\]", " ", text or "").lower()
    return set(re.findall(r"[^\W\d_]{3,}", text))


_lyr = {}


def lyrics(artist, title):
    k = (artist, title)
    if k not in _lyr:
        d = bp.get_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
            {"artist_name": artist, "track_name": title}), delay=0.2) or []
        # LRCLIB search is fuzzy: keep only that artist's own entries, or every song "matches" itself.
        own = [c for c in d if bp.norm(c.get("artistName", "")) == bp.norm(artist)
               or bp.norm(artist) in bp.norm(c.get("artistName", ""))]
        _lyr[k] = words(" ".join((c.get("plainLyrics") or "") for c in own[:3]))
    return _lyr[k]


def same_lyrics(a, b):
    if len(a) < 15 or len(b) < 15:
        return False
    return len(a & b) / min(len(a), len(b)) >= 0.6


def check(t):
    title = t["title"]
    m = YEAR_SUFFIX.match(title)
    if REMAKE.search(t["full_title"]):
        return {"ok": False, "why": "remake marker in title", "orig": None}
    base = m.group(1) if m else title
    if m:
        return {"ok": False, "why": f"year in title ({title})", "orig": None}
    full = bp.deezer(f"track/{t['id']}") or {}
    credited = {bp.norm(c.get("name", "")) for c in full.get("contributors", [])}
    our_year = t.get("year") or year_of(t)
    mb = bp.cache.get("mbyear", {}).get(t.get("isrc", ""), 0)
    if mb and (not our_year or mb < our_year):
        our_year = mb
    data = bp.deezer("search", q=f'track:"{base}"', limit=50) or {}
    other_artists = {}
    same_artist = []
    for h in data.get("data", []):
        if h["id"] == t["id"] or bp.norm(h.get("title_short") or h["title"]) != bp.norm(base):
            continue
        if bp.BAD_VERSION.search(h["title"]):
            continue
        a = h["artist"]["name"]
        if bp.norm(a) == bp.norm(t["artist"]):
            same_artist.append(h["id"])
        else:
            other_artists.setdefault(a, []).append(h["id"])
    # Covers / remakes of an older song by someone else.
    for a, ids in list(other_artists.items())[:8]:
        yrs = [year_of(bp.track_details(i)) for i in ids[:3]]
        yrs = [y for y in yrs if y]
        if not yrs or not our_year or min(yrs) > our_year - 2:
            continue
        if bp.norm(a) in credited or bp.norm(a) in bp.norm(t["full_title"]) or \
                same_lyrics(lyrics(t["artist"], title), lyrics(a, base)):
            return {"ok": False, "why": f"cover/remake of {a} ({min(yrs)})", "orig": None}
    # Second opinion from MusicBrainz (covers whose original isn't on Deezer, e.g. soundtrack versions):
    # any other artist's recording of this title released 2+ years earlier with matching lyrics.
    if our_year:
        mbq = urllib.parse.urlencode({"query": f'recording:"{base}"', "fmt": "json", "limit": 50})
        mbd = bp.get_json("https://musicbrainz.org/ws/2/recording?" + mbq, delay=1.1) or {}
        older = {}
        for rec in mbd.get("recordings", []):
            if bp.norm(rec.get("title", "")) != bp.norm(base) or rec.get("score", 0) < 90:
                continue
            names = [c.get("name", "") for c in rec.get("artist-credit", []) if isinstance(c, dict)]
            if not names or any(bp.norm(n) == bp.norm(t["artist"]) or bp.norm(n) in credited for n in names):
                continue
            d = rec.get("first-release-date", "")
            if d[:4].isdigit() and int(d[:4]) <= our_year - 2:
                older[names[0]] = min(older.get(names[0], 9999), int(d[:4]))
        for a, y in sorted(older.items(), key=lambda kv: kv[1])[:4]:
            if same_lyrics(lyrics(t["artist"], title), lyrics(a, base)):
                return {"ok": False, "why": f"cover of {a} ({y}, MusicBrainz)", "orig": None}
    # Re-recordings by the same artist: prefer the earliest recording.
    best = None
    for i in same_artist[:6]:
        d = bp.track_details(i)
        y = year_of(d)
        if d and y and our_year and y <= our_year - 2 and d.get("isrc") != t.get("isrc") and d.get("duration", 0) >= 90:
            if best is None or y < best[0]:
                best = (y, i)
    if best:
        return {"ok": False, "why": f"re-recording; original {best[0]}", "orig": best[1]}
    return {"ok": True, "why": "", "orig": None}


cur = json.load(open(bp.OUT_PATH, encoding="utf-8"))
ids = [str(x["id"]) for x in cur]
ids += [k for k, v in bp.cache["lrclib"].items() if v is not None and k not in set(ids)]
t0 = time.time()
done = 0
for i, k in enumerate(ids):
    if out.get(k, {}).get("v") == VERSION:
        continue
    if time.time() - t0 > BUDGET:
        break
    t = bp.cache["track"].get(k)
    if not t:
        continue
    pub = next((x for x in cur if str(x["id"]) == k), None)
    t = dict(t, year=pub["year"] if pub else 0)
    try:
        r = check(t)
    except Exception as e:  # never let one odd track stop the run
        print("error", k, e)
        continue
    r["v"] = VERSION
    out[k] = r
    done += 1
    if not r["ok"]:
        print("NOT ORIGINAL:", t["artist"], "-", t["title"], "|", r["why"], flush=True)
    if done % 25 == 0:
        json.dump(out, open(PATH, "w"), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        bp.save_cache()
        print(done, round(time.time() - t0), "s", flush=True)
json.dump(out, open(PATH, "w"), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
bp.save_cache()
print("checked", done, "total", len(out), "not original", sum(1 for v in out.values() if not v["ok"]))
