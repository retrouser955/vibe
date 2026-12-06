import { ChatInputCommandContext } from "commandkit";
import { ApplicationCommandOptionType, Colors, EmbedBuilder } from "discord.js";
import { player } from "../../createPlayer.ts";
import { QueueMetadata } from "@/lib/types.ts";
import { createMusicEmbed } from "@/lib/embeds.ts";
import { guardMusicCommand } from "@/lib/guardMusic.ts";

$: SlashCommand("Play a track depending on given name")
export default async function play({ interaction }: ChatInputCommandContext) {
  const query = $param(ApplicationCommandOptionType.String, {
    required: true,
    description: "The name of the track you want to play"
  })

  const values = await guardMusicCommand(interaction);
  if (!values) return;

  const { channel, textChannel } = values;

  await interaction.reply(`🔃 | Searching for track \`${query}\``);

  const searchResult = await player.search(query, {
    requestedBy: interaction.user.id
  });

  const pl = searchResult.playlist;

  if (pl) {
    if(pl.tracks.length === 0) return void interaction.editReply({
      content: "",
      embeds: [
        new EmbedBuilder()
          .setDescription("This playlist appears to be empty")
          .setColor(Colors.Red)
      ]
    })
    const tenTracks = pl.tracks.slice(0, 10).map((track, index) =>
      `${index + 1}. [${track.title}](${track.url})`
    ).join("\n");

    const plEmbed = new EmbedBuilder()
      .setTitle("Loading Playlist")
      .setDescription(`**${pl.title}**\n${tenTracks}`)
      .setColor(Colors.Blue)
      .setThumbnail(pl.thumbnail ?? pl.tracks[0]?.thumbnail ?? null);
    
    if(pl.tracks.length > 10) plEmbed.setFooter({ text: `... and ${pl.tracks.length - 10} more` });

    await interaction.editReply({
      content: "",
      embeds: [plEmbed]
    });

    // discord-player accepts the raw `Playlist` object but only queues its
    // first track, so the remaining tracks are added explicitly below.
    const { queue } = await player.play<QueueMetadata>(channel, pl.tracks[0]!, {
      nodeOptions: {
        metadata: {
          channel: textChannel
        }
      }
    });
    
    if (pl.tracks.length > 1) {
      queue.tracks.add(pl.tracks.slice(1));
    }

    plEmbed.setTitle("Loaded playlist");

    await interaction.editReply({
      embeds: [plEmbed]
    });

    return;
  }

  const track = searchResult.tracks.at(0);

  if (!track) {
    return void interaction.editReply("❎ | No track with the matching query found. Please refine your query")
  }

  const displayText = `**[${track.title}](<${track.url}>)**\n` +
    `**Duration**: \`${track.duration}\`\n` +
    `**Artist**: \`${track.author}\``;

  const container = new EmbedBuilder()
    .setTitle("A track is being loaded!")
    .setDescription(displayText)
    .setThumbnail(track.thumbnail)
    .setColor(Colors.Blue);

  await interaction.editReply({
    content: "",
    embeds: [container]
  })

  const result = await player.play<QueueMetadata>(channel, track, {
    nodeOptions: {
      metadata: {
        channel: textChannel
      }
    }
  });

  if (result.playerResult) {
    return void interaction.editReply({
      embeds: [createMusicEmbed(track)],
    })
  }

  return void interaction.editReply({
    embeds: [createMusicEmbed(track, result.queue)]
  })
}