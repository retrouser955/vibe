import { loadImage, type Image } from "@napi-rs/canvas";
import type { Track } from "discord-player";
import { User } from "discord.js";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants as osConstants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import client from "../app.ts";
import {
	CARD_HEIGHT,
	CARD_WIDTH,
	renderNowPlayingCard,
	type CardContent,
	type CardRequester,
} from "./nowPlayingCard.ts";

const execFileAsync = promisify(execFile);

const FFMPEG = process.env["FFMPEG_PATH"] || "ffmpeg";
const FPS = 12;
/**
 * The source preview loops for about six seconds. Four is enough to read the
 * motion and keeps the encode off the CPU for a shorter window.
 */
const CLIP_SECONDS = 4;
const QUALITY = 85;
export const CARD_SCALE = 2;
const BLUR_WIDTH = 320;
const BLUR_HEIGHT = 180;
const BLUR_SIGMA = 3;
const FETCH_TIMEOUT_MS = 6000;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const CACHE_LIMIT = 6;

export type RenderedImage = {
	buffer: Buffer;
	name: string;
};

const cache = new Map<string, RenderedImage>();

let ffmpegAvailable: boolean | undefined;

function cacheGet(key: string) {
	const hit = cache.get(key);
	if (!hit) return undefined;

	// Refresh recency so the eviction below keeps the tracks actually in use.
	cache.delete(key);
	cache.set(key, hit);
	return hit;
}

function cacheSet(key: string, value: RenderedImage) {
	cache.set(key, value);

	while (cache.size > CACHE_LIMIT) {
		const oldest = cache.keys().next();
		if (oldest.done) break;
		cache.delete(oldest.value);
	}
}

async function fetchBinary(url: string): Promise<Buffer | null> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
		if (!response.ok) return null;

		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.byteLength === 0 || buffer.byteLength > MAX_SOURCE_BYTES) return null;
		return buffer;
	} catch {
		return null;
	}
}

async function loadRemoteImage(url: string | null | undefined): Promise<Image | null> {
	if (!url) return null;

	const buffer = await fetchBinary(url);
	if (!buffer) return null;

	try {
		return await loadImage(buffer);
	} catch {
		return null;
	}
}

async function fetchUser(id: string) {
	const cached = client.users.cache.get(id);
	if (cached) return cached;

	try {
		return await client.users.fetch(id);
	} catch {
		return null;
	}
}

async function resolveRequester(
	track: Track,
): Promise<{ requester: CardRequester; avatar: Image | null } | null> {
	const requested = track.requestedBy;
	if (!requested) return null;

	let name: string | null = null;
	let avatarURL: string | null = null;

	if (requested instanceof User) {
		name = requested.displayName ?? requested.username;
		avatarURL = requested.displayAvatarURL({ extension: "png", size: 256, forceStatic: true });
	} else if (typeof requested === "string") {
		const user = await fetchUser(requested);
		if (user) {
			name = user.displayName ?? user.username;
			avatarURL = user.displayAvatarURL({ extension: "png", size: 256, forceStatic: true });
		}
	} else {
		if (typeof requested.username === "string" && requested.username.length > 0) {
			name = requested.username;
		}

		if (typeof requested.id === "string" && requested.id.length > 0) {
			const user = await fetchUser(requested.id);
			if (user) {
				name = user.displayName ?? user.username;
				avatarURL = user.displayAvatarURL({
					extension: "png",
					size: 256,
					forceStatic: true,
				});
			}
		}
	}

	if (!name) return null;

	const avatar = await loadRemoteImage(avatarURL);
	return { requester: { name, avatarURL }, avatar };
}

async function isFfmpegAvailable() {
	if (ffmpegAvailable !== undefined) return ffmpegAvailable;

	try {
		await execFileAsync(FFMPEG, ["-hide_banner", "-version"], {
			timeout: 5000,
			windowsHide: true,
		});
		ffmpegAvailable = true;
	} catch {
		ffmpegAvailable = false;
	}

	return ffmpegAvailable;
}

function runFfmpeg(args: string[]) {
	return new Promise<void>((resolve, reject) => {
		const child = execFile(
			FFMPEG,
			args,
			{ timeout: 25_000, windowsHide: true, maxBuffer: 1024 * 1024 },
			(error) => {
				if (error) reject(error);
				else resolve();
			},
		);

		if (typeof child.pid === "number") {
			try {
				// Below normal, not idle: audio keeps a large scheduling advantage while
				// the encode still makes progress on a pegged host.
				setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
			} catch {
				// Already exited, or the platform refused; that is not fatal.
			}
		}
	});
}

export async function encodeAnimatedWebp(source: Buffer, cardPng: Buffer): Promise<Buffer> {
	const directory = await mkdtemp(join(tmpdir(), "now-playing-"));

	try {
		const sourcePath = join(directory, "source.webp");
		const cardPath = join(directory, "card.png");
		const outputPath = join(directory, "card.webp");

		await writeFile(sourcePath, source);
		await writeFile(cardPath, cardPng);

		await runFfmpeg([
			"-hide_banner",
			"-loglevel",
			"error",
			"-y",
			"-threads",
			"1",
			"-filter_threads",
			"1",
			"-filter_complex_threads",
			"1",
			"-i",
			sourcePath,
			"-loop",
			"1",
			"-i",
			cardPath,
			"-filter_complex",
			`[0:v]fps=${FPS},` +
				`scale=${BLUR_WIDTH}:${BLUR_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,` +
				`crop=${BLUR_WIDTH}:${BLUR_HEIGHT},` +
				`gblur=sigma=${BLUR_SIGMA},` +
				"eq=brightness=-0.10:saturation=0.95,vignette=PI/8," +
				`scale=${CARD_WIDTH}:${CARD_HEIGHT}:flags=lanczos[bg];` +
				`[1:v]scale=${CARD_WIDTH}:${CARD_HEIGHT}:flags=lanczos[card];` +
				"[bg][card]overlay=0:0:format=auto:shortest=1,format=bgra[out]",
			"-map",
			"[out]",
			"-frames:v",
			String(FPS * CLIP_SECONDS),
			"-c:v",
			"libwebp_anim",
			"-lossless",
			"0",
			"-q:v",
			String(QUALITY),
			// `libwebp_anim` only exposes lossless/preset/quality: compression_level and
			// cr_threshold are accepted but have no effect on this encoder.
			"-preset",
			"drawing",
			"-loop",
			"0",
			"-an",
			"-f",
			"webp",
			outputPath,
		]);

		const result = await readFile(outputPath);
		if (result.byteLength < 1024) throw new Error("ffmpeg returned an empty animation");

		return result;
	} finally {
		await rm(directory, { recursive: true, force: true }).catch(() => undefined);
	}
}

function toContent(track: Track): CardContent {
	return {
		title: track.title,
		author: track.author,
		duration: track.live ? "Live" : track.duration,
	};
}

export async function buildNowPlayingImage(
	track: Track,
	animatedSourceUrl: string,
): Promise<RenderedImage | null> {
	const key = `${track.id}:${requesterKey(track)}`;
	const cached = cacheGet(key);
	if (cached) return cached;

	const [source, thumbnail, requester] = await Promise.all([
		fetchBinary(animatedSourceUrl),
		loadRemoteImage(track.thumbnail),
		resolveRequester(track),
	]);

	if (!source) return null;

	const content = toContent(track);
	const base = {
		content,
		thumbnail,
		requester: requester?.requester,
		requesterAvatar: requester?.avatar,
	};

	let image: RenderedImage;

	if (await isFfmpegAvailable()) {
		try {
			const card = renderNowPlayingCard({ ...base, pixelRatio: CARD_SCALE });
			const buffer = await encodeAnimatedWebp(source, card);
			image = { buffer, name: "now-playing.webp" };
		} catch {
			image = await renderStaticFallback(base, source);
		}
	} else {
		image = await renderStaticFallback(base, source);
	}

	cacheSet(key, image);
	return image;
}

function requesterKey(track: Track) {
	const requested = track.requestedBy;
	if (!requested) return "none";
	if (typeof requested === "string") return requested;
	if (requested instanceof User) return requested.id;
	return typeof requested.id === "string" ? requested.id : "unknown";
}

async function renderStaticFallback(
	base: Parameters<typeof renderNowPlayingCard>[0],
	source: Buffer,
): Promise<RenderedImage> {
	let background: Image | null = null;

	try {
		background = await loadImage(source);
	} catch {
		background = null;
	}

	return { buffer: renderNowPlayingCard({ ...base, background }), name: "now-playing.png" };
}
