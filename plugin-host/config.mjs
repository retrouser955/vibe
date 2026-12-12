import { z } from "zod";
import fs from "fs";
import path from "path";

const CONFIG_PATH = path.join(process.cwd(), "config.json");
/**
 * @type {undefined | ReturnType<typeof ConfigSchema['parse']>}
 */
let config = undefined;

const ConfigSchema = z.object({
    extractors: z.object({
        deezer: z.object({
            cache: z.union([
                z.boolean(),
                z.object({
                    directory: z.string(),
                    maxSongs: z.number(),
                    maxAge: z.number(),
                    cleanupInterval: z.number()
                })
            ]).optional()
        }).optional()
    }).optional()
});

if (fs.existsSync(CONFIG_PATH)) {
    const configFile = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

    const results = ConfigSchema.safeParse(configFile);

    if (results.success) {
        config = results.data;
    }
}

export function getConfig() {
    return config
}