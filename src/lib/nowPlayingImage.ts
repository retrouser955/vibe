import { loadImage, type Canvas, type Image } from "@napi-rs/canvas";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { constants as osConstants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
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
const DISCORD_API = "https://discord.com/api/v10";

export type RenderedImage = {
	buffer: Buffer;
	name: string;
};

/**
 * Everything the worker needs to draw the card and edit the message. The
 * message id travels with the job, and the encoded image never crosses back to
 * the main thread: the worker uploads it itself.
 */
export type NowPlayingCardJob = {
	id: string;
	messageId: string;
	channelId: string;
	key: string;
	sourceUrl: string;
	thumbnailUrl: string | null;
	color: number;
	content: CardContent;
	requester: (CardRequester & { id?: string | null }) | null;
};

type WorkerRequest = { type: "card"; job: NowPlayingCardJob } | { type: "cancel"; id: string };

type WorkerResponse =
	| { type: "done"; id: string; edited: boolean }
	| { type: "failed"; id: string; error: string };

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
 * frame to PNG costs 50-100x that and blocks the thread for the whole time.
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

type CardBase = Parameters<typeof renderNowPlayingCardCanvas>[0];

async function renderNowPlayingImage(
	job: NowPlayingCardJob,
	signal?: AbortSignal,
): Promise<RenderedImage | null> {
	const cached = cacheGet(job.key);
	if (cached) return cached;

	const [source, thumbnail, avatar] = await Promise.all([
		fetchBinary(job.sourceUrl, signal),
		loadRemoteImage(job.thumbnailUrl, signal),
		loadRemoteImage(job.requester?.avatarURL ?? null, signal),
	]);

	if (signal?.aborted || !source) return null;

	const base: CardBase = {
		content: job.content,
		thumbnail,
		requester: job.requester
			? { name: job.requester.name, avatarURL: job.requester.avatarURL }
			: null,
		requesterAvatar: avatar,
	};

	let image: RenderedImage | null;

	if (await isFfmpegAvailable()) {
		try {
			// Another job may have rendered the same card while this one waited.
			const cachedNow = cacheGet(job.key);
			if (cachedNow) return cachedNow;

			const frame = cardFrame(
				renderNowPlayingCardCanvas({ ...base, pixelRatio: CARD_SCALE }),
			);
			if (signal?.aborted) return null;

			const buffer = await encodeAnimatedWebp(source, frame, signal);
			image = { buffer, name: "now-playing.webp" };
		} catch {
			if (signal?.aborted) return null;
			image = await renderStaticFallback(base, source);
		}
	} else {
		image = await renderStaticFallback(base, source);
	}

	if (!image) return null;

	cacheSet(job.key, image);
	return image;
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

function mimeType(name: string) {
	switch (name.slice(name.lastIndexOf("."))) {
		case ".webp":
			return "image/webp";
		case ".jpg":
		case ".jpeg":
			return "image/jpeg";
		default:
			return "image/png";
	}
}

async function editMessage(
	job: NowPlayingCardJob,
	image: RenderedImage,
	token: string,
	signal: AbortSignal,
) {
	const form = new FormData();
	form.append(
		"payload_json",
		JSON.stringify({
			embeds: [{ color: job.color, image: { url: `attachment://${image.name}` } }],
			attachments: [{ id: "0" }],
		}),
	);
	form.append(
		"files[0]",
		new Blob([new Uint8Array(image.buffer)], { type: mimeType(image.name) }),
		image.name,
	);

	const response = await fetch(
		`${DISCORD_API}/channels/${job.channelId}/messages/${job.messageId}`,
		{
			method: "PATCH",
			headers: { Authorization: `Bot ${token}` },
			body: form,
			signal,
		},
	);

	if (response.status === 404) return false;

	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		throw new Error(
			`Discord rejected the card edit (${response.status}): ${detail.slice(0, 300)}`,
		);
	}

	return true;
}

function runCardWorker(token: string | undefined) {
	const port = parentPort;
	if (!port) return;

	const queue: NowPlayingCardJob[] = [];
	const controllers = new Map<string, AbortController>();
	let draining = false;

	const reply = (message: WorkerResponse) => port.postMessage(message);

	async function drain() {
		if (draining) return;
		draining = true;

		try {
			while (queue.length > 0) {
				const job = queue.shift()!;
				const controller = new AbortController();
				controllers.set(job.id, controller);

				try {
					const image = await renderNowPlayingImage(job, controller.signal);
					if (!image || controller.signal.aborted) {
						reply({ type: "done", id: job.id, edited: false });
						continue;
					}

					if (!token) throw new Error("TOKEN is not set for the card worker");

					const edited = await editMessage(job, image, token, controller.signal);
					reply({ type: "done", id: job.id, edited });
				} catch (error) {
					if (controller.signal.aborted) {
						reply({ type: "done", id: job.id, edited: false });
					} else {
						reply({ type: "failed", id: job.id, error: String(error) });
					}
				} finally {
					controllers.delete(job.id);
				}
			}
		} finally {
			draining = false;
		}
	}

	port.on("message", (message: WorkerRequest) => {
		if (message.type === "card") {
			queue.push(message.job);
			void drain();
			return;
		}

		const controller = controllers.get(message.id);
		if (controller) {
			controller.abort();
			return;
		}

		const index = queue.findIndex((job) => job.id === message.id);
		if (index !== -1) {
			queue.splice(index, 1);
			reply({ type: "done", id: message.id, edited: false });
		}
	});
}

if (!isMainThread) {
	const data = workerData as { token?: string } | undefined;
	runCardWorker(data?.token);
}

type PendingCard = {
	resolve: (result: { edited: boolean }) => void;
	reject: (error: Error) => void;
};

export type RunningCard = {
	id: string;
	cancel: () => void;
	done: Promise<{ edited: boolean }>;
};

let worker: Worker | undefined;
const pending = new Map<string, PendingCard>();

function failPending(error: Error) {
	for (const [, entry] of pending) entry.reject(error);
	pending.clear();
}

function ensureWorker(): Worker {
	if (worker) return worker;

	const instance = new Worker(new URL(import.meta.url), {
		workerData: { token: process.env["TOKEN"] },
	});

	instance.on("message", (message: WorkerResponse) => {
		const entry = pending.get(message.id);
		if (!entry) return;
		pending.delete(message.id);

		if (message.type === "done") entry.resolve({ edited: message.edited });
		else entry.reject(new Error(message.error));
	});

	instance.on("error", (error) => {
		failPending(error instanceof Error ? error : new Error(String(error)));
		if (worker === instance) worker = undefined;
	});

	instance.on("exit", (code) => {
		if (worker === instance) worker = undefined;
		if (code !== 0) failPending(new Error(`Now-playing worker exited with code ${code}`));
	});

	// The worker helps the bot; it should not be the reason the process stays up.
	instance.unref();

	worker = instance;
	return instance;
}

export function startNowPlayingCard(job: Omit<NowPlayingCardJob, "id">): RunningCard {
	const id = randomUUID();
	const instance = ensureWorker();

	const done = new Promise<{ edited: boolean }>((resolve, reject) => {
		pending.set(id, { resolve, reject });
	});

	try {
		instance.postMessage({ type: "card", job: { ...job, id } } satisfies WorkerRequest);
	} catch (error) {
		const entry = pending.get(id);
		pending.delete(id);
		entry?.reject(error instanceof Error ? error : new Error(String(error)));
	}

	return {
		id,
		cancel() {
			try {
				instance.postMessage({ type: "cancel", id } satisfies WorkerRequest);
			} catch {
				// The worker already exited; its pending jobs were rejected on exit.
			}
		},
		done,
	};
}
