"""Progress sync of the trainer: one person's progress, united from all their devices.

GET  ?rev=N   -> {data, rev}, or {same: true, rev} when nothing has changed since revision N
PUT  {songs, log, settings, del, resetAt, rev}, whole or only what is new
              -> {ok: true, rev}, plus `data` when another device has written since `rev`
Authorization: Bearer <Google ID token, or the session token that GET gave in exchange for it>

Stored progress is never replaced: what arrives is united with it by the same rules as merge() in
public/js/core.js (tests/test_lambda.py checks that both give the same result), and a write succeeds only
if nobody else has written in between.

Table: `sub` (key), `z` = gzipped JSON, `rev`, `updated`. Rows of the first version hold plain JSON in `data`;
the first write copies such a row to "<sub>#v1" before it is converted.
"""
import base64
import gzip
import hashlib
import hmac
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request

import boto3

TABLE = os.environ["TABLE"]
CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")
DAY = 86400
SESSION_DAYS, RENEW_DAYS = 180, 150   # a session is prolonged once it has fewer than RENEW_DAYS left
MAX_BODY = 4_000_000                  # a full log of 20,000 answers is about 1.8 MB of text
MAX_ITEM = 380_000                    # DynamoDB keeps up to 400 KB per row
LOG_LIMIT, KEEP_PER_SONG = 20000, 5   # as in core.js

db = boto3.client("dynamodb")


class Refused(Exception):
    """The answer to a request that can't be served: status code and reason."""


# ---------- who is asking ----------
_secret = None


def secret():
    """The key that signs sessions. It is made once and lives in the table next to the data."""
    global _secret
    if _secret is None:
        key = {"sub": {"S": "#secret"}}
        item = db.get_item(TableName=TABLE, Key=key, ConsistentRead=True).get("Item")
        if not item:
            try:
                put({**key, "k": {"B": os.urandom(32)}}, "attribute_not_exists(#k)", {"#k": "k"})
            except db.exceptions.ConditionalCheckFailedException:
                pass  # another copy of this function was faster
            item = db.get_item(TableName=TABLE, Key=key, ConsistentRead=True)["Item"]
        _secret = item["k"]["B"]
    return _secret


def sign(sub, exp):
    return hmac.new(secret(), f"s1.{sub}.{exp}".encode(), hashlib.sha256).hexdigest()


def new_session(sub):
    exp = int(time.time()) + SESSION_DAYS * DAY
    return {"token": f"s1.{sub}.{exp}.{sign(sub, exp)}", "exp": exp * 1000}


def check_google(token):
    url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": token})
    try:
        with urllib.request.urlopen(url, timeout=8) as r:
            info = json.loads(r.read())
    except urllib.error.HTTPError as e:
        raise Refused(401 if e.code < 500 else 503, "google token")
    except (urllib.error.URLError, TimeoutError):
        raise Refused(503, "google is unreachable")
    if not CLIENT_ID or info.get("aud") != CLIENT_ID or info.get("iss") not in ("accounts.google.com", "https://accounts.google.com") or int(info.get("exp", 0)) < time.time():
        raise Refused(401, "google token")
    return info


def who(token):
    """(sub, extra fields for the answer): a fresh session and the profile after a Google sign-in."""
    if token.startswith("s1."):
        _, sub, exp, signature = (token.split(".") + ["", "", ""])[:4]
        if not exp.isdigit() or int(exp) < time.time() or not hmac.compare_digest(sign(sub, exp).encode(), signature.encode()):
            raise Refused(401, "session")
        return sub, new_session(sub) if int(exp) - time.time() < RENEW_DAYS * DAY else {}
    info = check_google(token)
    return info["sub"], {**new_session(info["sub"]), "name": info.get("given_name") or info.get("name", ""), "picture": info.get("picture", "")}


# ---------- progress ----------
def empty():
    return {"songs": {}, "log": [], "settings": {}, "del": {}, "resetAt": 0}


def number(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def plain(x):
    return int(x) if isinstance(x, float) and x.is_integer() else x


def is_id(text):
    try:
        return math.isfinite(float(text))
    except ValueError:
        return False


def normalize(d):
    """A safe copy of what a device sent; None when it isn't progress at all."""
    if not isinstance(d, dict) or not isinstance(d.get("songs"), dict) or not isinstance(d.get("log"), list):
        return None
    log = [{**a, "id": plain(a["id"]), "t": plain(a["t"])} for a in d["log"] if isinstance(a, dict) and number(a.get("id")) and number(a.get("t")) and a["t"] > 1e12]
    return {
        "songs": {k: v for k, v in d["songs"].items() if is_id(k) and isinstance(v, dict)},
        "log": log,
        "settings": d["settings"] if isinstance(d.get("settings"), dict) else {},
        "del": d["del"] if isinstance(d.get("del"), dict) else {},
        "resetAt": d["resetAt"] if number(d.get("resetAt")) else 0,
    }


def answer_key(a):
    return f"{a['id']}:{a['t']}"


def key_time(key):
    try:
        return float(key.split(":")[1])
    except (IndexError, ValueError):
        return 0


def merge_marks(a, b):
    if a is None or b is None:
        return b if a is None else a
    newer = (a.get("ft") or 0) - (b.get("ft") or 0) or (a.get("last") or 0) - (b.get("last") or 0)
    old, fresh = (b, a) if newer >= 0 else (a, b)
    out = {**old, **fresh}
    if old.get("rep") and fresh.get("rep"):
        out["rep"] = {**old["rep"], **fresh["rep"]}
    return out


def trim(log, limit=LOG_LIMIT):
    """Keeps the newest answers and, whatever their age, the last few answers of every song."""
    if len(log) <= limit:
        return log
    count, keep = {}, []
    for i in range(len(log) - 1, -1, -1):
        n = count[log[i]["id"]] = count.get(log[i]["id"], 0) + 1
        if len(log) - i <= limit or n <= KEEP_PER_SONG:
            keep.append(log[i])
    return keep[::-1]


def merge(a, b, now=None):
    now = now or time.time() * 1000
    reset_at = max(a["resetAt"], b["resetAt"])
    gone = {k: 1 for src in (a, b) for k in src["del"] if key_time(k) > max(reset_at, now - 365 * DAY * 1000)}
    seen, log = set(), []
    for answer in [*a["log"], *b["log"]]:
        k = answer_key(answer)
        if answer["t"] <= reset_at or k in gone or k in seen:
            continue
        seen.add(k)
        log.append(answer)
    log.sort(key=lambda x: (x["t"], x["id"]))
    songs = {i: merge_marks(a["songs"].get(i), b["songs"].get(i)) for i in {**a["songs"], **b["songs"]}}
    settings = b["settings"] if (b["settings"].get("at") or 0) > (a["settings"].get("at") or 0) else a["settings"]
    return {"songs": songs, "log": trim(log), "settings": settings, "del": gone, "resetAt": reset_at}


# ---------- storage ----------
def put(item, condition, names, values=None):
    db.put_item(TableName=TABLE, Item=item, ConditionExpression=condition, ExpressionAttributeNames=names, **({"ExpressionAttributeValues": values} if values else {}))


def load(sub):
    """(progress or None, revision, the row itself)"""
    item = db.get_item(TableName=TABLE, Key={"sub": {"S": sub}}, ConsistentRead=True).get("Item")
    if not item:
        return None, 0, None
    text = gzip.decompress(item["z"]["B"]) if "z" in item else item["data"]["S"]
    return normalize(json.loads(text)), int(item.get("rev", {"N": "0"})["N"]), item


def pack(data):
    for limit in (LOG_LIMIT, 15000, 10000, 5000, 2000):
        z = gzip.compress(json.dumps({**data, "log": trim(data["log"], limit)}, separators=(",", ":"), ensure_ascii=False).encode(), 9)
        if len(z) <= MAX_ITEM:
            return z
    raise Refused(413, "too large")


def unite(sub, incoming):
    """Adds what a device sent; returns (all progress, new revision, the revision before)."""
    for attempt in range(8):
        stored, rev, item = load(sub)
        data = merge(stored or empty(), incoming)
        if stored == data and rev:
            return data, rev, rev
        if item and "data" in item:
            try:
                put({"sub": {"S": sub + "#v1"}, "data": item["data"], "updated": item.get("updated", {"N": "0"})}, "attribute_not_exists(#k)", {"#k": "sub"})
            except db.exceptions.ConditionalCheckFailedException:
                pass  # already kept
        row = {"sub": {"S": sub}, "z": {"B": pack(data)}, "rev": {"N": str(rev + 1)}, "updated": {"N": str(int(time.time()))}}
        try:
            if rev:
                put(row, "#r = :r", {"#r": "rev"}, {":r": {"N": str(rev)}})
            else:
                put(row, "attribute_not_exists(#r)", {"#r": "rev"})
            return data, rev + 1, rev
        except db.exceptions.ConditionalCheckFailedException:
            time.sleep(0.05 * (attempt + 1))  # another device wrote in the meantime: unite with that
    raise Refused(503, "busy")


# ---------- requests ----------
def reply(code, body, packed=False):
    text = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode()
    headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
    if packed and len(text) > 1000:
        return {"statusCode": code, "headers": {**headers, "Content-Encoding": "gzip"}, "body": base64.b64encode(gzip.compress(text)).decode(), "isBase64Encoded": True}
    return {"statusCode": code, "headers": headers, "body": text.decode()}


def serve(event):
    headers = {k.lower(): v for k, v in (event.get("headers") or {}).items()}
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    packed = "gzip" in headers.get("accept-encoding", "")
    if method == "OPTIONS":
        return reply(204, {})
    if method not in ("GET", "PUT"):
        raise Refused(405, "method")
    auth = headers.get("authorization", "")
    if not auth.startswith("Bearer "):
        raise Refused(401, "no token")
    sub, extra = who(auth[7:])

    if method == "GET":
        data, rev, _ = load(sub)
        if rev and (event.get("queryStringParameters") or {}).get("rev") == str(rev):
            return reply(200, {"same": True, "rev": rev, **extra})
        return reply(200, {"data": data, "rev": rev, **extra}, packed)

    body = event.get("body") or ""
    if len(body) > MAX_BODY:
        raise Refused(413, "too large")
    if event.get("isBase64Encoded"):
        body = base64.b64decode(body)
    try:
        sent = json.loads(body, parse_constant=lambda _: None)  # NaN and the like would make the whole copy unreadable
    except ValueError:
        raise Refused(400, "not json")
    incoming = normalize(sent)
    if incoming is None:
        raise Refused(400, "not progress")
    data, rev, before = unite(sub, incoming)
    known = sent.get("rev")
    return reply(200, {"ok": True, "rev": rev, **({"data": data} if known is not None and known != before else {})}, packed)


def handler(event, context):
    try:
        return serve(event)
    except Refused as e:
        return reply(e.args[0], {"error": e.args[1]})
