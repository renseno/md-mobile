# Markdown — mobile

A phone-sized markdown reader/writer. Installs to the iPhone home screen as a
PWA — no App Store, no developer account, no 7-day expiry.

Live: https://renseno.github.io/md-mobile/

## Install on iPhone

1. Open the link above in **Safari** (must be Safari, not Chrome).
2. Tap the **Share** button (square with an arrow).
3. Scroll down, tap **Add to Home Screen** → **Add**.

It then launches full-screen from the home screen with no browser chrome and
works with no network connection.

## Features

- Library of documents stored locally in IndexedDB (never leaves the device)
- Import `.md` / `.markdown` / `.txt` from the Files app
- Read view with full GFM rendering, YAML frontmatter tables, mermaid diagrams
- Edit view with an insert toolbar (headings, lists, code, tables, links)
- Autosave on every keystroke and on backgrounding
- Export through the iOS share sheet ("Save to Files", AirDrop, Mail)
- Rename and delete
- Search across names and contents
- Offline via service worker; dark theme; safe-area aware

## Notes

- Documents live in the app's own storage. Deleting the home-screen icon and
  clearing Safari website data removes them — use Export to keep a copy in Files.
- No server, no accounts, no analytics.

## Local development

```
python3 -m http.server 8796
```

Then open http://127.0.0.1:8796/ — a service worker needs a secure context, so
`localhost` works but a LAN IP over plain HTTP will not register one.
