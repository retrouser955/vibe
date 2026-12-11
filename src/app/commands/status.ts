import { player } from "@/createPlayer.ts";
import { emojis } from "@/lib/emojis.ts";
import { ChatInputCommandContext } from "commandkit";
import { Colors, EmbedBuilder } from "discord.js";
import { cpus, freemem, totalmem } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

/** Long enough for a stable CPU reading, short enough to stay interactive. */
const CPU_SAMPLE_MS = 250;
/**
 * Remedia collects process resources off-thread at most once per second, and
 * its process CPU figure needs two samples to exist. The first `/status` after
 * boot polls until it appears, but never waits longer than this.
 */
const REMEDIA_POLL_MS = 700;
const REMEDIA_MAX_WAIT_MS = 3000;

type CpuTally = {
	idle: number;
	total: number;
};

function cpuTally(): CpuTally {
	let idle = 0;
	let total = 0;

	for (const cpu of cpus()) {
		const times = cpu.times;
		idle += times.idle;
		total += times.user + times.nice + times.sys + times.idle + times.irq;
	}

	return { idle, total };
}

function formatPercent(value: number) {
	return `${Math.max(0, value).toFixed(1)}%`;
}

function formatBytes(bytes: number) {
	const megabytes = bytes / (1024 * 1024);
	return megabytes >= 1024 ? `${(megabytes / 1024).toFixed(1)} GB` : `${megabytes.toFixed(1)} MB`;
}

async function systemStats() {
	const before = cpuTally();
	const total = totalmem();
	await delay(CPU_SAMPLE_MS);
	const after = cpuTally();
	const free = freemem();

	const idle = after.idle - before.idle;
	const elapsed = after.total - before.total;
	const cpu = elapsed > 0 ? (1 - idle / elapsed) * 100 : 0;
	const used = Math.max(0, total - free);

	return {
		cpu: formatPercent(cpu),
		ram: `${formatBytes(used)} / ${formatBytes(total)} (${formatPercent((used / total) * 100)})`,
	};
}

type RemediaStats = {
	cpu: number | null;
	memory: number | null;
	/** True when the figures come from an embedded node, which shares the bot process. */
	embedded: boolean;
};

function remediaStats(): RemediaStats {
	const snapshots = player.nodeSnapshots ?? [];

	let cpu = 0;
	let memory = 0;
	let hasCpu = false;
	let hasMemory = false;
	let embedded = false;

	for (const node of snapshots) {
		const stats = node.statistics;
		if (!stats) continue;
		if (node.type === "embedded") embedded = true;

		if (typeof stats.cpu.processPercent === "number") {
			cpu += stats.cpu.processPercent;
			hasCpu = true;
		}

		// Resident bytes is the usual RSS figure; fall back to PSS when the
		// platform cannot report resident usage.
		const bytes = stats.memory.residentBytes ?? stats.memory.proportionalResidentBytes;
		if (typeof bytes === "number") {
			memory += bytes;
			hasMemory = true;
		}
	}

	return {
		cpu: hasCpu ? cpu : null,
		memory: hasMemory ? memory : null,
		embedded,
	};
}

async function warmedRemediaStats() {
	const startedAt = Date.now();
	let stats = remediaStats();

	// `processResources()` refreshes at most once per second and reports null
	// counters before its first two collections, so poll until it has data.
	while (
		(stats.cpu === null || stats.memory === null) &&
		Date.now() - startedAt < REMEDIA_MAX_WAIT_MS
	) {
		await delay(REMEDIA_POLL_MS);
		stats = remediaStats();
	}

	return stats;
}

$: SlashCommand("Show the CPU and RAM currently in use");
export default async function status({ interaction }: ChatInputCommandContext) {
	await interaction.deferReply();

	const [system, remedia] = await Promise.all([systemStats(), warmedRemediaStats()]);

	const scope = remedia.embedded ? " (whole process)" : "";
	const remediaCpu =
		remedia.cpu === null ? "Unavailable" : `${formatPercent(remedia.cpu)}${scope}`;
	const remediaRam =
		remedia.memory === null ? "Unavailable" : `${formatBytes(remedia.memory)}${scope}`;

	const embed = new EmbedBuilder()
		.setTitle(`${emojis.status} Status`)
		.setColor(Colors.Blue)
		.addFields(
			{
				name: `${emojis.web} Total Stats`,
				value: `**CPU:** ${system.cpu}\n**RAM:** ${system.ram}`,
			},
			{
				name: `${emojis.activity} Remedia Stats`,
				value: `**CPU:** ${remediaCpu}\n**RAM:** ${remediaRam}`,
			},
		);

	if (remedia.embedded) {
		embed.setFooter({
			text: "Remedia runs in the bot process, so its CPU and RAM include the whole bot.",
		});
	}

	await interaction.editReply({ embeds: [embed] });
}
