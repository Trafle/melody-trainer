"""New game format (Ihor, 2026-12-18): play the song's most memorable part (the chorus) from an
INSTRUMENTAL / karaoke / minus-one version, i.e. the melody people know with words, without the voice.

For every published song:
  1. Chorus: from LRCLIB synced lyrics, the most repeated block of lines; we keep each occurrence's
     start time (ms) and the block length.
  2. Instrumental video, best first:
     a. "official": the artist's own instrumental upload or a "- Topic" instrumental (same master,
        so the chorus time from the original lyrics holds exactly);
     b. "karaoke": a karaoke-channel recreation (Sing King, KaraFun, ...). Timing differs a little;
        the chorus time is scaled by the length ratio and the clip starts 2 s early.
     Found by listing karaoke channels' uploads (1 unit per 50 videos) and, within a daily budget,
     YouTube searches (100 units each) for songs the index misses.
Writes data/chorus.json, data/karaoke_index.json, data/instrumentals.json and prints coverage.
Runs in GitHub Actions with YT_API_KEY."""
import collections, functools, json, os, re, sys, time, urllib.error, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

D = bp.DATA
CHORUS = os.path.join(D, "chorus.json")
INDEX = os.path.join(D, "karaoke_index.json")
INST = os.path.join(D, "instrumentals.json")
load = lambda p: json.load(open(p, encoding="utf-8")) if os.path.exists(p) else {}
dump = lambda o, p: json.dump(o, open(p, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"), sort_keys=True)
chorus, index, inst = load(CHORUS), load(INDEX), load(INST)
SEARCHES = int(os.environ.get("INST_SEARCHES", "60"))
KARAOKE_HANDLES = ["@singkingkaraoke", "@KaraFun", "@karaokeversion", "@ZoomKaraokeOfficial", "@KaraokeyTV",
                   "@BandaMaximoKaraoke", "@GlobalKaraokeVideos", "@karaokeonvevo", "@SingKingKaraoke"]
INST_WORDS = re.compile(r"instrumental|karaoke|караоке|minus|мінус|минус|backing track|без слів|без вокалу|"
                        r"off vocal|no vocals?|acapella", re.I)
NOT_INST = re.compile(r"a ?capp?ella|vocals only|live|cover by|tutorial|piano|guitar|lesson|drum|bass cover|"
                      r"remix|8d|slowed|sped|nightcore|1 hour|reaction", re.I)
bp.load_cache()
songs = json.load(open(bp.OUT_PATH, encoding="utf-8"))
_w = os.path.join(bp.DATA, "inst_wanted.json")
if os.path.exists(_w):  # songs with no instrumental gap: playable only with a backing track
    _ids = {x["id"] for x in songs}
    songs += [x for x in json.load(open(_w, encoding="utf-8")) if x["id"] not in _ids]
TS = bp.TS


# ---------- 1. chorus from synced lyrics ----------
def parse(synced):
    out = []
    for line in synced.splitlines():
        m = TS.match(line.strip())
        if m:
            out.append((int((int(m.group(1)) * 60 + float(m.group(2))) * 1000), re.sub(r"\W+", " ", m.group(3).lower()).strip()))
    return sorted(out)


def find_chorus(lines):
    """Most repeated run of lines: start times of each occurrence and its length in ms."""
    sung = [(t, x) for t, x in lines if x]
    if len(sung) < 6:
        return None
    texts = [x for _, x in sung]
    best = None
    for L in (4, 3, 2):
        seen = {}
        for i in range(len(texts) - L + 1):
            seen.setdefault(tuple(texts[i:i + L]), []).append(i)
        for key, idx in seen.items():
            occ = []
            for i in idx:  # non-overlapping occurrences
                if not occ or i >= occ[-1] + L:
                    occ.append(i)
            if len(occ) >= 2 and (best is None or len(occ) * L > best[0]):
                best = (len(occ) * L, L, occ)
        if best and best[1] == L and len(best[2]) >= 2:
            break
    if not best:
        return None
    _, L, occ = best
    starts = [sung[i][0] for i in occ]
    # Block length: up to the line after the block (or +4 s per line at the end).
    ends = []
    for i in occ:
        j = i + L
        ends.append((sung[j][0] if j < len(sung) else sung[i + L - 1][0] + 4000) - sung[i][0])
    return {"starts": starts, "len": min(max(min(ends), 6000), 25000), "lines": [sung[occ[0] + k][1] for k in range(L)]}


t0 = time.time()
for x in songs:
    k = str(x["id"])
    if k in chorus or time.time() - t0 > 20 * 60:
        continue
    t = bp.cache["track"].get(k) or {}
    found = bp.get_json("https://lrclib.net/api/search?" + urllib.parse.urlencode(
        {"artist_name": x["artist"], "track_name": x["title"]}), delay=0.2)
    if found is None:
        continue
    vers = [c for c in found if c.get("syncedLyrics") and abs((c.get("duration") or 0) - t.get("duration", 0)) <= 3]
    ch = None
    for c in vers:
        ch = find_chorus(parse(c["syncedLyrics"]))
        if ch:
            break
    chorus[k] = ch
dump(chorus, CHORUS)
print("chorus found:", sum(1 for k in (str(x["id"]) for x in songs) if chorus.get(k)), "of", len(songs), flush=True)

# ---------- 2. karaoke channel index ----------
quota_hit = False
if bp.YT_KEY:
    try:
        found_chans = [c for c in load(INST + ".chans").keys()] if os.path.exists(INST + ".chans") else []
        for h in KARAOKE_HANDLES + found_chans:
            if h in index:
                continue
            if h.startswith("UC"):
                data = bp.yt_get("channels", part="contentDetails,snippet", id=h)
            else:
                data = bp.yt_get("channels", part="contentDetails,snippet", forHandle=h)
            items = data.get("items", [])
            if not items:
                index[h] = {"videos": {}}
                continue
            up = items[0]["contentDetails"]["relatedPlaylists"]["uploads"]
            vids, page = {}, None
            for _ in range(300):  # up to 15,000 uploads
                params = {"part": "snippet", "playlistId": up, "maxResults": 50}
                if page:
                    params["pageToken"] = page
                d = bp.yt_get("playlistItems", **params)
                for it in d.get("items", []):
                    vids[it["snippet"]["resourceId"]["videoId"]] = it["snippet"]["title"]
                page = d.get("nextPageToken")
                if not page:
                    break
            index[h] = {"name": items[0]["snippet"]["title"], "videos": vids}
            print("indexed", h, len(vids), flush=True)
            dump(index, INDEX)
    except urllib.error.HTTPError as e:
        quota_hit = e.code == 403
        print("YouTube error", e.code)
dump(index, INDEX)


# ---------- 3. match ----------
@functools.lru_cache(maxsize=None)
def fold(text):
    """Words in one loose Latin spelling: "Кораблi" (Latin i) = "Кораблі", "Okean Elzy" = "Океан Ельзи"."""
    words = re.split(r"[^\w']+", (text or "").lower().replace("’", "'"))
    return " " + " ".join(k for k in (bp.latin_key(w) for w in words) if k) + " "


@functools.lru_cache(maxsize=None)
def _vparts(vtitle):
    return bp.norm(re.sub(r"[|]", " ", vtitle)), " " + re.sub(r"[^\w']+", " ", vtitle.lower()) + " ", fold(vtitle)


def title_match(vtitle, s):
    nv, full, fv = _vparts(vtitle)
    if bp.norm(s["title"]) and (" " + bp.norm(s["title"]) + " ") in (" " + nv + " " + full) and \
            bp.norm(s["artist"]).split(" ")[0] in full:
        return True
    ft, fa = fold(bp.norm(s["title"])), fold(bp.norm(s["artist"]))
    if ft.strip() != "" and ft in fv and fa.split()[0:1] != [] and (" " + fa.split()[0] + " ") in fv:
        return True
    # Long, distinctive titles match without the artist name (e.g. "Мінус НЕ СПИ МОЯ РІДНА ЗЕМЛЯ");
    # the length check against the album track still guards against other songs.
    return len(ft.split()) >= 3 and ft in fv


durations = {}


def durs(vids):
    vids = [v for v in vids if v not in durations]
    for i in range(0, len(vids), 50):
        d = bp.yt_get("videos", part="contentDetails,snippet", id=",".join(vids[i:i + 50]))
        for it in d.get("items", []):
            durations[it["id"]] = (bp.iso_seconds(it["contentDetails"].get("duration")) or 0, it["snippet"]["title"], it["snippet"]["channelTitle"])


searches = 0
last_seen = {}
chans = load(INST + ".chans")  # channels where a search found an instrumental: indexed next run
# Ukrainian songs first: the karaoke channels above are mostly English-language.
# Only titles that say instrumental/karaoke, collected once (the index holds tens of thousands of uploads).
inst_videos = [(v, t) for ch in index.values() for v, t in ch.get("videos", {}).items()
               if INST_WORDS.search(t) and not NOT_INST.search(t)]
print("instrumental titles in index:", len(inst_videos), flush=True)
word_idx = collections.defaultdict(list)  # folded word -> videos whose title has it
for v, t in inst_videos:
    for w in set(fold(t).split()):
        word_idx[w].append((v, t))


def index_candidates(x):
    words = fold(bp.norm(x["title"])).split()
    if not words:
        return []
    pool = min((word_idx.get(w, []) for w in words), key=len)
    return [v for v, title in pool if title_match(title, x)]
_published = {x["id"] for x in json.load(open(bp.OUT_PATH, encoding="utf-8"))}
# Songs already in the game first (they play without a backing track now), Ukrainian first.
for x in sorted(songs, key=lambda x: (x["id"] not in _published, x.get("region") != "ua", -x.get("rank", 0))):
    k = str(x["id"])
    if inst.get(k, {}).get("vid") or not chorus.get(k):
        continue
    t = bp.cache["track"].get(k) or {}
    cands = index_candidates(x)
    did_search = inst.get(k, {}).get("searched", False)
    resq = inst.get(k, {}).get("resq", 0)
    if did_search and not inst.get(k, {}).get("seen") and not resq and x["id"] in _published:
        did_search, resq = False, 1  # searched before titles were logged and matching was fixed: try once more
    if did_search and any(title_match(t0, x) and INST_WORDS.search(t0) and not NOT_INST.search(t0)
                          for t0 in inst.get(k, {}).get("seen", [])):
        did_search = False  # an earlier search showed a match the old title check missed (e.g. Latin "i"): search again
    if not cands and bp.YT_KEY and not quota_hit and searches < SEARCHES and not did_search:
        try:
            searches += 1
            did_search = True
            word = "мінус караоке" if x.get("region") == "ua" else "instrumental karaoke"
            d = bp.yt_get("search", part="snippet", q=f'{x["artist"]} {x["title"]} {word}', type="video", maxResults=15)
            seen = []
            for it in d.get("items", []):
                title = it["snippet"]["title"]
                seen.append(title)
                if title_match(title, x) and INST_WORDS.search(title) and not NOT_INST.search(title):
                    cands.append(it["id"]["videoId"])
                    chans[it["snippet"]["channelId"]] = it["snippet"]["channelTitle"]
            last_seen[k] = seen[:6]
        except urllib.error.HTTPError as e:
            quota_hit = e.code == 403
    if not cands:
        inst[k] = {"vid": None, "searched": did_search, "seen": last_seen.get(k, inst.get(k, {}).get("seen", [])),
                   **({"resq": 1} if resq and did_search else {})}
        continue
    try:
        durs(cands[:10])
    except urllib.error.HTTPError:
        break
    best = None
    for v in cands[:10]:
        dur, title, chan = durations.get(v, (0, "", ""))
        if not dur or abs(dur - t.get("duration", 0)) > 25:
            continue  # different arrangement or extra footage
        official = chan.endswith(" - Topic") or bp.norm(x["artist"]) in bp.norm(chan)
        score = (2 if official else 0) - abs(dur - t["duration"]) / 10
        if best is None or score > best[0]:
            best = (score, v, dur, "official" if official else "karaoke", title, chan)
    if best:
        _, v, dur, kind, title, chan = best
        inst[k] = {"vid": v, "dur": dur, "kind": kind, "title": title, "chan": chan}
    else:
        inst[k] = {"vid": None, "searched": did_search}
dump(inst, INST)
dump(chans, INST + ".chans")
pub = [str(x["id"]) for x in songs]
have = [k for k in pub if inst.get(k, {}).get("vid")]
by = {}
for x in songs:
    if inst.get(str(x["id"]), {}).get("vid"):
        r = (x["region"], inst[str(x["id"])]["kind"])
        by[r] = by.get(r, 0) + 1
print(json.dumps({"songs": len(pub), "with_chorus": sum(1 for k in pub if chorus.get(k)),
                  "with_instrumental": len(have), "by_region_kind": {f"{a}/{b}": n for (a, b), n in by.items()},
                  "searches_used": searches, "quota_hit": quota_hit}, ensure_ascii=False))
