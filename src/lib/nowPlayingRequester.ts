import type { Track } from "discord-player";
import { User } from "discord.js";
import client from "../app.ts";

export type CardRequesterInfo = {
	id: string | null;
	name: string;
	avatarURL: string | null;
};

async function fetchUser(id: string) {
	const cached = client.users.cache.get(id);
	if (cached) return cached;

	try {
		return await client.users.fetch(id);
	} catch {
		return null;
	}
}

function describe(user: User): CardRequesterInfo {
	return {
		id: user.id,
		name: user.displayName ?? user.username,
		avatarURL: user.displayAvatarURL({ extension: "png", size: 256, forceStatic: true }),
	};
}

export async function resolveRequester(track: Track): Promise<CardRequesterInfo | null> {
	const requested = track.requestedBy;
	if (!requested) return null;

	if (requested instanceof User) return describe(requested);

	if (typeof requested === "string") {
		const user = await fetchUser(requested);
		return user ? describe(user) : null;
	}

	const requestedId =
		typeof requested.id === "string" && requested.id.length > 0 ? requested.id : null;

	if (requestedId) {
		const user = await fetchUser(requestedId);
		if (user) return describe(user);
	}

	const name =
		typeof requested.username === "string" && requested.username.length > 0
			? requested.username
			: null;

	if (name) return { id: requestedId, name, avatarURL: null };
	return null;
}
