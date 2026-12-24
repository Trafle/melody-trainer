"""python3 tests/test_lambda.py: the progress API with an in-memory table, and its merge against the one in core.js."""
import base64
import gzip
import json
import os
import random
import subprocess
import time
import unittest

from fake_aws import db
import lambda_function as api

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
NOW = 1798135200000
GOOGLE = {"google-ann": {"sub": "1", "given_name": "Ann", "picture": "p"}, "google-bob": {"sub": "2", "given_name": "Bob"}}


def fake_google(token):
    if token not in GOOGLE:
        raise api.Refused(401, "google token")
    return GOOGLE[token]


api.check_google = fake_google


def call(method, token="google-ann", body=None, **query):
    event = {"requestContext": {"http": {"method": method}}, "headers": {"authorization": "Bearer " + token, "accept-encoding": "gzip, br"},
             "queryStringParameters": {k: str(v) for k, v in query.items()} or None, "body": json.dumps(body) if body is not None else None}
    r = api.handler(event, None)
    text = gzip.decompress(base64.b64decode(r["body"])) if r.get("isBase64Encoded") else r["body"]
    return r["statusCode"], json.loads(text)


def ans(i, t, ok=True, **more):
    return {"id": i, "ok": ok, "ms": 1500, "t": NOW - t, **more}


def progress(*log, **more):
    return {**api.empty(), "log": list(log), **more}


class Api(unittest.TestCase):
    def setUp(self):
        db.rows.clear()
        db.writes = 0
        api._secret = None

    def test_sign_in_gives_a_session_that_works_and_cannot_be_forged(self):
        code, r = call("GET")
        self.assertEqual((code, r["data"], r["rev"], r["name"]), (200, None, 0, "Ann"))
        code, again = call("GET", r["token"])
        self.assertEqual((code, again), (200, {"data": None, "rev": 0}))
        for bad in ("", "x", "s1.1", r["token"][:-1] + "x", r["token"].replace("s1.1.", "s1.2."), "s1.1.1.x", "s1.1.9999999999.\u0456"):
            self.assertEqual(call("GET", bad)[0], 401, bad)
        self.assertEqual(api.handler({"headers": {}}, None)["statusCode"], 401)
        self.assertEqual(call("DELETE", r["token"])[0], 405)

    def test_an_old_session_is_prolonged_and_an_expired_one_refused(self):
        call("GET")
        soon, past = int(time.time()) + 20 * 86400, int(time.time()) - 1
        code, r = call("GET", f"s1.1.{soon}.{api.sign('1', soon)}")
        self.assertEqual(code, 200)
        self.assertGreater(r["exp"], soon * 1000)
        self.assertEqual(call("GET", f"s1.1.{past}.{api.sign('1', past)}")[0], 401)

    def test_two_devices_unite_and_learn_about_each_other(self):
        _, r = call("PUT", body={**progress(ans(1, 5000)), "rev": 0})
        self.assertEqual(r, {"ok": True, "rev": 1})
        _, r = call("PUT", body={**progress(ans(2, 4000)), "rev": 0})  # hasn't seen revision 1
        self.assertEqual((r["rev"], [a["id"] for a in r["data"]["log"]]), (2, [1, 2]))
        _, r = call("PUT", body={**progress(ans(3, 3000)), "rev": 2})
        self.assertEqual(r, {"ok": True, "rev": 3})
        _, r = call("GET", rev=2)
        self.assertEqual((r["rev"], len(r["data"]["log"])), (3, 3))
        _, r = call("GET", r["token"], rev=3)
        self.assertEqual(r, {"same": True, "rev": 3})
        self.assertEqual(call("GET", "google-bob")[1]["data"], None)

    def test_nothing_new_costs_no_write(self):
        call("PUT", body={**progress(ans(1, 5000)), "rev": 0})
        writes = db.writes
        self.assertEqual(call("PUT", body={**progress(ans(1, 5000)), "rev": 1})[1], {"ok": True, "rev": 1})
        self.assertEqual(db.writes, writes)

    def test_a_write_in_between_is_not_lost(self):
        call("PUT", body={**progress(ans(1, 5000)), "rev": 0})
        db.before_put = lambda: call("PUT", body={**progress(ans(2, 4000)), "rev": 1})
        _, r = call("PUT", body={**progress(ans(3, 3000)), "rev": 1})
        self.assertEqual(r["rev"], 3)
        self.assertEqual([a["id"] for a in call("GET")[1]["data"]["log"]], [1, 2, 3])

    def test_progress_of_the_first_version_is_kept_and_continued(self):
        old = json.dumps({"songs": {"1": {"clip": "c", "last": 5}}, "log": [ans(1, 9000)], "settings": {"mode": "quiz"}})
        db.rows["1"] = {"sub": {"S": "1"}, "data": {"S": old}, "updated": {"N": "7"}}
        self.assertEqual(call("GET")[1]["data"]["log"], [ans(1, 9000)])
        # an installed old copy of the app stores everything it has and knows nothing of revisions
        self.assertEqual(call("PUT", body={"songs": {}, "log": [ans(2, 8000)], "settings": {}})[1], {"ok": True, "rev": 1})
        self.assertEqual(db.rows["1#v1"]["data"]["S"], old)
        self.assertNotIn("data", db.rows["1"])
        _, r = call("GET")
        self.assertEqual(([a["id"] for a in r["data"]["log"]], r["data"]["songs"], r["data"]["settings"]), ([1, 2], {"1": {"clip": "c", "last": 5}}, {"mode": "quiz"}))

    def test_a_full_log_fits_and_garbage_is_refused(self):
        rnd = random.Random(5)
        log = [ans(rnd.randrange(10**6, 10**6 + 1000), (25000 - i) * 30000 + rnd.randrange(20000), rnd.random() < 0.7, ms=rnd.randrange(700, 30000), mode="free", part="chorus") for i in range(25000)]
        code, r = call("PUT", body={**progress(*log), "rev": 0})
        self.assertEqual((code, r["rev"]), (200, 1))
        saved = call("GET")[1]["data"]["log"]
        self.assertTrue(20000 <= len(saved) < 25000 and saved[-1]["t"] == log[-1]["t"])
        for bad in ([], {}, {"songs": {}, "log": {}}, "x", None):
            self.assertEqual(call("PUT", body=bad)[0], 400)
        self.assertEqual(api.handler({"requestContext": {"http": {"method": "PUT"}}, "headers": {"Authorization": "Bearer google-ann"}, "body": "x" * 5_000_000}, None)["statusCode"], 413)


class SameAsTheApp(unittest.TestCase):
    """The server and the devices must unite progress in exactly the same way, or they would never agree."""

    def test_merge(self):
        rnd, pairs = random.Random(11), []
        for _ in range(300):
            pairs.append([self.copy(rnd), self.copy(rnd)])
        for limit in (1, 2):  # long logs, so that trimming is compared too
            pairs.append([progress(*[ans(rnd.randrange(30 * limit), rnd.randrange(10**10)) for _ in range(12000)]) for _ in range(2)])
        script = f"""
          import {{ merge, normalize }} from {json.dumps("file://" + os.path.abspath(ROOT) + "/public/js/core.js")};
          let text = ""; for await (const part of process.stdin) text += part;
          console.log(JSON.stringify(JSON.parse(text).map(([a, b]) => merge(normalize(a), normalize(b), {NOW}))));"""
        out = subprocess.run(["node", "--input-type=module", "-e", script], input=json.dumps(pairs), capture_output=True, text=True, check=True).stdout
        for (a, b), theirs in zip(pairs, json.loads(out)):
            self.assertEqual(api.merge(api.normalize(a), api.normalize(b), NOW), theirs)

    @staticmethod
    def copy(rnd):
        def marks():
            m = {}
            if rnd.random() < 0.8: m["ft"] = rnd.randrange(5)
            if rnd.random() < 0.3: m["last"] = rnd.randrange(3)
            if rnd.random() < 0.5: m["rep"] = {rnd.choice("xyz"): rnd.choice(["words", False])}
            if rnd.random() < 0.5: m[rnd.choice(["fav", "unknown"])] = rnd.random() < 0.5
            return m
        log = [ans(rnd.randrange(4), rnd.randrange(40), rnd.random() < 0.5) for _ in range(rnd.randrange(12))]
        d = {"songs": {str(i): marks() for i in rnd.sample(range(6), rnd.randrange(6))}, "log": log, "settings": {"at": rnd.randrange(3), "x": rnd.random()} if rnd.random() < 0.8 else {}}
        if rnd.random() < 0.6: d["del"] = {f"{rnd.randrange(4)}:{NOW - rnd.randrange(40)}": 1 for _ in range(3)} | ({f"1:{NOW - 400 * 86400000}": 1} if rnd.random() < 0.3 else {})
        if rnd.random() < 0.4: d["resetAt"] = NOW - rnd.randrange(60)
        if rnd.random() < 0.2: d["log"].append(rnd.choice([None, {"id": "7", "t": NOW}, {"id": 7, "t": 5}, {"id": 7}]))
        return d


if __name__ == "__main__":
    unittest.main()
