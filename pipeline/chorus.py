"""Where the chorus of a song starts, judged only by which lyric lines repeat (data/lines.json -> data/chorus.json).

A chorus is the group of lines that comes back most often. It usually holds the song title, first appears in
the first third of the song and lasts 15-25 seconds. The lyrics come from many people and singers change a
word here and there, so a group counts as repeated when at least half of its seconds match.

  python pipeline/chorus.py        data/chorus.json: {song id: [first chorus, another one]}, seconds of the album track
"""
import common as c

FULL = 24.0        # seconds of repeated text that make a complete chorus; more doesn't make a better one
PRE = 26.0         # a longer repeated group may be a pre-chorus and a chorus in one
LONG = 30.0        # and this is as long as a chorus usually gets
SHORT = 19.0       # a shorter group is only a part of the chorus: look at the lines before it
LONGEST = 40.0


class Song:
    """One version of the lyrics: sung lines with their times."""

    def __init__(self, lines, dur):
        sung = [ln for ln in lines if ln[1]]
        self.keys = [ln[1] for ln in sung]
        self.words = [ln[2] for ln in sung]
        self.title = [bool(ln[3]) for ln in sung]
        self.start = [ln[0] / 1000 for ln in sung]
        self.dur = dur
        stops = sorted({ln[0] / 1000 for ln in lines} | {float(dur)})
        # A line lasts until the next time stamp (also an empty one), but never longer than 8 seconds.
        self.len = [min(8, next((s for s in stops if s > t), t + 4) - t) for t in self.start]
        blank = [ln[0] / 1000 for ln in lines if not ln[1]]
        # True when music without words, or an empty line, comes before the line.
        self.gap = [i == 0 or t - self.start[i - 1] - self.len[i - 1] > 1 or any(self.start[i - 1] < b < t for b in blank)
                    for i, t in enumerate(self.start)]

    def secs(self, a, b):
        return sum(self.len[max(0, a):b])


def repeats(s):
    """The best repeated group: (value, first line, number of lines, [first lines of all occurrences])."""
    keys, n = s.keys, len(s.keys)
    later = lambda i, j: keys[i] in keys[max(i + 1, j - 1):j + 2]  # the same line, at most one place off
    same = [[j > i and later(i, j) for j in range(n)] for i in range(n)]
    best = None
    for i in range(n - 1):
        if keys[i] not in keys[i + 1:]:
            continue
        shifts = [d for d in range(1, n - i) if same[i][i + d] or (i + 1 < n - d and same[i + 1][i + 1 + d])]
        got = dict.fromkeys(shifts, 0.0)
        size = secs = words = 0
        kinds, title = set(), False
        while i + size < n and secs < LONGEST:
            k = i + size
            size, secs, words = size + 1, secs + s.len[k], words + s.words[k]
            kinds.add(keys[k])
            title = title or s.title[k]
            for d in shifts:
                if k + d < n and same[k][k + d]:
                    got[d] += s.len[k]
            if keys[k] not in keys[k + 1:] or secs < 5 or words < 5:
                continue
            found = []
            for d in sorted((d for d in shifts if d >= size and got[d] >= secs / 2), key=lambda d: (-got[d], d)):
                if all(abs(d - e) >= size for e in found):
                    found.append(d)
            if not any(k + d < n and same[k][k + d] for d in found):
                continue
            end = total = whole = 0
            for d in sorted(found):  # sung twice in a row it is still one chorus
                w = 0.25 if d <= end + size else 1
                total, whole, end = total + w * min(got[d], FULL), whole + w * got[d], d
            value = total * (1.5 if title else 1) * min(1, words / size / 3.5) * min(1, 0.5 + len(kinds) / 4) * min(1, 0.4 + secs / 16)
            value *= 0.6 + 0.4 * sum(got[d] for d in found) / len(found) / secs
            value *= 0.85 + 0.15 * sum(same[i][i + d] for d in found) / len(found)  # it begins with the same line every time
            value *= (1.1 if s.title[i] else 1) * (1.05 if s.gap[i] else 1) * (0.9 if i and keys[i] == keys[i - 1] else 1)
            value *= min(1, max(0.5, 1 - (s.start[i] / s.dur - 0.35) * 2))  # a first chorus after the middle is unusual
            value += whole / 1000
            if best is None or value > best[0]:
                best = (value, i, size, [i] + [i + d for d in sorted(found)])
    return best


def find(lines, dur):
    """The chorus in one version of the lyrics: {"starts": [seconds], "len", "value", "why"} or None."""
    s = Song(lines, dur)
    best = repeats(s) if len(s.keys) >= 6 else None
    if not best:
        return None
    value, a, size, heads = best
    keys, why = s.keys, ""
    for p in range(a - 1):  # sung twice in a row it may have been found from the second time on
        if keys[p] == keys[a] and sum(s.len[p + k] for k in range(size) if p + k < a and keys[p + k] == keys[a + k]) >= 0.8 * s.secs(a, a + size):
            heads, a = [p] + heads, p
            break
    b = a + size
    again = lambda i, h: 0 <= i + h - a and keys[i] in keys[max(0, i + h - a - 1):i + h - a + 2]
    # Lines before and after it that mostly come back together with it.
    lo, need = a, 0.6 * (len(heads) - 1)
    while lo > 0 and sum(again(lo - 1, h) for h in heads[1:]) >= need:
        lo -= 1
    while b < min([len(keys)] + heads[1:2]) and sum(again(b, h) for h in heads[1:]) >= need:
        b += 1
    total, at = s.secs(lo, b), lo
    if total > PRE:
        # The chorus is the end of the group. It often starts after a pause or with the title, and never with a line just sung.
        name = next((i for i in range(lo, b) if s.title[i]), None)

        def cost(i):
            left = s.secs(i, b)
            bad = 8 if i and keys[i] == keys[i - 1] else 4 if keys[i] in keys[lo:i] else 0
            return (min(6, max(0, left - LONG) * 0.75) + max(0, 17 - left) + bad + 0.05 * (s.start[i] - s.start[lo])
                    - 5 * (i == lo) - 4 * s.gap[i] - 3 * (i == name) - (i + 1 == name))
        at = min(range(lo, b), key=cost)
        why = "pre" if at != lo else ""
    else:
        # A part of the chorus: the lines before it that another chorus has too, up to the last pause.
        while at > 0 and not s.gap[at] and any(again(at - 1, h) for h in heads[1:]):
            if s.gap[at - 1]:
                at, why = at - 1, "left"
            elif s.secs(at, b) < SHORT and s.secs(at - 1, b) <= PRE and not s.title[at]:
                at, why = at - 1, "left"
            else:
                break
    shift = at - a
    starts = [s.start[at]]
    for h in heads[1:]:  # the same first line in the other choruses, which may be one line longer or shorter
        j = max(0, h + shift)
        starts.append(s.start[next((q for q in (j, j - 1, j + 1) if 0 <= q < len(keys) and keys[q] == keys[at]), j)])
    return {"starts": starts, "len": round(s.secs(at, b), 1), "value": round(value, 1), "n": b - at, "why": why,
            "title": next((i - at for i in range(at, b) if s.title[i]), None)}


EARLY = 15.0       # a chorus that opens the song is often played by a voice and one instrument
TAIL = 25.0        # seconds of music that must be left after the start
AGREE = 2.5        # seconds; versions of the lyrics that differ less than this mean the same line


def pick(entry):
    """Chorus starts for one song of data/lines.json: {"starts": [first, another], "sure": bool} or None."""
    dur = entry["dur"]
    found = [f for f in (find(v, dur) for v in entry["v"]) if f]
    if not found:  # no chorus: the first line with the title, else the first line
        lines = [ln for v in entry["v"][:1] for ln in v if ln[1] and ln[0] / 1000 <= dur - TAIL]
        named = [ln for ln in lines if ln[3] and ln[0] / 1000 >= EARLY]
        return {"starts": [(named or lines)[0][0] / 1000], "sure": False, "value": 0, "why": "title" if named else "first line", "title": None} if lines else None
    near = lambda f: [g for g in found if abs(g["starts"][0] - f["starts"][0]) <= AGREE]
    best = max(found, key=lambda f: (len(near(f)), f["value"]))
    starts = [t for t in best["starts"] if t <= dur - TAIL] or best["starts"][:1]
    if starts[0] < EARLY and len(starts) > 1 and starts[1] <= 0.6 * dur:
        starts = starts[1:]
    other = [t for t in starts[1:] if t - starts[0] >= 20]
    return {"starts": starts[:1] + other[:1], "sure": len(near(best)) * 2 > len(found) and best["value"] >= 30, "value": best["value"], "why": best["why"], "title": best["title"]}


def main():
    lines, out = c.load("lines.json"), {}
    for x in c.load("pool.json"):
        i = str(x["id"])
        found = pick(lines[i]) if i in lines else None
        starts = found["starts"] if found else []
        if "chorus" in x:  # set by hand after listening; the other chorus is still the one found
            starts = [x["chorus"]] + [t for t in starts if abs(t - x["chorus"]) >= 20][:1]
        if starts:
            out[i] = [round(t, 1) for t in starts]
    c.dump(out, "chorus.json", lines=True)
    print(f"choruses: {len(out)} songs, {sum(len(v) > 1 for v in out.values())} with a second one")


if __name__ == "__main__":
    main()
