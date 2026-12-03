#!/usr/bin/env python3
"""Component Inventory - local server. Standard library only, no installs needed.

Run:  python server.py        then open http://localhost:8000
Data lives in data/inventory.json and data/projects.json (human readable, git friendly).
The files are re-read on every request, so editing them by hand (or via Claude) is safe.
"""
import json, mimetypes, os, re, sys, threading, uuid
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote

ROOT = Path(__file__).parent
DATA = ROOT / "data"
STATIC = ROOT / "static"
PHOTOS = DATA / "photos"
LOCK = threading.Lock()


def load(name):
    p = DATA / name
    if not p.exists():
        return []
    return json.loads(p.read_text(encoding="utf-8") or "[]")


def save(name, obj):
    p = DATA / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(p)


def new_id(prefix):
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def tokens(s):
    return [t for t in re.split(r"[^\w.+#-]+", str(s).lower()) if t]


def haystack(item):
    parts = [item.get("name", ""), item.get("category", ""), item.get("description", ""),
             " ".join(item.get("tags", [])), item.get("location", "")]
    parts += [f"{k} {v}" for k, v in (item.get("specs") or {}).items()]
    return " ".join(parts).lower()


def matches(item, query):
    h = haystack(item)
    # each keyword must start a word, so "led" matches "LED" but not "controlled"
    return all(re.search(r"(?<!\w)" + re.escape(t), h) for t in tokens(query))


def analyse_project(project, items):
    """For each requirement find matching stock. Requirement: {query, qty, note?}."""
    reqs, ok = [], True
    for r in project.get("requirements", []):
        need = int(r.get("qty", 1) or 1)
        hits = [i for i in items if matches(i, r.get("query", ""))]
        have = sum(int(i.get("quantity", 0) or 0) for i in hits)
        optional = bool(r.get("optional"))
        if have < need and not optional:
            ok = False
        reqs.append({**r, "qty": need, "have": have, "optional": optional,
                     "matches": [{"id": i["id"], "name": i["name"], "quantity": i.get("quantity", 0)} for i in hits]})
    required = [r for r in reqs if not r["optional"]]
    covered = sum(1 for r in required if r["have"] >= r["qty"])
    return {**project, "requirements": reqs, "can_build": ok and bool(required),
            "covered": covered, "total": len(required)}


class Handler(BaseHTTPRequestHandler):
    server_version = "ComponentInventory/1.0"

    def log_message(self, fmt, *args):
        pass

    # ---- helpers
    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        data = json.loads(self.rfile.read(n) or b"{}") if n else {}
        if not isinstance(data, dict):
            raise ValueError("JSON body must be an object")
        return data

    def handle_one_request(self):
        # Never drop the connection: turn any error into a clean JSON response.
        try:
            super().handle_one_request()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def dispatch(self, fn):
        try:
            fn()
        except (ValueError, TypeError, KeyError) as e:  # bad client input (incl. invalid JSON)
            self.send_json({"error": f"bad request: {e}"}, 400)
        except Exception as e:  # noqa: BLE001 - e.g. corrupt data file
            print("ERROR", self.path, repr(e), file=sys.stderr)
            self.send_json({"error": f"server error: {e}"}, 500)

    def send_file(self, path):
        if not path.is_file():
            return self.send_json({"error": "not found"}, 404)
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(str(path))[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    # ---- routing
    def do_GET(self):
        self.dispatch(self._get)

    def _get(self):
        u = urlparse(self.path)
        path = unquote(u.path)
        q = parse_qs(u.query)
        if path == "/api/items":
            items = load("inventory.json")
            text = (q.get("q") or [""])[0]
            cat = (q.get("category") or [""])[0]
            if text:
                items = [i for i in items if matches(i, text)]
            if cat:
                items = [i for i in items if i.get("category") == cat]
            return self.send_json(items)
        if path == "/api/projects":
            return self.send_json(load("projects.json"))
        if path == "/api/analysis":
            items = load("inventory.json")
            out = [analyse_project(p, items) for p in load("projects.json")]
            out.sort(key=lambda p: (not p["can_build"], -(p["covered"] / p["total"] if p["total"] else 0)))
            return self.send_json(out)
        if path == "/api/meta":
            items = load("inventory.json")
            cats = sorted({i.get("category", "") for i in items if i.get("category")})
            return self.send_json({"categories": cats, "count": len(items),
                                   "units": sum(int(i.get("quantity", 0) or 0) for i in items),
                                   "review": sum(1 for i in items if i.get("confidence") in ("low", "medium"))})
        if path.startswith("/photos/"):
            f = (PHOTOS / path[len("/photos/"):]).resolve()
            if PHOTOS.resolve() not in f.parents:
                return self.send_json({"error": "forbidden"}, 403)
            return self.send_file(f)
        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        f = (STATIC / rel).resolve()
        if STATIC.resolve() not in f.parents:
            return self.send_json({"error": "forbidden"}, 403)
        return self.send_file(f)

    def do_POST(self):
        self.dispatch(self._post)

    def _post(self):
        path = urlparse(self.path).path
        body = self.read_json()
        with LOCK:
            if path == "/api/items":
                items = load("inventory.json")
                item = clean_item(body)
                item["id"] = new_id("item")
                item["added"] = str(date.today())
                items.append(item)
                save("inventory.json", items)
                return self.send_json(item, 201)
            if path == "/api/projects":
                projects = load("projects.json")
                p = clean_project(body)
                p["id"] = new_id("proj")
                projects.append(p)
                save("projects.json", projects)
                return self.send_json(p, 201)
            m = re.fullmatch(r"/api/items/([\w-]+)/photo", path)
            if m:  # body: {"filename": "x.jpg", "data": "<base64>"}
                import base64
                items = load("inventory.json")
                for i in items:
                    if i["id"] == m.group(1):
                        ext = Path(body.get("filename", "p.jpg")).suffix.lower() or ".jpg"
                        if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
                            return self.send_json({"error": "bad image type"}, 400)
                        name = f"{i['id']}{ext}"
                        PHOTOS.mkdir(parents=True, exist_ok=True)
                        (PHOTOS / name).write_bytes(base64.b64decode(body["data"]))
                        i["photo"] = name
                        save("inventory.json", items)
                        return self.send_json(i)
        return self.send_json({"error": "not found"}, 404)

    def do_PUT(self):
        self.dispatch(self._put)

    def _put(self):
        path = urlparse(self.path).path
        body = self.read_json()
        with LOCK:
            for prefix, fname, cleaner in (("/api/items/", "inventory.json", clean_item),
                                           ("/api/projects/", "projects.json", clean_project)):
                if path.startswith(prefix):
                    rid = path[len(prefix):]
                    rows = load(fname)
                    for n, r in enumerate(rows):
                        if r["id"] == rid:
                            merged = {**r, **cleaner(body, partial=True)}
                            rows[n] = merged
                            save(fname, rows)
                            return self.send_json(merged)
        return self.send_json({"error": "not found"}, 404)

    def do_DELETE(self):
        self.dispatch(self._delete)

    def _delete(self):
        path = urlparse(self.path).path
        with LOCK:
            for prefix, fname in (("/api/items/", "inventory.json"), ("/api/projects/", "projects.json")):
                if path.startswith(prefix):
                    rid = path[len(prefix):]
                    rows = load(fname)
                    new = [r for r in rows if r["id"] != rid]
                    if len(new) != len(rows):
                        save(fname, new)
                        return self.send_json({"ok": True})
        return self.send_json({"error": "not found"}, 404)


def clean_item(b, partial=False):
    out = {}
    if "name" in b or not partial:
        out["name"] = str(b.get("name", "")).strip() or "Unnamed part"
    for k in ("category", "description", "location", "notes", "source", "photo"):
        if k in b or not partial:
            out[k] = str(b.get(k, "") or "").strip()
    if "confidence" in b or not partial:  # how sure the identification is: high / medium / low / "" (verified/unset)
        c = str(b.get("confidence", "") or "").strip().lower()
        out["confidence"] = c if c in ("high", "medium", "low") else ""
    if "quantity" in b or not partial:
        try:
            out["quantity"] = max(0, int(b.get("quantity", 1)))
        except (TypeError, ValueError):
            out["quantity"] = 1
    if "tags" in b or not partial:
        t = b.get("tags", [])
        out["tags"] = [x.strip() for x in (t.split(",") if isinstance(t, str) else t) if str(x).strip()]
    if "specs" in b or not partial:
        s = b.get("specs") or {}
        out["specs"] = {str(k).strip(): str(v).strip() for k, v in s.items() if str(k).strip()}
    return out


def clean_project(b, partial=False):
    out = {}
    for k in ("name", "description", "difficulty", "url"):
        if k in b or not partial:
            out[k] = str(b.get(k, "") or "").strip()
    if "requirements" in b or not partial:
        reqs = []
        for r in b.get("requirements", []):
            if str(r.get("query", "")).strip():
                reqs.append({"query": str(r["query"]).strip(), "qty": max(1, int(r.get("qty", 1) or 1)),
                             **({"optional": True} if r.get("optional") else {}),
                             **({"note": str(r["note"]).strip()} if r.get("note") else {})})
        out["requirements"] = reqs
    return out


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
    DATA.mkdir(exist_ok=True)
    PHOTOS.mkdir(exist_ok=True)
    for f in ("inventory.json", "projects.json"):
        if not (DATA / f).exists():
            save(f, [])
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Component Inventory running at http://localhost:{port}  (Ctrl+C to stop)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
