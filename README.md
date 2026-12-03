# Component Inventory

A local web app to keep track of your DIY electronics parts (LEDs, microcontrollers, motors, ...).

- Browse and search your stock, adjust quantities with +/- buttons
- "What can I build?" ranks projects by what you already own and lists what is missing
- Define your own projects as lists of required parts
- No dependencies: just Python 3.9+

## Run

```
python server.py
```

Open http://localhost:8000 (optional port: `python server.py 9000`). On Windows you can double-click `start.bat`.

## Data

Everything lives in `data/` as plain JSON, so changes show up as readable git diffs:
`inventory.json`, `projects.json`, and `photos/`.

## Adding parts from photos

Show a photo to Claude Code in this folder; it identifies the part and adds it (see `CLAUDE.md`).
You can of course also add parts by hand in the UI.
