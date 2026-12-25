"""Paths, JSON files and HTTP helpers shared by the pipeline scripts."""
import html
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
PUBLIC = os.path.join(ROOT, "public")
UA = "melody-trainer-pipeline/2.0"
YT_KEY = os.environ.get("YT_API_KEY", "")


class QuotaExceeded(Exception):
    """YouTube's daily quota is used up: keep what we have, continue next run."""


def path(name):
    return name if os.path.isabs(name) else os.path.join(DATA, name)


def load(name, default=None):
    p = path(name)
    if not os.path.exists(p):
        return {} if default is None else default
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def dump(obj, name, lines=False):
    """Atomic write. lines=True puts every top-level entry on its own line, which keeps git diffs small."""
    p = path(name)
    tmp = p + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        if not lines:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"), sort_keys=isinstance(obj, dict))
        else:
            enc = lambda x: json.dumps(x, ensure_ascii=False, separators=(",", ":"))
            if isinstance(obj, dict):
                f.write("{\n" + ",\n".join(f"{enc(k)}:{enc(v)}" for k, v in sorted(obj.items())) + "\n}\n")
            else:
                f.write("[\n" + ",\n".join(enc(x) for x in obj) + "\n]\n")
    os.replace(tmp, p)


def get_json(url, retries=4, delay=0.0, timeout=30):
    """GET a JSON document; None for 404 or when every retry failed."""
    for attempt in range(retries):
        if delay:
            time.sleep(delay)
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep((30 if e.code == 429 else 3) * (attempt + 1))
        except Exception:
            time.sleep(3 * (attempt + 1))
    return None


units = 0  # YouTube quota units spent by this process
COST = {"search": 100}


def yt_get(resource, **params):
    """One YouTube Data API call. Raises QuotaExceeded when the daily quota is gone."""
    global units
    if not YT_KEY:
        raise QuotaExceeded("no YT_API_KEY")
    params["key"] = YT_KEY
    url = f"https://www.googleapis.com/youtube/v3/{resource}?" + urllib.parse.urlencode(params)
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                units += COST.get(resource, 1)
                return json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 403:
                raise QuotaExceeded(str(e.code)) from None  # the message must not echo the URL: it holds the key
            if e.code == 404:
                return {}
            if attempt == 2:
                raise RuntimeError(f"YouTube API {resource}: HTTP {e.code}") from None
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise RuntimeError(f"YouTube API {resource}: network error") from None
        time.sleep(2 * (attempt + 1))
    return {}


def yt_search(words, n=25):
    """Videos the app may embed: [(id, title, channel)]. 100 quota units of the 10,000 a day."""
    d = yt_get("search", part="snippet", q=words, type="video", videoEmbeddable="true", videoSyndicated="true", regionCode="UA", maxResults=n)
    return [(it["id"]["videoId"], html.unescape(it["snippet"]["title"]), html.unescape(it["snippet"]["channelTitle"])) for it in d.get("items", [])]


def iso_seconds(d):
    m = re.match(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d or "")
    if not m:
        return 0
    dd, h, mi, se = [int(x or 0) for x in m.groups()]
    return dd * 86400 + h * 3600 + mi * 60 + se


def chunks(seq, n):
    seq = list(seq)
    for i in range(0, len(seq), n):
        yield seq[i:i + n]
