import { accessSync, chmodSync, constants, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { estimateTokens, formatBytes, formatChars, formatTokens } from "./format.ts";

/** Prompts above this are cut in the log; the header records the real size. */
export const MAX_PROMPT_CHARS = 1_000_000;
/** Newest captures kept in the store; older files are deleted after a write. */
export const MAX_CAPTURES = 20;
export const LATEST_NAME = "latest.md";

const CAPTURE_FILE = /^(.+)-([A-Za-z0-9]+)\.md$/;

export type CaptureTrigger = "first-request" | "manual";

export interface PromptSection {
	name: string;
	chars: number;
}

export interface DeclaredTool {
	name: string;
	description: string;
	/** Size of the tool declaration sent with the request, not just its schema. */
	bytes: number;
}

export interface PromptContent {
	text: string;
	/** Undefined when the caller cannot separate the prompt into its sections. */
	sections?: PromptSection[];
	tools: DeclaredTool[];
}

export interface CaptureMetadata {
	capturedAt: Date;
	trigger: CaptureTrigger;
	sessionId?: string;
	sessionFile?: string;
	model?: string;
	thinking?: string;
	cwd: string;
}

export interface CaptureWriteResult {
	path: string;
	latestPath: string;
	chars: number;
	truncated: boolean;
	sections: PromptSection[];
	tools: DeclaredTool[];
}

export interface CaptureFileInfo {
	path: string;
	bytes: number;
	modifiedAt: Date;
	sessionSlug: string;
}

export interface CaptureDirInfo {
	dir: string;
	captures: CaptureFileInfo[];
	bytes: number;
	latest?: CaptureFileInfo;
	error?: string;
}

/** Markdown fence longer than any backtick run inside the prompt, so the text stays literal. */
export function fenceFor(text: string): string {
	const longestRun = (text.match(/`+/g) ?? []).reduce((longest, run) => Math.max(longest, run.length), 0);
	return "`".repeat(Math.max(3, longestRun + 1));
}

export function buildCaptureMarkdown(
	meta: CaptureMetadata,
	content: PromptContent,
): { markdown: string; promptChars: number; truncated: boolean } {
	const promptChars = content.text.length;
	const truncated = promptChars > MAX_PROMPT_CHARS;
	const prompt = truncated ? content.text.slice(0, MAX_PROMPT_CHARS) : content.text;
	const sections = content.sections;
	const sectionsLine =
		sections === undefined
			? "not split (manual capture)"
			: sections.length === 0
				? "none (the prompt is one content block)"
				: sections.map((section) => `${section.name} ${formatBytes(section.chars)}`).join(" · ");
	const fence = fenceFor(prompt);

	const fields: Array<[string, string]> = [
		["captured", meta.capturedAt.toISOString()],
		[
			"trigger",
			meta.trigger === "first-request" ? "first request of the session" : "manual capture (/prompt-doctor capture)",
		],
		[
			"source",
			meta.trigger === "first-request"
				? "pi request context, before provider serialization"
				: "command context base prompt",
		],
	];
	if (meta.sessionId) fields.push(["session", meta.sessionId]);
	if (meta.sessionFile) fields.push(["session-file", meta.sessionFile]);
	if (meta.model) fields.push(["model", meta.model]);
	if (meta.thinking) fields.push(["thinking", meta.thinking]);
	fields.push(["cwd", meta.cwd]);
	fields.push(["size", `${formatChars(promptChars)} · ${formatTokens(estimateTokens(promptChars))} (estimate)`]);
	fields.push(["sections", sectionsLine]);
	const toolBytes = content.tools.reduce((total, tool) => total + tool.bytes, 0);
	fields.push([
		"tools",
		`${content.tools.length} declared${content.tools.length > 0 ? ` · ${formatBytes(toolBytes)}` : ""}`,
	]);

	const width = fields.reduce((longest, [name]) => Math.max(longest, name.length), 0);
	const lines = [
		"# pi prompt doctor capture",
		"",
		...fields.map(([name, value]) => `${name.padEnd(width)}  ${value}`),
		"",
		"## System prompt",
		"",
		`${fence}text`,
		prompt,
		fence,
	];
	if (truncated) {
		lines.push("", `> Prompt truncated to the first ${formatChars(MAX_PROMPT_CHARS)} of ${formatChars(promptChars)}.`);
	}
	lines.push("", "## Tool declarations", "");
	if (content.tools.length === 0) {
		lines.push("(none declared)");
	} else {
		lines.push("| Tool | Description | Declaration |", "| --- | --- | --- |");
		for (const tool of content.tools) {
			lines.push(`| ${markdownCell(tool.name)} | ${markdownCell(tool.description)} | ${formatBytes(tool.bytes)} |`);
		}
	}
	lines.push("");

	return { markdown: lines.join("\n"), promptChars, truncated };
}

export function writeCapture(dir: string, meta: CaptureMetadata, content: PromptContent): CaptureWriteResult {
	ensureDir(dir);
	const stamp = meta.capturedAt.toISOString().replaceAll(":", "-").replaceAll(".", "-");
	const path = join(dir, `${stamp}-${sessionSlug(meta.sessionId)}.md`);
	const { markdown, promptChars, truncated } = buildCaptureMarkdown(meta, content);

	writePrivateFile(path, markdown);
	const latestPath = join(dir, LATEST_NAME);
	writePrivateFile(latestPath, markdown);
	pruneCaptures(dir);

	return {
		path,
		latestPath,
		chars: promptChars,
		truncated,
		sections: content.sections ?? [],
		tools: content.tools,
	};
}

/**
 * Prepare and describe the capture store. Returns `error` instead of throwing so a
 * doctor report can explain an unusable directory rather than failing.
 */
export function inspectCaptureDir(dir: string): CaptureDirInfo {
	const info: CaptureDirInfo = { dir, captures: [], bytes: 0 };
	try {
		ensureDir(dir);
		accessSync(dir, constants.W_OK);
	} catch (error) {
		info.error = errorMessage(error);
		return info;
	}

	let names: string[];
	try {
		names = readdirSync(dir);
	} catch (error) {
		info.error = errorMessage(error);
		return info;
	}

	for (const name of names) {
		const match = CAPTURE_FILE.exec(name);
		if (!match || name === LATEST_NAME) continue;
		const path = join(dir, name);
		try {
			const stat = statSync(path);
			if (!stat.isFile()) continue;
			info.captures.push({
				path,
				bytes: stat.size,
				modifiedAt: stat.mtime,
				sessionSlug: match[2] ?? "",
			});
			info.bytes += stat.size;
		} catch {
			// A file that disappeared or cannot be read is not a capture the report can count.
		}
	}
	info.captures.sort((a, b) => b.path.localeCompare(a.path));
	const latest = info.captures[0];
	if (latest) info.latest = latest;
	return info;
}

/** The newest capture written by this session, if one survived a reload or restart. */
export function findSessionCapture(info: CaptureDirInfo, sessionId: string): CaptureFileInfo | undefined {
	const slug = sessionSlug(sessionId);
	return info.captures.find((capture) => capture.sessionSlug === slug);
}

function ensureDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	try {
		chmodSync(dir, 0o700);
	} catch {
		// Some platforms ignore POSIX modes; the files are still written with mode 0600 where supported.
	}
}

function writePrivateFile(path: string, content: string): void {
	writeFileSync(path, content, { encoding: "utf8", mode: 0o600 });
	try {
		chmodSync(path, 0o600);
	} catch {
		// See ensureDir.
	}
}

function pruneCaptures(dir: string): void {
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return;
	}
	const captures = names.filter((name) => name !== LATEST_NAME && CAPTURE_FILE.test(name)).sort();
	for (const name of captures.slice(0, Math.max(0, captures.length - MAX_CAPTURES))) {
		try {
			unlinkSync(join(dir, name));
		} catch {
			// Retention is best effort; an undeletable old capture must not hide the new one.
		}
	}
}

function sessionSlug(sessionId: string | undefined): string {
	return (sessionId ?? "").replace(/[^A-Za-z0-9]/g, "") || "ephemeral";
}

function markdownCell(value: string): string {
	const collapsed = value.replace(/\s+/g, " ").replaceAll("|", "\\|").trim();
	const description = collapsed.length > 100 ? `${collapsed.slice(0, 99)}…` : collapsed;
	return description || "—";
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
