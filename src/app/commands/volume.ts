import { createVolumeEmbed } from "@/lib/embeds.ts";
import { guardMusicCommand } from "@/lib/guardMusic.ts";
import { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType, MessageFlags } from "discord.js";

$: SlashCommand("Set the playback volume.")
export default async function volume({ interaction }: ChatInputCommandContext) {
    const level = $param(ApplicationCommandOptionType.Integer, {
        required: true,
        min_value: 0,
        max_value: 200,
        description: "Volume percentage, from 0 to 200"
    });

    const values = await guardMusicCommand(interaction, true);
    if (!values) return;

    const { queue } = values;

    if (!queue.currentTrack) return void interaction.reply({
        content: "❎ | There are no tracks playing",
        flags: MessageFlags.Ephemeral
    });

    const currentVolume = queue.node.volume;
    if (currentVolume === level) return void interaction.reply({
        content: `❎ | The volume is already set to **${level}%**`,
        flags: MessageFlags.Ephemeral
    });

    await interaction.deferReply();

    const volume = await queue.node.setVolume(level);

    await interaction.followUp({
        embeds: [createVolumeEmbed(volume)]
    });
}
