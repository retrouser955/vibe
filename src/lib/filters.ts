import { AudioFilter } from "discord-player";
import type { GuildQueue } from "discord-player";
import { io } from "@/server/socket.ts";

export const FFMPEG_AUDIO_FILTERS = {
	Surround: ["apulsator=hz=0.09"],

	"8D": [
		"apulsator=mode=sine:hz=0.125:amount=0.6",
		"crossfeed=strength=0.4",
		"aecho=0.9:0.9:40|70:0.15|0.1",
	],

	// Three-band auto-pan blended 65/35 with the dry signal. apulsator averages
	// 1 - amount/2 gain, so level_out restores each band before the mix; the
	// limiter (level=0, no auto-level) only catches stack-induced peaks.
	"16D": [
		"aformat=channel_layouts=stereo," +
			"asplit=2[d16_dry][d16_fx];" +
			"[d16_fx]acrossover=split=200 3000:order=4th[d16_lo][d16_mid][d16_hi];" +
			"[d16_lo]apulsator=mode=triangle:hz=0.04:amount=0.2:level_out=1.11[d16_lo2];" +
			"[d16_mid]apulsator=mode=triangle:hz=0.09:amount=0.7:level_out=1.54[d16_mid2];" +
			"[d16_hi]apulsator=mode=triangle:hz=0.15:amount=0.8:level_out=1.67[d16_hi2];" +
			"[d16_lo2][d16_mid2][d16_hi2]amix=inputs=3:normalize=0[d16_wet];" +
			"[d16_dry][d16_wet]amix=inputs=2:weights=0.65 0.35:normalize=0",
		"highpass=f=25",
		"bass=g=2:f=90:w=0.6",
		"volume=1.3",
		"alimiter=limit=0.95:level=0:release=80",
	],

	Vaporwave: ["asetrate=38400", "aresample=48000", "aecho=0.8:0.88:60:0.4"],

	Nightcore: ["asetrate=60000", "aresample=48000"],

	LoFi: ["asetrate=43200", "aresample=48000", "extrastereo=m=2.5:c=disabled"],

	Underwater: ["lowpass=f=600", "aecho=0.8:0.7:40:0.5"],
} as const;

for (const [name, graph] of Object.entries(FFMPEG_AUDIO_FILTERS)) {
	AudioFilter.define(name, graph.join(","));
}

/** Names of every filter preset this bot registers. */
export const FFMPEG_AUDIO_FILTER_NAMES = Object.keys(FFMPEG_AUDIO_FILTERS);

/** Sentinel used by the filter endpoints to disable every filter. */
export const FILTERS_OFF = "Off";

/** Whether a value names one of the registered filter presets. */
export function isFFmpegAudioFilter(value: unknown): value is string {
	return typeof value === "string" && FFMPEG_AUDIO_FILTER_NAMES.includes(value);
}

/** Enabled preset names for a queue, in application order. */
export function getEnabledAudioFilters(queue: GuildQueue): string[] {
	return [...queue.node.filters.enabled];
}

/** Broadcast a queue's filter state to the dashboard clients in its guild. */
export function emitAudioFilters(queue: GuildQueue) {
	io.to(`guild:${queue.guildId}`).emit("audioFiltersUpdate", {
		filtersEnabled: getEnabledAudioFilters(queue),
	});
}
