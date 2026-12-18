"""Fetch the YouTube title and channel of every video the pool uses (oEmbed, no API key) into
data/yt_titles.json, so live versions, festival sets, sessions, remixes and covers can be left out
(Ihor, 2026-12-18: original studio recordings only). Runs in GitHub Actions."""
import json, os, sys, time, urllib.parse
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_pool as bp

bp.load_cache()
store = bp.yt_titles()
cur = json.load(open(bp.OUT_PATH, encoding="utf-8"))
vids = [x["yt"] for x in cur]
vids += list(bp.cache.get("yt", {}).values()) + list(bp.cache.get("songlink", {}).values())
vids += [v for v in bp.verify["fix"].values() if v]
todo = [v for v in dict.fromkeys(vids) if v and v not in store]
print(len(todo), "videos to look up")
t0 = time.time()
for i, v in enumerate(todo):
    if time.time() - t0 > float(os.environ.get("YT_TITLES_BUDGET_MIN", "20")) * 60:
        break
    d = bp.get_json("https://www.youtube.com/oembed?" + urllib.parse.urlencode(
        {"format": "json", "url": f"https://www.youtube.com/watch?v={v}"}), retries=2, delay=0.15)
    store[v] = {"title": (d or {}).get("title", ""), "author": (d or {}).get("author_name", "")} if d else {"title": "", "author": "", "gone": True}
    if i % 100 == 0:
        bp.save_yt_titles()
bp.save_yt_titles()
bad = [(x["artist"], x["title"], store.get(x["yt"], {}).get("title")) for x in cur if bp.bad_video(x["yt"], x["title"])]
print("published songs with a live/remix/cover video:", len(bad))
for b in bad:
    print("  ", *b)
