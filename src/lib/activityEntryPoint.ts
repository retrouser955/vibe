import {
	RuntimePlugin,
	type CommandData,
	type CommandKitPluginRuntime,
	type PreRegisterCommandsEvent,
} from "commandkit";
import { ApplicationCommandType, EntryPointCommandHandlerType } from "discord.js";

// injects a command into for the activity
const ENTRY_POINT_COMMAND = {
	name: "launch",
	description: "Open the Vibe player inside Discord.",
	type: ApplicationCommandType.PrimaryEntryPoint,
	handler: EntryPointCommandHandlerType.DiscordLaunchActivity,
};

export class ActivityEntryPointPlugin extends RuntimePlugin {
	readonly name = "activity-entry-point";

	constructor() {
		super({});
	}

	async onBeforeRegisterGlobalCommands(
		_ctx: CommandKitPluginRuntime,
		event: PreRegisterCommandsEvent,
	): Promise<void> {
		if (process.env["ACTIVITY_ENTRY_POINT"] === "false") return;

		const registered = event.commands.some(
			(command) => command.type === ApplicationCommandType.PrimaryEntryPoint,
		);

		if (registered) return;

		event.commands.push(ENTRY_POINT_COMMAND as unknown as CommandData);
	}
}
