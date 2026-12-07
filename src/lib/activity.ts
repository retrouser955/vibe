const SNOWFLAKE = /^\d{17,20}$/;

export function getActivityClientId() {
	const configured = process.env["DISCORD_CLIENT_ID"];
	if (configured && SNOWFLAKE.test(configured)) return configured;

	const fallback = process.env["USER_ID"];
	return fallback && SNOWFLAKE.test(fallback) ? fallback : null;
}
