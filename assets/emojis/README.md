# Emoji pack

Midnight-blue custom emoji set for the bot. Each emoji is a rounded dark tile with a
soft accent halo and a single glyph, so the pack reads as one family at 32 px and below.

`preview.png` shows every icon at 112 px and again at 32 px. `nowplaying.gif` is animated
(the bars pulse on a seamless loop); its first frame is what the preview uses.

## Files

- `<name>.png` — 128 × 128 export, ready to upload as a Discord custom emoji.
- `nowplaying.gif` — 128 × 128 animated export (24 frames, 80 ms, ~192 KB).
- `config.example.json` — committed template; every value is a plain Unicode emoji.
- `config.json` — your local runtime config (git-ignored). Create it from the template.
- `preview.png` — contact sheet (not for upload).

There are no SVG sources: edit the PNG/GIF exports directly if you need to change one.

## config.json

`src/lib/emojis.ts` reads `assets/emojis/config.json` at startup
(resolved from the working directory, like the now-playing fonts). Copy the template
first; the bot falls back to the Unicode defaults compiled into the module until you do:

```bash
cp assets/emojis/config.example.json assets/emojis/config.json
```

```json
{
	"emojis": {
		"play": "▶️"
	},
	"progressBar": {
		"empty": "▱",
		"filled": "▰",
		"indicator": "🔘"
	}
}
```

- `config.json` is git-ignored; `config.example.json` is the committed, all-Unicode
  template. Keep per-instance tags (and anything else local) out of the template.
- Every value is used verbatim, so a Unicode emoji and a Discord tag
  (`<:name:id>` or `<a:name:id>`) both work. The example values are all Unicode, so
  nothing renders as a broken tag before the custom emoji are uploaded.
- After uploading `play.png`, for example, set `"play": "<:play:123456789>"` in your
  local `config.json`. The animated `nowplaying.gif` uses the animated tag form,
  `"<a:nowplaying:123456789>"`.
- Missing keys, an unreadable file, or an empty value fall back to the Unicode
  defaults compiled into `src/lib/emojis.ts`.
- `progressBar` uses Unicode fallbacks (`▰` / `▱` / `🔘`) in the template. If your
  uploaded `BAR_EMPTY` / `BAR_FILLED` emoji are configured, point the three values at
  those tags in your local `config.json`. The old `BAR_EMPTY` / `BAR_FILLED`
  environment variables are no longer read.

## Icons

| Key          | File             | Suggested use                      |
| ------------ | ---------------- | ---------------------------------- |
| `play`       | `play.png`       | `/play`, also `/resume`            |
| `pause`      | `pause.png`      | `/pause`                           |
| `skip`       | `skip.png`       | `/skip`                            |
| `previous`   | `previous.png`   | previous track, history            |
| `stop`       | `stop.png`       | `/stop`, queue finished            |
| `queue`      | `queue.png`      | `/queue`, queue panels             |
| `nowplaying` | `nowplaying.gif` | `/nowplaying`, equalizer display   |
| `lyrics`     | `lyrics.png`     | dashboard lyrics panel             |
| `volume`     | `volume.png`     | `/volume`, volume up               |
| `mute`       | `mute.png`       | muted state, volume 0              |
| `filter`     | `filter.png`     | `/filter`, filter presets          |
| `search`     | `search.png`     | `/api/search`, add-track search    |
| `web`        | `web.png`        | `/web`, dashboard, activity        |
| `activity`   | `activity.png`   | `/activity`, Remedia stats         |
| `status`     | `status.png`     | `/status`, host and node stats     |
| `music`      | `music.png`      | pack/bot mark, generic music       |
| `success`    | `success.png`    | confirmations, "queued", "saved"   |
| `error`      | `error.png`      | failures, "nothing playing"        |
| `warning`    | `warning.png`    | degraded state, "no voice channel" |
| `info`       | `info.png`       | hints, neutral notices             |

## Palette

| Role          | Hex                   |
| ------------- | --------------------- |
| Tile top      | `#1B2659`             |
| Tile middle   | `#111A40`             |
| Tile bottom   | `#060A1C`             |
| Glyph ice     | `#EAF1FF`             |
| Blue accent   | `#5B7CFA` → `#B7C6FF` |
| Cyan accent   | `#38BDF8` → `#AEEFFF` |
| Violet accent | `#8B5CF6` → `#DACDFF` |
| Mint accent   | `#34D399` → `#A6F7DD` |
| Amber accent  | `#F5B32B` → `#FFE7B3` |
| Rose accent   | `#FB6F92` → `#FFC9D6` |

The tile stays consistent across the pack; only the accent changes per icon, so the
blue family still dominates.

## Notes

- Discord requires a custom emoji image to be at most 256 KB and at most 128 × 128.
  The static PNGs are ~11–14 KB; the animated GIF is ~192 KB.
- Emoji names must be lowercase letters, digits, and underscores.
- The dashboard does not read this config; it uses inline SVG icons.
