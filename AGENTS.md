# Agent guide

Use this document as a source of verified project conventions when changing this repository. The project is a Discord music bot and dashboard using Discord.js, CommandKit, YangonKit, Express, Socket.IO, `discord-player` v8. The live dashboard is using JQuery and pure HTML under `public/`.

## Architecture

- `src/app.ts` creates the Discord.js client with `Guilds` and `GuildVoiceStates` intents.
- `src/createPlayer.ts` creates and initializes the shared Discord Player, registers Spotify and YouTube extractors, and connects player events to Discord messages and Socket.IO.
- `src/server/socket.ts` owns the shared Socket.IO server instance. `src/server/server.ts` attaches it to the HTTP server, configures authentication, mounts the API router, and starts listening.
- `src/server/api/index.ts` imports route modules for their registration side effects and exports the shared router. Add new route modules there so they are loaded at startup.
- `src/server/api/authenticateJWT.ts` validates the bearer token and sets the decoded user/guild claims on `res.locals.auth`.
- `src/server/api/activityAuth.ts` exchanges a Discord Activity OAuth2 authorization code for a dashboard JWT after verifying guild membership; `src/server/api/config.ts` exposes the public client id the Activity boots with.
- `src/web/createSecureToken.ts` signs and verifies dashboard JWTs. Tokens include `user` and `guild` and expire after three hours.
- `src/lib/` contains shared queue metadata/types, command guards, embeds, filter presets, lyrics matching, and URL utilities.

Keep module dependencies directed to avoid cycles: player code may import the standalone Socket.IO instance, but should not import `server.ts`, which imports the API routes; API route handlers may import the shared player.

## Dashboard frontend

- The dashboard is a plain static app in `public/` (`index.html`, `index.css`, `client.js`), served by Express at `/` and `/dashboard`. It is not a separate package and has no bundler. `scripts/vendor-sdk.mjs` copies the browser ESM build of `@discord/embedded-app-sdk` into `public/vendor/` and runs from `predev`, `prebuild`, `prestart`, and `postinstall`.
- `client.js` loads as an ES module. It keeps the dashboard JWT in memory, strips `?session=` from the address bar, and uses the same token for HTTP and Socket.IO. Never log or persist it. In an Activity iframe it authenticates through the Embedded App SDK instead of `?session=`; see the Discord Activity section below.
- Player controls call the `/api/queue/*` routes and stay in sync through Socket.IO events. The audio-filter panel reads `GET /api/queue/filters` and toggles presets through `POST /api/queue/filters`. The volume popover reads `GET /api/queue/volume` and sets the level through `POST /api/queue/volume`.
- The lyrics panel sits inline beside the album art: when the current track has lyrics, the album art shifts left and large lyric text fills the right column; the art recenters when the track has none. There is no lyrics toggle. It reads `GET /api/queue/lyrics`, renders synced lines with the active line highlighted, and falls back to plain text. It advances the highlight from playback progress and `lyricsUpdate` events. `src/lib/lyrics.ts` ranks every search result by title/artist similarity and duration — using the final synced line when the provider omits an exact duration — and prefers synced lyrics instead of taking the provider's first result.
- The favicon follows the playing track's thumbnail and falls back to the guild icon, then the bundled music-note icon, when nothing is playing or the image fails to load.

## Discord Activity

- `public/client.js` detects an Activity from the `frame_id` query parameter Discord appends to iframe URLs. In that mode it gets the client id from public `GET /api/config`, calls `DiscordSDK.ready()`, authorizes with the `identify` and `guilds` scopes, exchanges the returned code through `POST /api/token`, and calls `commands.authenticate()`. The exchange signs the same dashboard JWT so the API and Socket.IO code is unchanged.
- The Activity is served through the Discord proxy at `https://<clientId>.discordsays.com`. A single `/` URL mapping in the Developer Portal forwards `/`, `/api`, and `/socket.io` to this Express server, so every request in the dashboard stays relative and `io()` connects to the proxy origin.
- The Activity CSP only allows Discord's own CDNs. `mediaUrl()` sends every non-Discord image through public `GET /api/thumbnail`, which relays an allow-listed image host from this server so the Activity loads it same-origin. No image URL mappings are needed.
- The thumbnail relay validates the host, follows at most three redirects while re-checking the host, only relays `image/*` responses, and caps the body at 5 MB.
- A `401` response inside an Activity re-runs the SDK auth flow once and reconnects the socket instead of showing the expired notice.
- Rich Presence: `bootstrapActivity()` requests `rpc.activities.write` and falls back to the player-only scopes when it is denied. `syncPresence()` pushes a Listening activity (title in `details`, artist in `state`, the raw thumbnail as `large_image`, the guild name in `large_text` — which Discord also renders as the last text line — the guild icon as `small_image`, and `timestamps.start` plus `timestamps.end` from the playback position and track duration so Discord draws the progress bar) on track change and pause/resume, and `details: "Nothing playing"` when the queue clears. Guild metadata arriving after the track refreshes the presence again once the initial burst settles. A reply-schema error from the SDK is not fatal (Discord applied the activity first); only a `4006`/`4007` scope rejection stops future updates. It is per-viewer and public, so only users with the Activity open are affected.
- The `/activity` command launches the Activity with `interaction.launchActivity()`; `/web` remains the browser flow and is unaffected.
- `src/lib/activityEntryPoint.ts` is a CommandKit runtime plugin. CommandKit bulk-overwrites global commands, which deletes the "launch" entry point command Discord creates when Activities are enabled, so the plugin injects it into the registration payload (`type: 4`, `handler: 2`). Set `ACTIVITY_ENTRY_POINT=false` for deployments without Activities.

## Slash commands

Commands are declared with YangonKit macros, enabled by `yangonKit()` in `commandkit.config.ts`:

- `$: SlashCommand(description, options?)` declares a slash command; the next function is the handler.
- `$param(type, options)` declares an option inside the handler. Its name is inferred from the variable name.

Example:

```ts
$: SlashCommand("Play a track");
export default async function play({ interaction }: ChatInputCommandContext) {
	const query = $param(ApplicationCommandOptionType.String, {
		description: "Track to play",
		required: true,
	});
	// Handle the interaction.
}
```

Existing commands are `/play`, `/pause`, `/resume`, `/nowplaying`, `/skip`, `/filter`, `/volume`, `/web`, `/activity`, `/queue`, `/status`, and `/stop`. Music commands use `guardMusicCommand` for voice-channel and queue checks. `/web` issues an ephemeral dashboard URL; treat its JWT as a credential. `/activity` opens the dashboard as a Discord Activity and does not require a queue or a voice channel. `/status` reports host CPU/RAM plus the playback engine's CPU/RAM from `player.nodeSnapshots`, and also needs no queue. Its Remedia figures are process-wide when the node is embedded (the default), so it labels them as the whole bot process; a remote node reports its own process instead.

## HTTP API

All API routes are mounted below `/api`. Everything except `GET /api/config`, `GET /api/thumbnail`, and `POST /api/token` is protected by `authenticateJWT` using `Authorization: Bearer <dashboard-jwt>`. The claims are available as `res.locals.auth` (`user` and `guild`). Keep the route table below synchronized with the implementation.

| Method and path                | Behavior                                                                                                                                                                                                                                                               |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/config`              | Public. Returns `{ clientId }` so the Activity can boot the Embedded App SDK; `500` when no client id is configured.                                                                                                                                                   |
| `GET /api/thumbnail?url=<url>` | Public. Relays a thumbnail from an allow-listed image host so the Activity loads it same-origin; `400` missing/invalid url, `403` disallowed host, `415` non-image, `413` above 5 MB, `502` upstream failure.                                                          |
| `POST /api/token`              | Public. Exchanges an Activity `{ "code": "...", "guildId": "..." }` body for `{ access_token, token }`. Invalid input is `400`, a rejected code is `401`, a guild the user is not in is `403`, and Discord being unreachable is `502`.                                 |
| `GET /api/me`                  | Fetches the token user; response adds `userAvatarURL`.                                                                                                                                                                                                                 |
| `GET /api/guild`               | Fetches the token guild; response adds `guildIconURL`.                                                                                                                                                                                                                 |
| `GET /api/search?query=<text>` | Searches for the token user and returns up to five serialized tracks; invalid/missing query is `400`. Search failures return an empty array.                                                                                                                           |
| `GET /api/queue/current`       | Returns the current serialized track; missing queue/current track is `404`.                                                                                                                                                                                            |
| `GET /api/queue?offset=0`      | Returns `{ size, tracks }` with at most 20 queued tracks; invalid offset is `400`, missing queue/current track is `404`.                                                                                                                                               |
| `POST /api/queue`              | Adds a deserialized track to an existing queue. Invalid payloads and playlists are `400`; missing queue is `404`; success returns `{ position }`.                                                                                                                      |
| `POST /api/queue/skip`         | Skips the current track; missing queue is `404`, no current track is `409`, success is `204 No Content`.                                                                                                                                                               |
| `POST /api/queue/toggle-pause` | Toggles playback pause/resume on the current track. Returns `{ playbackState }` (`"paused"` or `"resumed"`), `404` if the guild has no queue, and `409` if there is no current track.                                                                                  |
| `GET /api/queue/filters`       | Returns `{ available, enabled }` filter names. `enabled` is empty when the guild has no queue; this route does not `404`.                                                                                                                                              |
| `POST /api/queue/filters`      | Toggles the filter named in a JSON `{ "filter": "<name>" }` body, or clears every filter when `filter` is `"Off"`. Unknown names are `400`, a missing queue is `404`, and no current track is `409`; success returns `{ filtersEnabled }`.                             |
| `GET /api/queue/volume`        | Returns `{ volume }` using Discord Player's 0–200 percentage convention. Defaults to `100` when the guild has no queue; this route does not `404`.                                                                                                                     |
| `POST /api/queue/volume`       | Sets the playback volume from a JSON `{ "volume": <0-200> }` body. A non-numeric or out-of-range value is `400`, a missing queue is `404`, and no current track is `409`; success returns the applied `{ volume }`.                                                    |
| `GET /api/queue/lyrics`        | Returns `{ plain, synced, provider }` for the current track. `plain` is `{ available, text }`, `synced` is `{ available, lines: [{ timestampMs, line }] }`, and `provider` is a provider reference or label. Missing queue/lyrics is `404`; no current track is `409`. |
| `POST /api/queue/stop`         | Stops the queue; missing queue is `404`, success is `204 No Content`.                                                                                                                                                                                                  |

`src/server/server.ts` installs `express.json()`, so JSON request bodies are parsed. The queue-add route passes its body to Discord Player's `deserialize`; maintain compatibility with the expected serialized payload and validate untrusted input. API serialization formats should not be assumed to be live class instances.

## Socket.IO

Clients authenticate with the dashboard token in `auth.token`; successful connections join `guild:<guild-id>`. Current player events include `playerStart`, `audioTrackAdd`, `audioTracksAdd`, `audioTrackRemove`, `audioTracksRemove`, `emptyQueue`, `queueDelete`, `playerPause`, `playerResume`, `audioFiltersUpdate`, `volumeUpdate`, and `lyricsUpdate`. Start events carry the track serialized payload, `emptyQueue` and `queueDelete` carry no payload, pause/resume events carry the player timestamp/progress, `audioFiltersUpdate` carries `{ filtersEnabled }` after any filter change (from the dashboard or `/filter`), `volumeUpdate` carries `{ volume }` after any volume change (from the dashboard or `/volume`), and `lyricsUpdate` carries `{ line, timestamp }` for the active synced lyric line. The dashboard also accepts a bare array of names or `{ enabled }` for filter payloads.

Serialized track payloads have this shape:

```json
{
	"type": "track",
	"version": 1,
	"data": {
		"sourceReference": {
			"pluginId": "...",
			"data": "..."
		},
		"id": "...",
		"title": "...",
		"author": "...",
		"description": "...",
		"url": "...",
		"thumbnail": "...",
		"durationMS": 180000,
		"views": 1000,
		"requestedBy": "...",
		"source": "...",
		"live": false,
		"metadata": null
	}
}
```

`sourceReference` is omitted when the track was not resolved by a source plugin. `requestedBy` is the requester's user ID or `null`. `metadata` is JSON-safe application metadata or `null`.

Use the same token for HTTP and Socket.IO. Do not log or expose dashboard URLs or JWT secrets. The server does not currently define an explicit Socket.IO CORS policy; deployment-facing changes should use a deliberately restricted trusted origin rather than a permissive wildcard.

## Now-playing card

`playerStart` posts the usual embed first, then replaces it with a generated image once that finishes rendering, so the channel is never waiting on pixels:

1. `getVideoAnimatedThumbnail()` resolves YouTube's animated preview (`.webp`). It matches by video id when the track came from YouTube (`getYouTubeVideoId`), otherwise `pickBestVideo()` scores the search results — channel name, verified badge, "official video/audio" wording, title overlap, and duration — and rejects anything with noise keywords such as reaction, cover, remix, or unofficial. A wrong background is worse than none, so a zero score means no animated preview.
2. `src/lib/nowPlayingCard.ts` draws the card — rounded panel, cropped thumbnail, title, duration, artist, requester avatar — with `@napi-rs/canvas`. With a `background` it also blurs and darkens that frame for the static fallback; without one it leaves the frame transparent.
3. `src/lib/nowPlayingImage.ts` overlays that single card over the animation in one streaming ffmpeg pass and encodes `libwebp_anim`, then the worker edits the message to show the image through a blue embed (`attachment://`) instead of the placeholder embed. The card reaches ffmpeg as straight RGBA pixels on stdin (`getImageData` → `-f rawvideo`, repeated with the `loop` filter), not as a PNG. The background is blurred on a 320×180 proxy (so `sigma` is in proxy pixels) and upscaled once with lanczos; the card is rendered at 2× and downsampled before compositing; the encode is 4:4:4 `bgra` at q85 with `-preset drawing`, because 4:2:0 shifted the panel tint and banded the gradients.

The render runs in a `worker_threads` worker so the synchronous canvas draw and the encode never touch the bot's event loop:

- `src/lib/nowPlayingImage.ts` doubles as the worker entry. `startNowPlayingCard()` spawns one `Worker` from `new URL(import.meta.url)`, which resolves to the compiled sibling in both `commandkit dev` (`.commandkit/lib/`) and `commandkit build` (`dist/lib/`), so there is no extra build entry to emit.
- The main thread sends the placeholder message, then passes `messageId`, `channelId`, and plain track metadata into the worker. The encoded image never crosses back: the worker uploads it with a multipart `PATCH /channels/{channel}/messages/{id}` using `TOKEN`, so the worker imports neither `discord.js` nor the bot's `Client`.
- `src/lib/nowPlayingRequester.ts` resolves the requester on the main thread, where the client's user cache lives. The worker receives only an id, name, and avatar URL, and fetches the avatar image itself.

Rules worth keeping:

- Never composite frames in JavaScript. Decode, overlay, and encode stay inside ffmpeg; only the static card is drawn in Node.
- Do not encode the card to PNG on the ffmpeg path. `canvas.toBuffer('image/png')` is synchronous and 50–100× the cost of reading pixels; on a small host that block alone is long enough to stall audio when playback starts. `canvas.data()` is premultiplied, so read straight RGBA with `ctx.getImageData()` when feeding `-pixel_format rgba`.
- The ffmpeg child is pinned to one thread (`-threads 1 -filter_threads 1 -filter_complex_threads 1`) and spawned at below-normal priority. It starts while playback begins, so the default thread count across every core starves the voice pipeline and produces audible dropouts; pinning costs ~9% wall time with byte-identical output.
- ffmpeg 9 is required. It must decode animated WebP and honour `overlay`'s `shortest` option while the card input is looped; older releases (including the 7.1 package in Debian 13) never finish and the encoder grows until it runs out of memory. The clip is trimmed to four seconds with `-frames:v` rather than `-t`, because a duration limit depends on output timestamps advancing. When ffmpeg is missing or the encode fails, the module falls back to a static JPEG framed on a still of the animation (PNG only when there is no background and the frame must stay transparent).
- The fonts come from `assets/fonts` (Inter, OFL, committed). `commandkit build` does not copy assets, so the path is resolved from `process.cwd()`, not from the bundle. Registering each face under its own family avoids relying on weight descriptors, which this canvas version ignores.
- Requester lookups tolerate `track.requestedBy` being a `User`, a user id, or a plain object, and fall back to a placeholder avatar.
- Finished animations are cached by track id plus requester inside the worker. A new `playerStart` or a queue delete sends a `cancel` message, which aborts the in-flight fetch, render, and ffmpeg child and drops queued jobs, so a `/skip` never paints the wrong track.
- The worker processes one card at a time, so a burst of guilds cannot stack ffmpeg processes on a small host. Because it is a separate thread, the synchronous `renderNowPlayingCardCanvas()` call and the upload no longer block the gateway, slash commands, or the dashboard.
- `scripts/render-preview.ts` renders `preview/` without posting to Discord. It uses a synthetic source by default; `--thumbnail <path|url>` swaps in a real cover so the blur and darkening are judged against real tones.

## Configuration and commands

Environment variables are documented in `.env.example`:

| Variable                | Purpose                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `TOKEN`                 | Discord bot token                                                                                                                    |
| `USER_ID`               | Discord bot user ID used by player initialization; also the client-id fallback for the Activity                                      |
| `REMEDIA_URL`           | Remote `remedia-server` endpoint (`remedia://`, `remedias://`, `ws://`, or `wss://`); remote playback needs all three Remedia values |
| `REMEDIA_USERNAME`      | HTTP Basic auth username for the remote Remedia node                                                                                 |
| `REMEDIA_PASSWORD`      | HTTP Basic auth password for the remote Remedia node; never log or commit it                                                         |
| `PORT`                  | HTTP and Socket.IO listening port                                                                                                    |
| `BASE_URL`              | Public origin used to construct dashboard links                                                                                      |
| `NODE_ENV`              | Runtime environment; development mode appends `:<PORT>` to `BASE_URL`                                                                |
| `DASHBOARD_TOKEN`       | JWT signing/verifying secret                                                                                                         |
| `DISCORD_CLIENT_ID`     | Activity OAuth2 client id; falls back to `USER_ID` when empty                                                                        |
| `DISCORD_CLIENT_SECRET` | Activity OAuth2 client secret, used only by `POST /api/token`; never expose it to the browser                                        |
| `DISCORD_REDIRECT_URI`  | Redirect sent during the token exchange; must match the app's first OAuth2 redirect                                                  |
| `ACTIVITY_ENTRY_POINT`  | Set to `false` to stop registering the "launch" entry point command when Activities are off                                          |
| `FFMPEG_PATH`           | ffmpeg binary used for the now-playing card; defaults to `ffmpeg` on `PATH` (9 required)                                             |
| `NOW_PLAYING_FONT_DIR`  | Directory holding the bundled Inter faces; defaults to `./assets/fonts`                                                              |

Never commit `.env` or real credentials. The bot does not require Administrator permission. Audio runtime requirements should follow the installed Discord Player/extractor versions.

## Emoji config

`assets/emojis/config.example.json` is the committed template and holds only plain Unicode emoji. Copy it to `assets/emojis/config.json` (git-ignored) for the running instance; that local file may use `<:name:id>` / `<a:name:id>` tags for uploaded custom emoji. `src/lib/emojis.ts` loads `config.json` at startup from the working directory (like `assets/fonts`) and falls back to the safe Unicode defaults compiled into that module when a key is missing, empty, or the file cannot be read. Import `emojis` or `progressBar` from `src/lib/emojis.ts` instead of hard-coding emoji in commands, embeds, guards, and API messages.

`progressBar.empty` / `filled` / `indicator` feed the `/nowplaying` progress bar. The template uses the Unicode fallbacks (`▰` / `▱` / `🔘`); the local config can point them at the uploaded `BAR_EMPTY` / `BAR_FILLED` emoji. `BAR_EMPTY` and `BAR_FILLED` are no longer read from the environment.

`assets/emojis/` holds the 128 × 128 PNG exports plus the animated `nowplaying.gif`; `preview.png` is a contact sheet. Discord caps an emoji at 128 × 128 and 256 KB, so keep the GIF under that when regenerating it.

Useful scripts from `package.json`:

- `yarn dev` — start CommandKit development mode (vendors the Activity SDK first).
- `yarn build` — type-check and create the production build (vendors the Activity SDK first).
- `yarn start` — start the production build (vendors the Activity SDK first).
- `yarn vendor:sdk` — copy the browser ESM build of `@discord/embedded-app-sdk` into `public/vendor/`. `predev`, `prebuild`, `prestart`, and `postinstall` run it automatically.
- `yarn format` / `yarn format:check` — format with Oxfmt or verify formatting. `.oxfmtrc.json` sets tabs at width 4.
- `yarn lint` / `yarn lint:fix` — lint with Oxlint or apply its fixes. `.oxlintrc.json` disables `no-unused-labels` because YangonKit uses the `$:` label as a compiler icon.
- `node scripts/render-preview.ts` — render the now-playing card and animation into `preview/` from a synthetic source, without contacting Discord.

There is no frontend package and no bundler: `public/vendor/` is generated and git-ignored, so run `yarn install` (or `yarn vendor:sdk`) before serving the dashboard.

There is currently no automated test script. Run the root `yarn build` after backend changes. Dashboard changes in `public/` have no build step, but keep `client.js` valid and test the page in a browser. Filter presets are defined in `src/lib/filters.ts`, exposed to Discord through `/filter`, and exposed to the dashboard through `GET`/`POST /api/queue/filters`.
