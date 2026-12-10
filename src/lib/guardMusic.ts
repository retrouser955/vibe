import { ChatInputCommandContext } from "commandkit";
import {
	Colors,
	EmbedBuilder,
	MessageFlags,
	SendableChannels,
	VoiceBasedChannel,
} from "discord.js";
import { QueueMetadata } from "./types.ts";
import { player } from "@/createPlayer.ts";
import { emojis } from "@/lib/emojis.ts";
import { GuildQueue } from "discord-player";

type MusicInteraction = ChatInputCommandContext["interaction"];

function replyWithWarning(
	interaction: MusicInteraction,
	title: string,
	description: string,
): Promise<unknown> {
	return interaction.reply({
		embeds: [
			new EmbedBuilder()
				.setTitle(`${emojis.warning} ${title}`)
				.setDescription(description)
				.setColor(Colors.Yellow),
		],
		flags: MessageFlags.Ephemeral,
	});
}

export async function guardMusicCommand<T extends boolean>(
	interaction: MusicInteraction,
	guardQueue?: T,
): Promise<
	| (T extends true
			? {
					channel: VoiceBasedChannel;
					textChannel: SendableChannels;
					queue: GuildQueue;
				}
			: {
					channel: VoiceBasedChannel;
					textChannel: SendableChannels;
					queue?: GuildQueue;
				})
	| undefined
> {
	const member = await interaction.guild!.members.fetch(interaction.member!.user.id);
	const channel = member.voice.channel;

	if (!channel?.joinable) {
		return void replyWithWarning(
			interaction,
			"Cannot join voice channel",
			"Make sure you are in a voice channel and that I have permission to connect and speak.",
		);
	}

	const textChannel = interaction.channel;

	if (!textChannel?.isSendable()) {
		return void replyWithWarning(
			interaction,
			"Missing permissions",
			"I cannot send messages in this channel. Check my Send Messages permission.",
		);
	}

	const queue = player.getQueue<QueueMetadata>(interaction.guildId!);

	if (queue?.node.session && queue.node.session.channelId !== channel.id) {
		return void replyWithWarning(
			interaction,
			"Already playing",
			"I am already playing in another voice channel. Join that channel instead.",
		);
	}

	if (guardQueue && !queue) {
		return void replyWithWarning(
			interaction,
			"No active queue",
			"There are no active queues in this guild. Start one with `/play`.",
		);
	}

	// @ts-expect-error these errors are expected
	return {
		channel,
		textChannel,
		queue,
	};
}
