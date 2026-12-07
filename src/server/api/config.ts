import { getActivityClientId } from "@/lib/activity.ts";
import { api } from "./router.ts";

api.get("/config", (_req, res) => {
	const clientId = getActivityClientId();

	if (!clientId) {
		res.status(500).json({ message: "DISCORD_CLIENT_ID is not a valid application id." });
		return;
	}

	res.set("Cache-Control", "no-store");
	res.json({ clientId });
});
