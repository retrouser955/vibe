import { api } from "./router.ts";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 3;
const MAX_BYTES = 5 * 1024 * 1024;

// Only hosts the extractors actually return thumbnails from. Keeping the list
// tight stops the endpoint from becoming an open proxy, and the Activity loads
// the result from its own origin so the CSP never sees a third-party image.
const ALLOWED_HOSTS = new Set(["img.youtube.com", "lh3.googleusercontent.com"]);

// `.dzcdn.net` covers Deezer's several cover hosts (`e-cdn-images`, `e-cdns-images`,
// `cdn-images`, ...); `.scdn.co` covers Spotify. The relay still requires an
// `image/*` response and caps the body, so a suffix is not an open proxy.
const ALLOWED_SUFFIXES = [".ytimg.com", ".scdn.co", ".spotifycdn.com", ".dzcdn.net"];

function hostAllowed(hostname: string) {
	return (
		ALLOWED_HOSTS.has(hostname) || ALLOWED_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
	);
}

async function fetchImage(target: URL): Promise<Response | null> {
	let current = target;

	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		if (current.protocol !== "https:" || !hostAllowed(current.hostname)) return null;

		const response = await fetch(current, {
			headers: { Accept: "image/*", "User-Agent": "vibe-activity/1.0" },
			redirect: "manual",
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});

		if (response.status >= 300 && response.status < 400) {
			const location = response.headers.get("location");
			if (!location) return null;
			current = new URL(location, current);
			continue;
		}

		return response;
	}

	return null;
}

api.get("/thumbnail", async (req, res) => {
	const raw = req.query["url"];

	if (typeof raw !== "string") {
		res.status(400).json({ message: "Missing url." });
		return;
	}

	let target: URL;

	try {
		target = new URL(raw);
	} catch {
		res.status(400).json({ message: "Invalid url." });
		return;
	}

	if (target.protocol !== "https:" || !hostAllowed(target.hostname)) {
		res.status(403).json({ message: "Host is not allowed." });
		return;
	}

	try {
		const upstream = await fetchImage(target);

		if (!upstream?.ok) {
			res.status(502).json({ message: "Could not load that image." });
			return;
		}

		const contentType = (upstream.headers.get("content-type") ?? "").split(";")[0]!.trim();

		if (!contentType.startsWith("image/")) {
			res.status(415).json({ message: "That url is not an image." });
			return;
		}

		if (Number(upstream.headers.get("content-length") ?? "0") > MAX_BYTES) {
			res.status(413).json({ message: "Image is too large." });
			return;
		}

		const body = Buffer.from(await upstream.arrayBuffer());

		if (body.byteLength > MAX_BYTES) {
			res.status(413).json({ message: "Image is too large." });
			return;
		}

		res.set({
			"Content-Type": contentType,
			"Content-Length": String(body.byteLength),
			"Cache-Control": "public, max-age=86400",
		});
		res.send(body);
	} catch {
		res.status(502).json({ message: "Could not load that image." });
	}
});
