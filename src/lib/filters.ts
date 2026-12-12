import { AudioFilter } from "discord-player";
import type { GuildQueue } from "discord-player";
import { io } from "@/server/socket.ts";

export const FFMPEG_AUDIO_FILTERS = {
	Surround: ["apulsator=hz=0.09"],

	// Full-band 8D: one slow sine pan over the whole mix, with a crossed early
	// reflection and a short tail so the far ear keeps content. level_out
	// compensates apulsator's 1 - amount/2 average gain; the limiter only
	// catches peaks.
	"8D": [
		"aformat=channel_layouts=stereo," +
			"asplit=2[d8_dry][d8_fx];" +
			"[d8_fx]apulsator=mode=sine:hz=0.12:amount=1.0:level_out=2.0[d8_pan];" +
			"[d8_pan]asplit=2[d8_direct][d8_ref];" +
			"[d8_ref]adelay=19|27,pan=stereo|c0=c1|c1=c0,volume=0.35[d8_refo];" +
			"[d8_direct][d8_refo]amix=inputs=2:normalize=0[d8_wide];" +
			"[d8_wide]aecho=0.85:0.9:70|140:0.2|0.1[d8_space];" +
			"[d8_dry][d8_space]amix=inputs=2:weights=0.08 0.92:normalize=0",
		"highpass=f=25",
		"crossfeed=strength=0.1",
		"bass=g=1:f=90:w=0.6",
		"alimiter=limit=0.95:level=0:release=80",
	],

	// Three-band auto-pan on one 0.1 Hz sine LFO: the bass holds back while the
	// mids and air swing almost hard, so the image travels without emptying an
	// ear. Cross-channel early reflections fill the opposite ear and a short
	// multi-tap tail adds the room. apulsator averages 1 - amount/2 gain, so
	// level_out restores each band before the mix; the limiter (level=0, no
	// auto-level) only catches peaks.
	"16D": [
		"aformat=channel_layouts=stereo," +
			"asplit=2[d16_dry][d16_fx];" +
			"[d16_fx]acrossover=split=200 3000:order=4th[d16_lo][d16_mid][d16_hi];" +
			"[d16_lo]apulsator=mode=sine:hz=0.1:amount=0.8:level_out=1.67[d16_lo2];" +
			"[d16_mid]apulsator=mode=sine:hz=0.1:amount=0.9:level_out=1.82[d16_mid2];" +
			"[d16_hi]apulsator=mode=sine:hz=0.1:amount=1.0:level_out=2.0[d16_hi2];" +
			"[d16_lo2][d16_mid2][d16_hi2]amix=inputs=3:normalize=0[d16_pan];" +
			"[d16_pan]asplit=3[d16_direct][d16_ref1][d16_ref2];" +
			"[d16_ref1]adelay=17|23,pan=stereo|c0=c1|c1=c0,volume=0.35[d16_ref1o];" +
			"[d16_ref2]adelay=41|53,pan=stereo|c0=c1|c1=c0,volume=0.2[d16_ref2o];" +
			"[d16_direct][d16_ref1o][d16_ref2o]amix=inputs=3:normalize=0[d16_wide];" +
			"[d16_wide]aecho=0.85:0.9:60|130|220:0.24|0.15|0.07[d16_space];" +
			"[d16_dry][d16_space]amix=inputs=2:weights=0.08 0.92:normalize=0",
		"highpass=f=25",
		"bass=g=2:f=90:w=0.6",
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
