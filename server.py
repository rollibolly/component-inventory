#!/usr/bin/env python3
"""Component Inventory - local server. Standard library only (Pillow is used for photo resizing if present).

Run:  python server.py [port] [--lan]     then open http://localhost:8000
  --lan  also listen on your local network, so a phone can open the upload page / scan QR labels.
Data lives in data/*.json (human readable, git friendly) and data/photos/.
The files are re-read on every request, so editing them by hand (or via Claude) is safe.
"""
import base64, copy, csv, difflib, io, json, mimetypes, re, socket, sys, threading, time, uuid, zipfile
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs, unquote

ROOT = Path(__file__).parent
DATA = ROOT / "data"
STATIC = ROOT / "static"
PHOTOS = DATA / "photos"
INBOX = DATA / "inbox"
LOCK = threading.RLock()
FILES = {"item": "inventory.json", "project": "projects.json"}
STATUSES = ("idea", "planned", "in_progress", "done")
HISTORY_MAX = 300
PORT = 8000
LAN = False


class HTTPError(Exception):
    def __init__(self, status, msg):
        super().__init__(msg)
        self.status, self.msg = status, msg


class Raw:
    def __init__(self, body, ctype, filename=None):
        self.body, self.ctype, self.filename = body, ctype, filename


# ------------------------------------------------------------------ storage
def load(name, default=None):
    p = DATA / name
    if not p.exists():
        return [] if default is None else default
    txt = p.read_text(encoding="utf-8").strip()
    return json.loads(txt) if txt else ([] if default is None else default)


def save(name, obj):
    p = DATA / name
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(p)


def new_id(prefix):
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def norm_item(i):
    photos = [p for p in (i.get("photos") or []) if p]
    if not photos and i.get("photo"):
        photos = [i["photo"]]
    i["photos"] = photos
    i["photo"] = photos[0] if photos else ""
    return i


def load_items():
    return [norm_item(i) for i in load("inventory.json")]


def load_projects():
    return load("projects.json")


def norm_loc(s):
    return " / ".join(p.strip() for p in str(s or "").split("/") if p.strip())


def loc_in(item_loc, path):
    a, b = norm_loc(item_loc), norm_loc(path)
    return bool(b) and (a == b or a.startswith(b + " / "))


# ------------------------------------------------------------------ history
def diff_rows(kind, before, after):
    b = {r["id"]: r for r in before}
    a = {r["id"]: r for r in after}
    ch = []
    for rid, r in a.items():
        if rid not in b:
            ch.append({"kind": kind, "op": "create", "ref": rid, "before": None, "after": r})
        elif r != b[rid]:
            ch.append({"kind": kind, "op": "update", "ref": rid, "before": b[rid], "after": r})
    for rid, r in b.items():
        if rid not in a:
            ch.append({"kind": kind, "op": "delete", "ref": rid, "before": r, "after": None})
    return ch


def record(label, changes):
    if not changes:
        return
    hist = load("history.json")
    now = time.time()
    last = hist[-1] if hist else None
    if (label.startswith("Quantity") and len(changes) == 1 and changes[0]["op"] == "update" and last
            and not last.get("undone") and last["label"] == label and len(last["changes"]) == 1
            and last["changes"][0]["ref"] == changes[0]["ref"] and now - last["ts"] < 120):
        last["changes"][0]["after"] = changes[0]["after"]
        last["ts"] = now
        if last["changes"][0]["before"] == last["changes"][0]["after"]:
            hist.pop()
    else:
        hist.append({"id": new_id("h"), "ts": now, "label": label, "changes": changes, "undone": False})
    save("history.json", hist[-HISTORY_MAX:])


def mutate(kind, label, fn):
    """Run fn(rows) on the rows of one kind, save, and log the difference to the history."""
    with LOCK:
        rows = load_items() if kind == "item" else load_projects()
        before = copy.deepcopy(rows)
        result = fn(rows)
        for r in rows:  # drop empty optional values
            for k in [k for k, v in r.items() if v is None]:
                del r[k]
        save(FILES[kind], rows)
        record(label, diff_rows(kind, before, rows))
        return result


def undo_entry(eid):
    with LOCK:
        hist = load("history.json")
        e = next((h for h in hist if h["id"] == eid), None)
        if not e:
            raise HTTPError(404, "history entry not found")
        if e.get("undone"):
            raise HTTPError(400, "already undone")
        for kind in ("item", "project"):
            mine = [c for c in e["changes"] if c["kind"] == kind]
            if not mine:
                continue
            rows = load(FILES[kind])
            for c in reversed(mine):
                idx = next((n for n, r in enumerate(rows) if r["id"] == c["ref"]), None)
                if c["op"] == "create":
                    if idx is not None:
                        rows.pop(idx)
                elif idx is None:
                    rows.append(c["before"])
                else:
                    rows[idx] = c["before"]
            save(FILES[kind], rows)
        e["undone"] = True
        save("history.json", hist)
        return e


# ------------------------------------------------------------------ matching
def tokens(s):
    return [t for t in re.split(r"[^\w.+#-]+", str(s).lower()) if t]


def haystack(item):
    parts = [item.get("name", ""), item.get("category", ""), item.get("description", ""),
             " ".join(item.get("tags", [])), item.get("location", "")]
    parts += [f"{k} {v}" for k, v in (item.get("specs") or {}).items()]
    return " ".join(parts).lower()


def match_h(h, query):
    # each keyword must start a word, so "led" matches "LED" but not "controlled"
    return all(re.search(r"(?<!\w)" + re.escape(t), h) for t in tokens(query))


def matches(item, query):
    return match_h(haystack(item), query)


def fuzzy_match(item, query):
    """Typo tolerant matching, used for UI search only (never for project analysis)."""
    h = haystack(item)
    ws = set(re.findall(r"[\w.+#-]+", h))
    compact = re.sub(r"[\W_]+", "", h)
    for t in tokens(query):
        if re.search(r"(?<!\w)" + re.escape(t), h):
            continue
        tc = re.sub(r"[\W_]+", "", t)
        if len(tc) >= 3 and tc in compact:
            continue
        if len(t) >= 4 and any(difflib.SequenceMatcher(None, t, w[:len(t) + 1]).ratio() >= 0.8 for w in ws):
            continue
        return False
    return True


def similar_items(items, name, exclude=""):
    n = " ".join(tokens(name))
    if len(n) < 3:
        return []
    out = []
    ntoks = set(tokens(name))
    for i in items:
        if i["id"] == exclude:
            continue
        m = " ".join(tokens(i.get("name", "")))
        mtoks = set(tokens(i.get("name", "")))
        score = difflib.SequenceMatcher(None, n, m).ratio()
        if ntoks and mtoks and (ntoks <= mtoks or mtoks <= ntoks) and len(ntoks & mtoks) >= 2:
            score = max(score, 0.85)
        if n == m:
            score = 1.0
        if score >= 0.72:
            out.append((score, i))
    out.sort(key=lambda t: -t[0])
    return [{"id": i["id"], "name": i["name"], "quantity": i.get("quantity", 0), "category": i.get("category", ""),
             "photo": i.get("photo", ""), "score": round(s, 2)} for s, i in out[:5]]


# ------------------------------------------------------------------ projects / reservations
def req_cands(items, hs, r):
    ids = r.get("items") or []
    if ids:
        by = {i["id"]: i for i in items}
        return [by[x] for x in ids if x in by]
    alts = [a for a in str(r.get("query", "")).split("|") if a.strip()]
    found = [i for i in items if any(match_h(hs[i["id"]], a) for a in alts)]
    # parts whose NAME matches come first, so reservations take the real thing before side matches
    found.sort(key=lambda i: not any(match_h(i.get("name", "").lower(), a) for a in alts))
    return found


def near_items(items, hs, r, cands):
    """Stock that only partly matches a requirement: suggestions for 'exact part' picks."""
    toks = tokens(str(r.get("query", "")).split("|")[0])
    have_ids = {c["id"] for c in cands}
    out = []
    for i in items:
        if i["id"] in have_ids or int(i.get("quantity", 0) or 0) <= 0 or not toks:
            continue
        hit = sum(1 for t in toks if re.search(r"(?<!\w)" + re.escape(t), hs[i["id"]]))
        if hit and hit >= (len(toks) + 1) // 2:
            out.append((hit / len(toks), i))
    out.sort(key=lambda t: -t[0])
    return [{"id": i["id"], "name": i["name"], "quantity": i["quantity"]} for _, i in out[:3]]


def take(cands, need, free):
    got = 0
    for i in cands:
        t = min(need - got, free.get(i["id"], 0))
        if t > 0:
            free[i["id"]] -= t
            got += t
    return got


def analyse_all(items, projects):
    """Per project / requirement: how much free stock is there. In-progress projects reserve their parts first."""
    hs = {i["id"]: haystack(i) for i in items}
    free = {i["id"]: int(i.get("quantity", 0) or 0) for i in items}
    reserved = {}
    results = {}
    order = [p for p in projects if p.get("status") == "in_progress"] + \
            [p for p in projects if p.get("status") != "in_progress"]
    for p in order:
        reserving = p.get("status") == "in_progress"
        reqs, ok = [], True
        for r in p.get("requirements", []):
            need = int(r.get("qty", 1) or 1)
            cands = req_cands(items, hs, r)
            avail = {i["id"]: free[i["id"]] for i in cands}
            have = sum(avail.values())
            optional = bool(r.get("optional"))
            if have < need and not optional:
                ok = False
            if reserving:
                before = dict(free)
                take(cands, need, free)
                for i in cands:
                    t = before[i["id"]] - free[i["id"]]
                    if t:
                        reserved.setdefault(i["id"], []).append({"project": p["id"], "name": p["name"], "qty": t})
            reqs.append({**r, "qty": need, "have": have, "optional": optional,
                         "matches": [{"id": i["id"], "name": i["name"], "quantity": i.get("quantity", 0),
                                      "free": avail[i["id"]], "unit": i.get("unit", "pcs")} for i in cands],
                         **({"near": near_items(items, hs, r, cands)} if have < need and not optional else {})})
        required = [r for r in reqs if not r["optional"]]
        covered = sum(1 for r in required if r["have"] >= r["qty"])
        results[p["id"]] = {**p, "requirements": reqs, "can_build": ok and bool(required),
                            "covered": covered, "total": len(required), "status": p.get("status") or "idea"}
    return [results[p["id"]] for p in projects], reserved


def shopping_list(items, projects, selected):
    hs = {i["id"]: haystack(i) for i in items}
    free = {i["id"]: int(i.get("quantity", 0) or 0) for i in items}
    for p in projects:  # parts reserved by other in-progress projects are not available
        if p.get("status") == "in_progress" and p["id"] not in selected:
            for r in p.get("requirements", []):
                if not r.get("optional"):
                    take(req_cands(items, hs, r), int(r.get("qty", 1) or 1), free)
    entries = {}
    for p in projects:
        if p["id"] not in selected:
            continue
        for r in p.get("requirements", []):
            ids = tuple(sorted(r.get("items") or []))
            key = ("ids", ids) if ids else ("q", str(r.get("query", "")).strip().lower())
            e = entries.setdefault(key, {"query": r.get("query", ""), "items": list(ids), "need": 0, "optional": True,
                                         "projects": [], "notes": [], "_r": r})
            e["need"] += int(r.get("qty", 1) or 1)
            e["optional"] = e["optional"] and bool(r.get("optional"))
            if p["name"] not in e["projects"]:
                e["projects"].append(p["name"])
            if r.get("note") and r["note"] not in e["notes"]:
                e["notes"].append(r["note"])
    out = []
    for e in sorted(entries.values(), key=lambda e: e["optional"]):
        cands = req_cands(items, hs, e.pop("_r"))
        have = sum(free[i["id"]] for i in cands)
        got = take(cands, e["need"], free)
        e.update(have=have, missing=e["need"] - got,
                 label=", ".join(i["name"] for i in cands[:3]) if e["items"] and cands else e["query"])
        out.append(e)
    out.sort(key=lambda e: (e["missing"] == 0, e["optional"]))
    return out


# ------------------------------------------------------------------ cleaning
def to_int(v, default=0):
    try:
        return max(0, int(float(v)))
    except (TypeError, ValueError):
        return default


def str_list(v):
    if isinstance(v, str):
        v = re.split(r"[,\n]", v)
    return [str(x).strip() for x in (v or []) if str(x).strip()]


def clean_item(b, partial=False):
    out = {}
    if "name" in b or not partial:
        out["name"] = str(b.get("name", "")).strip() or "Unnamed part"
    for k in ("category", "description", "notes", "source", "photo", "verified"):
        if k in b or not partial:
            out[k] = str(b.get(k, "") or "").strip()
    if "location" in b or not partial:
        out["location"] = norm_loc(b.get("location", ""))
    if "unit" in b or not partial:
        out["unit"] = str(b.get("unit", "") or "pcs").strip() or "pcs"
    if "confidence" in b or not partial:  # how sure the identification is: high / medium / low / "" (verified/unset)
        c = str(b.get("confidence", "") or "").strip().lower()
        out["confidence"] = c if c in ("high", "medium", "low") else ""
    if "quantity" in b or not partial:
        out["quantity"] = to_int(b.get("quantity", 1), 1)
    if "approx" in b or not partial:
        out["approx"] = bool(b.get("approx"))
    if "min" in b or not partial:
        out["min"] = to_int(b.get("min", 0))
    if "price" in b or not partial:
        try:
            out["price"] = round(float(str(b.get("price")).replace(",", ".")), 2) if str(b.get("price", "")).strip() else None
        except ValueError:
            out["price"] = None
        out["currency"] = str(b.get("currency", "") or "").strip().upper()[:4] or None if out["price"] is not None else None
    if "tags" in b or not partial:
        out["tags"] = str_list(b.get("tags", []))
    if "links" in b or not partial:
        out["links"] = str_list(b.get("links", []))
    if "photos" in b or not partial:
        out["photos"] = str_list(b.get("photos", []))
        if out["photos"]:
            out["photo"] = out["photos"][0]
    if "specs" in b or not partial:
        s = b.get("specs") or {}
        out["specs"] = {str(k).strip(): str(v).strip() for k, v in s.items() if str(k).strip()}
    return out


def clean_project(b, partial=False):
    out = {}
    for k in ("name", "description", "difficulty", "url", "notes", "photo"):
        if k in b or not partial:
            out[k] = str(b.get(k, "") or "").strip()
    if "status" in b or not partial:
        s = str(b.get("status", "") or "idea").strip()
        out["status"] = s if s in STATUSES else "idea"
    if "steps" in b or not partial:
        steps = []
        for s in b.get("steps", []) or []:
            if isinstance(s, str):
                s = {"text": s}
            if str(s.get("text", "")).strip():
                steps.append({"text": str(s["text"]).strip(), "done": bool(s.get("done"))})
        out["steps"] = steps
    if "requirements" in b or not partial:
        reqs = []
        for r in b.get("requirements", []) or []:
            ids = str_list(r.get("items", []))
            if str(r.get("query", "")).strip() or ids:
                reqs.append({"query": str(r.get("query", "")).strip(), "qty": max(1, to_int(r.get("qty", 1), 1)),
                             **({"optional": True} if r.get("optional") else {}),
                             **({"note": str(r["note"]).strip()} if r.get("note") else {}),
                             **({"items": ids} if ids else {})})
        out["requirements"] = reqs
    return out


# ------------------------------------------------------------------ photos
def safe_name(s):
    return re.sub(r"[^\w.-]", "_", Path(str(s)).name) or "file"


def store_image(b64, filename, folder, stem):
    """Decode, shrink to max 900px JPEG (if Pillow is available) and save. Returns the stored file name."""
    raw = base64.b64decode(b64.split(",", 1)[-1])
    ext = Path(filename or "p.jpg").suffix.lower() or ".jpg"
    if ext not in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        raise HTTPError(400, "bad image type")
    folder.mkdir(parents=True, exist_ok=True)
    name = f"{stem}-{uuid.uuid4().hex[:6]}"
    try:
        from PIL import Image, ImageOps
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(raw))).convert("RGB")
        im.thumbnail((900, 900))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=82)
        raw, ext = buf.getvalue(), ".jpg"
    except Exception:  # Pillow missing or not decodable: keep bytes as sent
        pass
    (folder / (name + ext)).write_bytes(raw)
    return name + ext


# ------------------------------------------------------------------ csv / markdown
CSV_COLS = ["id", "name", "category", "quantity", "unit", "approx", "min", "price", "currency", "location",
            "confidence", "description", "specs", "tags", "notes", "source", "links", "added", "verified"]


def items_csv(items):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(CSV_COLS)
    for i in items:
        row = []
        for c in CSV_COLS:
            v = i.get(c, "")
            if c == "specs":
                v = "; ".join(f"{k}: {x}" for k, x in (v or {}).items())
            elif c == "tags":
                v = ", ".join(v or [])
            elif c == "links":
                v = " | ".join(v or [])
            elif c == "approx":
                v = "yes" if v else ""
            row.append("" if v is None else v)
        w.writerow(row)
    return "﻿" + buf.getvalue()


def parse_specs(s):
    out = {}
    for part in re.split(r"[;\n]", s or ""):
        if ":" in part:
            k, v = part.split(":", 1)
            if k.strip():
                out[k.strip()] = v.strip()
    return out


def import_csv(text):
    rows = list(csv.DictReader(io.StringIO(text.lstrip("﻿"))))
    if rows and "name" not in rows[0]:
        raise HTTPError(400, "CSV needs a 'name' column (header row)")
    stats = {"created": 0, "updated": 0, "skipped": 0}

    def fn(items):
        by_id = {i["id"]: i for i in items}
        by_name = {i["name"].strip().lower(): i for i in items}
        for r in rows:
            r = {k.strip().lower(): (v or "").strip() for k, v in r.items() if k}
            if not r.get("name"):
                stats["skipped"] += 1
                continue
            body = {k: v for k, v in r.items() if v != "" and k in CSV_COLS and k not in ("id", "added")}
            if "specs" in body:
                body["specs"] = parse_specs(body["specs"])
            if "links" in body:
                body["links"] = [x.strip() for x in body["links"].split("|") if x.strip()]
            if "approx" in body:
                body["approx"] = body["approx"].lower() in ("yes", "true", "1", "y", "x")
            ex = by_id.get(r.get("id")) or by_name.get(r["name"].lower())
            if ex:
                ex.update(clean_item(body, partial=True))
                stats["updated"] += 1
            else:
                it = clean_item(body)
                it["id"] = new_id("item")
                it["added"] = str(date.today())
                items.append(it)
                by_name[it["name"].lower()] = it
                stats["created"] += 1
    mutate("item", "CSV import", fn)
    return stats


def markdown_export(items, projects):
    analysed, _ = analyse_all(items, projects)
    out = [f"# My electronics inventory ({date.today()})", "",
           "Quantities marked ~ are approximate; 'set' means the pieces are not counted individually.", ""]
    for cat in sorted({i.get("category", "") or "Other" for i in items}):
        out.append(f"## {cat}")
        for i in sorted(items, key=lambda x: x["name"].lower()):
            if (i.get("category") or "Other") != cat:
                continue
            q = ("~" if i.get("approx") else "") + str(i.get("quantity", 0)) + ("" if i.get("unit", "pcs") == "pcs" else " " + i["unit"])
            specs = ", ".join(f"{k}: {v}" for k, v in (i.get("specs") or {}).items())
            out.append(f"- {i['name']} x{q}" + (f" ({specs})" if specs else "") +
                       (f" [{i['confidence']} confidence]" if i.get("confidence") else ""))
        out.append("")
    out += ["## Projects", ""]
    for p in analysed:
        miss = [r["query"] or (r["matches"][0]["name"] if r["matches"] else "?") for r in p["requirements"]
                if not r["optional"] and r["have"] < r["qty"]]
        out.append(f"- {p['name']} [{p['status']}] " + ("READY" if p["can_build"] else "missing: " + ", ".join(miss)))
    return "\n".join(out) + "\n"


def backup_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for f in DATA.rglob("*"):
            if f.is_file() and f.suffix != ".tmp":
                z.write(f, "data/" + f.relative_to(DATA).as_posix())
    return buf.getvalue()


def lan_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except OSError:
        return "127.0.0.1"


# ------------------------------------------------------------------ API
def arg(q, k, d=""):
    return (q.get(k) or [d])[0]


def find(rows, rid):
    r = next((r for r in rows if r["id"] == rid), None)
    if not r:
        raise HTTPError(404, "not found")
    return r


def api_search(m, q, body):
    items = load_items()
    _, reserved = analyse_all(items, load_projects())
    text, cat = arg(q, "q"), arg(q, "category")
    loc, sort = arg(q, "location"), arg(q, "sort", "name")
    out, fuzzy = items, False
    if text:
        out = [i for i in items if matches(i, text)]
        if not out and arg(q, "fuzzy", "1") == "1":
            out, fuzzy = [i for i in items if fuzzy_match(i, text)], True
    if cat:
        out = [i for i in out if i.get("category") == cat]
    if loc:
        out = [i for i in out if loc_in(i.get("location", ""), loc)]
    if arg(q, "review") == "1":
        out = [i for i in out if i.get("confidence") in ("low", "medium")]
    if arg(q, "low") == "1":
        out = [i for i in out if i.get("min") and i.get("quantity", 0) < i["min"]]
    out = [{**i, "reserved": sum(r["qty"] for r in reserved.get(i["id"], [])), "reserved_by": reserved.get(i["id"], [])}
           for i in out]
    keys = {"name": lambda i: i["name"].lower(), "category": lambda i: (i.get("category", "").lower(), i["name"].lower()),
            "location": lambda i: (i.get("location", "").lower() or "~", i["name"].lower()),
            "quantity": lambda i: (i.get("quantity", 0), i["name"].lower()),
            "added": lambda i: i.get("added", ""), "price": lambda i: i.get("price") or 0,
            "confidence": lambda i: ({"low": 0, "medium": 1, "high": 2}.get(i.get("confidence"), 3), i["name"].lower())}
    rev = sort in ("added", "price")
    if sort == "quantity" and arg(q, "dir") != "asc":
        rev = True
    out.sort(key=keys.get(sort, keys["name"]), reverse=rev)
    return {"items": out, "fuzzy": fuzzy, "total": len(items)}


def api_items_plain(m, q, body):
    items = load_items()
    text, cat = arg(q, "q"), arg(q, "category")
    if text:
        items = [i for i in items if matches(i, text)]
    if cat:
        items = [i for i in items if i.get("category") == cat]
    return items


def api_item_create(m, q, body):
    item = clean_item(body)
    item["id"] = new_id("item")
    item["added"] = str(date.today())
    mutate("item", f"Add {item['name']}", lambda rows: rows.append(item))
    return item, 201


def api_item_update(m, q, body):
    rid = m.group(1)
    only_qty = set(body) <= {"quantity"}

    def fn(rows):
        r = find(rows, rid)
        r.update(clean_item(body, partial=True))
        norm_item(r)
        return r
    name = find(load_items(), rid)["name"]
    return mutate("item", ("Quantity: " if only_qty else "Edit ") + name, fn)


def api_item_delete(m, q, body):
    rid = m.group(1)
    with LOCK:
        name = find(load_items(), rid)["name"]
    mutate("item", f"Delete {name}", lambda rows: rows.__delitem__(rows.index(find(rows, rid))))
    return {"ok": True}


def api_item_photo(m, q, body):
    rid = m.group(1)
    with LOCK:
        find(load_items(), rid)
        name = store_image(body["data"], body.get("filename"), PHOTOS, rid)

        def fn(rows):
            r = find(rows, rid)
            r["photos"] = (r.get("photos") or []) + [name]
            norm_item(r)
            return r
        return mutate("item", "Add photo", fn)


def api_bulk(m, q, body):
    ids = set(body.get("ids") or [])
    if not ids:
        raise ValueError("no items selected")
    action = body.get("action", "update")

    def fn(rows):
        n = 0
        for r in list(rows):
            if r["id"] not in ids:
                continue
            n += 1
            if action == "delete":
                rows.remove(r)
                continue
            r.update(clean_item(body.get("set") or {}, partial=True))
            tags = list(r.get("tags", []))
            tags += [t for t in str_list(body.get("tags_add")) if t not in tags]
            r["tags"] = [t for t in tags if t not in str_list(body.get("tags_remove"))]
        return n
    n = mutate("item", f"Bulk {action} ({len(ids)} parts)", fn)
    return {"ok": True, "count": n}


def api_similar(m, q, body):
    return similar_items(load_items(), arg(q, "name"), arg(q, "exclude"))


def api_meta(m, q, body):
    items = load_items()
    return {"categories": sorted({i.get("category", "") for i in items if i.get("category")}),
            "count": len(items),
            "units": sum(int(i.get("quantity", 0) or 0) for i in items if not i.get("approx") and i.get("unit", "pcs") == "pcs"),
            "review": sum(1 for i in items if i.get("confidence") in ("low", "medium")),
            "low": sum(1 for i in items if i.get("min") and i.get("quantity", 0) < i["min"]),
            "locations": sorted({norm_loc(i.get("location")) for i in items if i.get("location")}),
            "inbox": len([f for f in INBOX.glob("*") if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".gif")]) if INBOX.exists() else 0}


def api_stats(m, q, body):
    items = load_items()
    cats = {}
    for i in items:
        c = cats.setdefault(i.get("category") or "Other", {"parts": 0, "units": 0})
        c["parts"] += 1
        c["units"] += int(i.get("quantity", 0) or 0)
    spent = {}
    for i in items:
        if i.get("price"):
            cur = i.get("currency") or "?"
            spent[cur] = round(spent.get(cur, 0) + i["price"], 2)
    analysed, reserved = analyse_all(items, load_projects())
    recent = sorted(items, key=lambda i: i.get("added", ""), reverse=True)[:8]
    return {"parts": len(items), "categories": dict(sorted(cats.items(), key=lambda kv: -kv[1]["parts"])),
            "spent": spent, "priced": sum(1 for i in items if i.get("price")),
            "review": sum(1 for i in items if i.get("confidence") in ("low", "medium")),
            "low": [i for i in items if i.get("min") and i.get("quantity", 0) < i["min"]],
            "recent": recent, "ready": sum(1 for p in analysed if p["can_build"] and p["status"] != "done"),
            "projects": len(analysed), "in_progress": [p["name"] for p in analysed if p["status"] == "in_progress"],
            "no_location": sum(1 for i in items if not i.get("location")),
            "open_checkouts": sum(1 for c in load("checkouts.json") if c["qty"] - c.get("returned", 0) - c.get("used", 0) > 0)}


def api_projects(m, q, body):
    return load_projects()


def api_project_create(m, q, body):
    p = clean_project(body)
    p["id"] = new_id("proj")
    mutate("project", f"Add project {p['name']}", lambda rows: rows.append(p))
    return p, 201


def api_project_update(m, q, body):
    rid = m.group(1)

    def fn(rows):
        r = find(rows, rid)
        r.update(clean_project(body, partial=True))
        return r
    return mutate("project", "Edit project", fn)


def api_project_delete(m, q, body):
    rid = m.group(1)
    mutate("project", "Delete project", lambda rows: rows.__delitem__(rows.index(find(rows, rid))))
    return {"ok": True}


def api_project_photo(m, q, body):
    rid = m.group(1)
    name = store_image(body["data"], body.get("filename"), PHOTOS, rid)

    def fn(rows):
        r = find(rows, rid)
        r["photo"] = name
        return r
    return mutate("project", "Project photo", fn)


def api_analysis(m, q, body):
    out, _ = analyse_all(load_items(), load_projects())
    out.sort(key=lambda p: (p["status"] == "done", not p["can_build"], -(p["covered"] / p["total"] if p["total"] else 0)))
    return out


def api_shopping(m, q, body):
    sel = set(filter(None, arg(q, "projects").split(",")))
    return shopping_list(load_items(), load_projects(), sel)


def api_checkout(m, q, body):
    rid, qty = m.group(1), to_int(body.get("qty", 1), 1)
    if qty < 1:
        raise ValueError("quantity must be at least 1")
    with LOCK:
        item = find(load_items(), rid)
        if qty > item.get("quantity", 0):
            raise HTTPError(400, f"only {item.get('quantity', 0)} in stock")
        mutate("item", f"Check out {item['name']}", lambda rows: find(rows, rid).__setitem__("quantity", find(rows, rid)["quantity"] - qty))
        log = load("checkouts.json")
        entry = {"id": new_id("co"), "item": rid, "item_name": item["name"], "qty": qty, "returned": 0, "used": 0,
                 "project": str(body.get("project", "")).strip(), "note": str(body.get("note", "")).strip(),
                 "ts": time.time()}
        log.append(entry)
        save("checkouts.json", log)
        return entry, 201


def api_return(m, q, body):
    with LOCK:
        log = load("checkouts.json")
        e = find(log, m.group(1))
        out = e["qty"] - e.get("returned", 0) - e.get("used", 0)
        qty = min(to_int(body.get("qty", out), out), out)
        if qty < 1:
            raise HTTPError(400, "nothing outstanding")
        if body.get("used"):  # consumed in the project: do not put back in stock
            e["used"] = e.get("used", 0) + qty
        else:
            e["returned"] = e.get("returned", 0) + qty
            if any(i["id"] == e["item"] for i in load_items()):
                mutate("item", f"Return {e['item_name']}", lambda rows: find(rows, e["item"]).__setitem__("quantity", find(rows, e["item"])["quantity"] + qty))
        save("checkouts.json", log)
        return e


def api_checkouts(m, q, body):
    return sorted(load("checkouts.json"), key=lambda e: -e["ts"])


def api_locations(m, q, body):
    items = load_items()
    meta = load("locations.json", {})
    if not isinstance(meta, dict):
        meta = {}
    paths = set()
    for i in items:
        parts = [p for p in norm_loc(i.get("location")).split(" / ") if p]
        for n in range(1, len(parts) + 1):
            paths.add(" / ".join(parts[:n]))
    paths |= {norm_loc(k) for k in meta}
    nodes = []
    for p in sorted(paths, key=str.lower):
        inside = [i for i in items if loc_in(i.get("location", ""), p)]
        mm = meta.get(p, {})
        nodes.append({"path": p, "name": p.split(" / ")[-1], "depth": p.count(" / "), "parts": len(inside),
                      "direct": sum(1 for i in inside if norm_loc(i["location"]) == p),
                      "note": mm.get("note", ""), "photo": mm.get("photo", "")})
    return {"nodes": nodes, "unplaced": sum(1 for i in items if not i.get("location"))}


def api_location_put(m, q, body):
    path = norm_loc(body.get("path"))
    if not path:
        raise ValueError("path required")
    with LOCK:
        meta = load("locations.json", {})
        cur = meta.setdefault(path, {})
        if "note" in body:
            cur["note"] = str(body["note"]).strip()
        if body.get("data"):
            cur["photo"] = store_image(body["data"], body.get("filename"), PHOTOS, "loc")
        save("locations.json", meta)
        return {"path": path, **cur}


def api_location_rename(m, q, body):
    a, b = norm_loc(body.get("from")), norm_loc(body.get("to"))
    if not a or not b:
        raise ValueError("from and to required")

    def fn(rows):
        n = 0
        for r in rows:
            if loc_in(r.get("location", ""), a):
                r["location"] = b + norm_loc(r["location"])[len(a):]
                n += 1
        return n
    n = mutate("item", f"Rename location {a} -> {b}", fn)
    with LOCK:
        meta = load("locations.json", {})
        for k in list(meta):
            if loc_in(k, a):
                meta[b + norm_loc(k)[len(a):]] = meta.pop(k)
        save("locations.json", meta)
    return {"ok": True, "count": n}


def api_history(m, q, body):
    return list(reversed(load("history.json")))[:int(arg(q, "limit", "100") or 100)]


def api_undo(m, q, body):
    return undo_entry(m.group(1))


def api_export_csv(m, q, body):
    return Raw(items_csv(load_items()).encode("utf-8"), "text/csv; charset=utf-8", f"inventory-{date.today()}.csv")


def api_export_md(m, q, body):
    return Raw(markdown_export(load_items(), load_projects()).encode("utf-8"), "text/markdown; charset=utf-8",
               f"inventory-{date.today()}.md")


def api_import(m, q, body):
    return import_csv(str(body.get("csv", "")))


def api_backup(m, q, body):
    return Raw(backup_zip(), "application/zip", f"component-inventory-backup-{date.today()}.zip")


def api_info(m, q, body):
    return {"lan": LAN, "ip": lan_ip(), "port": PORT, "pillow": _has_pillow()}


def _has_pillow():
    try:
        import PIL  # noqa: F401
        return True
    except ImportError:
        return False


def api_inbox_post(m, q, body):
    name = f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:4]}"
    fn = store_image(body["data"], body.get("filename"), INBOX, name)
    note = str(body.get("note", "")).strip()
    if note:
        (INBOX / (fn + ".txt")).write_text(note, encoding="utf-8")
    return {"file": fn, "note": note}, 201


def api_inbox_list(m, q, body):
    out = []
    if INBOX.exists():
        for f in sorted(INBOX.iterdir()):
            if f.suffix.lower() in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
                n = INBOX / (f.name + ".txt")
                out.append({"file": f.name, "note": n.read_text(encoding="utf-8") if n.exists() else ""})
    return out


def inbox_path(name):
    f = (INBOX / safe_name(name)).resolve()
    if INBOX.resolve() not in f.parents or not f.exists():
        raise HTTPError(404, "not found")
    return f


def api_inbox_delete(m, q, body):
    f = inbox_path(m.group(1))
    f.unlink()
    (INBOX / (f.name + ".txt")).unlink(missing_ok=True)
    return {"ok": True}


def api_inbox_attach(m, q, body):
    f = inbox_path(m.group(1))
    PHOTOS.mkdir(exist_ok=True)
    dest = PHOTOS / f.name
    f.replace(dest)
    (INBOX / (f.name + ".txt")).unlink(missing_ok=True)

    def fn(rows):
        r = find(rows, body["item"])
        r["photos"] = (r.get("photos") or []) + [dest.name]
        norm_item(r)
        return r
    return mutate("item", "Attach inbox photo", fn)


def api_qr(m, q, body):
    from qr import svg_qr
    return Raw(svg_qr(arg(q, "text")).encode("utf-8"), "image/svg+xml")


ROUTES = [
    ("GET", r"/api/search", api_search),
    ("GET", r"/api/items", api_items_plain),
    ("POST", r"/api/items", api_item_create),
    ("POST", r"/api/items/bulk", api_bulk),
    ("GET", r"/api/similar", api_similar),
    ("PUT", r"/api/items/([\w-]+)", api_item_update),
    ("DELETE", r"/api/items/([\w-]+)", api_item_delete),
    ("POST", r"/api/items/([\w-]+)/photo", api_item_photo),
    ("POST", r"/api/items/([\w-]+)/checkout", api_checkout),
    ("GET", r"/api/projects", api_projects),
    ("POST", r"/api/projects", api_project_create),
    ("PUT", r"/api/projects/([\w-]+)", api_project_update),
    ("DELETE", r"/api/projects/([\w-]+)", api_project_delete),
    ("POST", r"/api/projects/([\w-]+)/photo", api_project_photo),
    ("GET", r"/api/analysis", api_analysis),
    ("GET", r"/api/shopping", api_shopping),
    ("GET", r"/api/checkouts", api_checkouts),
    ("POST", r"/api/checkouts/([\w-]+)/return", api_return),
    ("GET", r"/api/locations", api_locations),
    ("PUT", r"/api/locations", api_location_put),
    ("POST", r"/api/locations/rename", api_location_rename),
    ("GET", r"/api/history", api_history),
    ("POST", r"/api/history/([\w-]+)/undo", api_undo),
    ("GET", r"/api/meta", api_meta),
    ("GET", r"/api/stats", api_stats),
    ("GET", r"/api/info", api_info),
    ("GET", r"/api/export.csv", api_export_csv),
    ("GET", r"/api/export.md", api_export_md),
    ("POST", r"/api/import", api_import),
    ("GET", r"/api/backup.zip", api_backup),
    ("GET", r"/api/qr", api_qr),
    ("GET", r"/api/inbox", api_inbox_list),
    ("POST", r"/api/inbox", api_inbox_post),
    ("DELETE", r"/api/inbox/([^/]+)", api_inbox_delete),
    ("POST", r"/api/inbox/([^/]+)/attach", api_inbox_attach),
]
ROUTES = [(mth, re.compile(p), fn) for mth, p, fn in ROUTES]


class Handler(BaseHTTPRequestHandler):
    server_version = "ComponentInventory/2.0"

    def log_message(self, fmt, *args):
        pass

    def send_bytes(self, body, ctype, status=200, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj, status=200):
        self.send_bytes(json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8", status)

    def read_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 40_000_000:
            raise HTTPError(413, "too large")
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

    def dispatch(self, method):
        try:
            u = urlparse(self.path)
            path, q = unquote(u.path), parse_qs(u.query)
            for mth, rx, fn in ROUTES:
                m = rx.fullmatch(path)
                if mth == method and m:
                    body = self.read_json() if method in ("POST", "PUT") else {}
                    res = fn(m, q, body)
                    status = 200
                    if isinstance(res, tuple):
                        res, status = res
                    if isinstance(res, Raw):
                        return self.send_bytes(res.body, res.ctype, 200, res.filename)
                    return self.send_json(res, status)
            if method == "GET" and not path.startswith("/api/"):
                return self.static(path)
            self.send_json({"error": "not found"}, 404)
        except HTTPError as e:
            self.send_json({"error": e.msg}, e.status)
        except (ValueError, TypeError, KeyError) as e:  # bad client input (incl. invalid JSON)
            self.send_json({"error": f"bad request: {e}"}, 400)
        except Exception as e:  # noqa: BLE001 - e.g. corrupt data file
            print("ERROR", self.path, repr(e), file=sys.stderr)
            self.send_json({"error": f"server error: {e}"}, 500)

    def serve(self, base, rel):
        f = (base / rel).resolve()
        if base.resolve() not in f.parents:
            return self.send_json({"error": "forbidden"}, 403)
        if not f.is_file():
            return self.send_json({"error": "not found"}, 404)
        self.send_bytes(f.read_bytes(), mimetypes.guess_type(str(f))[0] or "application/octet-stream")

    def static(self, path):
        if path.startswith("/photos/"):
            return self.serve(PHOTOS, path[len("/photos/"):])
        if path.startswith("/inbox/"):
            return self.serve(INBOX, path[len("/inbox/"):])
        return self.serve(STATIC, "index.html" if path in ("/", "") else path.lstrip("/"))

    def do_GET(self):
        self.dispatch("GET")

    def do_POST(self):
        self.dispatch("POST")

    def do_PUT(self):
        self.dispatch("PUT")

    def do_DELETE(self):
        self.dispatch("DELETE")


def main():
    global PORT, LAN
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    LAN = "--lan" in sys.argv
    PORT = int(args[0]) if args else 8000
    DATA.mkdir(exist_ok=True)
    PHOTOS.mkdir(exist_ok=True)
    for f in ("inventory.json", "projects.json"):
        if not (DATA / f).exists():
            save(f, [])
    srv = ThreadingHTTPServer(("0.0.0.0" if LAN else "127.0.0.1", PORT), Handler)
    print(f"Component Inventory running at http://localhost:{PORT}  (Ctrl+C to stop)")
    if LAN:
        print(f"On your network: http://{lan_ip()}:{PORT}   (anyone on your Wi-Fi can open and edit it)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
