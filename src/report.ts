import { basename } from "node:path";
import type { CaptureTrigger, PromptSection } from "./capture.ts";
import {
	estimateTokens,
	formatBytes,
	formatChars,
	formatClock,
	formatPercent,
	formatTokens,
	formatWindow,
} from "./format.ts";

export type CheckLevel = "ok" | "info" | "warn" | "bad";

export interface DoctorCheck {
	level: CheckLevel;
	text: string;
}

export interface DoctorRow {
	label: string;
	value: string;
}

export interface DoctorReport {
	generatedAt: string;
	rows: DoctorRow[];
	checks: DoctorCheck[];
	/** Shown only when the report card is expanded. */
	details: string[];
}

export interface CaptureSummary {
	path: string;
	trigger: CaptureTrigger | "earlier";
	at: Date;
	chars: number;
	sections?: PromptSection[];
	tools: Array<{ name: string; bytes: number }>;
}

export interface DoctorFacts {
	now: Date;
	sessionId: string;
	sessionName?: string;
	sessionFile?: string;
	provider?: string;
	model?: string;
	thinking?: string;
	contextWindow?: number;
	promptChars: number;
	/** True when `promptChars` came from the captured request rather than the live base prompt. */
	promptFromCapture: boolean;
	capture?: CaptureSummary;
	latestCapture?: { path: string; at: Date };
	captureError?: string;
	sections?: PromptSection[];
	contextFiles: Array<{ path: string; chars: number }>;
	skills: Array<{ name: string }>;
	activeTools: string[];
	declaredTools: Array<{ name: string; bytes: number }>;
	customPrompt: boolean;
	appendSystemPromptChars: number;
	customSections: string[];
	logDir: string;
	logDirError?: string;
	logCaptures: number;
	logBytes: number;
}

const CHECK_PRIORITY: Record<CheckLevel, number> = { bad: 0, warn: 1, ok: 2, info: 3 };

/**
 * Turn measured prompt facts into the doctor report. Pure: every filesystem or
 * session read happens in the command handler, which keeps the checks testable.
 */
export function buildDoctorReport(facts: DoctorFacts): DoctorReport {
	const promptTokens = estimateTokens(facts.promptChars);
	const toolChars = sum(facts.declaredTools.map((tool) => tool.bytes));
	const requestTokens = estimateTokens(facts.promptChars + toolChars);
	const contextChars = sum(facts.contextFiles.map((file) => file.chars));

	const rows: DoctorRow[] = [
		{ label: "session", value: sessionValue(facts) },
		{ label: "capture", value: captureValue(facts) },
		{
			label: "prompt",
			value: `${formatBytes(facts.promptChars)} · ${formatTokens(promptTokens)} (estimate)${facts.promptFromCapture ? "" : " · live prompt"}`,
		},
	];

	if (facts.contextWindow) {
		rows.push({
			label: "window",
			value: `${formatTokens(requestTokens)} of ${formatWindow(facts.contextWindow)} · ${formatPercent(requestTokens / facts.contextWindow)} (prompt + tools)`,
		});
	}

	rows.push(
		{ label: "sections", value: sectionsValue(facts) },
		{ label: "context", value: contextValue(facts, contextChars) },
		{ label: "skills", value: skillsValue(facts.skills) },
		{
			label: "tools",
			value: `${facts.activeTools.length} active${facts.activeTools.length === 0 ? "" : ` · ${formatBytes(toolChars)} of declarations`}`,
		},
		{
			label: "store",
			value: facts.logDirError
				? `unavailable · ${facts.logDirError}`
				: `${facts.logCaptures} capture${facts.logCaptures === 1 ? "" : "s"} · ${formatBytes(facts.logBytes)} · ${facts.logDir}`,
		},
	);

	const checks: DoctorCheck[] = [];
	if (facts.captureError) checks.push({ level: "bad", text: `last capture failed: ${facts.captureError}` });
	if (facts.logDirError) checks.push({ level: "bad", text: `capture directory unavailable: ${facts.logDirError}` });
	if (facts.capture) {
		checks.push({
			level: "ok",
			text: facts.capture.trigger === "manual" ? "manual capture written" : "captured on the first request",
		});
	} else if (!facts.captureError) {
		checks.push({ level: "warn", text: "no capture yet this session; send a message or run /prompt-doctor capture" });
	}

	const windowShare = facts.contextWindow ? requestTokens / facts.contextWindow : 0;
	if (windowShare > 0.5) {
		checks.push({
			level: "warn",
			text: `prompt + tool declarations take ${formatPercent(windowShare)} of the model's context window`,
		});
	}
	const contextShare = facts.promptChars > 0 ? contextChars / facts.promptChars : 0;
	if (facts.contextFiles.length > 0 && contextShare > 0.5) {
		const largest = [...facts.contextFiles].sort((a, b) => b.chars - a.chars)[0];
		const largestLabel = largest ? `; largest is ${basename(largest.path)} (${formatBytes(largest.chars)})` : "";
		checks.push({
			level: "warn",
			text: `project context is ${formatPercent(contextShare)} of the prompt${largestLabel}`,
		});
	}
	if (facts.activeTools.length === 0) {
		checks.push({ level: "warn", text: "no tools are active; the model cannot read or edit files" });
	}
	if (facts.customPrompt) {
		checks.push({
			level: "info",
			text: "a custom system prompt is active (SYSTEM.md, --system-prompt, or an extension)",
		});
	}
	if (facts.appendSystemPromptChars > 0) {
		checks.push({
			level: "info",
			text: `--append-system-prompt adds ${formatBytes(facts.appendSystemPromptChars)}`,
		});
	}
	if (facts.customSections.length > 0) {
		checks.push({ level: "info", text: `extra prompt sections: ${facts.customSections.join(", ")}` });
	}
	checks.sort((a, b) => CHECK_PRIORITY[a.level] - CHECK_PRIORITY[b.level]);

	const details: string[] = [];
	if (facts.sessionFile) details.push(`session file  ${facts.sessionFile}`);
	if (facts.capture) {
		details.push(`capture       ${facts.capture.path} (${formatChars(facts.capture.chars)})`);
	} else if (facts.latestCapture) {
		details.push(`latest        ${facts.latestCapture.path}`);
		details.push("note          the latest capture belongs to a different session; this session's first request has not run yet");
	}
	if (facts.contextFiles.length > 0) {
		details.push("", "context files");
		for (const file of facts.contextFiles) details.push(`  ${file.path}  ${formatBytes(file.chars)}`);
	}
	if (facts.declaredTools.length > 0) {
		details.push("", "tool declarations");
		for (const tool of facts.declaredTools) details.push(`  ${tool.name}  ${formatBytes(tool.bytes)}`);
	}
	if (facts.sections && facts.sections.length > 0) {
		details.push("", "prompt sections");
		for (const section of facts.sections) details.push(`  ${section.name}  ${formatChars(section.chars)}`);
	}
	if (facts.skills.length > 0) {
		details.push("", "skills");
		for (const skill of facts.skills) details.push(`  ${skill.name}`);
	}
	details.push("", captureNote(facts));

	return { generatedAt: facts.now.toISOString(), rows, checks, details };
}

function captureNote(facts: DoctorFacts): string {
	if (facts.capture?.trigger === "manual") {
		return "manual captures read pi's current base prompt; per-turn before_agent_start changes may not be included";
	}
	if (!facts.capture) {
		return "this is the live base prompt; the first request capture will include per-turn changes and payload composition";
	}
	return "captured from pi's request context before provider serialization; provider hooks can still rewrite the payload";
}

/** Plain-text form for RPC or non-TUI surfaces. */
export function plainReport(report: DoctorReport): string {
	const width = report.rows.reduce((longest, row) => Math.max(longest, row.label.length), 0);
	const lines = [
		"prompt doctor",
		...report.rows.map((row) => `${row.label.padEnd(width)}  ${row.value}`),
	];
	if (report.checks.length > 0) {
		lines.push("", ...report.checks.map((check) => `${symbolFor(check.level)} ${check.text}`));
	}
	return lines.join("\n");
}

export function symbolFor(level: CheckLevel): string {
	switch (level) {
		case "ok":
			return "✓";
		case "warn":
			return "!";
		case "bad":
			return "✗";
		default:
			return "·";
	}
}

function sessionValue(facts: DoctorFacts): string {
	const parts: string[] = [];
	if (facts.sessionName) parts.push(facts.sessionName);
	parts.push(facts.sessionId.slice(0, 8) || "ephemeral");
	if (facts.model) parts.push(`${facts.provider ? `${facts.provider}/` : ""}${facts.model}`);
	if (facts.thinking) parts.push(`thinking ${facts.thinking}`);
	return parts.join(" · ");
}

function captureValue(facts: DoctorFacts): string {
	if (facts.capture) {
		const trigger =
			facts.capture.trigger === "first-request"
				? "first request"
				: facts.capture.trigger === "manual"
					? "manual"
					: "earlier this session";
		return `${trigger} · ${formatClock(facts.capture.at)} · ${facts.capture.path}`;
	}
	if (facts.latestCapture) {
		return `not yet this session · latest ${formatClock(facts.latestCapture.at)} · ${facts.latestCapture.path}`;
	}
	return "none yet · send a message, or run /prompt-doctor capture";
}

function sectionsValue(facts: DoctorFacts): string {
	if (facts.sections) {
		if (facts.sections.length === 0) return "none (the prompt is one content block)";
		const shown = facts.sections.slice(0, 8).map((section) => `${section.name} ${formatBytes(section.chars)}`);
		if (facts.sections.length > shown.length) shown.push(`+${facts.sections.length - shown.length} more`);
		return shown.join(" · ");
	}
	if (!facts.capture) return "available after the first request";
	return facts.capture.trigger === "manual"
		? "not split (manual capture)"
		: "not loaded (captured before this runtime)";
}

function contextValue(facts: DoctorFacts, contextChars: number): string {
	if (facts.contextFiles.length === 0) return "none";
	const share = facts.promptChars > 0 ? ` · ${formatPercent(contextChars / facts.promptChars)} of the prompt` : "";
	const largest = [...facts.contextFiles].sort((a, b) => b.chars - a.chars)[0];
	const largestValue = largest ? ` · largest ${basename(largest.path)} ${formatBytes(largest.chars)}` : "";
	return `${facts.contextFiles.length} file${facts.contextFiles.length === 1 ? "" : "s"} · ${formatBytes(contextChars)}${share}${largestValue}`;
}

function skillsValue(skills: Array<{ name: string }>): string {
	if (skills.length === 0) return "none";
	const names = skills.slice(0, 3).map((skill) => skill.name);
	const suffix = skills.length > names.length ? ", …" : "";
	return `${skills.length} loaded · ${names.join(", ")}${suffix}`;
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}
