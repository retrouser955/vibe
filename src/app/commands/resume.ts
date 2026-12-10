import { createMusicEmbed } from "@/lib/embeds.ts";
import { emojis } from "@/lib/emojis.ts";
import { guardMusicCommand } from "@/lib/guardMusic.ts";
import { ChatInputCommandContext } from "commandkit";
import { MessageFlags } from "discord.js";

$: SlashCommand("Resume the current playback.");
export default async function resume({ interaction }: ChatInputCommandContext) {
	const values = await guardMusicCommand(interaction, true);
	if (!values) return;

	const { queue } = values;
	const track = queue.currentTrack;

	if (!track)
		return void interaction.reply({
			content: `${emojis.error} | There are no tracks playing`,
			flags: MessageFlags.Ephemeral,
		});

	if (!queue.node.isPaused())
		return void interaction.reply({
			content: `${emojis.warning} | The queue is not paused`,
			flags: MessageFlags.Ephemeral,
		});

	await interaction.deferReply();

	await queue.node.resume();

	await interaction.followUp({
		embeds: [createMusicEmbed(track, undefined, `${emojis.play} Resumed the current track.`)],
	});
}
