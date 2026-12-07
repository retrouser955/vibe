import client from "@/app.ts";
import type { GuildQueue, Track, TrackRequester } from "discord-player";
import { Colors, EmbedBuilder, User } from "discord.js";

const FF_FILTER_CLEAR = "🎧 Cleared all audio playback filters.";

export function createMusicEmbed(track: Track, queue?: GuildQueue, titleOverride?: string, includeUser = false) {
	const duration = `Duration: \`${track.duration}\``;
	const author = `Artist: **${track.author}**`;
	const description = `**[${track.title}](${track.url})**\n${duration}\n${author}`;

	const embed = new EmbedBuilder()
		.setTitle(titleOverride ?? `A new track ${queue ? "was queued" : "is starting"}`)
		.setDescription(description)
		.setThumbnail(track.thumbnail)
		.setColor(Colors.Blue);

	if (queue) {
		embed.setFooter({
			text: `Queued at position ${queue.getSize()}`,
		});
	} else if (track.requestedBy instanceof User && includeUser) {
		embed.setFooter({
			text: `Requested by ${track.requestedBy.username}`,
			iconURL: track.requestedBy.displayAvatarURL()
		});
	}

	return embed;
}

export function createVolumeEmbed(volume: number) {
	const level = Math.max(0, Math.min(200, Math.round(volume)));
	const icon = level === 0 ? "🔇" : "🔊";

	return new EmbedBuilder()
		.setTitle(`${icon} Playback Volume`)
		.setDescription(`The playback volume is now **${level}%**.`)
		.setColor(Colors.Blue);
}

export function createAudioFilterEmbed(queue: GuildQueue) {
	const embed = new EmbedBuilder()
		.setTitle("Audio Playback Filters")
		.setDescription(
			queue.node.filters.enabled.length === 0
				? FF_FILTER_CLEAR
				: "**🤘 Enabled audio filters**\n" +
						queue.node.filters.enabled.map((v) => `- ${v}`).join("\n"),
		)
		.setColor(Colors.Blue);

	return embed;
}
