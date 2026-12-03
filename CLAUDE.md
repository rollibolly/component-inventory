# Component Inventory

Local app to track DIY electronics parts. Python stdlib server (`server.py`), static UI in `static/`,
data in `data/inventory.json` and `data/projects.json` (committed, human readable). Photos in `data/photos/`.

## Adding parts from a photo (the main workflow)
When the user shows a picture of a component: identify it, then add it by either
- POSTing to `http://localhost:8000/api/items` if the server is running, or
- editing `data/inventory.json` directly (the server re-reads files on each request).

Item fields: `id` (`item-xxxxxxxx`), `name`, `category`, `quantity`, `description`, `specs` (object),
`confidence`, `location`, `tags` (list), `notes`, `photo` (filename in data/photos), `added` (ISO date).
Before adding, search existing items (`GET /api/items?q=...`) and bump `quantity` instead of duplicating.
Use consistent categories: LED, Microcontroller, Motor, Servo, Sensor, Resistor, Capacitor, Display, Wire, Switch, Battery, Transistor, IC, Module, Mechanical, Camera, Transducer, Power, Pump, Diode, Potentiometer, Magnet, Fan, Fasteners, Connector, Misc.
Put searchable words in name/specs/tags, because project requirements match by keyword.
`confidence` = how sure the photo identification is: `high` (markings/label clearly legible), `medium` (probably right, values assumed), `low` (best guess, e.g. blurry marking). Use `""` only for parts the user verified or typed in. The UI colour-codes it (green/amber/red) and has a "Needs review" filter; say in `notes` what to verify.
If one photo shows several different parts, crop each part into its own photo (one item per part type) and set `quantity` to the count.
For bulk hardware (screws, nuts, inserts) use one item per labelled family with sizes in `specs`/`tags` and quantity 1 = one set, noting that pieces are not counted.
Resize new photos to max 900px (JPEG q82) and give them descriptive filenames.
If unsure of the exact part, say so and ask rather than guess.

## Projects
`data/projects.json`: `requirements` are `{query, qty, optional?, note?}`; `query` is space separated keywords that
must ALL appear in an item's name/category/description/tags/specs. Suggest buildable projects via `GET /api/analysis`.

## Run
`python server.py [port]` -> http://localhost:8000. Commit data changes with the code.
