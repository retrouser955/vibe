import { readFileSync } from "node:fs";
import { join } from "node:path";

const SAFE_EMOJIS = {
	play: "▶️",
	pause: "⏸️",
	skip: "⏭️",
	previous: "⏮️",
	stop: "⏹️",
	queue: "📋",
	nowplaying: "🎵",
	lyrics: "📝",
	volume: "🔊",
	mute: "🔇",
	filter: "🎧",
	search: "🔍",
	web: "🌐",
	activity: "✨",
	status: "📊",
	music: "🎶",
	success: "✅",
	error: "❎",
	warning: "⚠️",
	info: "ℹ️",
} as const;

const SAFE_PROGRESS_BAR = {
	empty: "▱",
	filled: "▰",
	indicator: "🔘",
} as const;

export type EmojiName = keyof typeof SAFE_EMOJIS;
export type ProgressBarPart = keyof typeof SAFE_PROGRESS_BAR;

type EmojiConfig = {
	emojis?: Record<string, unknown>;
	progressBar?: Record<string, unknown>;
};

const CONFIG_PATH = join(process.cwd(), "assets", "emojis", "config.json");

function readConfig(): EmojiConfig {
	try {
		const parsed: unknown = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
		return parsed && typeof parsed === "object" ? (parsed as EmojiConfig) : {};
	} catch {
		return {};
	}
}

/** Accepts any non-empty string, so both Unicode and `<:name:id>` tags work. */
function pick(source: unknown, name: string, fallback: string) {
	if (!source || typeof source !== "object") return fallback;

	const value = (source as Record<string, unknown>)[name];
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

const config = readConfig();

/** Resolved emoji for every name in the pack. */
export const emojis = Object.fromEntries(
	(Object.keys(SAFE_EMOJIS) as EmojiName[]).map((name) => [
		name,
		pick(config.emojis, name, SAFE_EMOJIS[name]),
	]),
) as Record<EmojiName, string>;

/** Pieces of the `/nowplaying` progress bar. */
export const progressBar = Object.fromEntries(
	(Object.keys(SAFE_PROGRESS_BAR) as ProgressBarPart[]).map((part) => [
		part,
		pick(config.progressBar, part, SAFE_PROGRESS_BAR[part]),
	]),
) as Record<ProgressBarPart, string>;
