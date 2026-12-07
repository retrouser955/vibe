import { defineConfig } from "commandkit/config";
import { yangonKit } from "yangonkit";
import { ActivityEntryPointPlugin } from "./src/lib/activityEntryPoint.ts";

export default defineConfig({
	plugins: [
		yangonKit({
			convertToSnake: true,
		}),
		new ActivityEntryPointPlugin(),
	],
});
