"""The container's job server (port 8080). The converter Worker calls it; nothing here holds a secret.

  GET  /health  → {ok, running}
  POST /run     JobRequest JSON → 202 and convert.run(job) in a thread; 409 if a job is running,
                400 if the body isn't a valid job
"""
import json
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import convert

MAX_BODY = 256 * 1024
lock = threading.Lock()
current = {"thread": None, "jobId": None}


def running():
    t = current["thread"]
    return bool(t and t.is_alive())


def _work(job):
    try:
        convert.run(job)
    except Exception:
        traceback.print_exc()


def start(job):
    """Starts the job unless one is running. Returns False if one is."""
    with lock:
        if running():
            return False
        t = threading.Thread(target=_work, args=(job,), name=f"job-{job['jobId']}", daemon=True)
        current.update(thread=t, jobId=job["jobId"])
        t.start()
        return True


class Handler(BaseHTTPRequestHandler):
    def send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self.send(200, {"ok": True, "running": running(), "jobId": current["jobId"]})
        self.send(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/run":
            return self.send(404, {"error": "not found"})
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self.send(400, {"error": "body"})
        try:
            job = json.loads(self.rfile.read(length))
            convert.validate(job)
        except (ValueError, json.JSONDecodeError) as e:
            return self.send(400, {"error": str(e)})
        if not start(job):
            return self.send(409, {"error": "a job is already running", "jobId": current["jobId"]})
        self.send(202, {"started": job["jobId"], "attempt": job["attempt"]})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    print("converter container listening on 8080", flush=True)
    # 0.0.0.0 on purpose (audit E-01): Cloudflare's getTcpPort() reaches the container from outside
    # it and can't reach a server bound to 127.0.0.1. Nothing else can: the container starts
    # with enableInternet false, so only the converter Worker talks to this port.
    ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
