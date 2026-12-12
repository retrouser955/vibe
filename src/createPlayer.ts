import {
	DiscordPlayer,
	GuildQueueEventsMap,
	serialize,
	Track,
	type DiscordPlayerNode,
} from "discord-player";
import { lrclibPlugin } from "@discord-player/plugin-host";
import client from "./app.js";
import { YoutubeExtractor } from "discord-player-youtubei";
import { Events, type Message } from "discord.js";
import { Logger } from "commandkit";
import { SpotifyExtractor } from "discord-player-spotify";
import { GuildQueue } from "discord-player";
import { io } from "@/server/socket.ts";
import { Colors } from "discord.js";
import { QueueMetadata } from "./lib/types.ts";
import { createMusicEmbed } from "./lib/embeds.ts";
import { emojis } from "./lib/emojis.ts";
import { startNowPlayingCard, type RunningCard } from "./lib/nowPlayingImage.ts";
import { resolveRequester } from "./lib/nowPlayingRequester.ts";
import { emitAudioFilters } from "./lib/filters.ts";
import { DeezerExtractor, DiskAudioCache } from "discord-player-deezer";
import { getVideoAnimatedThumbnail, getYouTubeVideoId } from "./lib/utils.ts";
import { searchBestLyrics } from "./lib/lyrics.ts";
import { getConfig } from "./lib/config.ts";

/**
 * Runs audio on a remote `remedia-server` only when the URL and both Basic-auth
 * values are configured; otherwise the engine stays embedded in this process.
 */
function remediaNodes(): DiscordPlayerNode[] {
	const url = process.env["REMEDIA_URL"];
	const username = process.env["REMEDIA_USERNAME"];
	const password = process.env["REMEDIA_PASSWORD"];

	if (url && username && password) {
		return [
			{
				type: "remote",
				id: "remote-1",
				url,
				auth: { username, password },
			},
		];
	}

	if (url || username || password) {
		Logger.warn(
			"REMEDIA_URL, REMEDIA_USERNAME, and REMEDIA_PASSWORD must all be set for a remote node; using the embedded engine.",
		);
	}

	return [{ type: "embedded", id: "embedded-1" }];
}

export const player = new DiscordPlayer({
	nodes: remediaNodes(),
	async send(guildId, payload) {
		const guild = await client.guilds.fetch(guildId);

		if (!guild) throw new Error(`Guild ${guildId} is not cached`);

		guild.shard.send(payload);
	},
	plugins: [lrclibPlugin()],
	crossfade: false,
});

player.initialize(process.env["USER_ID"]!).then(
	() => {
		Logger.info("Player has loaded");
	},
	(error: unknown) => {
		Logger.error(`Could not initialize the player: ${error}`);
	},
);

const activeLyricsRequests = new Map<string, object>();
const activeLyricsSubscriptions = new Map<string, () => void>();
const activeCardJobs = new Map<string, RunningCard>();

player.events.on("playerStart", async (queueUntyped, track) => {
	const queue = queueUntyped as GuildQueue<QueueMetadata>;
	const requestToken = {};
	activeLyricsRequests.set(queue.guildId, requestToken);

	// A skip makes the previous card irrelevant; cancel its worker job so it
	// cannot sit ahead of the track now playing.
	activeCardJobs.get(queue.guildId)?.cancel();
	activeCardJobs.delete(queue.guildId);

	io.to(`guild:${queue.guildId}`).emit("playerStart", serialize(track));

	const animatedThumbnail = await getVideoAnimatedThumbnail({
		title: track.title,
		author: track.author,
		videoId: getYouTubeVideoId(track),
		durationMS: track.durationMS,
		live: track.live,
	}).catch(() => undefined);
	if (activeLyricsRequests.get(queue.guildId) !== requestToken) return;

	const embed = createMusicEmbed(track, undefined, undefined, true);
	if (animatedThumbnail) embed.setImage(animatedThumbnail);

	const finishCard = async (message: Message) => {
		if (!animatedThumbnail) return;
		if (activeLyricsRequests.get(queue.guildId) !== requestToken) return;

		const requester = await resolveRequester(track);
		if (activeLyricsRequests.get(queue.guildId) !== requestToken) return;

		const job = startNowPlayingCard({
			messageId: message.id,
			channelId: message.channelId,
			key: `${track.id}:${requester?.id ?? requester?.name ?? "none"}`,
			sourceUrl: animatedThumbnail,
			thumbnailUrl: track.thumbnail || null,
			color: Colors.DarkBlue,
			content: {
				title: track.title,
				author: track.author,
				duration: track.live ? "Live" : track.duration,
			},
			requester: requester
				? { id: requester.id, name: requester.name, avatarURL: requester.avatarURL }
				: null,
		});

		activeCardJobs.set(queue.guildId, job);
		void job.done
			.then(() => {
				if (activeCardJobs.get(queue.guildId) === job) activeCardJobs.delete(queue.guildId);
			})
			.catch((error: unknown) => {
				if (activeCardJobs.get(queue.guildId) === job) activeCardJobs.delete(queue.guildId);
				Logger.warn(`Could not build the now-playing card: ${error}`);
			});
	};

	queue.metadata.channel.send({ embeds: [embed] }).then(
		(message) => {
			void finishCard(message).catch((error: unknown) => {
				Logger.warn(`Could not build the now-playing card: ${error}`);
			});
		},
		(error: unknown) => {
			Logger.error(`Could not send the now-playing embed: ${error}`);
		},
	);

	const lyrics = await searchBestLyrics(player, track);
	if (activeLyricsRequests.get(queue.guildId) !== requestToken) return;

	if (lyrics?.synced) {
		activeLyricsSubscriptions.get(queue.guildId)?.();
		queue.syncedLyrics.load(lyrics);
		const unsubscribe = queue.syncedLyrics.subscribe((line, timestamp) => {
			if (activeLyricsRequests.get(queue.guildId) !== requestToken) return;

			io.to(`guild:${queue.guildId}`).emit("lyricsUpdate", {
				line,
				timestamp,
			});
		});
		activeLyricsSubscriptions.set(queue.guildId, unsubscribe);
	}
});

const emitAudioTrackUpdate = (eventName: string, queue: GuildQueue, track: Track | Track[]) => {
	io.to(`guild:${queue.guildId}`).emit(
		eventName,
		Array.isArray(track) ? track.map((v) => serialize(v)) : serialize(track),
	);
};

(
	[
		"audioTrackAdd",
		"audioTrackRemove",
		"audioTracksRemove",
		"audioTracksAdd",
	] as (keyof GuildQueueEventsMap)[]
).forEach((v) => {
	player.events.on(v, (...args: [GuildQueue, Track | Track[]]) =>
		emitAudioTrackUpdate(v, ...args),
	);
});

function clearQueueState(guildId: string) {
	activeLyricsRequests.delete(guildId);
	activeLyricsSubscriptions.get(guildId)?.();
	activeLyricsSubscriptions.delete(guildId);
	activeCardJobs.get(guildId)?.cancel();
	activeCardJobs.delete(guildId);

	const room = io.to(`guild:${guildId}`);
	// `queueDelete` is the general reset. `emptyQueue` is still emitted so
	// dashboards loaded before this event existed keep clearing themselves.
	room.emit("emptyQueue");
	room.emit("queueDelete");
}

player.events.on("emptyQueue", (queue) => {
	const guild = client.guilds.cache.get(queue.guildId);
	const channel = (queue.metadata as QueueMetadata | undefined)?.channel;

	channel
		?.send({
			embeds: [
				{
					title: `${emojis.stop} Queue has finished!`,
					description: `The queue in ${guild ? `**${guild.name}**` : "the current guild"} has finished! Disconnecting...`,
					color: Colors.Blue,
				},
			],
		})
		.catch((error: unknown) => Logger.error(`Could not send the empty queue embed: ${error}`));

	// Do not await the teardown: destroy() needs the playback-transition lock
	// that this event is emitted under, so awaiting it here can stall forever.
	void player
		.deleteQueue(queue.guildId)
		.catch((error: unknown) => Logger.error(`Could not delete the empty queue: ${error}`));
});

// Every teardown path ends here: natural finish (through emptyQueue), /stop, and
// the dashboard stop route. destroy() emits queueDelete from its finally block,
// so the dashboard is reset even when the session teardown throws.
player.events.on("queueDelete", (queue) => clearQueueState(queue.guildId));

player.events.on("audioFiltersUpdate", (queue) => {
	emitAudioFilters(queue);
});

player.events.on("volumeChange", (queue) => {
	io.to(`guild:${queue.guildId}`).emit("volumeUpdate", {
		volume: queue.node.volume,
	});
});

function updateProgress(queue: GuildQueue, eventName: string) {
	const progress = queue.node.getTimestamp()!;
	io.to(`guild:${queue.guildId}`).emit(eventName, progress);
}

player.events.on("playerPause", (queue) => updateProgress(queue, "playerPause"));
player.events.on("playerResume", (queue) => updateProgress(queue, "playerResume"));

client.on(Events.Raw, (payload) => player.receive(payload));

if (remediaNodes()[0]?.type === "embedded") {
	if (process.env.DEEZER_ARL && process.env.DEEZER_MASTER) {
		let config = getConfig();
		let cache: DiskAudioCache | undefined = undefined;

		if(config?.extractors?.deezer?.cache) {
			cache = new DiskAudioCache(
				typeof config.extractors.deezer.cache === "boolean" ?
					undefined :
					config.extractors.deezer.cache
			)
		}

		// Deezer is faster than the other two and help reduce the rate limit of YT
		// prio Deezer to be executed first
		player.extractors.register(DeezerExtractor, {
			arl: process.env.DEEZER_ARL,
			decryptionKey: process.env.DEEZER_MASTER,
			priority: 2,
			cache
		});
	}
	// @ts-ignore
	player.extractors.register(SpotifyExtractor);
	// @ts-ignore
	player.extractors.register(YoutubeExtractor, {
		bridge: {
			from: "yt-music",
			// @ts-ignore
			createQuery: (track) => `${track.title} by ${track.author}`,
		},
	});
}
