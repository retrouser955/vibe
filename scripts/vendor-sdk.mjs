// copies discord-embedded-sdk to the browser
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "@discord", "embedded-app-sdk", "output");
const target = join(root, "public", "vendor", "embedded-app-sdk");

if (!existsSync(source)) {
	console.error("Missing @discord/embedded-app-sdk. Run `yarn install` first.");
	process.exit(1);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });

cpSync(source, target, {
	recursive: true,
	filter: (path) => statSync(path).isDirectory() || path.endsWith(".mjs"),
});

console.log("Vendored @discord/embedded-app-sdk into public/vendor/embedded-app-sdk");
