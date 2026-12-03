# Component Inventory

A local web app to keep track of your DIY electronics parts (LEDs, microcontrollers, motors, ...).
No dependencies: just Python 3.9+ (Pillow is used for photo resizing if installed).

## Features

**Finding and keeping track**
- Search (typo tolerant), category chips, sorting, saved searches, cards or table view
- Multi-select with bulk edit, bulk delete and label printing
- Units and counting modes: pieces, sets (not counted), approximate counts
- Duplicate warning when adding a part you already have
- Several photos per part (shrunk to 900px in the browser; originals are not kept)
- Verify queue: step through uncertain identifications and confirm, correct or skip them
- Low-stock alerts, price tracking, datasheet/pinout links
- Storage locations as a tree, with notes, shelf photos and printable QR labels (scan -> opens the part)
- Check parts out for a project and return them (or mark them used up)

**Projects**
- Status (idea / planned / in progress / done), steps, notes, photo
- Requirements by keyword (`a | b` for alternatives) or pinned to exact parts
- "In progress" projects reserve their parts, so other projects only see the free stock
- "What can I build?" with near-match suggestions for missing parts
- Shopping list merged across projects, with search links

**Housekeeping**
- Dashboard, change history with undo, CSV import/export, printable sheet
- One-click backup (zip of data + photos)
- Phone upload page and photo inbox for Claude to process

## Run

```
python server.py
```

Open http://localhost:8000 (optional port: `python server.py 9000`). On Windows double-click `start.bat`.

For the phone upload page and QR labels use `start-lan.bat` (`python server.py 8000 --lan`). There is no login, so only
do this on a network you trust.

## Data

Everything lives in `data/` as plain JSON, so changes show up as readable git diffs:
`inventory.json`, `projects.json`, `locations.json`, `checkouts.json` and `photos/`.
`history.json` and `inbox/` stay local (git-ignored).

## Adding parts from photos

Show a photo to Claude Code in this folder (or drop photos in the inbox from your phone); it identifies the part and adds it
(see `CLAUDE.md`). You can of course also add parts by hand in the UI.
