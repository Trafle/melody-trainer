"""Build public/songs.json automatically.

Steps (all cached in data/cache.json so reruns are incremental):
  1. Resolve each artist in data/artists.csv on Deezer, take their top tracks.
  2. Add seed songs from data/seed_songs.csv that Deezer can find.
  3. Drop live/remix/etc versions, duplicates, songs released before 1991,
     and keep the most popular ~TARGET songs overall.
  4. Find each track on YouTube (Data API search, ~95 songs per day on the free quota).
  5. Find when vocals start: the first timed line in LRCLIB synced lyrics.
"""
import collections
import csv
import difflib
import json
import os
import re
import sys
import time
import unicodedata
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CACHE_PATH = os.path.join(DATA, "cache.json")
OUT_PATH = os.path.join(ROOT, "public", "songs.json")
REPORT_PATH = os.path.join(DATA, "report.json")

TARGET = int(os.environ.get("TARGET", "1000"))
MIN_YEAR, MAX_YEAR = 1990, 2026
TIME_BUDGET = float(os.environ.get("TIME_BUDGET_MIN", "320")) * 60
UA = "melody-trainer-pipeline/1.0"
BAD_VERSION = re.compile(
    r"\b(live|remix|remixed|acoustic|акустика|instrumental|karaoke|minus|мінус|минус|"
    r"cover|demo|version|версія|версия|edit|mix|reprise|sped up|slowed|unplugged|"
    r"orchestra version|piano version)\b",
    re.I,
)

HOLIDAY = re.compile(r"christmas|xmas|santa|jingle|drummer boy|mistletoe|holiday|navidad|noël|let it snow|snowman|різдв|колядк|щедрик", re.I)

START = time.time()
cache = {}


def load_cache():
    global cache
    if os.path.exists(CACHE_PATH):
        with open(CACHE_PATH, encoding="utf-8") as f:
            cache = json.load(f)
    for k in ("artist", "top", "search", "track", "songlink", "lrclib"):
        cache.setdefault(k, {})


def save_cache():
    tmp = CACHE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=0, sort_keys=True)
    os.replace(tmp, CACHE_PATH)


def get_json(url, retries=4, delay=0.0):
    for attempt in range(retries):
        if delay:
            time.sleep(delay)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code == 429:
                time.sleep(30 * (attempt + 1))
                continue
            time.sleep(3 * (attempt + 1))
        except Exception:
            time.sleep(3 * (attempt + 1))
    return None


def norm(s):
    s = unicodedata.normalize("NFKC", s or "").lower()
    s = s.replace("’", "'").replace("ʼ", "'").replace("`", "'")
    s = re.sub(r"\(.*?\)|\[.*?\]", "", s)
    s = re.sub(r"\b(feat|ft)\.?.*$", "", s)
    return re.sub(r"[^\w']+", " ", s).strip()


def deezer(path, **params):
    q = urllib.parse.urlencode(params)
    data = get_json(f"https://api.deezer.com/{path}?{q}", delay=0.12)
    if data and "error" in data:
        if data["error"].get("code") == 4:  # quota: wait and retry once
            time.sleep(5)
            data = get_json(f"https://api.deezer.com/{path}?{q}")
        else:
            return None
    return data


TRANSLIT = dict(zip("абвгґдеєжзиіїйклмнопрстуфхцчшщьюя",
                    ["a", "b", "v", "h", "g", "d", "e", "ie", "zh", "z", "y", "i", "i", "i", "k", "l", "m", "n", "o", "p",
                     "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh", "shch", "", "iu", "ia"]))


def latin_key(s):
    """Loose Latin spelling key, so "Океан Ельзи" and "Okean Elzy" (and "MÉLOVIN") compare equal."""
    s = "".join(TRANSLIT.get(ch, ch) for ch in norm(s))
    s = "".join(ch for ch in unicodedata.normalize("NFKD", s) if not unicodedata.combining(ch))
    s = s.replace("kh", "h").replace("y", "i").replace("j", "i").replace("'", "")
    return re.sub(r"[^a-z0-9]", "", re.sub(r"(.)\1+", r"\1", s))


def similar_name(a, b):
    cyr = lambda x: bool(re.search(r"[а-яіїєґ]", x.lower()))
    fuzzy = cyr(a) != cyr(b)  # transliteration differences only; two Latin names must match exactly (Melovin vs Melvins)
    a, b = latin_key(a), latin_key(b)
    return bool(a) and (a == b or fuzzy and difflib.SequenceMatcher(None, a, b).ratio() >= 0.8)


ARTIST_ALIASES = {"ВВ": "Воплі Відоплясова", "Кузьма Скрябін": "Скрябін"}


def resolve_artist(name):
    retried = cache.setdefault("artist_retry2", {})  # v2: diacritics, transliteration and track-search fallback
    if name in cache["artist"] and (cache["artist"][name] is not None or name in retried):
        return cache["artist"][name]
    if name in cache["artist"]:
        retried[name] = 1
    best = None
    for q in dict.fromkeys([ARTIST_ALIASES.get(name, name), name, latin_key(name)]):
        data = deezer("search/artist", q=q, limit=10) or {}
        for a in data.get("data", []):
            if norm(a["name"]) == norm(name) or similar_name(a["name"], name) or similar_name(a["name"], ARTIST_ALIASES.get(name, name)):
                if best is None or a.get("nb_fan", 0) > best.get("nb_fan", 0):
                    best = a
        if best:
            break
    if best is None:
        # Deezer's artist search misses Cyrillic names it stores in Latin; its track search doesn't.
        data = deezer("search", q=ARTIST_ALIASES.get(name, name), limit=25) or {}
        counts = collections.Counter(t["artist"]["id"] for t in data.get("data", []))
        for aid, n in counts.most_common():
            a = next(t["artist"] for t in data["data"] if t["artist"]["id"] == aid)
            if similar_name(a["name"], name):
                best = deezer(f"artist/{aid}") or dict(a)
                break
    res = {"id": best["id"], "name": best["name"], "fans": best.get("nb_fan", 0)} if best else None
    cache["artist"][name] = res
    return res


def track_details(tid):
    key = str(tid)
    if key not in cache["track"]:
        t = deezer(f"track/{tid}")
        if not t:
            cache["track"][key] = None
        else:
            cache["track"][key] = {
                "id": t["id"],
                "title": t.get("title_short") or t["title"],
                "full_title": t["title"],
                "artist": t["artist"]["name"],
                "artist_id": t["artist"]["id"],
                "album": t.get("album", {}).get("title", ""),
                "cover": t.get("album", {}).get("cover_medium", ""),
                "date": t.get("release_date") or t.get("album", {}).get("release_date", ""),
                "duration": t.get("duration", 0),
                "rank": t.get("rank", 0),
                "isrc": t.get("isrc", ""),
            }
    return cache["track"][key]


def original_year(t):
    """Earliest release year from MusicBrainz (Deezer dates are often reissue dates)."""
    isrc = t.get("isrc")
    if not isrc:
        return 0
    mb = cache.setdefault("mbyear", {})
    if isrc not in mb:
        if time.time() - START > TIME_BUDGET:
            return 0
        data = get_json(f"https://musicbrainz.org/ws/2/isrc/{isrc}?inc=releases&fmt=json", delay=1.1)
        if data is None:
            return 0  # unreachable or not found now; try again next run
        years = []
        for rec in data.get("recordings", []):
            for d in [rec.get("first-release-date", "")] + [r.get("date", "") for r in rec.get("releases", [])]:
                if d[:4].isdigit():
                    years.append(int(d[:4]))
        mb[isrc] = min(years) if years else 0
    return mb[isrc]


def mb_search_year(t):
    """Earliest release year of any MusicBrainz recording with this artist and title."""
    mb = cache.setdefault("mbsearch", {})
    key = str(t["id"])
    if key not in mb:
        if time.time() - START > TIME_BUDGET * 0.5:
            return 0
        q = f'recording:"{t["title"]}" AND artist:"{t["artist"]}"'
        data = get_json("https://musicbrainz.org/ws/2/recording?" + urllib.parse.urlencode({"query": q, "fmt": "json", "limit": 25}), delay=1.1)
        if data is None:
            return 0
        years = []
        for rec in data.get("recordings", []):
            if norm(rec.get("title", "")) != norm(t["title"]) or rec.get("score", 0) < 90:
                continue
            if BAD_VERSION.search(rec.get("disambiguation", "") or ""):
                continue
            d = rec.get("first-release-date", "")
            if d[:4].isdigit():
                years.append(int(d[:4]))
        mb[key] = min(years) if years else 0
    return mb[key]


WORLD_ARTISTS = set()


def collect_candidates():
    cands = {}
    artist_rows = list(csv.DictReader(open(os.path.join(DATA, "artists.csv"), encoding="utf-8")))
    world_path = os.path.join(DATA, "world_artists.csv")
    if os.path.exists(world_path):  # world radio hits (rock/pop), added 2026-12-15
        artist_rows += [dict(r, note="", region="world") for r in csv.DictReader(open(world_path, encoding="utf-8"))]
    flags = {}
    seen_artist_ids = set()
    for row in artist_rows:
        quota = int(row["quota"] or 0)
        if quota <= 0:
            continue
        a = resolve_artist(row["artist"])
        if not a:
            print("artist not found:", row["artist"])
            continue
        if row.get("note"):
            flags[a["id"]] = row["note"]
        if row.get("region") == "world":
            WORLD_ARTISTS.add(a["id"])
        if a["id"] in seen_artist_ids:
            continue
        seen_artist_ids.add(a["id"])
        key = str(a["id"])
        if key not in cache["top"]:
            data = deezer(f"artist/{a['id']}/top", limit=min(100, quota * 3)) or {}
            cache["top"][key] = [t["id"] for t in data.get("data", [])]
        for pos, tid in enumerate(cache["top"][key][: quota * 3]):
            cands[tid] = {"quota_artist": a["id"], "quota": quota, "pos": pos}
    save_cache()

    retried = cache.setdefault("search_retry4", {})  # v3: Latin titles + artist catalogue fallback
    for row in csv.DictReader(open(os.path.join(DATA, "seed_songs.csv"), encoding="utf-8")):
        q = f'artist:"{row["artist"]}" track:"{row["title"]}"'
        # Misses were cached even when Deezer was just rate-limiting; retry each once, with a looser query.
        if q not in cache["search"] or (cache["search"][q] is None and q not in retried):
            if time.time() - START > TIME_BUDGET * 0.3:
                continue
            if q in cache["search"]:
                retried[q] = 1
            hit = None
            # Deezer often spells Ukrainian artists in Latin ("Okean Elzy"): match by the resolved artist id.
            ra = resolve_artist(row["artist"]) or {}
            queries = [q, f'{row["artist"]} {row["title"]}', f'{ra.get("name", row["artist"])} {row["title"]}']
            if ra.get("id"):
                queries.append(f'artist/{ra["id"]}/top')  # the artist's own catalogue (titles may be in Latin)
            for query in queries:
                if query.startswith("artist/"):
                    data = deezer(query, limit=100) or {}
                else:
                    data = deezer("search", q=query, limit=25) or {}
                hits = [t for t in data.get("data", []) if not BAD_VERSION.search(t["title"])]
                for exact in (True, False):
                    for t in hits:
                        nt, nr = latin_key(t["title_short"]), latin_key(row["title"])
                        same_artist = similar_name(t["artist"]["name"], row["artist"]) or t["artist"]["id"] == ra.get("id")
                        if (nt == nr) if exact else (same_artist and (nt.startswith(nr) or nr.startswith(nt))):
                            if exact and not same_artist and query != q or not nt:
                                continue
                            hit = t["id"]
                            break
                    if hit:
                        break
                if hit:
                    break
            cache["search"][q] = hit
        if cache["search"][q]:
            m = cands.setdefault(cache["search"][q], {"pos": 0})
            m["seed"] = True
            m["year"] = int(row["year"]) if row.get("year", "").isdigit() else 0
    # Re-recordings: use the artist's original recording instead (found by pipeline/originals.py).
    for k, o in originals().items():
        if not o["ok"] and o.get("orig") and int(k) in cands:
            cands.setdefault(int(o["orig"]), dict(cands[int(k)]))
    save_cache()
    return cands, flags


def pick_pool(cands, flags):
    per_artist = {}
    songs = []
    seen = set()
    n = 0
    # Each artist's biggest hits first (round-robin by chart position), so a time-limited run covers every artist.
    for tid, meta in sorted(cands.items(), key=lambda kv: kv[1].get("pos", 0)):
        if time.time() - START > TIME_BUDGET * 0.55 and str(tid) not in cache["track"]:
            continue  # out of time for new lookups: next run continues from the cache
        t = track_details(tid)
        n += 1
        if n % 100 == 0:
            save_cache()
        if not t:
            continue
        if BAD_VERSION.search(t["full_title"]) or BAD_VERSION.search(t["title"]):
            continue
        if HOLIDAY.search(t["full_title"]):
            continue  # seasonal songs top the December charts but aren't radio hits
        year = int(t["date"][:4]) if t["date"][:4].isdigit() else 0
        oy = original_year(t)
        if oy and (not year or oy < year):
            year = oy
        if t["artist_id"] not in WORLD_ARTISTS:
            sy2 = mb_search_year(t)  # Ukrainian back catalogue is mostly dated by its digital reissue
            if sy2 and (not year or sy2 < year):
                year = sy2
        sy = meta.get("year") or 0  # curated seed year: Deezer/MusicBrainz often date reissues
        if sy and (not year or sy < year):
            year = sy
        if year and not (MIN_YEAR <= year <= MAX_YEAR):
            continue
        if t["duration"] and t["duration"] < 90:
            continue
        key = (norm(t["artist"]), norm(t["title"]))
        if key in seen:
            continue
        seen.add(key)
        songs.append(dict(t, year=year, seed=bool(meta.get("seed")), flag=flags.get(t["artist_id"], "")))
    save_cache()

    # Respect per-artist quotas, then keep the most popular overall.
    quotas = {}
    for meta in cands.values():
        if "quota_artist" in meta:
            quotas[meta["quota_artist"]] = meta["quota"]
    # Curated seeds (Ukrainian radio hits, 90s) first: Deezer rank undervalues the back catalogue.
    songs.sort(key=lambda s: (not s["seed"], -s["rank"]))
    kept = []
    for s in songs:
        if s["artist_id"] not in quotas:
            continue  # only artists from the curated list (drops foreign collaborators)
        q = quotas[s["artist_id"]]
        c = per_artist.get(s["artist_id"], 0)
        if c < q or s["seed"]:
            per_artist[s["artist_id"]] = c + 1
            kept.append(s)
    return kept[: int(TARGET * 1.25)]


YT_KEY = os.environ.get("YT_API_KEY", "")
yt_quota_hit = False


def yt_get(path, **params):
    params["key"] = YT_KEY
    req = urllib.request.Request(f"https://www.googleapis.com/youtube/v3/{path}?" + urllib.parse.urlencode(params), headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def build_channel_index():
    """Cheap lookups (1 unit per 50 items): learn each artist's YouTube channel from videos we already
    found, then list that channel's uploads so new songs are matched by title without a 100-unit search."""
    global yt_quota_hit
    if not YT_KEY:
        return
    chan = cache.setdefault("ytchan", {})      # deezer artist_id -> channelId
    uploads = cache.setdefault("ytuploads", {})  # channelId -> {norm title: videoId}
    vid_artist = {}
    for tid, vid in list(cache.get("yt", {}).items()) + list(cache.get("songlink", {}).items()):
        t = cache["track"].get(tid)
        if vid and t and str(t["artist_id"]) not in chan:
            vid_artist[vid] = str(t["artist_id"])
    vids = list(vid_artist)
    try:
        for i in range(0, len(vids), 50):
            data = yt_get("videos", part="snippet", id=",".join(vids[i:i + 50]))
            for it in data.get("items", []):
                a = vid_artist[it["id"]]
                sn = it["snippet"]
                if a not in chan or sn["channelTitle"].endswith(" - Topic"):
                    chan[a] = sn["channelId"]
        todo = [c for c in set(chan.values()) if c not in uploads]
        for c in todo:
            titles, page = {}, None
            for _ in range(10):  # up to 500 uploads per channel
                params = {"part": "snippet", "playlistId": "UU" + c[2:], "maxResults": 50}
                if page:
                    params["pageToken"] = page
                try:
                    data = yt_get("playlistItems", **params)
                except urllib.error.HTTPError as e:
                    if e.code == 403:
                        raise
                    break
                for it in data.get("items", []):
                    nt = norm(it["snippet"]["title"])
                    k = nt if nt not in titles else f"{nt}#{len(titles)}"  # keep same-titled uploads (video, audio, ...)
                    titles[k] = it["snippet"]["resourceId"]["videoId"]
                page = data.get("nextPageToken")
                if not page:
                    break
            uploads[c] = titles
    except urllib.error.HTTPError as e:
        if e.code == 403:
            yt_quota_hit = True
    save_cache()


# Video checks live in their own file so they never clash with the Actions run's cache.json commits.
VERIFY_PATH = os.path.join(DATA, "yt_verify.json")
verify = {"dur": {}, "fix": {}}
if os.path.exists(VERIFY_PATH):
    with open(VERIFY_PATH, encoding="utf-8") as _f:
        verify.update(json.load(_f))


def save_verify():
    with open(VERIFY_PATH, "w", encoding="utf-8") as f:
        json.dump(verify, f, ensure_ascii=False, indent=0, sort_keys=True)


def iso_seconds(d):
    m = re.match(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d or "")
    if not m:
        return None
    dd, h, mi, se = [int(x or 0) for x in m.groups()]
    return dd * 86400 + h * 3600 + mi * 60 + se


def fetch_durations(vids):
    """Video lengths in seconds (1 unit per 50 videos), cached."""
    todo = [v for v in dict.fromkeys(vids) if v and v not in verify["dur"]]
    if not YT_KEY:
        return
    for i in range(0, len(todo), 50):
        try:
            data = yt_get("videos", part="contentDetails", id=",".join(todo[i:i + 50]))
        except Exception:
            return
        got = {it["id"]: iso_seconds(it.get("contentDetails", {}).get("duration")) or -1 for it in data.get("items", [])}
        for v in todo[i:i + 50]:
            verify["dur"][v] = got.get(v, -1)  # -1: video gone
    save_verify()


def length_ok(vid, s):
    """A video whose length differs from the album track has extra footage (skits, intros, edits),
    so the lyric timings would be off. None = unknown (no key to check)."""
    d = verify["dur"].get(vid)
    if d is None:
        fetch_durations([vid])
        d = verify["dur"].get(vid)
    if d is None:
        return None
    return d > 0 and abs(d - s["duration"]) <= 2


UPLOAD_SKIP = re.compile(r"\b(live|remix|slowed|sped|acoustic|karaoke|cover|lyric|lyrics|teaser|shorts|backstage|making of|reaction|instrumental|концерт|тизер|текст|festival|session|sessions|tour|unplugged|mtv|наживо)\b", re.I)


VIDEO_BAD = re.compile(r"\b(live|concert|концерт|festival|фестивал\w*|session|sessions|tour|unplugged|acoustic|"
                       r"remix|cover|karaoke|rehearsal|репетиц\w*|живий звук|наживо|mtv|bbc radio|"
                       r"radio 1|piano version)\b", re.I)
YT_TITLES_PATH = os.path.join(DATA, "yt_titles.json")
_yt_titles = None


def yt_titles():
    global _yt_titles
    if _yt_titles is None:
        _yt_titles = json.load(open(YT_TITLES_PATH, encoding="utf-8")) if os.path.exists(YT_TITLES_PATH) else {}
    return _yt_titles


def save_yt_titles():
    with open(YT_TITLES_PATH, "w", encoding="utf-8") as f:
        json.dump(yt_titles(), f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def bad_video(vid, song_title):
    """True when the video is a live/festival/session/remix/cover upload (the word isn't part of the song title)."""
    info = yt_titles().get(vid)
    if not info:
        return False
    if info.get("gone"):
        return True
    words = set(m.lower() for m in VIDEO_BAD.findall(song_title or ""))
    return any(m.lower() not in words for m in VIDEO_BAD.findall(info.get("title", "")))


def match_uploads(s):
    """Find the song among the artist's channel uploads: same-title videos, checked to have the album track's length."""
    c = cache.get("ytchan", {}).get(str(s["artist_id"]))
    titles = cache.get("ytuploads", {}).get(c) if c else None
    if not titles:
        return None
    t, a = norm(s["title"]), norm(s["artist"])
    if not t:
        return None
    found = []
    for title, vid in titles.items():
        title = title.split("#")[0]
        if UPLOAD_SKIP.search(title):
            continue
        if title == t or title == f"{a} {t}" or title.endswith(" " + t) or title.startswith(t + " "):
            found.append(vid)
    found = found[:8]
    fetch_durations(found)
    for vid in found:
        if length_ok(vid, s):
            return vid
    return None


def guess_channels(pool):
    """Find official channels for artists we have no video for yet, by guessing @handles (1 unit each)."""
    if not YT_KEY:
        return
    chan = cache.setdefault("ytchan", {})
    tried = cache.setdefault("ythandle_tried", {})
    names = {}
    for s in pool:
        names.setdefault(str(s["artist_id"]), s["artist"])
    for aid, name in names.items():
        if aid in chan or aid in tried:
            continue
        base = re.sub(r"[^0-9a-z]", "", unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower())
        tried[aid] = True
        if not base:
            continue
        for h in (base, base + "official", base + "vevo", "the" + base):
            try:
                data = yt_get("channels", part="snippet", forHandle="@" + h)
            except Exception:
                return
            items = data.get("items") or []
            if items and norm(name).replace(" ", "") in norm(items[0]["snippet"]["title"]).replace(" ", ""):
                chan[aid] = items[0]["id"]
                break
    save_cache()


def youtube_id(s):
    """The song's YouTube video, checked to be the same length as the album track (so the intro
    timing from the synced lyrics holds). Falls back to a search that prefers "- Topic" audio."""
    key = str(s["id"])
    fixed = verify["fix"].get(key)
    if key in verify["fix"] and not (fixed and bad_video(fixed, s["title"])):
        return fixed
    cand = cache["songlink"].get(key) or cache.setdefault("yt", {}).get(key)
    if cand and bad_video(cand, s["title"]):
        cand = None  # live/festival/session upload: look again
    if not cand:
        cand = match_uploads(s)
    if cand:
        ok = length_ok(cand, s)
        if ok or ok is None:
            cache["yt"][key] = cand
            return cand
    elif key in cache["yt"]:
        return None  # searched before and found nothing
    vid = youtube_search(s)
    if vid is not False:
        verify["fix"][key] = vid
        save_verify()
        if vid:
            cache["yt"][key] = vid
    return vid or None


def youtube_search(s):
    """Search costs 100 of 10,000 daily units. Returns a video id, None (nothing fits) or False (try later)."""
    global yt_quota_hit
    if not YT_KEY or yt_quota_hit or time.time() - START > TIME_BUDGET:
        return False  # left for the next run
    params = {"part": "snippet", "q": f"{s['artist']} {s['title']}", "type": "video",
              "maxResults": 15, "regionCode": "UA", "key": YT_KEY}
    try:
        req = urllib.request.Request("https://www.googleapis.com/youtube/v3/search?" + urllib.parse.urlencode(params), headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            data = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        if e.code == 403:
            yt_quota_hit = True
            print("YouTube quota reached; the rest waits for the next run")
        return False
    except Exception:
        return False
    fetch_durations([it["id"]["videoId"] for it in data.get("items", [])])
    t_norm, a_norm = norm(s["title"]), norm(s["artist"])
    best = None
    for it in data.get("items", []):
        sn = it["snippet"]
        title, chan = norm(sn["title"]), sn["channelTitle"]
        if t_norm not in title:
            continue
        d = verify["dur"].get(it["id"]["videoId"])
        if d is not None and not (d > 0 and abs(d - s["duration"]) <= 2):
            continue
        score = 0
        if chan.endswith(" - Topic"):
            score += 3  # album audio, timing matches the synced lyrics
        if a_norm in norm(chan) or a_norm in title:
            score += 2
        if re.search(r"live|концерт|cover|караоке|karaoke|remix|lyric|slowed|sped|speed up|текст|живяком|acoustic|backstage|оркестр|orchestra|концерт|teaser|тизер|shorts", sn["title"], re.I):
            score -= 3
        if VIDEO_BAD.search(sn["title"]) and not VIDEO_BAD.search(s["title"]):
            continue  # never a live/festival/session upload
        if best is None or score > best[0]:
            best = (score, it["id"]["videoId"])
    return best[1] if best and best[0] >= 2 else None


TS = re.compile(r"^\[(\d+):(\d+(?:\.\d+)?)\](.*)$")


def vocal_start_ms(s):
    key = str(s["id"])
    if key not in cache["lrclib"]:
        params = {"artist_name": s["artist"], "track_name": s["title"], "album_name": s["album"], "duration": s["duration"]}
        data = get_json("https://lrclib.net/api/get?" + urllib.parse.urlencode(params), delay=0.2)
        cands = [data] if data else []
        if not cands or not cands[0].get("syncedLyrics"):
            found = get_json(
                "https://lrclib.net/api/search?" + urllib.parse.urlencode({"artist_name": s["artist"], "track_name": s["title"]}),
                delay=0.2,
            ) or []
            cands = [c for c in found if c.get("syncedLyrics") and abs((c.get("duration") or 0) - s["duration"]) <= 3]
        ms = None
        for c in cands:
            if not c.get("syncedLyrics"):
                continue
            for line in c["syncedLyrics"].splitlines():
                m = TS.match(line.strip())
                if m and m.group(3).strip():
                    ms = int((int(m.group(1)) * 60 + float(m.group(2))) * 1000)
                    break
            if ms is not None:
                break
        cache["lrclib"][key] = ms
    return cache["lrclib"][key]


def lrc_breaks(synced, first_ms):
    """Vocal-free stretches after the first sung line, as [[start_ms, end_ms], ...].
    LRC lines carry only start times, so a line's sung length is estimated from its text;
    an empty timestamped line marks where vocals stop."""
    lines = []
    for line in synced.splitlines():
        m = TS.match(line.strip())
        if m:
            lines.append((int((int(m.group(1)) * 60 + float(m.group(2))) * 1000), m.group(3).strip()))
    lines.sort()
    out = []
    for (t, text), (t2, _) in zip(lines, lines[1:]):
        if t < first_ms:
            continue
        if text:
            est = min(8000, max(2000, 1000 + 85 * len(text)))  # conservative: held notes run long
            start = t + est + 1000
        else:
            start = t + 200
        end = t2 - 350
        if 5500 <= end - start <= 45000:  # longer gaps usually mean untranscribed lyrics
            out.append([start, end])
    return out[:8]


BREAKS_PATH = os.path.join(DATA, "breaks.json")
_breaks = None


def breaks_store():
    """Breaks live in their own file (written by the "Vocal breaks" workflow) to avoid cache.json clashes."""
    global _breaks
    if _breaks is None:
        _breaks = {}
        if os.path.exists(BREAKS_PATH):
            with open(BREAKS_PATH, encoding="utf-8") as f:
                _breaks = json.load(f)
    return _breaks


def save_breaks():
    with open(BREAKS_PATH, "w", encoding="utf-8") as f:
        json.dump(breaks_store(), f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def vocal_breaks(s):
    """Cached list of mid-song instrumental breaks (>= 5.5 s); None while unknown."""
    br = breaks_store()
    key = str(s["id"])
    if key not in br:
        first = cache["lrclib"].get(key)
        if first is None:
            return None
        params = {"artist_name": s["artist"], "track_name": s["title"], "album_name": s["album"], "duration": s["duration"]}
        data = get_json("https://lrclib.net/api/get?" + urllib.parse.urlencode(params), delay=0.2)
        cands = [data] if data and data.get("syncedLyrics") else []
        if not cands:
            found = get_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
                {"artist_name": s["artist"], "track_name": s["title"]}), delay=0.2)
            if found is None and data is None:
                return None  # offline: try again next run
            cands = [c for c in (found or []) if c.get("syncedLyrics") and abs((c.get("duration") or 0) - s["duration"]) <= 3]
        br[key] = lrc_breaks(cands[0]["syncedLyrics"], first) if cands else []
    return br[key]


RU_ONLY = set("ыэъё")
UK_ONLY = set("іїєґ")


def text_lang(text):
    """'uk', 'ru', 'en' or '' from letter statistics."""
    t = (text or "").lower()
    cyr = sum(1 for ch in t if "а" <= ch <= "я" or ch in "іїєґё")
    lat = sum(1 for ch in t if "a" <= ch <= "z")
    ru = sum(1 for ch in t if ch in RU_ONLY)
    uk = sum(1 for ch in t if ch in UK_ONLY)
    if lat > cyr:
        return "en"
    if ru > 0 and ru * 3 >= uk:
        return "ru"
    if uk > 0:
        return "uk"
    return ""


def song_lang(s):
    """Language of the lyrics (LRCLIB), with the title as a fallback. Cached."""
    langs = cache.setdefault("lang", {})
    key = str(s["id"])
    if key not in langs:
        data = get_json("https://lrclib.net/api/get?" + urllib.parse.urlencode(
            {"artist_name": s["artist"], "track_name": s["title"], "album_name": s["album"], "duration": s["duration"]}), delay=0.2)
        if data is None:
            found = get_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
                {"artist_name": s["artist"], "track_name": s["title"]}), delay=0.2)
            data = found[0] if found else None
        if data is None:
            return text_lang(s["title"])  # not cached: retry next run
        langs[key] = text_lang((data.get("plainLyrics") or "") + " " + (data.get("syncedLyrics") or "")) or text_lang(s["title"])
    return langs[key]


def originals():
    """data/originals.json from pipeline/originals.py: which tracks are covers, remakes or re-recordings."""
    path = os.path.join(DATA, "originals.json")
    return json.load(open(path, encoding="utf-8")) if os.path.exists(path) else {}


_inst = None


def attach_instrumental(x):
    """Chorus of the instrumental/karaoke version (data/instrumentals.json + data/chorus.json from
    pipeline/instrumentals.py). Karaoke videos add a title card / count-in at the start, so the chorus
    moves by the length difference; the clip starts 2 s early."""
    global _inst
    if _inst is None:
        load = lambda n: json.load(open(os.path.join(DATA, n), encoding="utf-8")) if os.path.exists(os.path.join(DATA, n)) else {}
        _inst = (load("instrumentals.json"), load("chorus.json"))
    inst, chorus = _inst
    k = str(x["id"])
    i, c = inst.get(k) or {}, chorus.get(k)
    x.pop("inst", None)
    if not i.get("vid") or not c or not c.get("starts"):
        return
    t = cache.get("track", {}).get(k) or {}
    lead = 0.0
    if i.get("kind") != "official" and t.get("duration"):
        lead = min(15.0, max(0.0, i["dur"] - t["duration"]))
    x["inst"] = {"yt": i["vid"], "start": round(max(0.0, c["starts"][0] / 1000 + lead - 2), 1), "kind": i.get("kind", "karaoke")}


def apply_vocal_check(out, missing):
    """Use the cautious cross-checked timings (data/vocal_check.json): the earliest first sung line across
    all LRCLIB versions, and mid-song breaks only where at least two versions agree. Songs not checked
    yet wait for the next "Vocal check" run; songs without 5 s of vocal-free music are left out."""
    path = os.path.join(DATA, "vocal_check.json")
    vc = json.load(open(path)) if os.path.exists(path) else {}
    orig = originals()
    excl_path = os.path.join(DATA, "exclude_ids.txt")
    excluded = {l.strip() for l in open(excl_path)} if os.path.exists(excl_path) else set()
    kept = []
    for x in out:
        if str(x["id"]) in excluded:
            continue
        if not x.get("noOrig") and not x.get("noVideo") and bad_video(x.get("yt"), x["title"]):
            missing["live_video"] = missing.get("live_video", 0) + 1
            continue  # live/festival/session upload: wait for a studio video
        o = orig.get(str(x["id"]))
        if o and not o["ok"]:
            missing["not_original"] = missing.get("not_original", 0) + 1
            continue  # rule (Ihor, 2026-12-18): original studio recordings only
        v = vc.get(str(x["id"]))
        if not v or v.get("earliest") is None:
            missing["vocal_check_pending"] = missing.get("vocal_check_pending", 0) + 1
            continue
        if v.get("instrumental") or ("lines" in v and v["lines"] < 8):
            missing["instrumental"] = missing.get("instrumental", 0) + 1
            continue  # rule (Ihor, 2026-12-18): songs only, no (near-)instrumental tracks
        x["vocalMs"] = min(x["vocalMs"], v["earliest"])
        x["breaks"] = v["breaks"] if v["n"] >= 2 else []
        x["hardOnly"] = x["vocalMs"] - 1000 < 6000
        # Most recognizable break: the first one right after a chorus (usually the signature riff).
        hooks = v.get("hooks") or []
        x.pop("hook", None)
        for i, (b, e) in enumerate(x["breaks"]):
            if i < len(hooks) and hooks[i] and e - b - 1000 >= 5000:
                x["hook"] = i
                break
        attach_instrumental(x)
        if x["vocalMs"] - 1000 < 5000 and not any(e - b - 1000 >= 5000 for b, e in x["breaks"]):
            x["short"] = True  # no intro/break to play: kept only if a backing track exists
        kept.append(x)
    return kept


def split_short(out, missing):
    """Songs with no instrumental gap, or with no studio video of the original, are playable only through a
    backing track (the chorus of a karaoke/minus version); set the rest aside for the instrumental search."""
    kept, wanted = [], []
    for x in out:
        if x.get("noOrig") and not x.get("inst"):
            x.pop("noOrig"); x["yt"], x["noVideo"] = None, True  # its backing track is gone
        short, novid = x.get("short"), x.get("noVideo")
        if (short or novid) and not x.get("inst"):
            missing["no_youtube" if novid else "too_short"] = missing.get("no_youtube" if novid else "too_short", 0) + 1
            wanted.append(x)
            continue
        x.pop("short", None)
        if x.pop("noVideo", None):
            x["yt"], x["noOrig"] = x["inst"]["yt"], True
        kept.append(x)
    return kept, wanted


def main():
    load_cache()
    cands, flags = collect_candidates()
    print("candidates:", len(cands))
    pool = pick_pool(cands, flags)
    if os.environ.get("FREEZE_POOL"):
        # Ihor (2026-12-22): no new songs for now; spend YouTube quota on backing tracks for the current ones.
        keep = {x["id"] for x in json.load(open(OUT_PATH, encoding="utf-8"))}
        wp = os.path.join(DATA, "inst_wanted.json")
        if os.path.exists(wp):
            keep |= {x["id"] for x in json.load(open(wp, encoding="utf-8"))}
        pool = [x for x in pool if x["id"] in keep]
    print("after filtering:", len(pool))
    guess_channels(pool)
    build_channel_index()
    fetch_durations([cache["songlink"].get(str(x["id"])) or cache.get("yt", {}).get(str(x["id"])) for x in pool])
    out, missing = [], {"no_youtube": 0, "no_lyrics_timing": 0, "pending": 0}
    excl_path = os.path.join(DATA, "exclude_ids.txt")
    excluded = set()
    if os.path.exists(excl_path):
        excluded = {int(l) for l in open(excl_path) if l.strip().isdigit()}
    for i, s in enumerate(pool):
        if s["id"] in excluded:
            continue
        if text_lang(s["title"]) == "ru" or text_lang(s["artist"]) == "ru":
            missing["not_ukrainian"] = missing.get("not_ukrainian", 0) + 1
            continue
        if time.time() - START > TIME_BUDGET and str(s["id"]) not in cache["lrclib"]:
            missing["pending"] += 1
            continue
        vms = vocal_start_ms(s)
        # Rule: never Russian-language songs. Ukrainian artists: Ukrainian (or English) lyrics; world artists: any non-Russian.
        if vms is not None and song_lang(s) not in (("uk", "en") if s["artist_id"] not in WORLD_ARTISTS else ("en", "uk", "")):
            missing["not_ukrainian"] = missing.get("not_ukrainian", 0) + 1
            continue
        if i % 50 == 0:
            save_cache()
        if vms is None:
            missing["no_lyrics_timing"] += 1
            continue
        vid = youtube_id(s)  # None: no studio video of the same length; kept only if a backing track exists
        brs = vocal_breaks(s) or []
        short = vms - 250 < 5000 and not any(e - b >= 5000 for b, e in brs)
        # Chorus-from-instrumental format: a short intro is fine if a backing track is found (checked after vocal check).
        out.append({
            "id": s["id"],
            "artist": s["artist"],
            "title": s["title"],
            "year": s["year"],
            "cover": s["cover"],
            "yt": vid,
            "vocalMs": vms,
            "breaks": brs,
            "hardOnly": vms - 250 < 5000,
            "rank": s["rank"],
            "flag": s["flag"],
            "region": "world" if s["artist_id"] in WORLD_ARTISTS else "ua",
            **({"short": True} if short else {}),
            **({} if vid else {"noVideo": True}),
        })
        if len(out) >= TARGET:
            break
    save_cache()
    save_breaks()
    out = apply_vocal_check(out, missing)
    out, wanted = split_short(out, missing)
    json.dump(wanted, open(os.path.join(DATA, "inst_wanted.json"), "w", encoding="utf-8"), ensure_ascii=False)
    out.sort(key=lambda x: (x["year"], x["artist"]))
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    prev = []
    if os.path.exists(OUT_PATH):
        with open(OUT_PATH, encoding="utf-8") as f:
            prev = json.load(f)
    if len(out) < 0.5 * len(prev):
        print(f"Refusing to shrink the pool from {len(prev)} to {len(out)} songs (missing cached data?)")
        return 1
    with open(OUT_PATH, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    decades = {}
    for x in out:
        d = f"{x['year'] // 10 * 10}s"
        decades[d] = decades.get(d, 0) + 1
    report = {"songs": len(out), "by_decade": decades, "skipped": missing, "elapsed_min": round((time.time() - START) / 60, 1)}
    with open(REPORT_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
