"""The container's only ways out, both through the converter Worker:
  http://r2/<key>      GET, PUT, DELETE on the portal bucket (the Worker scopes it to this job's
                       folder and its flight's folder; the site's other flights can be listed
                       and their published files read, nothing more)
  http://portal/claim  POST, signed by the Worker and forwarded to the portal
No keys or secrets live in the container. Every call is tried 5 times, waiting 2, 4, 8, 16 s.
"""
import http.client
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

R2 = os.environ.get("R2_URL", "http://r2")
PORTAL = os.environ.get("PORTAL_URL", "http://portal")
TRIES = 5
TIMEOUT = 600
BLOCK = 1024 * 1024

sleep = time.sleep  # replaced in tests


class NotFound(Exception):
    pass


class Refused(Exception):
    """The other side answered with a 4xx: trying again won't help."""

    def __init__(self, status, body):
        super().__init__(f"HTTP {status}: {body[:200]}")
        self.status = status
        self.body = body


def _url(key):
    return f"{R2}/{urllib.parse.quote(key, safe='/')}"


def _retry(what, fn):
    for attempt in range(1, TRIES + 1):
        try:
            return fn()
        except (NotFound, Refused):
            raise
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            if e.code == 404:
                raise NotFound(what) from None
            if 400 <= e.code < 500 and e.code not in (408, 429):
                raise Refused(e.code, body) from None
            err = e
        except (urllib.error.URLError, OSError, TimeoutError, http.client.HTTPException) as e:
            err = e
        if attempt == TRIES:
            raise RuntimeError(f"{what} failed after {TRIES} tries: {err}")
        print(f"{what}: {err}; trying again", flush=True)
        sleep(2 ** attempt)


def get(key, path=None):
    """Writes the object to path (and returns path), or returns its bytes. NotFound if missing."""
    def once():
        with urllib.request.urlopen(_url(key), timeout=TIMEOUT) as res:
            if path is None:
                return res.read()
            os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
            with open(path, "wb") as f:
                while True:
                    buf = res.read(BLOCK)
                    if not buf:
                        break
                    f.write(buf)
            return path
    return _retry(f"GET {key}", once)


def get_json(key):
    """The object parsed as JSON, or None if it isn't there."""
    try:
        return json.loads(get(key))
    except NotFound:
        return None


def list_flights(site):
    """The site's flight folders (YYYYMMDD names), as the Worker lists them."""
    return json.loads(get(f"sites/{site}/"))


def put(key, path_or_bytes, content_type="application/octet-stream"):
    def once():
        if isinstance(path_or_bytes, (bytes, bytearray)):
            body, size = bytes(path_or_bytes), len(path_or_bytes)
        else:
            body, size = open(path_or_bytes, "rb"), os.path.getsize(path_or_bytes)
        try:
            req = urllib.request.Request(_url(key), data=body, method="PUT",
                                         headers={"content-type": content_type, "content-length": str(size)})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
                res.read()
        finally:
            if not isinstance(body, bytes):
                body.close()
    _retry(f"PUT {key}", once)


def delete(key):
    def once():
        req = urllib.request.Request(_url(key), method="DELETE")
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as res:
                res.read()
        except urllib.error.HTTPError as e:
            if e.code != 404:  # already gone is fine
                raise
    _retry(f"DELETE {key}", once)


def claim(body):
    """POSTs the claim; returns the site's stored system (ClaimReply). Refused on 4xx."""
    data = json.dumps(body).encode()

    def once():
        req = urllib.request.Request(f"{PORTAL}/claim", data=data, method="POST",
                                     headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read())
    return _retry("POST claim", once)
