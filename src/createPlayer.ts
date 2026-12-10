import { DiscordPlayer, GuildQueueEventsMap, serialize, Track } from "discord-player";
import { lrclibPlugin } from "@discord-player/plugin-host";
import client from "./app.js";
import { YoutubeExtractor } from "discord-player-youtubei";
import { AttachmentBuilder, EmbedBuilder, Events } from "discord.js";
import { Logger } from "commandkit";
import { SpotifyExtractor } from "discord-player-spotify";
import { GuildQueue } from "discord-player";
import { io } from "@/server/socket.ts";
import { Colors } from "discord.js";
import { QueueMetadata } from "./lib/types.ts";
import { createMusicEmbed } from "./lib/embeds.ts";
import { emojis } from "./lib/emojis.ts";
import { buildNowPlayingImage } from "./lib/nowPlayingImage.ts";
import { emitAudioFilters } from "./lib/filters.ts";
import { DeezerExtractor } from "discord-player-deezer";
import { getVideoAnimatedThumbnail, getYouTubeVideoId } from "./lib/utils.ts";

export const player = new DiscordPlayer({
	nodes: [
		{
			type: "embedded",
			id: "embedded-1",
		},
	],
	async send(guildId, payload) {
		const guild = await client.guilds.fetch(guildId);

		if (!guild) throw new Error(`Guild ${guildId} is not cached`);

		guild.shard.send(payload);
	},
	plugins: [lrclibPlugin()],
	crossfade: false,
});

player.initialize(process.env["USER_ID"]!).then(() => {
	Logger.info("Player has loaded");
});

const activeLyricsRequests = new Map<string, object>();
const activeLyricsSubscriptions = new Map<string, () => void>();
const activeImageBuilds = new Map<string, AbortController>();

player.events.on("playerStart", async (queueUntyped, track) => {
	const queue = queueUntyped as GuildQueue<QueueMetadata>;
	const requestToken = {};
	activeLyricsRequests.set(queue.guildId, requestToken);

	// A skip makes the previous card irrelevant; cancel its fetch/render/encode
	// so it cannot sit in the encode slot ahead of the track now playing.
	activeImageBuilds.get(queue.guildId)?.abort();
	const imageAbort = new AbortController();
	activeImageBuilds.set(queue.guildId, imageAbort);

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

	queue.metadata.channel.send({ embeds: [embed] }).then(
		(message) => {
			if (!animatedThumbnail || imageAbort.signal.aborted) return;

			void buildNowPlayingImage(track, animatedThumbnail, imageAbort.signal)
				.then(async (image) => {
					if (!image) return;
					if (imageAbort.signal.aborted) return;
					if (queue.currentTrack?.id !== track.id) return;

					await message.edit({
						embeds: [
							new EmbedBuilder()
								.setColor(Colors.DarkBlue)
								.setImage(`attachment://${image.name}`),
						],
						files: [new AttachmentBuilder(image.buffer, { name: image.name })],
					});
				})
				.catch((error: unknown) => {
					if (imageAbort.signal.aborted) return;
					Logger.warn(`Could not build the now-playing card: ${error}`);
				});
		},
		(error: unknown) => {
			Logger.error(`Could not send the now-playing embed: ${error}`);
		},
	);

	const lyrics = (await player.lyrics.search(track)).at(0);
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
	activeImageBuilds.get(guildId)?.abort();
	activeImageBuilds.delete(guildId);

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

if (process.env.DEEZER_ARL && process.env.DEEZER_MASTER) {
	// Deezer is faster than the other two and help reduce the rate limit of YT
	// prio Deezer to be executed first
	player.extractors.register(DeezerExtractor, {
		arl: process.env.DEEZER_ARL,
		decryptionKey: process.env.DEEZER_MASTER,
		priority: 2,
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
