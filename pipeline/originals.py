"""Find the studio recording on YouTube for songs that have none: `yt` in data/pool.json.

Nearly all of them are uploads of channels we already know ("<artist> - Topic" or the artist's own), and a list of
uploads costs 1 quota unit per 50 videos. Songs that are still missing can be searched for, 100 units each:
ORIGINAL_SEARCHES per run, none by default.

  python pipeline/originals.py
"""
import collections
import os
import sys

import common as c
import matching as m
import videos

SEARCHES = int(os.environ.get("ORIGINAL_SEARCHES", "0"))
PAGES = 10    # newest uploads to look through per channel, in fifties
SAME = 2      # seconds the video may differ from the album track: more means another version or a video with a story
ORDER = ["id", "artist", "title", "aka", "feat", "year", "region", "rank", "cover", "dur", "yt"]


def channels(artist):
    """Channels of this artist among all videos seen so far."""
    own = {v["ch"]: v["c"] for v in videos.store().values() if v.get("ch")}
    return [ch for ch, name in own.items() if m.has_artist(name, artist) and not m.INST_WORDS.search(name)]


def uploads(channel):
    """[(id, title, channel name)], newest first."""
    out, page = [], None
    for _ in range(PAGES):
        d = c.yt_get("playlistItems", part="snippet", playlistId="UU" + channel[2:], maxResults=50, **({"pageToken": page} if page else {}))
        out += [(it["snippet"]["resourceId"]["videoId"], it["snippet"]["title"], it["snippet"].get("videoOwnerChannelTitle", "")) for it in d.get("items", [])]
        page = d.get("nextPageToken")
        if not page:
            break
    return out


def best(song, found):
    """The recording among these videos: the same length, the bare audio of a "Topic" channel before a music video."""
    fits = []
    for v, t, ch in found:
        i = videos.info(v)
        if m.judge_original(t, ch, song)[0] and videos.playable(v) and abs(i["dur"] - song["dur"]) <= SAME:
            fits.append((ch.endswith(" - Topic"), i.get("views", 0), v))
    return max(fits)[2] if fits else None


def find(songs):
    """{song id: video id} for as many of the songs as today's quota allows."""
    out, per = {}, collections.defaultdict(list)
    for x in songs:
        per[x["artist"]].append(x)
    seen = {}
    try:
        for artist, own in per.items():
            seen[artist] = [u for ch in channels(artist) for u in uploads(ch)]
            videos.check([v for v, t, ch in seen[artist] for x in own if m.judge_original(t, ch, x)[0]], save=False)
        out = {x["id"]: v for x in songs if (v := best(x, seen[x["artist"]]))}
        for x in [x for x in songs if x["id"] not in out][:SEARCHES]:
            hits = c.yt_search(f'{x["artist"]} {x["title"]}', 10)
            videos.check([v for v, t, ch in hits if m.judge_original(t, ch, x)[0]], save=False)
            if v := best(x, hits):
                out[x["id"]] = v
    except c.QuotaExceeded:
        print("YouTube quota reached")
        out = {x["id"]: v for x in songs if (v := out.get(x["id"]) or best(x, seen.get(x["artist"], [])))}
    return out


def main():
    pool = c.load("pool.json")
    missing = [x for x in pool if not any(x.get(k) for k in ("drop", "same", "wait")) and (not x.get("yt") or videos.playable(x["yt"]) is False)]
    taken = {x.get("yt") for x in pool}
    found = {i: v for i, v in find(sorted(missing, key=lambda x: -x["rank"])).items() if v not in taken}
    for n, x in enumerate(pool):
        if x["id"] in found:
            x["yt"] = found[x["id"]]
            pool[n] = {k: x[k] for k in ORDER if k in x} | {k: v for k, v in x.items() if k not in ORDER}
            print(f'{x["artist"]} - {x["title"]}: https://youtu.be/{x["yt"]} "{videos.info(x["yt"])["t"]}"')
    c.dump(pool, "pool.json", lines=True)
    c.dump(videos.store(), videos.STORE, lines=True)
    print(f"recordings found: {len(found)} of {len(missing)} missing, quota units {c.units}")


if __name__ == "__main__":
    sys.exit(main())
