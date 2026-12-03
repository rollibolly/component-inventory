# Component Inventory

Local app to track DIY electronics parts. Python stdlib server (`server.py`), static UI in `static/`,
data in `data/inventory.json` and `data/projects.json` (committed, human readable). Photos in `data/photos/`.

## Adding parts from a photo (the main workflow)
When the user shows a picture of a component: identify it, then add it by either
- POSTing to `http://localhost:8000/api/items` if the server is running, or
- editing `data/inventory.json` directly (the server re-reads files on each request).

Item fields: `id` (`item-xxxxxxxx`), `name`, `category`, `quantity`, `unit` (`pcs` default, `set` = pieces not counted,
`m`, `g`, `pack`), `approx` (true if the count is an estimate), `min` (low-stock alert threshold), `price` + `currency`
(total paid for the stock), `description`, `specs` (object), `confidence`, `verified` (ISO date the user confirmed it),
`location` (nested with `Shelf / Box`), `tags` (list), `links` (datasheets), `notes`, `photos` (list of filenames in
data/photos; `photo` = the first one), `added` (ISO date).
Before adding, search existing items (`GET /api/items?q=...` or `GET /api/similar?name=...`) and bump `quantity` instead of duplicating.
Use consistent categories: LED, Microcontroller, Motor, Servo, Sensor, Resistor, Capacitor, Display, Wire, Switch, Battery, Transistor, IC, Module, Mechanical, Camera, Transducer, Power, Pump, Diode, Potentiometer, Magnet, Fan, Fasteners, Connector, Misc.
Put searchable words in name/specs/tags, because project requirements match by keyword.
`confidence` = how sure the photo identification is: `high` (markings/label clearly legible), `medium` (probably right, values assumed), `low` (best guess, e.g. blurry marking). Use `""` only for parts the user verified or typed in. The UI colour-codes it (green/amber/red) and has a "Needs review" filter; say in `notes` what to verify.
If one photo shows several different parts, crop each part into its own photo (one item per part type) and set `quantity` to the count.
For bulk hardware (screws, nuts, inserts) use one item per labelled family with sizes in `specs`/`tags`, `unit: "set"` and quantity 1, noting that pieces are not counted.
Set `approx: true` when a count is estimated from a photo. The user can then confirm it in the app's Verify queue.
Resize new photos to max 900px (JPEG q82) and give them descriptive filenames.
If unsure of the exact part, say so and ask rather than guess.

## Processing the inbox
The user can send photos from their phone (`/upload.html`, needs `start-lan.bat`) into `data/inbox/` (optional note in `<file>.txt`),
listed by `GET /api/inbox` and served at `/inbox/<file>`. When asked to "process the inbox": identify each photo, add the part
(or attach to an existing one via `POST /api/inbox/<file>/attach {item}`), move/resize the photo into `data/photos/`, delete the inbox file.

## Projects
`data/projects.json`: `status` (`idea|planned|in_progress|done`), `steps` (`[{text, done}]`), `notes`, `photo`, and `requirements`:
`{query, qty, optional?, note?, items?}`. `query` is space separated keywords that must ALL appear in an item's
name/category/description/tags/specs; `a | b` means alternatives. `items` (list of item ids) pins exact parts and overrides the query.
Projects with `status: in_progress` RESERVE their parts: other projects only see the remaining free stock.
Suggest buildable projects via `GET /api/analysis`; the merged shopping list is `GET /api/shopping?projects=id1,id2`.
Craft queries so every token appears only in the intended parts (tags/notes cause false positives); prefer `items` for ambiguous ones.

## Suggestions from the web
For "what could I build / what should I buy" questions: read `GET /api/export.md` (inventory + project status), search the web for
projects that fit, and add the good ones as projects (status `idea`) with requirement queries. The app's Tools tab can also copy
that export for use in any chat.

## History and backups
Changes made through the API are logged in `data/history.json` (git-ignored) and can be undone from the History tab. Direct edits
of the JSON files are not logged. `GET /api/backup.zip` gives a full zip. `data/inbox/` is git-ignored.

## Run
`python server.py [port] [--lan]` -> http://localhost:8000 (`--lan` lets a phone on the same Wi-Fi in; no login, so only use it on a trusted network). Commit data changes with the code.
