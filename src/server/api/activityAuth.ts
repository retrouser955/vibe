import { generateJWT } from "@/web/createSecureToken.ts";
import { getActivityClientId } from "@/lib/activity.ts";
import { api } from "./router.ts";

const DISCORD_API = "https://discord.com/api/v10";
const REQUEST_TIMEOUT_MS = 10_000;

// RPC AUTHORIZE has no redirect_uri argument: the Discord client binds the code
// to one of the app's registered OAuth2 redirects (the first one). The token
// exchange has to echo that exact value or Discord answers `Missing
// "redirect_uri" in request`. Override it when the portal's first redirect is
// not the placeholder.
const DEFAULT_REDIRECT_URI = "https://127.0.0.1";

async function discordJSON<T>(path: string, init?: RequestInit): Promise<T | null> {
	const response = await fetch(`${DISCORD_API}${path}`, {
		...init,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});

	if (!response.ok) return null;
	return (await response.json()) as T;
}

api.post("/token", async (req, res) => {
	res.set("Cache-Control", "no-store");

	const { code, guildId } = (req.body ?? {}) as { code?: unknown; guildId?: unknown };

	if (typeof code !== "string" || !code || code.length > 512) {
		res.status(400).json({ message: "Bad request." });
		return;
	}

	if (typeof guildId !== "string" || !/^\d{17,20}$/.test(guildId)) {
		res.status(400).json({ message: "Bad request." });
		return;
	}

	const clientId = getActivityClientId();
	const clientSecret = process.env["DISCORD_CLIENT_SECRET"];
	const redirectUri = process.env["DISCORD_REDIRECT_URI"] || DEFAULT_REDIRECT_URI;

	if (!clientId || !clientSecret) {
		res.status(500).json({
			message: "Set DISCORD_CLIENT_ID (application id) and DISCORD_CLIENT_SECRET in .env.",
		});
		return;
	}

	try {
		const tokenResponse = await fetch(`${DISCORD_API}/oauth2/token`, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				client_id: clientId,
				client_secret: clientSecret,
				grant_type: "authorization_code",
				code,
				redirect_uri: redirectUri,
			}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});

		const token = (await tokenResponse.json().catch(() => null)) as {
			access_token?: string;
			error?: string;
			error_description?: string;
		} | null;

		const accessToken = token?.access_token;

		if (!tokenResponse.ok || !accessToken) {
			res.status(401).json({
				message:
					token?.error_description ??
					token?.error ??
					"Invalid authorization code for the configured DISCORD_REDIRECT_URI.",
			});
			return;
		}

		const headers = { Authorization: `Bearer ${accessToken}` };
		const [me, guilds] = await Promise.all([
			discordJSON<{ id?: string }>("/users/@me", { headers }),
			discordJSON<Array<{ id?: string }>>("/users/@me/guilds", { headers }),
		]);

		if (!me?.id || !Array.isArray(guilds)) {
			res.status(401).json({ message: "Could not read the authorizing user." });
			return;
		}

		// The guild id comes from the Discord client, so only trust it once the
		// user's own token proves they are a member of that guild.
		if (!guilds.some((guild) => guild?.id === guildId)) {
			res.status(403).json({ message: "Not a member of that guild." });
			return;
		}

		res.json({ access_token: accessToken, token: generateJWT(me.id, guildId) });
	} catch {
		res.status(502).json({ message: "Could not reach Discord." });
	}
});
