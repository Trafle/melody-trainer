"""Progress sync API: verifies a Google ID token and stores one JSON blob per user in DynamoDB."""
import base64
import json
import os
import time
import urllib.parse
import urllib.request

import boto3

ddb = boto3.resource("dynamodb").Table(os.environ["TABLE"])
CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "")


def resp(code, body):
    return {"statusCode": code, "headers": {"Content-Type": "application/json"}, "body": json.dumps(body)}


def verify(token):
    url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": token})
    with urllib.request.urlopen(url, timeout=10) as r:
        info = json.loads(r.read())
    if not CLIENT_ID or info.get("aud") != CLIENT_ID:
        raise ValueError("bad audience")
    if info.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
        raise ValueError("bad issuer")
    if int(info.get("exp", 0)) < time.time():
        raise ValueError("expired")
    return info


def handler(event, context):
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    if method == "OPTIONS":
        return resp(204, {})
    auth = (event.get("headers") or {}).get("authorization", "")
    if not auth.startswith("Bearer "):
        return resp(401, {"error": "no token"})
    try:
        info = verify(auth[7:])
    except Exception:
        return resp(401, {"error": "invalid token"})
    sub = info["sub"]
    if method == "GET":
        item = ddb.get_item(Key={"sub": sub}).get("Item")
        return resp(200, {"data": json.loads(item["data"]) if item else None,
                          "name": info.get("given_name") or info.get("name", ""), "picture": info.get("picture", "")})
    if method == "PUT":
        body = event.get("body") or ""
        if event.get("isBase64Encoded"):
            body = base64.b64decode(body).decode()
        if len(body) > 350000:
            return resp(413, {"error": "too large"})
        json.loads(body)
        ddb.put_item(Item={"sub": sub, "data": body, "updated": int(time.time())})
        return resp(200, {"ok": True})
    return resp(405, {"error": "method"})
