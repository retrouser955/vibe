import { getInnertube, getVideoId } from "discord-player-youtubei";
import { YTNodes } from "youtubei.js";

type CandidateVideo = {
	video_id: string;
	title?: { text?: string } | null;
	author?: { name?: string; is_verified?: boolean; is_verified_artist?: boolean } | null;
	duration?: { seconds?: number };
	rich_thumbnail?: unknown;
};

export type ThumbnailQuery = {
	title: string;
	author: string;
	videoId?: string;
	durationMS?: number;
	live?: boolean;
	term?: string;
};

const YOUTUBE_ID = /^[\w-]{11}$/;
const OFFICIAL_VIDEO = /\bofficial\s+(?:music\s+)?video\b|\bmusic\s+video\b/;
const OFFICIAL_AUDIO = /\bofficial\s+audio\b|\baudio\s+only\b|\blyric\s+video\b/;
const NOISE =
	/\b(?:reaction|reacts|cover|karaoke|instrumental|nightcore|slowed|reverb|sped\s?up|8d|remix|mashup|tutorial|parody|unofficial|lyrics)\b/;

function extractThumbnail(rich: unknown): string | undefined {
	if (!Array.isArray(rich)) return undefined;

	let best: { url: string; width: number } | undefined;

	for (const entry of rich) {
		if (!entry || typeof entry !== "object") continue;

		const { url, width } = entry as { url?: unknown; width?: unknown };
		if (typeof url !== "string" || url.length === 0) continue;

		const size = typeof width === "number" ? width : 0;
		if (!best || size > best.width) best = { url, width: size };
	}

	return best?.url;
}

export function normalizeName(value: string) {
	return value
		.toLowerCase()
		.replace(/vevo$/, "")
		.replace(/\s*-\s*topic$/, "")
		.replace(/\bofficial\b/g, "")
		.replace(/[^a-z0-9]+/g, "");
}

export function normalizeTitle(value: string) {
	return value
		.toLowerCase()
		.replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
		.replace(/\b(?:feat|ft|featuring)\b.*$/, " ")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

function tokens(value: string) {
	return value.split(" ").filter((token) => token.length > 1);
}

function titleOverlap(trackTokens: ReadonlySet<string>, candidate: string) {
	if (trackTokens.size === 0) return 0;

	const candidateTokens = new Set(tokens(normalizeTitle(candidate)));
	if (candidateTokens.size === 0) return 0;

	let shared = 0;
	for (const token of trackTokens) {
		if (candidateTokens.has(token)) shared += 1;
	}

	return shared / trackTokens.size;
}

export function pickBestVideo<T extends CandidateVideo>(
	candidates: readonly T[],
	target: Pick<ThumbnailQuery, "title" | "author" | "durationMS" | "live">,
): T | undefined {
	const artist = normalizeName(target.author.split(",")[0] ?? "");
	const trackTokens = new Set(tokens(normalizeTitle(target.title)));

	let best: { video: T; score: number } | undefined;

	for (const video of candidates) {
		if (!extractThumbnail(video.rich_thumbnail)) continue;

		const title = video.title?.text ?? "";
		const normalizedTitle = title.toLowerCase();
		const channel = normalizeName(video.author?.name ?? "");

		let score = 0;

		if (artist && channel) {
			if (channel === artist) score += 3;
			else if (channel.includes(artist) || artist.includes(channel)) score += 1;
		}

		if (video.author?.is_verified || video.author?.is_verified_artist) score += 2;

		if (OFFICIAL_VIDEO.test(normalizedTitle)) score += 2;
		else if (OFFICIAL_AUDIO.test(normalizedTitle)) score += 1;

		score += 3 * titleOverlap(trackTokens, title);

		if (NOISE.test(normalizedTitle)) score -= 5;
		if (!target.live && /\blive\b/.test(normalizedTitle)) score -= 2;

		const seconds = video.duration?.seconds ?? 0;
		if (!target.live && target.durationMS && seconds > 0) {
			const delta = Math.abs(seconds * 1000 - target.durationMS);
			if (delta <= 15_000) score += 1;
			else if (delta > 120_000) score -= 1;
		}

		if (!best || score > best.score) best = { video, score };
	}

	return best && best.score > 0 ? best.video : undefined;
}

export function getYouTubeVideoId(track: { id?: string; url?: string }) {
	if (track.url) {
		try {
			const id = getVideoId(track.url);
			if (YOUTUBE_ID.test(id)) return id;
		} catch {
			// Not a link the extractor recognises: Spotify, shorts, http, or a bare id.
		}
	}

	if (track.id && YOUTUBE_ID.test(track.id)) return track.id;
	return undefined;
}

export async function getVideoAnimatedThumbnail(
	query: ThumbnailQuery,
): Promise<string | undefined> {
	// {} does nothing if youtubei is registered internally. it bypasses the extractor cookie is not defined error
	// TODO: fix upstream on discord-player-youtubei
	const tube = await getInnertube({});
	const results = await tube.search(query.term ?? `${query.title} by ${query.author}`, {
		type: "video",
	});

	const videos = results.videos.filterType(YTNodes.Video, YTNodes.CompactVideo);

	if (query.videoId) {
		const exact = videos.find((video) => video.video_id === query.videoId);
		const url = extractThumbnail(exact?.rich_thumbnail);
		if (url) return url;
	}

	return extractThumbnail(pickBestVideo(videos, query)?.rich_thumbnail);
}
