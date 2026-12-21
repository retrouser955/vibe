import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSourcePluginHost } from "@discord-player/plugin-host";
import { createNodeMiddleware } from "@remedia/plugin-host/node";
import { DeezerExtractor, DiskAudioCache } from "discord-player-deezer";
import { SpotifyExtractor } from "discord-player-spotify";
import { YoutubeExtractor } from "discord-player-youtubei";
import { ProxyAgent } from "undici";
import { getConfig } from "./config.mjs";

const here = dirname(fileURLToPath(import.meta.url));

try {
	process.loadEnvFile(join(here, ".env"));
} catch (error) {
	if (error?.code !== "ENOENT") throw error;
}

const hostId = process.env["SOURCE_HOST_ID"] || "sources-1";
const listenHost = process.env["SOURCE_HOST"] || "127.0.0.1";
const port = Number(process.env["SOURCE_PORT"] || 8080);
const publicUrl = process.env["SOURCE_PUBLIC_URL"] || `http://127.0.0.1:${port}`;
const token = process.env["SOURCE_TOKEN"];

if (!Number.isInteger(port) || port < 1 || port > 65535) {
	console.error("SOURCE_PORT must be an integer between 1 and 65535.");
	process.exit(1);
}

if (!token || token.length < 16) {
	console.error(
		"SOURCE_TOKEN must be set to at least 16 characters. Copy .env.example to .env and set it.",
	);
	process.exit(1);
}

const sourceHost = createSourcePluginHost({
	name: "Vibe source host",
	hostId,
	publicUrl,
	token,
	onError: (error) => {
		// The default is console.error; keep it explicit so media/grant failures
		// show the underlying cause instead of only Remedia's error_kind.
		console.error("Source host error:", error);
	},
});

// Standalone hosts have no Player subscribing to the runtime's debug events, so
// discord-player-youtubei's diagnostics are dropped. Surface them on stdout
// when DEBUG=true.
if (process.env["DEBUG"] === "true") {
	sourceHost.runtime.debug = (message) => {
		console.log(message);
	};
}

// Match the bot's extractor order: Deezer first when configured, then Spotify,
// then YouTube. Deezer is faster and reduces YouTube rate limits.
if (process.env["DEEZER_ARL"] && process.env["DEEZER_MASTER"]) {
	const config = getConfig();
	let cache = undefined;

	if (config?.extractors?.deezer?.cache) {
		cache = new DiskAudioCache(
			typeof config.extractors.deezer.cache === "boolean" ?
				undefined :
				config.extractors.deezer.cache
		)
	}

	await sourceHost.extractors.register(DeezerExtractor, {
		arl: process.env["DEEZER_ARL"],
		decryptionKey: process.env["DEEZER_MASTER"],
		priority: 2,
		cache
	});
}

await sourceHost.extractors.register(SpotifyExtractor, {
	...(process.env["SPOTIFY_CLIENT_ID"] && process.env["SPOTIFY_CLIENT_SECRET"]
		? {
			clientId: process.env["SPOTIFY_CLIENT_ID"],
			clientSecret: process.env["SPOTIFY_CLIENT_SECRET"],
		}
		: {}),
	...(process.env["SPOTIFY_MARKET"] ? { market: process.env["SPOTIFY_MARKET"] } : {}),
});

const youtubeProxy = process.env["YOUTUBE_PROXY"];

await sourceHost.extractors.register(YoutubeExtractor, {
	...(process.env["YOUTUBE_COOKIE"] ? { cookie: process.env["YOUTUBE_COOKIE"] } : {}),
	...(youtubeProxy ? { proxy: new ProxyAgent(youtubeProxy) } : {}),
	bridge: {
		// YouTube Music can return no results on some datacenter IPs; set
		// YOUTUBE_BRIDGE_FROM=youtube to use the regular YouTube search instead.
		from: process.env["YOUTUBE_BRIDGE_FROM"] === "youtube" ? "youtube" : "yt-music",
		createQuery: (track) => `${track.title} by ${track.author}`,
	},
});

const middleware = createNodeMiddleware(sourceHost);

const server = createServer((request, response) => {
	void middleware(request, response, (error) => {
		if (error) {
			console.error("Source host request failed", error);
			if (!response.headersSent) {
				response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
			}
			response.end("Internal Server Error");
			return;
		}

		response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
		response.end("Not Found");
	});
});

server.listen(port, listenHost, () => {
	const extractors = [...sourceHost.extractors.store.keys()];

	console.log(`Source host "${hostId}" listening on http://${listenHost}:${port}`);
	console.log(`Remedia endpoint: ${publicUrl}`);
	console.log(`Extractors: ${extractors.length > 0 ? extractors.join(", ") : "none"}`);
});

let shuttingDown = false;

async function shutdown(signal) {
	if (shuttingDown) return;
	shuttingDown = true;

	console.log(`Received ${signal}, shutting down...`);

	await new Promise((resolve) => {
		server.close(resolve);
		server.closeAllConnections?.();
	});

	await sourceHost.close();
	process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
