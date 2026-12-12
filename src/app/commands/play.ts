import { ChatInputCommandContext, Logger } from "commandkit";
import { ApplicationCommandOptionType, Colors, EmbedBuilder } from "discord.js";
import { player } from "../../createPlayer.ts";
import { QueueMetadata } from "@/lib/types.ts";
import { createMusicEmbed } from "@/lib/embeds.ts";
import { emojis } from "@/lib/emojis.ts";
import { guardMusicCommand } from "@/lib/guardMusic.ts";
import { withVoiceConnectRetry } from "@/lib/voiceRetry.ts";
import { TrackRequester } from "discord-player";

$: SlashCommand("Play a track depending on given name");
export default async function play({ interaction }: ChatInputCommandContext) {
	const query = $param(ApplicationCommandOptionType.String, {
		required: true,
		description: "The name of the track you want to play",
		autocomplete: async ({ interaction: autocompleteInteraction }) => {
			try {
				const prompt = autocompleteInteraction.options.getString("query", true).trim();

				if (prompt.length < 3) return [];

				const values = await player.search(prompt);

				return values.tracks
					.flatMap((track) => {
						const author = track.author?.split(",")[0]?.trim();
						const title = track.title?.trim();

						if (!author || !title || !track.url) return [];

						const name = `${author} — ${title}`;

						if (name.length > 100 || track.url.length > 100) return [];

						return [{ name, value: track.url }];
					})
					.slice(0, 25);
			} catch {
				return [];
			}
		},
	});

	const values = await guardMusicCommand(interaction);
	if (!values) return;

	const { channel, textChannel } = values;

	async function startPlayback<T>(run: () => Promise<T>): Promise<T | undefined> {
		try {
			return await withVoiceConnectRetry(run);
		} catch (error) {
			Logger.error(`Playback could not start: ${error}`);

			try {
				await player.deleteQueue(channel.guildId);
			} catch (cleanupError) {
				Logger.error(`Could not delete the failed queue: ${cleanupError}`);
			}

			return undefined;
		}
	}

	function replyVoiceFailure() {
		return interaction.editReply({
			content: "",
			embeds: [
				new EmbedBuilder()
					.setColor(Colors.Red)
					.setDescription(
						`${emojis.error} Could not connect to the voice channel. Please try again in a moment.`,
					),
			],
		});
	}

	await interaction.reply(`${emojis.search} | Searching for track \`${query}\``);

	const searchResult = await player.search(query, {
		// safe. discord-player just assigns it anyways
		requestedBy: interaction.user as unknown as TrackRequester,
	});

	const pl = searchResult.playlist;

	if (pl) {
		if (pl.tracks.length === 0)
			return void interaction.editReply({
				content: "",
				embeds: [
					new EmbedBuilder()
						.setDescription(`${emojis.error} This playlist appears to be empty`)
						.setColor(Colors.Red),
				],
			});
		const tenTracks = pl.tracks
			.slice(0, 10)
			.map((track, index) => `${index + 1}. [${track.title}](${track.url})`)
			.join("\n");

		const plEmbed = new EmbedBuilder()
			.setTitle(`${emojis.queue} Loading Playlist`)
			.setDescription(`**${pl.title}**\n${tenTracks}`)
			.setColor(Colors.Blue)
			.setThumbnail(pl.thumbnail ?? pl.tracks[0]?.thumbnail ?? null);

		if (pl.tracks.length > 10)
			plEmbed.setFooter({ text: `... and ${pl.tracks.length - 10} more` });

		await interaction.editReply({
			content: "",
			embeds: [plEmbed],
		});

		// discord-player accepts the raw `Playlist` object but only queues its
		// first track, so the remaining tracks are added explicitly below.
		const started = await startPlayback(() =>
			player.play<QueueMetadata>(channel, pl.tracks[0]!, {
				nodeOptions: {
					metadata: {
						channel: textChannel,
					},
				},
			}),
		);
		if (!started) return void replyVoiceFailure();

		const { queue } = started;

		if (pl.tracks.length > 1) {
			queue.tracks.add(pl.tracks.slice(1));
		}

		plEmbed.setTitle(`${emojis.success} Loaded playlist`);

		await interaction.editReply({
			embeds: [plEmbed],
		});

		return;
	}

	const track = searchResult.tracks.at(0);

	if (!track) {
		return void interaction.editReply(
			`${emojis.error} | No track with the matching query found. Please refine your query`,
		);
	}

	const displayText =
		`**[${track.title}](<${track.url}>)**\n` +
		`**Duration**: \`${track.duration}\`\n` +
		`**Artist**: \`${track.author}\``;

	const container = new EmbedBuilder()
		.setTitle(`${emojis.music} A track is being loaded!`)
		.setDescription(displayText)
		.setThumbnail(track.thumbnail)
		.setColor(Colors.Blue);

	await interaction.editReply({
		content: "",
		embeds: [container],
	});

	const result = await startPlayback(() =>
		player.play<QueueMetadata>(channel, track, {
			nodeOptions: {
				metadata: {
					channel: textChannel,
				},
			},
		}),
	);
	if (!result) return void replyVoiceFailure();

	if (result.playerResult) {
		return void interaction.editReply({
			embeds: [createMusicEmbed(track)],
		});
	}

	return void interaction.editReply({
		embeds: [createMusicEmbed(track, result.queue)],
	});
}
