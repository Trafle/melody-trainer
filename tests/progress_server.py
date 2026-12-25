"""Runs the real progress API on localhost for the browser tests. Prints its port. Accepts the fake Google's tokens."""
import base64
import http.server
import json
import urllib.parse

import fake_aws  # noqa: F401  must come before the API itself
import lambda_function as api


def fake_google(token):
    try:
        info = json.loads(base64.b64decode(token.split(".")[1]))
    except (IndexError, ValueError):
        raise api.Refused(401, "google token")
    return info


api.check_google = fake_google


class Handler(http.server.BaseHTTPRequestHandler):
    def serve(self):
        url = urllib.parse.urlparse(self.path)
        event = {"requestContext": {"http": {"method": self.command}}, "headers": dict(self.headers), "queryStringParameters": dict(urllib.parse.parse_qsl(url.query)),
                 "body": self.rfile.read(int(self.headers.get("content-length") or 0)).decode()}
        r = api.handler(event, None)
        body = base64.b64decode(r["body"]) if r.get("isBase64Encoded") else r["body"].encode()
        self.send_response(r["statusCode"])
        for k, v in r["headers"].items():
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_PUT = serve

    def log_message(self, *args):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
print(server.server_port, flush=True)
server.serve_forever()
