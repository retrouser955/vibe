import {
	createCanvas,
	GlobalFonts,
	type Canvas,
	type Image,
	type SKRSContext2D,
} from "@napi-rs/canvas";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Rendered frame size, shared with the ffmpeg pass. */
export const CARD_WIDTH = 960;
export const CARD_HEIGHT = 540;

const LAYOUT = {
	card: { x: 40, y: 152, width: 880, height: 262, radius: 24 },
	thumb: { x: 64, y: 176, size: 150, radius: 16 },
	text: { x: 246, maxWidth: 650, titleY: 224, durationY: 262, artistY: 298 },
	avatar: { x: 64, y: 350, size: 40 },
	requester: { x: 118, baseline: 377, maxWidth: 730 },
} as const;

const FONT_DIR = process.env["NOW_PLAYING_FONT_DIR"] || join(process.cwd(), "assets", "fonts");

const FONT_FACES = [
	{ file: "Inter-Regular.ttf", family: "Inter" },
	{ file: "Inter-Medium.ttf", family: "InterMedium" },
	{ file: "Inter-SemiBold.ttf", family: "InterSemiBold" },
] as const;

let resolvedFaces: { regular: string; medium: string; semiBold: string } | undefined;

function fontFaces() {
	if (resolvedFaces) return resolvedFaces;

	const registered = new Set<string>();
	for (const face of FONT_FACES) {
		const path = join(FONT_DIR, face.file);
		if (!existsSync(path)) continue;

		try {
			// `register` keeps the file in memory, so the asset does not need to
			// stay reachable from the running process.
			if (GlobalFonts.register(readFileSync(path), face.family)) registered.add(face.family);
		} catch {
			// A broken font file should degrade to a system face, not kill the card.
		}
	}

	const pick = (family: string) => (registered.has(family) ? family : "sans-serif");

	resolvedFaces = {
		regular: pick("Inter"),
		medium: pick("InterMedium"),
		semiBold: pick("InterSemiBold"),
	};

	return resolvedFaces;
}

export type CardRequester = {
	name: string;
	avatarURL?: string | null;
};

export type CardContent = {
	title: string;
	author: string;
	duration: string;
};

export type CardOptions = {
	content: CardContent;
	requester?: CardRequester | null;
	requesterAvatar?: Image | null;
	thumbnail?: Image | null;
	/** When set, the card is composed over a blurred, darkened copy of it. */
	background?: Image | null;
	/**
	 * Supersampling factor. The canvas and every drawn element scale by it while
	 * the layout stays in logical 960x540 coordinates, so the ffmpeg pass can
	 * downsample crisp text instead of encoding single-scale output.
	 */
	pixelRatio?: number;
};

function roundedRect(
	ctx: SKRSContext2D,
	x: number,
	y: number,
	width: number,
	height: number,
	radius: number,
) {
	ctx.beginPath();
	ctx.roundRect(x, y, width, height, radius);
}

function drawCover(
	ctx: SKRSContext2D,
	image: Image,
	x: number,
	y: number,
	width: number,
	height: number,
) {
	if (!image.width || !image.height) return;

	const scale = Math.max(width / image.width, height / image.height);
	const drawWidth = image.width * scale;
	const drawHeight = image.height * scale;

	ctx.drawImage(
		image,
		x + (width - drawWidth) / 2,
		y + (height - drawHeight) / 2,
		drawWidth,
		drawHeight,
	);
}

function cleanText(value: string) {
	return value.replace(/\s+/g, " ").trim();
}

function fitText(ctx: SKRSContext2D, text: string, maxWidth: number) {
	if (ctx.measureText(text).width <= maxWidth) return text;

	const ellipsis = "…";
	let low = 0;
	let high = text.length;

	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		const candidate = text.slice(0, mid).trimEnd() + ellipsis;
		if (ctx.measureText(candidate).width <= maxWidth) low = mid;
		else high = mid - 1;
	}

	if (low <= 0) return ellipsis;
	return text.slice(0, low).trimEnd() + ellipsis;
}

/** Draws `label` in the muted colour, then `value` in white after it. */
function drawLabelValue(
	ctx: SKRSContext2D,
	faces: ReturnType<typeof fontFaces>,
	x: number,
	y: number,
	label: string,
	value: string,
	maxWidth: number,
) {
	ctx.font = `21px ${faces.regular}`;
	ctx.fillStyle = "#b9bec7";
	ctx.fillText(label, x, y);

	const labelWidth = ctx.measureText(label).width;
	const remaining = maxWidth - labelWidth;
	if (remaining <= 0) return;

	ctx.font = `21px ${faces.medium}`;
	ctx.fillStyle = "#ffffff";
	ctx.fillText(fitText(ctx, value, remaining), x + labelWidth, y);
}

function drawBackground(ctx: SKRSContext2D, image: Image, ratio: number) {
	// Overscan so the blur falloff never reaches the visible frame edges.
	const over = 48;
	const width = CARD_WIDTH + over * 2;
	const height = CARD_HEIGHT + over * 2;
	const layer = createCanvas(Math.round(width * ratio), Math.round(height * ratio));
	const layerCtx = layer.getContext("2d");
	layerCtx.scale(ratio, ratio);

	// The filter runs in device pixels, so the radius tracks the pixel ratio.
	layerCtx.filter = `blur(${22 * ratio}px)`;
	drawCover(layerCtx, image, 0, 0, width, height);
	layerCtx.filter = "none";

	ctx.drawImage(layer, -over, -over, width, height);

	ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
	ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

	const vignette = ctx.createRadialGradient(
		CARD_WIDTH / 2,
		CARD_HEIGHT / 2,
		CARD_HEIGHT * 0.15,
		CARD_WIDTH / 2,
		CARD_HEIGHT / 2,
		CARD_WIDTH * 0.72,
	);
	vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
	vignette.addColorStop(1, "rgba(0, 0, 0, 0.5)");
	ctx.fillStyle = vignette;
	ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

function drawPanel(ctx: SKRSContext2D) {
	const { card } = LAYOUT;

	ctx.save();
	ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
	ctx.shadowBlur = 28;
	ctx.shadowOffsetY = 8;
	roundedRect(ctx, card.x, card.y, card.width, card.height, card.radius);
	ctx.fillStyle = "rgba(10, 11, 15, 0.66)";
	ctx.fill();
	ctx.restore();

	roundedRect(ctx, card.x, card.y, card.width, card.height, card.radius);
	ctx.strokeStyle = "rgba(255, 255, 255, 0.10)";
	ctx.lineWidth = 1;
	ctx.stroke();
}

function drawThumbnail(ctx: SKRSContext2D, thumbnail: Image | null | undefined, shift: number) {
	const { thumb } = LAYOUT;
	const y = thumb.y + shift;

	ctx.save();
	roundedRect(ctx, thumb.x, y, thumb.size, thumb.size, thumb.radius);
	ctx.clip();

	if (thumbnail?.width) {
		drawCover(ctx, thumbnail, thumb.x, y, thumb.size, thumb.size);
	} else {
		ctx.fillStyle = "#1b1e25";
		ctx.fillRect(thumb.x, y, thumb.size, thumb.size);
	}
	ctx.restore();

	roundedRect(ctx, thumb.x, y, thumb.size, thumb.size, thumb.radius);
	ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
	ctx.lineWidth = 1;
	ctx.stroke();
}

function drawAvatar(
	ctx: SKRSContext2D,
	image: Image | null | undefined,
	fallbackName: string,
	faces: ReturnType<typeof fontFaces>,
) {
	const { avatar } = LAYOUT;
	const centerX = avatar.x + avatar.size / 2;
	const centerY = avatar.y + avatar.size / 2;
	const radius = avatar.size / 2;

	ctx.save();
	ctx.beginPath();
	ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
	ctx.clip();

	if (image?.width) {
		drawCover(ctx, image, avatar.x, avatar.y, avatar.size, avatar.size);
	} else {
		ctx.fillStyle = "#2b3040";
		ctx.fillRect(avatar.x, avatar.y, avatar.size, avatar.size);
		ctx.fillStyle = "#dfe3ea";
		ctx.font = `18px ${faces.semiBold}`;
		ctx.textAlign = "center";
		ctx.textBaseline = "middle";
		ctx.fillText(fallbackName.slice(0, 1).toUpperCase(), centerX, centerY + 1);
		ctx.textAlign = "left";
		ctx.textBaseline = "alphabetic";
	}
	ctx.restore();

	ctx.beginPath();
	ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
	ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
	ctx.lineWidth = 1;
	ctx.stroke();
}

/**
 * Renders the now-playing card onto a canvas. Without `background` the frame is
 * transparent except for the panel, which is what the ffmpeg overlay consumes.
 * Drawing is cheap and deferred by Skia; the encode is what costs CPU, so the
 * hot path reads raw pixels instead of paying for a PNG.
 */
export function renderNowPlayingCardCanvas(options: CardOptions): Canvas {
	const faces = fontFaces();
	const ratio = Math.max(1, options.pixelRatio ?? 1);
	const canvas = createCanvas(Math.round(CARD_WIDTH * ratio), Math.round(CARD_HEIGHT * ratio));
	const ctx = canvas.getContext("2d");

	if (ratio !== 1) ctx.scale(ratio, ratio);

	if (options.background) drawBackground(ctx, options.background, ratio);

	const shift = options.requester ? 0 : 32;

	drawPanel(ctx);
	drawThumbnail(ctx, options.thumbnail, shift);

	const title = cleanText(options.content.title) || "Unknown title";
	const author = cleanText(options.content.author) || "Unknown artist";
	const duration = cleanText(options.content.duration) || "0:00";

	ctx.font = `32px ${faces.semiBold}`;
	ctx.fillStyle = "#ffffff";
	ctx.textBaseline = "alphabetic";
	ctx.textAlign = "left";
	ctx.fillText(
		fitText(ctx, title, LAYOUT.text.maxWidth),
		LAYOUT.text.x,
		LAYOUT.text.titleY + shift,
	);

	drawLabelValue(
		ctx,
		faces,
		LAYOUT.text.x,
		LAYOUT.text.durationY + shift,
		"Duration: ",
		duration,
		LAYOUT.text.maxWidth,
	);
	drawLabelValue(
		ctx,
		faces,
		LAYOUT.text.x,
		LAYOUT.text.artistY + shift,
		"Artist: ",
		author,
		LAYOUT.text.maxWidth,
	);

	if (options.requester) {
		drawAvatar(ctx, options.requesterAvatar, options.requester.name, faces);
		drawLabelValue(
			ctx,
			faces,
			LAYOUT.requester.x,
			LAYOUT.requester.baseline,
			"requested by ",
			cleanText(options.requester.name) || "someone",
			LAYOUT.requester.maxWidth,
		);
	}

	return canvas;
}

export function renderNowPlayingCard(options: CardOptions): Buffer {
	return renderNowPlayingCardCanvas(options).toBuffer("image/png");
}
