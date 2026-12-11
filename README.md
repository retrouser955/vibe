# Vibe

Vibe is a Discord music bot with an Express API and Socket.IO backend. The backend uses Discord.js, CommandKit, YangonKit, and `discord-player` v8.

<div align="center">
	<p>
		<a href="https://github.com/retrouser955/yangonkit"><img src="https://img.shields.io/badge/Powered_By-YangonKit-yellow?style=for-the-badge" /></a>
		<img src="https://img.shields.io/badge/Written_in-TypeScript-blue?logo=typescript&style=for-the-badge" />
	</p>
</div>

## Invite the bot

You can use [this link](https://discord.com/oauth2/authorize?client_id=899265546284064798&permissions=4785216375082304&integration_type=0&scope=bot+applications.commands) to invite a live hosted version of this bot.

## Features

- `/play <query>` searches and plays the first matching track in the caller's voice channel.
- `/pause` pauses the currently playing track.
- `/nowplaying` displays the current track and its progress.
- `/filter` toggles playback audio filters. Requires an existing queue and the user to share the bot's voice channel.
- `/status` reports host CPU/RAM and the Remedia playback engine's CPU/RAM.
- `/skip` skips the current track.
- YouTube and Spotify search/playback extractors are registered with Discord Player.
- The `/web` dashboard can search, manage the queue, toggle FFmpeg audio filters, and show synchronized lyrics.
- The same dashboard runs as a Discord Activity with `/activity`, authenticated through the Embedded App SDK instead of a link token.
- While the Activity is open, the viewer's Rich Presence shows the current track as a "Listening" activity, with elapsed time, and clears to "Nothing playing" when the queue ends.
- Authenticated API endpoints expose user, guild, search, and queue operations.
- Socket.IO connections authenticate with a JWT and receive guild-scoped player events.

## Requirements

- Node.js compatible with the installed dependencies and Yarn.
- A Discord application and bot invited to a server.
- The audio dependencies/runtime required by Discord Player, including its supported FFmpeg setup.
- **FFmpeg 9** for the now-playing card, which is encoded to an animated WebP. It must decode animated WebP _and_ advance output timestamps for a looped still image; older releases (including the 7.1 package in Debian 13) never finish that encode and run out of memory. If your FFmpeg 9 comes from a non-system install such as micromamba or conda, set `FFMPEG_PATH` to its absolute path, because it will not be on the service `PATH`.
- For the Activity: Activities enabled on the application, a public HTTPS origin, and the `identify`/`guilds` OAuth2 scopes.

The bot requests the `Guilds` and `GuildVoiceStates` intents. Grant only the permissions it needs: application command use, voice connect/speak, and sending messages and embeds. Administrator permission is not required.

## Setup

Install dependencies:

```sh
yarn install
```

Copy `.env.example` to `.env` and set the values described below. Generate a strong secret for `DASHBOARD_TOKEN`, for example:

```sh
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Development

Start the bot and Express API:

```sh
yarn dev
```

For production builds, run:

```sh
yarn build
```

Keep `.env`, bot credentials, JWT secrets, and generated links private. The link contains a bearer token and can be used by anyone who obtains it until it expires.

## Environment variables

| Variable                | Required | Description                                                                                |
| ----------------------- | -------- | ------------------------------------------------------------------------------------------ |
| `TOKEN`                 | Yes      | Discord bot token used by CommandKit/Discord.js.                                           |
| `USER_ID`               | Yes      | Discord bot user ID, passed to Discord Player initialization.                              |
| `REMEDIA_URL`           | No       | Remote `remedia-server` endpoint (`remedia://`, `remedias://`, `ws://`, or `wss://`).       |
| `REMEDIA_USERNAME`      | No       | HTTP Basic auth username for the remote Remedia node.                                      |
| `REMEDIA_PASSWORD`      | No       | HTTP Basic auth password for the remote Remedia node.                                      |
| `PORT`                  | Yes      | Port used by the Express and Socket.IO HTTP server.                                        |
| `BASE_URL`              | Yes      | Public origin. In development, `:<PORT>` is appended; otherwise this value is used as-is.  |
| `NODE_ENV`              | Yes      | Use `development` locally; use a production value in deployment.                           |
| `DASHBOARD_TOKEN`       | Yes      | Secret used to sign and verify dashboard JWTs. Use a long random value.                    |
| `DISCORD_CLIENT_ID`     | Activity | Application (client) id used to boot the Activity SDK. Falls back to `USER_ID` when empty. |
| `DISCORD_CLIENT_SECRET` | Activity | OAuth2 client secret, used only server-side by `POST /api/token`.                          |
| `DISCORD_REDIRECT_URI`  | Activity | Redirect echoed during the token exchange; must match the app's first OAuth2 redirect.     |
| `ACTIVITY_ENTRY_POINT`  | No       | Set to `false` to skip the "launch" entry point command. Defaults to enabled.              |
| `FFMPEG_PATH`           | No       | Absolute path to the FFmpeg 9 binary used by the now-playing card. Defaults to `ffmpeg`.   |
| `NOW_PLAYING_FONT_DIR`  | No       | Directory holding the bundled Inter faces. Defaults to `./assets/fonts`.                   |

The example values (`BASE_URL=http://localhost`, `PORT=3000`) produce `http://localhost:3000` in development. In production, set `BASE_URL` to the externally reachable origin, normally using HTTPS, and proxy HTTP and WebSocket traffic to `PORT`.

Set all three `REMEDIA_*` values to run audio on a separate `remedia-server`; leave any of them empty to keep the embedded engine in the bot process. Remote playback needs FFmpeg 9 on the audio host, while the now-playing card still needs it on the bot host.

## Discord commands

### `/play <query>`

Requires the user to be in a joinable voice channel and the bot to be able to send messages in the command channel. The bot rejects requests if it is already connected to a different voice channel in the guild.

### `/pause`

Pauses the currently playing track. Requires an existing queue and the user to share the bot's voice channel. If the queue is already paused, the command replies ephemerally.

### `/nowplaying`

Shows the currently playing track with its progress bar. Requires an existing queue and the user to share the bot's voice channel. If no track is playing, the command replies ephemerally.

### `/filter`

Toggles playback audio filters on the currently playing track. Requires an existing queue and the user to share the bot's voice channel. If no track is playing, the command replies ephemerally.

### `/web`

Creates an ephemeral link containing a JWT with the user's and guild's IDs. The token expires after three hours. Treat the full link as a secret.

### `/activity`

Opens the dashboard as a Discord Activity in the current channel. It does not require a queue or a voice channel. The Activity authenticates with the Embedded App SDK, so no link or token is involved; see [Discord Activity](#discord-activity) for the required portal setup.

### `/queue`

Lists the current queue. Shows the next 10 upcoming tracks with links, and notes how many more are beyond that. Requires an existing queue.

### `/stop`

Stops and destroys the current queue for the guild. Requires an existing queue and the user to share the bot's voice channel.

### `/status`

Reports CPU and RAM usage for the host and for the Remedia playback engine. It does not require a queue or a voice channel. The host CPU figure samples a quarter second of CPU time. The Remedia figures come from `player.nodeSnapshots`, and the command waits up to a few seconds for the native collector's first CPU sample.

Because the default Remedia node is embedded in the bot process, its CPU and RAM are **process-wide**: the RAM figure is the bot's RSS (commonly a few hundred MB once Discord.js and the extractors are loaded), not just audio buffers. The embed labels this with "(whole process)" and a footer note. A remote node would report its own process instead.

## Dashboard

The bot serves a static dashboard from `public/` at `/` and `/dashboard`. Open it through the `/web` link, which supplies the session token. The dashboard can search for tracks, add them to the queue, control playback, toggle the FFmpeg audio filters defined in `src/lib/filters.ts`, and show the current track's lyrics.

The audio-filter panel reads the current state from `GET /api/queue/filters` and toggles presets with `POST /api/queue/filters`. Enabled filters are shared per guild queue, so changes made with `/filter` or from another dashboard tab appear through the `audioFiltersUpdate` Socket.IO event.

The lyrics panel is shown inline in the player stage: when the current track has lyrics, the album art shifts left and large lyric text fills the right column. It reads `GET /api/queue/lyrics`, highlights the active synced line from playback progress and `lyricsUpdate` events, and falls back to a scrollable plain-text view when only plain lyrics exist. There is no toggle: lyrics appear whenever the current track has them and the art recenters when it does not.

The tab icon follows the dashboard: it shows the current track's thumbnail while a track is playing and falls back to the guild icon (or the bundled music-note icon) when nothing is playing.

## Discord Activity

`/activity` opens the same dashboard inside Discord. It is served through the Discord proxy at `https://<clientId>.discordsays.com`, authenticates with the Embedded App SDK, and keeps using the existing `/api` and Socket.IO endpoints through the proxy.

Setup in the Developer Portal:

1. **Activities → Settings**: enable Activities and tick the platforms you support (Web at minimum).
2. **Activities → URL Mappings**: map `/` to your public origin, without a protocol (for example `vibe.example.com`). One mapping covers the dashboard, `/api`, and `/socket.io`.
3. **OAuth2 → Redirects**: add `https://127.0.0.1` as the placeholder redirect. The Embedded App SDK binds the authorization code to the app's first redirect, and `POST /api/token` echoes it as `redirect_uri`, so this value must match `DISCORD_REDIRECT_URI`.
4. Copy the **Application ID** (General Information, a numeric snowflake) into `DISCORD_CLIENT_ID` and the OAuth2 **client secret** into `DISCORD_CLIENT_SECRET`. The client id falls back to `USER_ID` when it is not a snowflake, so pasting the secret there cannot break the Activity handshake. A missing secret makes `POST /api/token` return `500` with a message naming the variable.

The Activity CSP only allows Discord's own CDNs. Instead of relying on URL mappings for album art, the Activity loads every non-Discord thumbnail through `GET /api/thumbnail`, which relays it from this server. That keeps the image same-origin, so no image mappings are needed. The relay only accepts the known extractor image hosts and image responses up to 5 MB.

The bot registers the `launch` entry point command automatically so the portal does not warn that no command launches the Activity. CommandKit replaces the whole global command list on every start, which is why the entry point is part of the registration payload instead of being created once in the portal. Set `ACTIVITY_ENTRY_POINT=false` if the application does not have Activities enabled, because Discord rejects that command otherwise.

For local development, expose the Express port through an HTTPS tunnel and point the `/` mapping at it:

```sh
cloudflared tunnel --url http://localhost:3000
```

`BASE_URL` is only used by `/web`; the Activity always uses relative URLs. While the app is undistributed, only you and your developer team can launch it.

## HTTP API

All endpoints are mounted under `/api`. Except for `GET /api/config`, `GET /api/thumbnail`, and `POST /api/token`, they require:

```http
Authorization: Bearer <dashboard-jwt>
```

Missing, invalid, or expired tokens receive `401 Unauthorized`. The JWT is generated by `/web` or by `POST /api/token` for Activities and scopes requests to its user and guild claims.

| Method and path                | Description                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/config`              | Public. Returns `{ clientId }` for the Activity SDK bootstrap. Returns `500` when no client id is configured.                                                                                                                                                                                                 |
| `POST /api/token`              | Public. Exchanges an Activity body `{ "code": "...", "guildId": "..." }` for `{ access_token, token }`. Invalid input returns `400`, a rejected code `401`, a guild the user is not in `403`, and an unreachable Discord API `502`.                                                                           |
| `GET /api/thumbnail?url=<url>` | Public. Relays a thumbnail from an allow-listed image host so the Activity can load it from its own origin. `400` missing/invalid url, `403` disallowed host, `415` non-image, `413` above 5 MB, `502` upstream failure.                                                                                      |
| `GET /api/me`                  | Fetches the token's Discord user and adds `userAvatarURL`.                                                                                                                                                                                                                                                    |
| `GET /api/guild`               | Fetches the token's guild and adds `guildIconURL`.                                                                                                                                                                                                                                                            |
| `GET /api/search?query=<text>` | Searches on behalf of the token's user and returns up to five serialized results. A missing or non-string query returns `400`; search errors return an empty array.                                                                                                                                           |
| `GET /api/queue/current`       | Returns the current track, or `404` if there is no current track/queue.                                                                                                                                                                                                                                       |
| `GET /api/queue?offset=0`      | Returns `{ size, tracks }`, with up to 20 queued tracks starting at the requested offset. Invalid offsets return `400`; a missing queue/current track returns `404`.                                                                                                                                          |
| `POST /api/queue`              | Adds a serialized track to an existing guild queue. The JSON body must be compatible with the server's `deserialize` call. Returns `{ position }`; invalid payloads or playlists return `400`, and a missing queue returns `404`.                                                                             |
| `POST /api/queue/skip`         | Skips the current track. Returns `204 No Content` on success, `404` if the guild has no queue, and `409` if the queue has no current track.                                                                                                                                                                   |
| `POST /api/queue/toggle-pause` | Toggles playback pause/resume on the current track. Returns `{ playbackState }` (`"paused"` or `"resumed"`), `404` if the guild has no queue, and `409` if there is no current track.                                                                                                                         |
| `POST /api/queue/stop`         | Stops and destroys the guild queue. Returns `204 No Content` on success, `404` if the guild has no queue.                                                                                                                                                                                                     |
| `GET /api/queue/filters`       | Returns `{ available, enabled }` filter names. `available` is always populated; `enabled` is empty when the guild has no queue, so this endpoint does not return `404`.                                                                                                                                       |
| `POST /api/queue/filters`      | Toggles one filter from a JSON body such as `{ "filter": "8D" }`, or clears all filters with `{ "filter": "Off" }`. Returns `{ filtersEnabled }` (array of enabled filter names). Unknown names return `400`, `404` if the guild has no queue, and `409` if there is no current track.                        |
| `GET /api/queue/lyrics`        | Returns `{ plain, synced, provider }` for the current track. `plain` is `{ available, text }` and `synced` is `{ available, lines: [{ timestampMs, line }] }`; `provider` is a provider reference or label. Returns `404` when there is no queue or no lyrics, and `409` when the queue has no current track. |

Track responses use serialization provided by the libraries in the route handlers. Clients should follow the actual serialized payload shape rather than treating responses as live Discord Player class instances.

## Socket.IO

Socket.IO shares the Express HTTP server. Pass the JWT in the connection handshake:

```js
const socket = io(serverUrl, {
	auth: { token: dashboardToken },
});
```

After verification, the connection joins `guild:<guild-id>`. Current events are:

| Event                          | Payload                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `playerStart`                  | The starting track's serialized representation.                                |
| `audioTrackAdd`                | A serialized Track added to the upcoming queue.                                |
| `audioTracksAdd`               | An array of serialized Tracks added to the upcoming queue.                     |
| `audioTrackRemove`             | A serialized Track removed from the upcoming queue.                            |
| `audioTracksRemove`            | An array of serialized Tracks removed from the upcoming queue.                 |
| `emptyQueue`                   | No payload; the guild queue has finished.                                      |
| `queueDelete`                  | No payload; the guild queue was destroyed, including `/stop`.                  |
| `playerPause` / `playerResume` | Playback timestamp/progress from Discord Player.                               |
| `audioFiltersUpdate`           | `{ filtersEnabled }` after any filter change, from the dashboard or `/filter`. |
| `lyricsUpdate`                 | `{ line, timestamp }` for the active synchronized lyric line.                  |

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

Use the same JWT for API requests and Socket.IO authentication. Avoid logging or exposing it. In production, the intended setup is to serve the frontend and API from the same origin; use HTTPS/WSS.

## Project structure

```text
src/
	app.ts                         Discord.js client
	createPlayer.ts                Discord Player setup, extractors, and events
	app/commands/                  Slash command handlers
	app/events/clientReady/        Client-ready event handlers
	lib/                           Shared embeds, filters, guards, types, URL helper
	server/server.ts               Express and Socket.IO server startup
	server/socket.ts               Shared Socket.IO instance
	server/api/                    API router, authentication, and route handlers
	web/createSecureToken.ts       JWT generation and verification
public/                            Static dashboard (HTML, CSS, client JS)
```

`commandkit.config.ts` enables YangonKit macros for slash command declarations. TypeScript's `@/*` alias maps to `src/*`.

## Development notes

src/server/server.ts enables JSON request parsing, attaches Socket.IO, mounts the API, serves `public/`, and starts listening.

- `src/lib/filters.ts` defines the FFmpeg filter presets and the shared helpers used by `/filter` and the `/api/queue/filters` routes.
- The dashboard has no build step; edit the files in `public/` directly. `express.json()` only accepts objects and arrays, so filter requests use a `{ "filter": "<name>" }` body rather than a bare string.
- There is no test script in the root `package.json`; the root `yarn build` runs the CommandKit build and type checking.
