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
- `endpoint: "http://127.0.0.1:8080"`
- keep `allowInsecureHttp` and `allowPrivateNetwork` in the Remedia entry

### Remote from Remedia

- Bind to a private interface or `0.0.0.0` and put TLS in front (Caddy, nginx).
- Set `SOURCE_PUBLIC_URL` to the public HTTPS origin.
- Set the Remedia `endpoint` to that HTTPS origin.
- Remove `allowInsecureHttp` and `allowPrivateNetwork` from the Remedia entry.
- Firewall the port so only the Remedia host can reach it.

`source.stream` is marked `replaySafe` because the extractors can resolve a
fresh stream URL. `source.related` is only used for autoplay. `metadata.execute`
is only used for Track-based lyrics from a source provider; this bot uses
`lrclibPlugin` on the bot instead, so you can drop it if you do not need it.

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
