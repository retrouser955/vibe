import type { DiscordPlayer, LyricsResult, Track } from "discord-player";
import { normalizeName, normalizeTitle } from "./utils.ts";

type LyricsTarget = Pick<Track, "title" | "author" | "durationMS" | "live">;

type ProviderMetadata = {
	trackName?: string;
	artistName?: string;
	duration?: number;
	instrumental?: boolean;
};

const LYRICS_TAIL_MS = 15_000;
const ARTIST_SEPARATOR = /\s*(?:,|&|;|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\sx\s)\s*/i;

function readMetadata(metadata: LyricsResult["metadata"]): ProviderMetadata {
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};

	const value = metadata as Record<string, unknown>;
	return {
		trackName: typeof value.trackName === "string" ? value.trackName : undefined,
		artistName: typeof value.artistName === "string" ? value.artistName : undefined,
		duration:
			typeof value.duration === "number" &&
			Number.isFinite(value.duration) &&
			value.duration > 0
				? value.duration
				: undefined,
		instrumental: value.instrumental === true,
	};
}

function splitArtists(value: string) {
	return value
		.split(ARTIST_SEPARATOR)
		.map((artist) => normalizeName(artist))
		.filter((artist) => artist.length > 0);
}

function artistSimilarity(target: string, candidate: string) {
	const targetArtists = splitArtists(target);
	const candidateArtists = splitArtists(candidate);
	if (targetArtists.length === 0 || candidateArtists.length === 0) return 0;

	if (targetArtists.some((artist) => candidateArtists.includes(artist))) return 1;

	return targetArtists.some((artist) =>
		candidateArtists.some((other) => artist.includes(other) || other.includes(artist)),
	)
		? 0.6
		: 0;
}

function titleTokens(value: string) {
	return new Set(
		normalizeTitle(value)
			.split(" ")
			.filter((token) => token.length > 1),
	);
}

function titleSimilarity(target: string, candidate: string) {
	const normalizedTarget = normalizeTitle(target);
	const normalizedCandidate = normalizeTitle(candidate);
	if (!normalizedTarget || !normalizedCandidate) return 0;
	if (normalizedTarget === normalizedCandidate) return 1;

	const targetTokens = titleTokens(target);
	const candidateTokens = titleTokens(candidate);
	if (targetTokens.size === 0 || candidateTokens.size === 0) return 0;

	let shared = 0;
	for (const token of targetTokens) {
		if (candidateTokens.has(token)) shared += 1;
	}

	const overlap = shared / Math.max(targetTokens.size, candidateTokens.size);
	if (
		normalizedCandidate.includes(normalizedTarget) ||
		normalizedTarget.includes(normalizedCandidate)
	) {
		return Math.max(overlap, 0.8);
	}

	return overlap;
}

function estimatedDurationMS(result: LyricsResult) {
	const metadata = readMetadata(result.metadata);
	if (metadata.duration) return metadata.duration * 1000;
	if (!result.synced.available) return undefined;

	const lastLine = result.synced.lines.at(-1);
	if (!lastLine) return undefined;
	return lastLine.timestampMs + LYRICS_TAIL_MS;
}

function scoreLyrics(result: LyricsResult, track: LyricsTarget) {
	if (!result.plain.available && !result.synced.available) return undefined;

	const metadata = readMetadata(result.metadata);
	const titleMatch =
		metadata.trackName === undefined
			? undefined
			: titleSimilarity(track.title, metadata.trackName);
	const artistMatch =
		metadata.artistName === undefined
			? undefined
			: artistSimilarity(track.author, metadata.artistName);

	// Reject a record that clearly belongs to another song so a stale synced
	// result cannot beat a correct plain result.
	if (
		titleMatch !== undefined &&
		artistMatch !== undefined &&
		titleMatch < 0.3 &&
		artistMatch < 0.5
	) {
		return undefined;
	}

	let score = 0;
	if (titleMatch !== undefined) score += titleMatch * 2.5;
	if (artistMatch !== undefined) score += artistMatch * 2;
	if (metadata.instrumental) score -= 4;

	if (result.synced.available && result.synced.lines.length > 0) {
		// Synced lyrics drive the dashboard highlight and Socket.IO updates, so
		// they outrank an otherwise comparable plain-text record.
		score += 1.5;

		const duration = track.durationMS;
		const estimate = estimatedDurationMS(result);
		if (!track.live && estimate !== undefined && Number.isFinite(duration) && duration > 0) {
			const delta = Math.abs(duration - estimate);
			// +1.5 for an exact duration, -1.5 when the record is two minutes off.
			score += 1.5 - (3 * Math.min(delta, 120_000)) / 120_000;
		}
	}

	return score;
}

export function pickBestLyrics(
	results: readonly LyricsResult[],
	track: LyricsTarget,
): LyricsResult | undefined {
	let best: { result: LyricsResult; score: number } | undefined;

	for (const result of results) {
		const score = scoreLyrics(result, track);
		if (score === undefined) continue;
		if (!best || score > best.score) best = { result, score };
	}

	if (best) return best.result;
	
	return results.find((result) => result.plain.available || result.synced.available);
}

export async function searchBestLyrics(
	player: Pick<DiscordPlayer, "lyrics">,
	track: Track,
): Promise<LyricsResult | undefined> {
	return pickBestLyrics(await player.lyrics.search(track), track);
}
