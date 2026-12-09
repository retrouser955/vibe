import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadImage } from "@napi-rs/canvas";
import { renderNowPlayingCard, renderNowPlayingCardCanvas } from "../src/lib/nowPlayingCard.ts";
import { cardFrame, encodeAnimatedWebp, CARD_SCALE } from "../src/lib/nowPlayingImage.ts";

const FFMPEG = process.env["FFMPEG_PATH"] ?? "ffmpeg";
const OUTPUT_DIR = join(process.cwd(), "preview");

const SAMPLE = {
	title: "Never Gonna Give You Up (Official Video) [Remastered 4K]",
	author: "Rick Astley",
	duration: "3:33",
	requester: "Retro",
};

const arguments_ = process.argv.slice(2);

function flag(name: string) {
	const index = arguments_.indexOf(name);
	return index >= 0 ? arguments_[index + 1] : undefined;
}

const THUMBNAIL_TARGET = flag("--thumbnail");

function ffmpeg(args: string[]) {
	execFileSync(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", ...args], {
		stdio: "inherit",
	});
}

async function readTarget(target: string) {
	if (/^https?:\/\//i.test(target)) {
		const response = await fetch(target, { signal: AbortSignal.timeout(15_000) });
		if (!response.ok) {
			throw new Error(`Could not fetch ${target}: ${response.status} ${response.statusText}`);
		}
		return Buffer.from(await response.arrayBuffer());
	}

	return readFile(target);
}

async function main() {
	const work = await mkdtemp(join(tmpdir(), "now-playing-preview-"));
	await mkdir(OUTPUT_DIR, { recursive: true });

	try {
		const sourcePath = join(work, "source.webp");
		const customPath = join(work, "custom");
		const thumbnailPath = join(work, "thumbnail.png");
		const avatarPath = join(work, "avatar.png");

		if (THUMBNAIL_TARGET) {
			await writeFile(customPath, await readTarget(THUMBNAIL_TARGET));
			console.log(`thumbnail: ${THUMBNAIL_TARGET}`);

			// Stand-in for YouTube's animated preview, built from the real cover so
			// the blurring and darkening are judged against actual tones.
			ffmpeg([
				"-loop",
				"1",
				"-i",
				customPath,
				"-t",
				"3",
				"-vf",
				"scale=320:180:force_original_aspect_ratio=increase,crop=320:180,fps=12",
				"-c:v",
				"libwebp_anim",
				"-q:v",
				"70",
				"-loop",
				"0",
				sourcePath,
			]);
		} else {
			console.log("thumbnail: synthetic testsrc2");
			ffmpeg([
				"-f",
				"lavfi",
				"-i",
				"testsrc2=size=320x180:rate=12",
				"-t",
				"3",
				"-c:v",
				"libwebp_anim",
				"-q:v",
				"70",
				"-loop",
				"0",
				sourcePath,
			]);
			ffmpeg([
				"-f",
				"lavfi",
				"-i",
				"mandelbrot=size=1280x720:rate=1",
				"-frames:v",
				"1",
				thumbnailPath,
			]);
		}

		ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=256x256:rate=1", "-frames:v", "1", avatarPath]);

		const coverPath = THUMBNAIL_TARGET ? customPath : thumbnailPath;
		const cover = await loadImage(await readFile(coverPath));

		const [avatarBuffer, source] = await Promise.all([
			readFile(avatarPath),
			readFile(sourcePath),
		]);
		const avatar = await loadImage(avatarBuffer);

		const cardCanvas = renderNowPlayingCardCanvas({
			content: SAMPLE,
			thumbnail: cover,
			requester: { name: SAMPLE.requester },
			requesterAvatar: avatar,
			pixelRatio: CARD_SCALE,
		});
		const card = cardCanvas.toBuffer("image/png");

		const staticFrame = renderNowPlayingCard({
			content: SAMPLE,
			thumbnail: cover,
			requester: { name: SAMPLE.requester },
			requesterAvatar: avatar,
			background: cover,
		});

		const animated = await encodeAnimatedWebp(source, cardFrame(cardCanvas));

		const written: Array<[string, Buffer]> = [
			["static.png", staticFrame],
			["card.png", card],
			["animated.webp", animated],
		];

		for (const [name, buffer] of written) {
			const path = join(OUTPUT_DIR, name);
			await writeFile(path, buffer);
			console.log(`${name}: ${(buffer.byteLength / 1024).toFixed(1)} KB`);
		}
	} finally {
		await rm(work, { recursive: true, force: true });
	}
}

await main();
