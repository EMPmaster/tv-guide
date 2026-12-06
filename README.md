# Israeli XMLTV TV Guide

Automated zero-dependency Node.js EPG generator producing 7–8 days of XMLTV schedules for Israeli broadcast channels, refreshed every 6 hours via GitHub Actions.

## Channels Included

| Channel | XMLTV ID | Schedule Window |
| --- | --- | --- |
| Kan 11 | `Kan 11` | 7 days |
| Keshet 12 | `Keshet 12` | 8 days |
| Reshet 13 | `Reshet 13` | 7 days |

## Direct XMLTV URL

```text
https://raw.githubusercontent.com/EMPmaster/tv-guide/main/merged_guide.xml
```

Per-channel feeds are also available under [`xml/`](xml/):
- [`xml/kan.xml`](xml/kan.xml)
- [`xml/mako.xml`](xml/mako.xml)
- [`xml/reshet.xml`](xml/reshet.xml)

## Features

- **Show Artwork & Channel Logos:** Direct HD CDN artwork URLs per programme plus channel logos.
- **Clean Metadata:** Hebrew titles, episode subtitles, descriptions stripped of broadcast technical suffixes, English categories (`Series`, `News`, `Movie`, `Sports`, `Kids`, `Documentary`), `S#E#` / `original-air-date` numbering, and `<previously-shown />` rerun flags.
- **Resilient Fallback & Empty-Wipe Protection:** Multi-source fallback per channel and guards preventing empty or degraded upstream responses from overwriting cached XML.
- **Zero Dependencies:** Pure Node.js 20+ built-ins only (`fetch`, `zlib`, `fs`, `path`).

## Local Usage

Requires Node.js 20 or newer:

```bash
npm run build
```
