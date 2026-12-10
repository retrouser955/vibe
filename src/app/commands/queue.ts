import { guardMusicCommand } from "@/lib/guardMusic.ts";
import { emojis } from "@/lib/emojis.ts";
import { ChatInputCommandContext } from "commandkit";
import { Colors, EmbedBuilder, MessageFlags } from "discord.js";

$: SlashCommand("List the current queue");
export default async function queue({ interaction }: ChatInputCommandContext) {
	const values = await guardMusicCommand(interaction, true);
	if (!values) return;
	const { queue } = values;

	const upcoming = queue.tracks.toArray();

	if (upcoming.length === 0) {
		return interaction.reply({
			embeds: [
				new EmbedBuilder()
					.setDescription(`${emojis.warning} | The queue is now empty.`)
					.setColor(Colors.Red),
			],
			flags: MessageFlags.Ephemeral,
		});
	}

	const lines = upcoming
		.slice(0, 10)
		.map((track, index) => `${index + 1}. [${track.title}](${track.url})`);

	await interaction.deferReply();

	const embed = new EmbedBuilder()
		.setTitle(`${emojis.queue} Queue: ${interaction.guild?.name}`)
		.setDescription(lines.join("\n"))
		.setColor(Colors.Blue)
		.setThumbnail(upcoming[0]?.thumbnail ?? null);

	if (upcoming.length > 10) embed.setFooter({ text: `... and ${upcoming.length - 10} more` });

	await interaction.followUp({
		embeds: [embed],
	});
}
