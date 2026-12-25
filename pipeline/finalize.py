"""Write the song list the app downloads: public/songs.min.json.

A backing track gets into the app only after somebody looked at it: its number in data/checked.json says by how
many seconds its words come later than on the record. New finds are listed at the end, to be looked at.

One row per song that can be played, most popular first; unpack() in public/js/core.js reads it:
  i id, a artist, t title, f guest, y year, c cover, p popularity 0-9, w 1 = foreign, q other names to find it by,
  k [backing track, [seconds where a chorus starts]],
  o original recording, s second where its chorus starts, v ms until the first sung line,
  b [[from, to] ms] stretches without singing, h which of them is the riff right after a chorus.

  python pipeline/finalize.py
"""
import os
import sys

import common as c
import videos

OUT = os.path.join(c.PUBLIC, "songs.min.json")
BEFORE = 1.5   # start this many seconds before the first word of the chorus, on the last beat of the bar before it
TAIL = 20      # seconds of music that must be left after a start
ALSO = {"Воплі Відоплясова": "ВВ", "Океан Ельзи": "ОЕ", "Скрябін": "Кузьма", "ТНМК": "Танок на майдані Конго", "Ziferblat": "Циферблат",
        "Tember Blanche": "Тембр Бланш", "Vivienne Mort": "Вів’єн Морт", "NK": "Настя Каменських", "LUNA": "Луна", "KOLA": "Кола"}


def guess(back, dur):
    """A first guess of the number for data/checked.json. Karaoke videos open with a title card: how long depends
    on the channel, and usually about half of the extra length of a video is at its start."""
    extra = back["dur"] - dur
    if back["kind"] == "official":
        return 0.0
    return 4.6 + 0.25 * max(0, extra - 6) if back["c"] == "Zoom Karaoke Official" else 0.6 + 0.5 * max(0, extra - 1)


def row(x, back, chorus, checked):
    """The app's row for one song of data/pool.json, or None when nothing of it can be played."""
    r = {"i": x["id"], "a": x["artist"], "t": x["title"]}
    if x.get("feat"):
        r["f"] = x["feat"]
    r.update(y=x["year"], c=x["cover"])
    if x["region"] == "world":
        r["w"] = 1
    find = " ".join(filter(None, [x.get("aka"), ALSO.get(x["artist"])]))
    if find:
        r["q"] = find
    at = checked.get(back.get("vid"))
    if isinstance(at, (int, float)):
        starts = [round(max(0, t + at - BEFORE), 1) for t in chorus]
        r["k"] = [back["vid"], [t for i, t in enumerate(starts) if not i or t < back["dur"] - TAIL] or [0]]
    if x.get("yt") and videos.playable(x["yt"]) is not False:
        r["o"] = x["yt"]
        if chorus:
            r["s"] = x.get("ytChorus", chorus[0])
        alike = "ytChorus" not in x  # else the music starts later in the video, and the other times don't fit it
        if alike and x.get("vocalMs"):
            r["v"] = x["vocalMs"]
        if alike and x.get("breaks"):
            r["b"] = x["breaks"]
            if "hook" in x:
                r["h"] = x["hook"]
    quiet = r.get("v", 0) >= 6000 or any(b - a >= 6000 for a, b in r.get("b", []))
    return r if "k" in r or ("o" in r and quiet) else None


def main():
    pool = c.load("pool.json")
    back, chorus, checked = c.load("backing.json"), c.load("chorus.json"), c.load("checked.json")
    songs = [x for x in pool if not any(x.get(k) for k in ("wait", "drop", "same"))]
    rows, silent = [], []
    for region in ("ua", "world"):
        side = sorted((x for x in songs if x["region"] == region), key=lambda x: (x["rank"], x["id"]))
        for n, x in enumerate(side):
            k = str(x["id"])
            r = row(x, back.get(k) or {}, chorus.get(k) or [], checked)
            if r:
                r["p"] = 10 * n // len(side)
                rows.append((x["rank"], r))
            else:
                silent.append(f'{x["artist"]} - {x["title"]}')
    rows.sort(key=lambda t: (-t[0], t[1]["i"]))
    alias = {str(x["id"]): x["same"] for x in pool if x.get("same")}
    c.dump({"songs": [r for _, r in rows], "alias": alias}, OUT)
    ua = sum(1 for _, r in rows if "w" not in r)
    print(f"songs.min.json: {len(rows)} songs (ua {ua}, world {len(rows) - ua}), {sum('k' in r for _, r in rows)} with a backing track")
    if silent:
        print("nothing to play yet:", "; ".join(silent))
    for x in songs:
        b = back.get(str(x["id"])) or {}
        if b.get("vid") and b["vid"] not in checked:
            print(f'look at https://youtu.be/{b["vid"]} for {x["artist"]} - {x["title"]} ({x["id"]}): about {guess(b, x["dur"]):.1f} s later?')


if __name__ == "__main__":
    sys.exit(main())
