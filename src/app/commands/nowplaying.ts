import { createMusicEmbed } from "@/lib/embeds.ts";
import { emojis, progressBar } from "@/lib/emojis.ts";
import { guardMusicCommand } from "@/lib/guardMusic.ts";
import { ChatInputCommandContext } from "commandkit";
import { MessageFlags } from "discord.js";

$: SlashCommand("Check what song is playing right now");
export default async function nowplaying({ interaction }: ChatInputCommandContext) {
	const values = await guardMusicCommand(interaction, true);
	if (!values) return;

	const { queue } = values;
	const track = queue.currentTrack;

	if (!track)
		return void interaction.reply({
			content: `${emojis.error} | There are no tracks playing`,
			flags: MessageFlags.Ephemeral,
		});

	await interaction.deferReply();
	const embed = createMusicEmbed(track, undefined, `${emojis.nowplaying} Now Playing.`);

	const bar = queue.node.createProgressBar({
		leftChar: progressBar.filled,
		rightChar: progressBar.empty,
		indicator: progressBar.indicator,
		length: 10,
		timecodes: false,
	});
	const stamp = queue.node.getTimestamp()!;

	embed.setDescription(
		`${embed.data.description}\n**\`${stamp.current.label}\` [**${bar}**] \`${stamp.total.label}\`**`,
	);

	await interaction.followUp({
		embeds: [embed],
	});
}
