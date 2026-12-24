"""Can the app play this YouTube video? data/videos.json remembers the answer for every video we use.

A video is playable when it is public, allows embedding (KaraFun and Sing King, two of the largest
karaoke channels, don't), isn't age-restricted and isn't blocked in Ukraine. videos.list costs
1 quota unit per 50 videos, so the whole list can be re-checked every day.

  python pipeline/videos.py          check everything the pool uses or could use
"""
import datetime
import sys

import common as c

STORE = "videos.json"
MAX_AGE_DAYS = 7
HOME = "UA"  # the players are in Ukraine
_store = None


def store():
    global _store
    if _store is None:
        _store = c.load(STORE)
    return _store


def today():
    return (datetime.datetime.now(datetime.timezone.utc).date() - datetime.date(2026, 1, 1)).days


def check(ids, max_age=MAX_AGE_DAYS, save=True):
    """Look up videos we don't know yet or haven't checked for max_age days. Stops quietly at the quota."""
    st, day = store(), today()
    todo = [v for v in dict.fromkeys(ids) if v and (v not in st or day - st[v].get("day", -999) >= max_age)]
    done = 0
    for part in c.chunks(todo, 50):
        try:
            data = c.yt_get("videos", part="status,contentDetails,snippet,statistics", id=",".join(part), maxResults=50)
        except c.QuotaExceeded:
            break
        got = {it["id"]: it for it in data.get("items", [])}
        for v in part:
            it = got.get(v)
            if not it:
                st[v] = {"why": "gone", "day": day}
                continue
            cd, sn, stt = it.get("contentDetails", {}), it.get("snippet", {}), it.get("status", {})
            rr = cd.get("regionRestriction", {})
            why = ""
            if stt.get("privacyStatus") == "private" or stt.get("uploadStatus") in ("deleted", "failed", "rejected"):
                why = "gone"
            elif not stt.get("embeddable", True):
                why = "no-embed"
            elif cd.get("contentRating", {}).get("ytRating") == "ytAgeRestricted":
                why = "age"
            elif HOME in rr.get("blocked", []) or ("allowed" in rr and HOME not in rr["allowed"]):
                why = "region"
            st[v] = {"dur": c.iso_seconds(cd.get("duration")), "t": sn.get("title", ""), "c": sn.get("channelTitle", ""),
                     "ch": sn.get("channelId", ""), "views": int(it.get("statistics", {}).get("viewCount", 0)),
                     "day": day, **({"why": why} if why else {})}
        done += len(part)
    if save and done:
        c.dump(st, STORE, lines=True)
    return done, len(todo)


def playable(vid):
    """True / False, or None while nobody has checked the video."""
    v = store().get(vid)
    return None if v is None else not v.get("why")


def info(vid):
    return store().get(vid) or {}


def main():
    import backing
    pool = backing.pool()
    ids = [x["yt"] for x in pool if x.get("yt")]
    ids += [v for v, _, _ in backing.all_candidates(pool)]
    done, todo = check(ids)
    bad = {}
    for v in dict.fromkeys(ids):
        w = info(v).get("why")
        if w:
            bad[w] = bad.get(w, 0) + 1
    print(f"videos: {len(set(ids))}, checked now {done} of {todo}, unplayable {bad}, quota units {c.units}")


if __name__ == "__main__":
    sys.exit(main())
