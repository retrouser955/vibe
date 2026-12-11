"use strict";

// The token stays in memory only. Strip it from the address bar immediately.
const pageUrl = new URL(location.href);
// Discord appends `frame_id` (plus the launch and instance ids) to every
// Activity iframe URL, which is how the dashboard tells an Activity apart from
// the standalone /web page.
const isActivity = pageUrl.searchParams.has("frame_id");
let token = pageUrl.searchParams.get("session");
if (token) {
	pageUrl.searchParams.delete("session");
	history.replaceState(null, "", pageUrl.pathname + pageUrl.search + pageUrl.hash);
}

const $ = (id) => document.getElementById(id);
const ui = {
	app: $("app"),
	noToken: $("no-token"),
	noticeTitle: $("notice-title"),
	noticeDetail: $("notice-detail"),
	expired: $("expired"),
	searchBox: $("search-box"),
	search: $("search-input"),
	results: $("search-results"),
	guildIcon: $("guild-icon"),
	guildFallback: $("guild-icon-fallback"),
	guildName: $("guild-name"),
	avatar: $("user-avatar"),
	avatarFallback: $("user-avatar-fallback"),
	art: $("art"),
	artFallback: $("art-fallback"),
	title: $("track-title"),
	author: $("track-author"),
	nowThumb: $("now-thumb"),
	nowThumbFallback: $("now-thumb-fallback"),
	nowTitle: $("now-title"),
	nowAuthor: $("now-author"),
	playPause: $("play-pause"),
	skip: $("skip"),
	stop: $("stop"),
	progress: $("progress"),
	fill: $("progress-fill"),
	elapsed: $("elapsed"),
	total: $("total"),
	queueToggle: $("queue-toggle"),
	queueCount: $("queue-count"),
	queuePanel: $("queue-panel"),
	queueList: $("queue-list"),
	queueMore: $("queue-more"),
	queueClose: $("queue-close"),
	filtersToggle: $("filters-toggle"),
	filtersDot: $("filters-dot"),
	filtersPanel: $("filters-panel"),
	filtersList: $("filters-list"),
	filtersHint: $("filters-hint"),
	filtersClear: $("filters-clear"),
	filtersClose: $("filters-close"),
	volumeToggle: $("volume-toggle"),
	volumePanel: $("volume-panel"),
	volumeRange: $("volume-range"),
	volumeValue: $("volume-value"),
	lyricsPanel: $("lyrics-panel"),
	lyricsBody: $("lyrics-body"),
	lyricsProvider: $("lyrics-provider"),
	stage: $("stage"),
	favicon: $("favicon"),
	toast: $("toast"),
};

const state = {
	current: null,
	totalMs: 0,
	elapsedBase: 0,
	anchor: 0,
	paused: false,
	timer: null,
	searchSeq: 0,
	searchTimer: null,
	queueSeq: 0,
	queueRefresh: null,
	toastTimer: null,
	filters: new Set(),
	filtersAvailable: [],
	filtersLoaded: false,
	filtersBusy: false,
	volume: 100,
	volumeTimer: null,
	lyrics: { status: "idle", plain: "", lines: [], provider: "" },
	lyricsSeq: 0,
	lyricsActive: -1,
	guildName: "",
	guildIconURL: null,
	expired: false,
	presenceFailed: false,
	socket: null,
};

/* -------------------------------------------------------------------- API */

const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });

async function api(path, options = {}, retry = true) {
	const headers = { Authorization: `Bearer ${token}` };
	if (options.body !== undefined) headers["Content-Type"] = "application/json";
	const response = await fetch(path, { ...options, headers });
	if (response.status === 401) {
		// Activity sessions expire after three hours. Renew silently once before
		// falling back to the out-of-Discord "expired" notice.
		if (retry && isActivity) {
			try {
				await refreshActivitySession();
				return api(path, options, false);
			} catch {
				// Fall through to the expired state.
			}
		}
		expireSession();
		throw httpError(401);
	}
	if (!response.ok) throw httpError(response.status);
	return response.status === 204 ? null : response.json();
}

function expireSession() {
	if (state.expired) return;
	state.expired = true;
	state.current = null;
	stopTicking();
	if (state.socket) state.socket.disconnect();
	ui.app.hidden = true;
	ui.noToken.hidden = true;
	ui.expired.hidden = false;
}

/* ---------------------------------------------------------------- activity */

// Discord's own CDN is already allow-listed by the Activity CSP. Every other
// thumbnail is relayed by GET /api/thumbnail so the Activity loads it from its
// own origin instead of an unmapped third-party host.
const DISCORD_CDN = /(^|\.)discordapp\.(com|net)$/;

function mediaUrl(source) {
	if (!isActivity || typeof source !== "string" || !source) return source;

	try {
		const url = new URL(source);
		if (url.protocol !== "https:" && url.protocol !== "http:") return source;
		if (DISCORD_CDN.test(url.hostname)) return source;
		return `/api/thumbnail?url=${encodeURIComponent(url.href)}`;
	} catch {
		return source;
	}
}

function showNotice(title, detail) {
	ui.noToken.hidden = false;
	if (title === undefined) return;
	ui.noticeTitle.textContent = title;
	ui.noticeDetail.textContent = detail;
}

// The Embedded App SDK never rejects `ready()`: a rejected handshake only emits
// a CLOSE frame, which the SDK parses and discards. Without a timeout a failed
// handshake leaves the iframe unrendered forever.
function withTimeout(promise, ms, message) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

let discordSdk = null;
let sessionRefresh = null;

// Mirrors the /web flow, but the token is minted by POST /api/token after the
// Embedded App SDK proves which guild the viewer is launching from.
async function bootstrapActivity() {
	const { DiscordSDK } = await import("./vendor/embedded-app-sdk/index.mjs");
	const { clientId } = await withTimeout(
		fetch("/api/config").then((response) => response.json()),
		10_000,
		"The activity server did not answer /api/config.",
	);

	if (typeof clientId !== "string" || !/^\d{17,20}$/.test(clientId)) {
		throw new Error(
			"DISCORD_CLIENT_ID is not an application id. Copy the Application ID from the Developer Portal, not the client secret.",
		);
	}

	console.info("[activity] booting with client id", clientId);

	discordSdk ??= new DiscordSDK(clientId);
	await withTimeout(
		discordSdk.ready(),
		12_000,
		"Discord did not complete the activity handshake. Check that DiscordClientId matches the application, and that the activity was launched inside Discord.",
	);

	if (!discordSdk.guildId) throw new Error("The activity must be launched in a server.");

	const authorize = (scopes) =>
		withTimeout(
			discordSdk.commands.authorize({
				client_id: clientId,
				response_type: "code",
				state: "",
				prompt: "none",
				scope: scopes,
			}),
			15_000,
			"Discord did not return an authorization code. Check the OAuth2 redirect URI in the Developer Portal.",
		);

	let authorized;

	try {
		authorized = await authorize(["identify", "guilds", "rpc.activities.write"]);
	} catch (error) {
		// Rich Presence is optional: retry without the scope so the player still
		// works when the user or the app cannot grant it.
		console.error("[activity] could not authorize rich presence", error);
		state.presenceFailed = true;
		authorized = await authorize(["identify", "guilds"]);
	}

	const response = await withTimeout(
		fetch("/api/token", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ code: authorized.code, guildId: discordSdk.guildId }),
		}),
		10_000,
		"The activity server did not answer /api/token.",
	);

	if (!response.ok) {
		const detail = await response.json().catch(() => null);
		throw new Error(
			`Token exchange failed (${response.status})${detail?.message ? `: ${detail.message}` : ""}`,
		);
	}

	const session = await response.json();
	await discordSdk.commands.authenticate({ access_token: session.access_token });
	token = session.token;
	return token;
}

function refreshActivitySession() {
	if (!isActivity) return Promise.reject(new Error("Not inside Discord."));

	if (!sessionRefresh) {
		sessionRefresh = bootstrapActivity()
			.then(() => {
				state.expired = false;
				ui.expired.hidden = true;
				ui.noToken.hidden = true;
				ui.app.hidden = false;
				if (state.socket) state.socket.disconnect();
				connectSocket();
			})
			.finally(() => {
				sessionRefresh = null;
			});
	}

	return sessionRefresh;
}

/* ---------------------------------------------------------- rich presence */

const PRESENCE_TEXT_MAX = 128;
const PRESENCE_URL_MAX = 256;

function clip(value, max) {
	const text = typeof value === "string" ? value : "";
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function elapsedMs() {
	if (!state.current) return 0;
	return state.paused
		? state.elapsedBase
		: state.elapsedBase + (performance.now() - state.anchor);
}

function presenceAssets(thumbnail, title) {
	// Discord renders `large_text` as the last line of a Listening card even
	// though it doubles as the large image's hover text, so it carries the
	// server name. `small_text` covers clients that put the badge's tooltip on
	// that line instead.
	const serverName = clip(state.guildName, PRESENCE_TEXT_MAX);
	const assets = {
		large_text: serverName || clip(title || "Now playing", PRESENCE_TEXT_MAX),
	};

	if (typeof thumbnail === "string" && thumbnail) {
		try {
			const url = new URL(thumbnail);
			// Rich Presence assets are fetched by Discord, not the Activity proxy,
			// so the raw absolute thumbnail URL is used instead of /api/thumbnail.
			if (
				(url.protocol === "https:" || url.protocol === "http:") &&
				url.href.length <= PRESENCE_URL_MAX
			) {
				assets.large_image = url.href;
			}
		} catch {
			// Ignore malformed thumbnails.
		}
	}

	if (typeof state.guildIconURL === "string" && state.guildIconURL.length <= PRESENCE_URL_MAX) {
		assets.small_image = state.guildIconURL;
		if (serverName) assets.small_text = serverName;
	}

	return assets;
}

function presenceTimestamps(data) {
	const now = Date.now();
	const total = Number(state.totalMs) || Number(data?.durationMS) || 0;
	const start = Math.max(0, Math.floor((now - elapsedMs()) / 1000));
	const timestamps = { start };

	if (Number.isFinite(total) && total > 0) {
		// Clamp so a track that is already past its duration cannot produce an
		// end instant in the past.
		timestamps.end = Math.max(start + Math.round(total / 1000), Math.floor(now / 1000) + 1);
	}

	return timestamps;
}

let presenceSignature = "";

let presenceTimer = null;

// Discord applies SET_ACTIVITY before the Embedded App SDK validates the reply,
// so a reply-schema error is not fatal. Only an authenticated-scope rejection
// should stop this session from sending further updates.
function presenceStopCode(error) {
	const code = error?.code ?? error?.data?.code;
	return code === 4006 || code === 4007;
}

let presenceLogged = false;

function pushPresence(activity) {
	if (!presenceLogged) {
		presenceLogged = true;
		// Proves the Activity is running the current client bundle and shows the
		// exact payload Discord receives.
		console.info("[activity] rich presence", activity);
	}

	discordSdk.commands.setActivity({ activity }).catch((error) => {
		console.error("[activity] could not set rich presence", error, activity);
		presenceSignature = "";
		if (presenceStopCode(error)) state.presenceFailed = true;
	});
}

function schedulePresenceRefresh() {
	if (presenceTimer !== null) clearTimeout(presenceTimer);
	presenceTimer = setTimeout(() => {
		presenceTimer = null;
		syncPresence();
	}, 1500);
}

// Listening presence for the current viewer. Discord renders a live progress bar
// from timestamps.start and timestamps.end, so the playback position becomes the
// start instant and the track duration becomes the end instant.
function syncPresence() {
	if (!discordSdk || state.presenceFailed) return;

	const data = state.current ? trackData(state.current) : null;
	const activity = data
		? {
				type: 2,
				details: clip(data.title || "Unknown title", PRESENCE_TEXT_MAX),
				state: clip(data.author || "Unknown artist", PRESENCE_TEXT_MAX),
				assets: presenceAssets(data.thumbnail, data.title),
				timestamps: presenceTimestamps(data),
			}
		: { type: 2, details: "Nothing playing" };

	const signature = JSON.stringify(activity);

	if (signature === presenceSignature) return;
	presenceSignature = signature;

	pushPresence(activity);
}

/* ----------------------------------------------------------------- helpers */

function node(tag, className, text) {
	const element = document.createElement(tag);
	if (className) element.className = className;
	if (text !== undefined) element.textContent = text;
	return element;
}

function toast(message) {
	ui.toast.textContent = message;
	ui.toast.classList.add("show");
	clearTimeout(state.toastTimer);
	state.toastTimer = setTimeout(() => ui.toast.classList.remove("show"), 3200);
}

function clock(ms) {
	const total = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = String(total % 60).padStart(2, "0");
	return hours
		? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
		: `${minutes}:${seconds}`;
}

function trackData(payload) {
	if (!payload || typeof payload !== "object") return null;
	return payload.data && typeof payload.data === "object" ? payload.data : payload;
}

function setImage(image, fallback, source) {
	image.onerror = () => {
		image.hidden = true;
		fallback.hidden = false;
	};
	const valid = typeof source === "string" && source;
	if (valid) image.src = mediaUrl(source);
	else image.removeAttribute("src");
	image.hidden = !valid;
	fallback.hidden = Boolean(valid);
}

/* ----------------------------------------------------------------- favicon */

const DEFAULT_FAVICON = ui.favicon ? ui.favicon.href : "";
let faviconHref = "";
let faviconSeq = 0;

function applyFavicon(href) {
	faviconHref = href;
	if (ui.favicon) ui.favicon.href = mediaUrl(href);
}

// Prefer the playing track's thumbnail, then the guild icon, then the bundled icon.
function setFavicon(source) {
	const candidates = [source, state.guildIconURL, DEFAULT_FAVICON].filter(
		(href, index, list) => typeof href === "string" && href && list.indexOf(href) === index,
	);
	if (candidates.length === 0 || candidates[0] === faviconHref) return;

	const sequence = ++faviconSeq;
	const attempt = (index) => {
		if (sequence !== faviconSeq || index >= candidates.length) return;
		const image = new Image();
		image.onload = () => {
			if (sequence === faviconSeq) applyFavicon(candidates[index]);
		};
		image.onerror = () => attempt(index + 1);
		image.src = mediaUrl(candidates[index]);
	};
	attempt(0);
}

function thumb(source, className) {
	const box = node("div", className);
	const image = node("img");
	image.alt = "";
	image.loading = "lazy";
	if (typeof source === "string" && source) {
		image.src = mediaUrl(source);
		image.addEventListener("error", () => {
			image.remove();
			box.classList.add("thumb-empty");
		});
		box.append(image);
	} else {
		box.classList.add("thumb-empty");
	}
	return box;
}

function initial(name) {
	const text = typeof name === "string" ? name.trim() : "";
	return text ? text[0].toUpperCase() : "?";
}

/* ------------------------------------------------------------ guild / user */

async function loadMeta() {
	try {
		const [me, guild] = await Promise.all([api("/api/me"), api("/api/guild")]);
		const name = me.global_name || me.username || "";
		ui.avatar.alt = name ? `${name}'s avatar` : "User avatar";
		ui.avatarFallback.textContent = initial(name);
		setImage(ui.avatar, ui.avatarFallback, me.userAvatarURL);
		ui.guildName.textContent = guild.name || "Discord server";
		ui.guildIcon.alt = guild.name ? `${guild.name} icon` : "";
		setImage(ui.guildIcon, ui.guildFallback, guild.guildIconURL);
		state.guildName = typeof guild.name === "string" ? guild.name : "";
		state.guildIconURL = typeof guild.guildIconURL === "string" ? guild.guildIconURL : null;
		if (!state.current) setFavicon(null);
		// The guild name and icon feed the rich presence. The first track update
		// may have gone out before this metadata arrived, and Discord rate-limits
		// bursts of SET_ACTIVITY, so refresh again just after the burst settles.
		syncPresence();
		schedulePresenceRefresh();
	} catch (error) {
		if (error.status !== 401) toast("Could not load your Discord profile.");
	}
}

/* ------------------------------------------------------------------ search */

function hideResults() {
	state.searchSeq += 1;
	ui.results.hidden = true;
	ui.results.replaceChildren();
}

function renderResults(tracks) {
	ui.results.replaceChildren();
	const rows = Array.isArray(tracks) ? tracks : [];
	if (rows.length === 0) ui.results.append(node("div", "search-empty", "No tracks found"));
	else for (const track of rows) ui.results.append(resultRow(track));
	ui.results.hidden = false;
}

function resultRow(track) {
	const data = trackData(track) || {};
	const row = node("button", "result");
	row.type = "button";
	const meta = node("div", "result-meta");
	meta.append(node("div", "result-title", data.title || "Unknown title"));
	meta.append(node("div", "result-author", data.author || "Unknown artist"));
	row.append(
		thumb(data.thumbnail, "result-thumb"),
		meta,
		node("span", "result-duration", data.durationMS ? clock(data.durationMS) : "—"),
	);
	row.addEventListener("click", () => addToQueue(track));
	return row;
}

async function runSearch(query) {
	const sequence = ++state.searchSeq;
	try {
		const tracks = await api(`/api/search?query=${encodeURIComponent(query)}`);
		if (sequence === state.searchSeq) renderResults(tracks);
	} catch (error) {
		if (sequence !== state.searchSeq || error.status === 401) return;
		hideResults();
		toast("Search failed. Please try again.");
	}
}

async function addToQueue(track) {
	hideResults();
	ui.search.value = "";
	try {
		const result = await api("/api/queue", { method: "POST", body: JSON.stringify(track) });
		const position = result && typeof result.position === "number" ? result.position : null;
		toast(position === null ? "Added to queue" : `Added to queue · position ${position}`);
		scheduleQueueRefresh();
	} catch (error) {
		if (error.status === 404) toast("The bot isn't in a voice channel yet. Use /play first.");
		else if (error.status !== 401) toast("Could not add that track.");
	}
}

/* ------------------------------------------------------------------- queue */

function queueRow(track) {
	const data = trackData(track) || {};
	const item = node("li", "queue-item");
	const body = node("div", "queue-item-body");
	body.append(node("div", "queue-title", data.title || "Unknown title"));
	body.append(node("div", "queue-author", data.author || "Unknown artist"));
	item.append(thumb(data.thumbnail, "queue-thumb"), body);
	return item;
}

function renderQueue(tracks, size) {
	ui.queueList.replaceChildren();
	if (tracks.length === 0) ui.queueList.append(node("li", "queue-empty", "Queue is empty"));
	else for (const track of tracks) ui.queueList.append(queueRow(track));
	const total = Number(size) || 0;
	const more = Math.max(0, total - tracks.length);
	ui.queueMore.hidden = more === 0;
	ui.queueMore.textContent = `+${more} more`;
	ui.queueCount.hidden = total === 0;
	ui.queueCount.textContent = total > 0 ? String(total) : "";
}

async function refreshQueue() {
	const sequence = ++state.queueSeq;
	try {
		const queue = await api("/api/queue?offset=0");
		if (sequence !== state.queueSeq) return;
		renderQueue(Array.isArray(queue.tracks) ? queue.tracks : [], queue.size);
	} catch (error) {
		if (sequence !== state.queueSeq || error.status === 401) return;
		renderQueue([], 0);
	}
}

function scheduleQueueRefresh() {
	clearTimeout(state.queueRefresh);
	state.queueRefresh = setTimeout(refreshQueue, 250);
}

function setQueueOpen(open) {
	ui.queuePanel.classList.toggle("open", open);
	ui.queuePanel.setAttribute("aria-hidden", String(!open));
	ui.queueToggle.setAttribute("aria-expanded", String(open));
	if (open) {
		closePanels("queue");
		refreshQueue();
	}
}

/* --------------------------------------------------------- shared panels */

// Only one of the floating panels may stay open at a time.
function closePanels(except) {
	if (except !== "queue") setQueueOpen(false);
	if (except !== "filters") setFiltersOpen(false);
	if (except !== "volume") setVolumeOpen(false);
}

/* ----------------------------------------------------------------- filters */

const FILTERS_OFF = "Off";

// Accepts `{ filtersEnabled }`, `{ enabled }`, or a bare array of names.
function filterNames(payload) {
	if (Array.isArray(payload)) return payload;
	if (!payload || typeof payload !== "object") return null;
	if (Array.isArray(payload.filtersEnabled)) return payload.filtersEnabled;
	if (Array.isArray(payload.enabled)) return payload.enabled;
	return null;
}

function renderFilters() {
	ui.filtersList.replaceChildren();
	const names = state.filtersAvailable;
	const locked = state.current === null || state.filtersBusy;

	if (names.length === 0) {
		ui.filtersList.append(
			node(
				"div",
				"filters-empty",
				state.filtersLoaded ? "No filters available" : "Loading filters…",
			),
		);
	} else {
		for (const name of names) {
			const chip = node("button", "filter-chip", name);
			chip.type = "button";
			chip.setAttribute("aria-pressed", String(state.filters.has(name)));
			chip.disabled = locked;
			chip.addEventListener("click", () => void toggleFilter(name));
			ui.filtersList.append(chip);
		}
	}

	const count = state.filters.size;
	ui.filtersDot.hidden = count === 0;
	ui.filtersClear.hidden = count === 0;
	ui.filtersClear.disabled = locked;
	ui.filtersHint.hidden = state.current !== null;
}

function applyFilters(list) {
	state.filters = new Set(Array.isArray(list) ? list : []);
	renderFilters();
}

function setFiltersOpen(open) {
	ui.filtersPanel.hidden = !open;
	ui.filtersToggle.setAttribute("aria-expanded", String(open));
	if (open) {
		closePanels("filters");
		void loadFilters();
	}
}

async function loadFilters() {
	try {
		const data = await api("/api/queue/filters");
		state.filtersAvailable = Array.isArray(data.available) ? data.available : [];
		applyFilters(data.enabled);
	} catch (error) {
		if (error.status !== 401) toast("Could not load the audio filters.");
	} finally {
		state.filtersLoaded = true;
		renderFilters();
	}
}

async function sendFilters(filter, successMessage) {
	if (state.filtersBusy) return;
	state.filtersBusy = true;
	renderFilters();
	try {
		const result = await api("/api/queue/filters", {
			method: "POST",
			body: JSON.stringify({ filter }),
		});
		applyFilters(result && result.filtersEnabled);
		toast(successMessage);
	} catch (error) {
		if (error.status === 404) toast("The bot isn't in a voice channel right now.");
		else if (error.status === 409) toast("There is no track to apply filters to.");
		else if (error.status !== 401) toast("Could not change the audio filters.");
	} finally {
		state.filtersBusy = false;
		renderFilters();
	}
}

function toggleFilter(name) {
	const enabling = !state.filters.has(name);
	return sendFilters(
		name,
		enabling ? `Enabled the ${name} filter.` : `Disabled the ${name} filter.`,
	);
}

function clearFilters() {
	return sendFilters(FILTERS_OFF, "Turned off all audio filters.");
}

/* ----------------------------------------------------------------- volume */

const MIN_VOLUME = 0;
const MAX_VOLUME = 200;

function clampVolume(value) {
	const volume = Math.round(Number(value));
	if (!Number.isFinite(volume)) return null;
	return Math.min(MAX_VOLUME, Math.max(MIN_VOLUME, volume));
}

function renderVolume() {
	ui.volumeRange.value = String(state.volume);
	ui.volumeValue.textContent = `${state.volume}%`;
	ui.volumeRange.disabled = state.current === null;
	ui.volumeToggle.title = `Volume: ${state.volume}%`;
}

function applyVolume(value) {
	const volume = clampVolume(value);
	if (volume === null) return;
	state.volume = volume;
	renderVolume();
}

function setVolumeOpen(open) {
	ui.volumePanel.hidden = !open;
	ui.volumeToggle.setAttribute("aria-expanded", String(open));
	if (open) {
		closePanels("volume");
		void loadVolume();
	}
}

async function loadVolume() {
	try {
		const data = await api("/api/queue/volume");
		if (data && data.volume !== undefined) applyVolume(data.volume);
	} catch (error) {
		if (error.status !== 401) toast("Could not load the playback volume.");
	}
}

async function sendVolume(volume) {
	try {
		const result = await api("/api/queue/volume", {
			method: "POST",
			body: JSON.stringify({ volume }),
		});
		if (result) applyVolume(result.volume);
	} catch (error) {
		if (error.status === 404) toast("The bot isn't in a voice channel right now.");
		else if (error.status === 409) toast("There is no track to change the volume for.");
		else if (error.status !== 401) toast("Could not change the volume.");
	}
}

function scheduleVolumeSend() {
	clearTimeout(state.volumeTimer);
	state.volumeTimer = setTimeout(() => void sendVolume(state.volume), 250);
}

/* ------------------------------------------------------------------ lyrics */

function currentElapsed() {
	if (!state.current) return 0;
	return state.paused
		? state.elapsedBase
		: state.elapsedBase + (performance.now() - state.anchor);
}

function providerLabel(provider) {
	if (typeof provider === "string") return provider;
	if (provider && typeof provider === "object") {
		return String(provider.pluginId || provider.hostId || "");
	}
	return "";
}

// Accepts the API's `{ plain, synced, provider }` record plus older/simpler shapes.
function normalizeLyrics(payload) {
	const data = payload && typeof payload === "object" ? payload : {};

	const plain =
		data.plain && typeof data.plain === "object"
			? data.plain.available
				? String(data.plain.text ?? "")
				: ""
			: typeof data.plain === "string"
				? data.plain
				: "";

	const source = Array.isArray(data.synced)
		? data.synced
		: data.synced && typeof data.synced === "object" && Array.isArray(data.synced.lines)
			? data.synced.lines
			: [];

	const lines = source
		.map((line) => ({
			text: String(line?.line ?? line?.text ?? ""),
			at: Number(line?.timestampMs ?? line?.timestamp ?? 0),
		}))
		.filter((line) => line.text && Number.isFinite(line.at))
		.sort((a, b) => a.at - b.at);

	return { plain, lines, provider: providerLabel(data.provider) };
}

function isLyricsOpen() {
	return ui.stage.classList.contains("lyrics-visible");
}

// Shows the inline lyrics column whenever the current track has lyrics.
function applyLyricsVisibility() {
	const hasContent =
		state.lyrics.status === "ready" ||
		state.lyrics.status === "loading" ||
		state.lyrics.status === "idle";
	const show = state.current !== null && hasContent;
	ui.stage.classList.toggle("lyrics-visible", show);
	ui.lyricsPanel.setAttribute("aria-hidden", String(!show));
	if (show) highlightLyrics(currentElapsed());
}

function renderLyrics() {
	const lyrics = state.lyrics;
	ui.lyricsProvider.hidden = !lyrics.provider;
	ui.lyricsProvider.textContent = lyrics.provider ? `Provided by ${lyrics.provider}` : "";
	ui.lyricsBody.replaceChildren();
	state.lyricsActive = -1;

	if (lyrics.status !== "ready") {
		const message =
			lyrics.status === "loading"
				? "Searching for lyrics…"
				: lyrics.status === "empty"
					? "No lyrics found for this track."
					: lyrics.status === "error"
						? "Could not load lyrics."
						: "Play a track to see its lyrics.";
		ui.lyricsBody.append(node("p", "lyrics-message", message));
		applyLyricsVisibility();
		return;
	}

	if (lyrics.lines.length > 0) {
		const list = node("div", "lyrics-lines");
		for (const line of lyrics.lines) list.append(node("p", "lyrics-line", line.text));
		ui.lyricsBody.append(list);
	} else {
		const plain = node("pre", "lyrics-plain");
		plain.textContent = lyrics.plain;
		ui.lyricsBody.append(plain);
	}

	applyLyricsVisibility();
}

function resetLyrics() {
	state.lyricsSeq += 1;
	state.lyrics = { status: "idle", plain: "", lines: [], provider: "" };
	state.lyricsActive = -1;
	renderLyrics();
}

async function loadLyrics() {
	const sequence = ++state.lyricsSeq;
	state.lyrics = { status: "loading", plain: "", lines: [], provider: "" };
	state.lyricsActive = -1;
	renderLyrics();

	try {
		const data = await api("/api/queue/lyrics");
		if (sequence !== state.lyricsSeq) return;
		const parsed = normalizeLyrics(data);
		state.lyrics = {
			status: parsed.lines.length > 0 || parsed.plain ? "ready" : "empty",
			plain: parsed.plain,
			lines: parsed.lines,
			provider: parsed.provider,
		};
		state.lyricsActive = -1;
		renderLyrics();
		highlightLyrics(currentElapsed());
	} catch (error) {
		if (sequence !== state.lyricsSeq || error.status === 401) return;
		const empty = error.status === 404 || error.status === 409;
		state.lyrics = { status: empty ? "empty" : "error", plain: "", lines: [], provider: "" };
		renderLyrics();
	}
}

function setActiveLyric(index) {
	if (state.lyricsActive === index) return;
	state.lyricsActive = index;
	const lines = ui.lyricsBody.querySelectorAll(".lyrics-line");
	lines.forEach((element, i) => element.classList.toggle("active", i === index));
	const active = lines[index];
	if (active && isLyricsOpen()) active.scrollIntoView({ block: "center", behavior: "smooth" });
}

function highlightLyrics(elapsedMs) {
	if (state.lyrics.lines.length === 0) return;
	const position = Math.max(0, Number(elapsedMs) || 0);
	let index = -1;
	for (let i = 0; i < state.lyrics.lines.length; i += 1) {
		if (state.lyrics.lines[i].at <= position) index = i;
		else break;
	}
	setActiveLyric(index);
}

/* ------------------------------------------------------------------ player */

function setPlaying(playing) {
	ui.playPause.disabled = ui.skip.disabled = ui.stop.disabled = !playing;
}

function renderPlayPause() {
	const paused = state.paused;
	ui.playPause.classList.toggle("is-paused", paused);
	ui.playPause.title = paused ? "Resume" : "Pause";
	ui.playPause.setAttribute("aria-label", paused ? "Resume playback" : "Pause playback");
}

function updateProgress(elapsed) {
	const total = state.totalMs;
	const value = total > 0 ? Math.min(Math.max(elapsed, 0), total) : Math.max(elapsed, 0);
	const percent = total > 0 ? (value / total) * 100 : 0;
	ui.fill.style.width = `${percent}%`;
	ui.elapsed.textContent = clock(value);
	ui.total.textContent = clock(total);
	ui.progress.setAttribute("aria-valuenow", String(Math.round(percent)));
}

function stopTicking() {
	if (state.timer !== null) {
		clearInterval(state.timer);
		state.timer = null;
	}
}

function tick() {
	if (!state.current) return;
	const elapsed = state.paused
		? state.elapsedBase
		: state.elapsedBase + (performance.now() - state.anchor);
	updateProgress(elapsed);
	highlightLyrics(elapsed);
}

function startTicking() {
	stopTicking();
	state.timer = setInterval(tick, 250);
	tick();
}

function renderTrack(data) {
	const title = data.title || "Unknown title";
	const author = data.author || "Unknown artist";
	ui.title.textContent = ui.nowTitle.textContent = title;
	ui.author.textContent = ui.nowAuthor.textContent = author;
	ui.title.classList.remove("is-idle");
	setImage(ui.art, ui.artFallback, data.thumbnail);
	setImage(ui.nowThumb, ui.nowThumbFallback, data.thumbnail);
	setFavicon(data.thumbnail);
}

function setTrack(track, startMs = 0, totalMs = 0) {
	const data = trackData(track);
	if (!data) return;
	state.current = track;
	state.totalMs = Math.max(0, Number(data.durationMS) || Number(totalMs) || 0);
	state.elapsedBase = Math.max(0, Number(startMs) || 0);
	state.anchor = performance.now();
	state.paused = false;
	renderTrack(data);
	renderPlayPause();
	setPlaying(true);
	renderFilters();
	renderVolume();
	resetLyrics();
	void loadLyrics();
	startTicking();
	syncPresence();
}

function setIdle() {
	Object.assign(state, { current: null, totalMs: 0, paused: false });
	stopTicking();
	renderPlayPause();
	ui.title.textContent = "Nothing playing. Search a track to start";
	ui.title.classList.add("is-idle");
	ui.author.textContent = "";
	ui.nowTitle.textContent = "Nothing playing";
	ui.nowAuthor.textContent = "Use /play or search above";
	setImage(ui.art, ui.artFallback, null);
	setImage(ui.nowThumb, ui.nowThumbFallback, null);
	setFavicon(null);
	setPlaying(false);
	applyFilters([]);
	renderVolume();
	resetLyrics();
	updateProgress(0);
	syncPresence();
}

function applyPlayback(payload, paused) {
	if (!state.current) return;
	const ms = payload && payload.current ? Number(payload.current.value) : NaN;
	if (Number.isFinite(ms)) state.elapsedBase = Math.max(0, ms);
	else if (paused && !state.paused) state.elapsedBase += performance.now() - state.anchor;
	state.paused = paused;
	renderPlayPause();
	if (paused) {
		stopTicking();
		updateProgress(state.elapsedBase);
		highlightLyrics(state.elapsedBase);
	} else {
		state.anchor = performance.now();
		startTicking();
	}
	syncPresence();
}

async function loadCurrent() {
	try {
		const current = await api("/api/queue/current");
		const timestamp = current.timestamp || {};
		setTrack(current.track, timestamp.current?.value ?? 0, timestamp.total?.value ?? 0);
	} catch (error) {
		if (error.status === 404) setIdle();
		else if (error.status !== 401) toast("Could not load the current track.");
	}
}

/* ------------------------------------------------------------------- socket */

function connectSocket() {
	if (typeof io !== "function") return;
	const socket = io({ auth: { token } });
	state.socket = socket;
	const resetQueue = () => {
		setIdle();
		renderQueue([], 0);
	};
	socket.on("playerStart", (track) => {
		setTrack(track);
		scheduleQueueRefresh();
	});
	// `queueDelete` covers /stop and any teardown; `emptyQueue` covers the
	// natural end of the queue.
	socket.on("emptyQueue", resetQueue);
	socket.on("queueDelete", resetQueue);
	socket.on("playerPause", (payload) => applyPlayback(payload, true));
	socket.on("playerResume", (payload) => applyPlayback(payload, false));
	socket.on("audioFiltersUpdate", (payload) => {
		const names = filterNames(payload);
		if (names) applyFilters(names);
		else void loadFilters();
	});
	socket.on("volumeUpdate", (payload) => {
		if (payload && payload.volume !== undefined) applyVolume(payload.volume);
	});
	socket.on("lyricsUpdate", (payload) => {
		if (state.lyrics.lines.length === 0) return;
		const text = payload && typeof payload.line === "string" ? payload.line : "";
		if (!text) return;
		const at = Number(payload.timestamp);
		let index = Number.isFinite(at)
			? state.lyrics.lines.findIndex((line) => line.at === at)
			: -1;
		if (index === -1) index = state.lyrics.lines.findIndex((line) => line.text === text);
		if (index !== -1) setActiveLyric(index);
	});
	for (const event of [
		"audioTrackAdd",
		"audioTracksAdd",
		"audioTrackRemove",
		"audioTracksRemove",
	]) {
		socket.on(event, scheduleQueueRefresh);
	}
}

/* -------------------------------------------------------------------- boot */

ui.search.addEventListener("input", () => {
	clearTimeout(state.searchTimer);
	state.searchSeq += 1;
	const query = ui.search.value.trim();
	if (!query) {
		hideResults();
		return;
	}
	state.searchTimer = setTimeout(() => runSearch(query), 400);
});

document.addEventListener("click", (event) => {
	if (!ui.searchBox.contains(event.target)) hideResults();
	if (
		!ui.filtersPanel.hidden &&
		!ui.filtersPanel.contains(event.target) &&
		!ui.filtersToggle.contains(event.target)
	) {
		setFiltersOpen(false);
	}
	if (
		!ui.volumePanel.hidden &&
		!ui.volumePanel.contains(event.target) &&
		!ui.volumeToggle.contains(event.target)
	) {
		setVolumeOpen(false);
	}
});

document.addEventListener("keydown", (event) => {
	if (event.key === "Escape") {
		hideResults();
		setQueueOpen(false);
		setFiltersOpen(false);
		setVolumeOpen(false);
	}
});

ui.queueToggle.addEventListener("click", () =>
	setQueueOpen(!ui.queuePanel.classList.contains("open")),
);
ui.queueClose.addEventListener("click", () => setQueueOpen(false));

ui.filtersToggle.addEventListener("click", () => setFiltersOpen(ui.filtersPanel.hidden));
ui.filtersClose.addEventListener("click", () => setFiltersOpen(false));
ui.filtersClear.addEventListener("click", () => void clearFilters());

ui.volumeToggle.addEventListener("click", () => setVolumeOpen(ui.volumePanel.hidden));
ui.volumeRange.addEventListener("input", () => {
	applyVolume(ui.volumeRange.value);
	scheduleVolumeSend();
});
ui.volumeRange.addEventListener("change", () => {
	clearTimeout(state.volumeTimer);
	void sendVolume(state.volume);
});

async function runQueueCommand(path, notFound, failed) {
	try {
		await api(path, { method: "POST" });
		scheduleQueueRefresh();
		return true;
	} catch (error) {
		if (error.status === 404) toast(notFound);
		else if (error.status === 409) toast("There is no track to skip.");
		else if (error.status !== 401) toast(failed);
		return false;
	}
}

ui.playPause.addEventListener("click", async () => {
	if (!state.current) return;
	ui.playPause.disabled = true;
	try {
		const result = await api("/api/queue/toggle-pause", { method: "POST" });
		const paused = result && result.playbackState === "paused";
		applyPlayback(null, paused);
		toast(paused ? "Playback paused." : "Playback resumed.");
	} catch (error) {
		if (error.status === 404) toast("The bot isn't in a voice channel right now.");
		else if (error.status === 409) toast("There is no track to pause.");
		else if (error.status !== 401) toast("Could not change the playback state.");
	} finally {
		ui.playPause.disabled = state.current === null;
	}
});

ui.skip.addEventListener("click", () => {
	void runQueueCommand(
		"/api/queue/skip",
		"The bot isn't in a voice channel right now.",
		"Could not skip the track.",
	);
});

ui.stop.addEventListener("click", async () => {
	const stopped = await runQueueCommand(
		"/api/queue/stop",
		"Nothing is playing right now.",
		"Could not stop playback.",
	);
	if (!stopped) return;
	setIdle();
	renderQueue([], 0);
	toast("Playback stopped.");
});

async function boot() {
	if (isActivity) {
		showNotice("Connecting to Discord…", "Waiting for the activity handshake.");

		try {
			await bootstrapActivity();
		} catch (error) {
			console.error(error);
			showNotice("Could not start the activity", error?.message ?? String(error));
			return;
		}

		ui.noToken.hidden = true;
	}

	if (!token) {
		showNotice();
		return;
	}

	ui.app.hidden = false;
	setIdle();
	renderQueue([], 0);
	connectSocket();
	void Promise.allSettled([
		loadMeta(),
		loadCurrent(),
		refreshQueue(),
		loadFilters(),
		loadVolume(),
	]);
}

void boot();
