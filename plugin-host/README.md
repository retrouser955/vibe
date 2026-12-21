# Vibe source host

A standalone `@discord-player/plugin-host` service that runs the Deezer, Spotify,
and YouTube extractors away from the bot. The Remedia server pulls the audio
from this host, so the bot only needs the remote Remedia node — it never opens
the media stream itself.

This is the "remote source host" model from Discord Player v8:

```text
bot ──search/play──▶ Remedia (audio node) ──stream──▶ this host ──media──▶ CDN
```

## Requirements

- Node.js 22.18 or newer.
- `discord-player` and `@discord-player/plugin-host` at the **same version as
  the bot**. They are pinned in `package.json`; bump them together with the bot.
- FFmpeg 9 is not needed in this process. The Remedia audio node still needs it.

## Install and run

```sh
cd plugin-host
cp .env.example .env
npm install
npm start
```

`npm start` runs `node index.mjs`. Use `npm run dev` for `node --watch`.

## Configuration

| Variable               | Required | Description                                                                 |
| ---------------------- | -------- | --------------------------------------------------------------------------- |
| `SOURCE_HOST_ID`       | No       | Stable deployment id; must match the Remedia `pluginHosts[].id`. Default `sources-1`. |
| `SOURCE_HOST`          | No       | Listen address. Default `127.0.0.1`; use `0.0.0.0` only behind a TLS proxy. |
| `SOURCE_PORT`          | No       | Listen port. Default `8080`.                                                 |
| `SOURCE_PUBLIC_URL`    | No       | Origin Remedia uses to reach this host. Default `http://127.0.0.1:<PORT>`.  |
| `SOURCE_TOKEN`         | Yes      | Bearer secret, at least 16 characters. Must match the Remedia entry.        |
| `DEEZER_ARL`           | No       | Deezer session `arl`. Deezer registers only when this and the key are set.  |
| `DEEZER_MASTER`        | No       | Deezer decryption key.                                                      |
| `SPOTIFY_CLIENT_ID`    | No       | Spotify app id. Omit both id and secret to use anonymous mode.              |
| `SPOTIFY_CLIENT_SECRET`| No       | Spotify app secret.                                                         |
| `SPOTIFY_MARKET`       | No       | Optional Spotify market code, e.g. `US`.                                    |
| `DEBUG`                | No       | Set to `true` to forward extractor diagnostics to stdout. Default off.       |

Generate a token with:

```sh
node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
```

Deezer is only registered when `DEEZER_ARL` and `DEEZER_MASTER` are both set,
matching the bot. Spotify falls back to anonymous mode. YouTube needs no
credentials, but its `bgutils-js`, `googlevideo`, and `simple-ytdl-core`
dependencies are installed by `package.json`.

## Wire it into Remedia

Generate the Remedia config on the audio machine:

```sh
remedia-server --generate-config-file
```

Merge the `pluginHosts` fragment from `remedia.config.example.json` into that
generated file, then:

```sh
remedia-server doctor --config ./remedia.config.json --env-file .env
remedia-server serve --config ./remedia.config.json --env-file .env
```

`SOURCE_TOKEN` must be available to the Remedia process too (put it in the
Remedia `.env` and pass `--env-file`). The `env('SOURCE_TOKEN')` reference in
the fragment is resolved from that file.

### Same machine as Remedia

Keep the defaults:

- `SOURCE_HOST=127.0.0.1`
- `SOURCE_PUBLIC_URL=http://127.0.0.1:8080`
- Remedia entry: `"url": "http://127.0.0.1:8080"` and `"allowHttp": true`

The Remedia `url` must be the **exact origin** of `SOURCE_PUBLIC_URL` (scheme +
host + port). Remedia automatically trusts that origin for host-served media; if
the two differ, add the plugin host's origin to `mediaOrigins`. Otherwise
playback fails with:

```
plugin_media_invalid: media origin is not configured for this plugin host
```

The most common mismatch is `localhost` vs `127.0.0.1`, an HTTP/HTTPS
difference, or a different port.

### Remote from Remedia

- Bind to a private interface or `0.0.0.0` and put TLS in front (Caddy, nginx).
- Set `SOURCE_PUBLIC_URL` to the public HTTPS origin.
- Set the Remedia `url` to that same HTTPS origin and leave `allowHttp` off.
- Add any extra descriptor origins to `mediaOrigins`.
- Firewall the port so only the Remedia host can reach it.

If an extractor returns a direct external URL instead of a host-served grant
(for example when `mediaDelivery: 'direct-url'` is set), enable
`allowExternalMedia` and allow the host in the server's `media.allowedUrlHosts`.

Config changes to `pluginHosts` require restarting the Remedia server.


`source.stream` is marked `replaySafe` because the extractors can resolve a
fresh stream URL. `source.related` is only used for autoplay. `metadata.execute`
is only used for Track-based lyrics from a source provider; this bot uses
`lrclibPlugin` on the bot instead, so you can drop it if you do not need it.

## Debug playback

- `plugin_media_invalid` → the media origin is wrong. Fix `url`/`mediaOrigins`
  as described above.
- `plugin_media_failed` → the grant was accepted but the audio transfer failed.
  `source.stream` is lazy, so the extractor runs at grant redemption; a
  YouTube/upstream error appears here.

Run the probe on this host:

```sh
npm run probe -- "never gonna give you up"
```

It performs `source.search`, `source.stream`, then redeems the media grant and
reads the first 256 KiB. The step that fails tells you where the problem is:

- `source.search` fails → extractor credentials or network.
- `source.stream` returns no grant → host config or origin.
- media GET is non-200 or errors → the extractor's `stream()`/upstream (YouTube
  bot check, expired URL, media policy), or `SOURCE_PUBLIC_URL` is not reachable
  from the Remedia process.

### Spotify tracks fail with "No source plugin handled track.bridge"

Spotify's `stream()` bridges to YouTube. That error means the YouTube bridge
returned no result. It is almost always one of:

1. **Version mismatch.** A fresh `npm install` can pull newer
   `discord-player-youtubei` / `youtubei.js` / `simple-ytdl-core` than the bot's
   lockfile, and the bridge search result shape changes. The versions are pinned
   in `package.json`; after changing them:

   ```sh
   rm -rf node_modules package-lock.json
   npm install
   pm2 restart <name>
   ```

   Verify with `npm ls discord-player-youtubei youtubei.js simple-ytdl-core` and
   compare against the bot's `node_modules`.

2. **YouTube Music returns no results on this IP.** Set
   `YOUTUBE_BRIDGE_FROM=youtube` to use the regular YouTube search instead.

3. **YouTube is rate-limiting the host.** Set `YOUTUBE_COOKIE` to a logged-in
   YouTube cookie string (treat it as a credential).

A text search that resolves to a Spotify track always needs the bridge. If the
bridge stays unreliable, register `YoutubeExtractor` before `SpotifyExtractor`
so text queries resolve to YouTube directly; Spotify URLs still use the bridge.

### YouTube returns 403

A datacenter IP can be blocked by YouTube at the network level; cookies alone
often do not fix it. In order of preference:

1. **Run this host on an IP YouTube accepts.** The bot's own host may already
   work; run the plugin host there and point Remedia at it.
2. **Set `YOUTUBE_PROXY`** to a residential/mobile HTTP proxy. This is the
   reliable fix while keeping the host on the audio machine.
3. **Set `YOUTUBE_COOKIE`** as a partial mitigation.

`YOUTUBE_BRIDGE_FROM` only changes the search path; it does not fix a 403 on the
media URL.

If the probe passes locally but Remedia still fails, `SOURCE_PUBLIC_URL` is not
reachable from Remedia. The usual cause is Docker: `127.0.0.1` inside the
Remedia container is the container, not the host running this service.

The host logs the underlying cause as `Source host error: ...`.


## Bot side

The bot should connect to Remedia as a **remote node** (the bot's
`REMEDIA_URL`, `REMEDIA_USERNAME`, and `REMEDIA_PASSWORD`) and must **not**
register Deezer, Spotify, or YouTube locally. If it does, search resolves on the
bot and the remote node tries to fetch from the bot's IP, which defeats this
host — and can trigger the YouTube cross-IP problem.

When this host owns the extractors, remove these three registrations from the
bot's `src/createPlayer.ts`:

```ts
player.extractors.register(DeezerExtractor, { ... });
player.extractors.register(SpotifyExtractor);
player.extractors.register(YoutubeExtractor, { ... });
```

Keep `lrclibPlugin` on the bot; lyrics are looked up on the main thread.

## Security

- The host exposes extractor operations over HTTP. Keep `SOURCE_TOKEN` secret
  and at least 16 characters; never log it.
- Bind to loopback when Remedia is local. For remote use, put TLS in front and
  firewall the port to the Remedia host.
- The extractor credentials (`DEEZER_ARL`, `DEEZER_MASTER`, Spotify secrets)
  stay on this machine. Do not put them in track metadata or logs.
