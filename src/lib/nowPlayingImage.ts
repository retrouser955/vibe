import { loadImage, type Canvas, type Image } from "@napi-rs/canvas";
import type { Track } from "discord-player";
import { User } from "discord.js";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants as osConstants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import client from "../app.ts";
import {
	CARD_HEIGHT,
	CARD_WIDTH,
	renderNowPlayingCardCanvas,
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

async function fetchBinary(url: string, signal?: AbortSignal): Promise<Buffer | null> {
	try {
		const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
		const response = await fetch(url, {
			signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
		});
		if (!response.ok) return null;

		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.byteLength === 0 || buffer.byteLength > MAX_SOURCE_BYTES) return null;
		return buffer;
	} catch {
		return null;
	}
}

async function loadRemoteImage(
	url: string | null | undefined,
	signal?: AbortSignal,
): Promise<Image | null> {
	if (!url) return null;

	const buffer = await fetchBinary(url, signal);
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
	signal?: AbortSignal,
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

	const avatar = await loadRemoteImage(avatarURL, signal);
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

/** A card rendered as straight RGBA pixels, ready for the ffmpeg overlay. */
export type CardFrame = {
	data: Buffer;
	width: number;
	height: number;
};

/**
 * `getImageData` hands back unpremultiplied RGBA, which is exactly what
 * `ffmpeg -pix_fmt rgba` expects. Reading pixels costs ~1 ms; encoding the same
 * frame to PNG costs 50-100x that and blocks the event loop for the whole time.
 */
export function cardFrame(canvas: Canvas): CardFrame {
	const context = canvas.getContext("2d");
	const { data } = context.getImageData(0, 0, canvas.width, canvas.height);

	return {
		data: Buffer.from(data.buffer, data.byteOffset, data.byteLength),
		width: canvas.width,
		height: canvas.height,
	};
}

function runFfmpeg(args: string[], input: Buffer, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("ffmpeg aborted"));
			return;
		}

		const child = spawn(FFMPEG, args, {
			windowsHide: true,
			stdio: ["pipe", "ignore", "pipe"],
		});

		let stderr = "";
		let settled = false;

		const finish = (error?: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			if (error) reject(error);
			else resolve();
		};

		const onAbort = () => {
			child.kill("SIGKILL");
			finish(new Error("ffmpeg aborted"));
		};

		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			finish(new Error("ffmpeg timed out"));
		}, 25_000);

		signal?.addEventListener("abort", onAbort, { once: true });

		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			if (stderr.length < 8192) stderr += chunk;
		});
		child.once("error", (error) => finish(error));
		child.once("close", (code) => {
			if (code === 0) finish();
			else finish(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`));
		});
		child.stdin.on("error", () => undefined);
		child.stdin.end(input);

		// `addEventListener` does not replay an abort that happened between the
		// initial check and here.
		if (signal?.aborted) onAbort();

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

export async function encodeAnimatedWebp(
	source: Buffer,
	card: CardFrame,
	signal?: AbortSignal,
): Promise<Buffer> {
	const directory = await mkdtemp(join(tmpdir(), "now-playing-"));

	try {
		const sourcePath = join(directory, "source.webp");
		const outputPath = join(directory, "card.webp");

		await writeFile(sourcePath, source);

		await runFfmpeg(
			[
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
				"-f",
				"rawvideo",
				"-pixel_format",
				"rgba",
				"-video_size",
				`${card.width}x${card.height}`,
				"-framerate",
				"1",
				"-i",
				"pipe:0",
				"-filter_complex",
				`[0:v]fps=${FPS},` +
					`scale=${BLUR_WIDTH}:${BLUR_HEIGHT}:force_original_aspect_ratio=increase:flags=lanczos,` +
					`crop=${BLUR_WIDTH}:${BLUR_HEIGHT},` +
					`gblur=sigma=${BLUR_SIGMA},` +
					"eq=brightness=-0.10:saturation=0.95,vignette=PI/8," +
					`scale=${CARD_WIDTH}:${CARD_HEIGHT}:flags=lanczos[bg];` +
					// A single raw frame is all the pipe carries, so repeat it with the
					// loop filter instead of the image demuxer's `-loop 1`. The overlay's
					// `shortest=1` ends the output when the animation source runs out.
					`[1:v]loop=loop=-1:size=1:start=0,scale=${CARD_WIDTH}:${CARD_HEIGHT}:flags=lanczos[card];` +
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
			],
			card.data,
			signal,
		);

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

type CardBase = Parameters<typeof renderNowPlayingCardCanvas>[0];

// ffmpeg is the only CPU-heavy part left. Running one encode at a time keeps a
// burst of guilds from stacking processes on a small host; audio stays smooth
// and the queued cards still finish in order.
let encodeChain: Promise<unknown> = Promise.resolve();

function withEncodeSlot<T>(job: () => Promise<T>): Promise<T> {
	const result = encodeChain.then(job, job);
	encodeChain = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

export function buildNowPlayingImage(
	track: Track,
	animatedSourceUrl: string,
	signal?: AbortSignal,
): Promise<RenderedImage | null> {
	const key = `${track.id}:${requesterKey(track)}`;

	const cached = cacheGet(key);
	if (cached) return Promise.resolve(cached);

	return renderNowPlayingImage(key, track, animatedSourceUrl, signal);
}

async function renderNowPlayingImage(
	key: string,
	track: Track,
	animatedSourceUrl: string,
	signal?: AbortSignal,
): Promise<RenderedImage | null> {
	const [source, thumbnail, requester] = await Promise.all([
		fetchBinary(animatedSourceUrl, signal),
		loadRemoteImage(track.thumbnail, signal),
		resolveRequester(track, signal),
	]);

	if (signal?.aborted || !source) return null;

	const content = toContent(track);
	const base: CardBase = {
		content,
		thumbnail,
		requester: requester?.requester,
		requesterAvatar: requester?.avatar,
	};

	let image: RenderedImage | null;

	if (await isFfmpegAvailable()) {
		try {
			image = await withEncodeSlot(async () => {
				if (signal?.aborted) return null;

				// Another guild may have finished the same card while this job
				// waited for the encode slot.
				const cached = cacheGet(key);
				if (cached) return cached;

				const frame = cardFrame(
					renderNowPlayingCardCanvas({ ...base, pixelRatio: CARD_SCALE }),
				);
				if (signal?.aborted) return null;

				const buffer = await encodeAnimatedWebp(source, frame, signal);
				return { buffer, name: "now-playing.webp" };
			});
		} catch {
			if (signal?.aborted) return null;
			image = await renderStaticFallback(base, source);
		}
	} else {
		image = await renderStaticFallback(base, source);
	}

	if (!image) return null;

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

async function renderStaticFallback(base: CardBase, source: Buffer): Promise<RenderedImage> {
	let background: Image | null = null;

	try {
		background = await loadImage(source);
	} catch {
		background = null;
	}

	const canvas = renderNowPlayingCardCanvas({ ...base, background });

	// The fallback background is opaque, so JPEG encodes in a fraction of the
	// time PNG needs. Without one the frame must keep its transparency.
	if (!background) return { buffer: canvas.toBuffer("image/png"), name: "now-playing.png" };
	return { buffer: canvas.toBuffer("image/jpeg", 90), name: "now-playing.jpg" };
}
