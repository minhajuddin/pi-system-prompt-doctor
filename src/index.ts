import { join } from "node:path";
import { getCurrentSystemMessage, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import {
	getAgentDir,
	type ExtensionAPI,
	type ExtensionCommandContext,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import {
	findSessionCapture,
	inspectCaptureDir,
	writeCapture,
	type CaptureMetadata,
	type CaptureTrigger,
	type DeclaredTool,
	type PromptContent,
} from "./capture.ts";
import { buildDoctorReport, plainReport, symbolFor, type CaptureSummary, type DoctorReport } from "./report.ts";

const ENTRY_TYPE = "prompt-doctor-report";
const COMMAND = "prompt-doctor";

type Snapshot = {
	attempted: boolean;
	firstRequest?: CaptureSummary;
	manual?: CaptureSummary;
	error?: string;
};

export default function (pi: ExtensionAPI) {
	const captureDir = join(getAgentDir(), "prompt-doctor");
	let state: Snapshot = fresh();

	pi.on("session_start", () => {
		state = fresh();
	});

	// `context_with_system` is the request's transcript after context handlers ran, so the
	// rendered prompt is what the provider receives (before serialization rewrites).
	pi.on("context_with_system", (event, ctx) => {
		if (state.attempted) return;
		state.attempted = true;
		const capturedAt = new Date();
		try {
			const content = contentFromMessages(event.messages);
			if (!content.text) throw new Error("no system prompt in the request context");
			const result = writeCapture(captureDir, metadata(ctx, capturedAt, "first-request"), content);
			state.firstRequest = {
				path: result.path,
				trigger: "first-request",
				at: capturedAt,
				chars: result.chars,
				sections: result.sections,
				tools: result.tools.map((tool) => ({ name: tool.name, bytes: tool.bytes })),
			};
			state.error = undefined;
			if (ctx.hasUI) ctx.ui.notify("system prompt captured · /prompt-doctor", "info");
		} catch (error) {
			state.error = errorMessage(error);
			if (ctx.hasUI) ctx.ui.notify(`prompt doctor: ${state.error}`, "warning");
		}
	});

	pi.registerEntryRenderer<DoctorReport>(ENTRY_TYPE, (entry, { expanded, keyHint }, theme) => {
		const report = entry.data;
		if (!report) return new Text(theme.fg("warning", "[prompt doctor] missing report data"), 0, 0);

		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(new Text(theme.fg("accent", theme.bold("prompt doctor")), 0, 0));
		const labelWidth = report.rows.reduce((longest, row) => Math.max(longest, row.label.length), 0);
		for (const row of report.rows) {
			box.addChild(new Text(`${theme.fg("muted", row.label.padEnd(labelWidth))}  ${row.value}`, 0, 0));
		}
		if (report.checks.length > 0) {
			box.addChild(new Text("", 0, 0));
			for (const check of report.checks) {
				const color =
					check.level === "ok"
						? "success"
						: check.level === "warn"
							? "warning"
							: check.level === "bad"
								? "error"
								: "dim";
				box.addChild(new Text(`${theme.fg(color, symbolFor(check.level))} ${check.text}`, 0, 0));
			}
		}
		if (expanded) {
			if (report.details.length > 0) {
				box.addChild(new Text("", 0, 0));
				for (const detail of report.details) {
					box.addChild(new Text(theme.fg("dim", detail), 0, 0));
				}
			}
		} else if (report.details.length > 0) {
			box.addChild(new Text(theme.fg("dim", `(${keyHint("app.tools.expand", "to expand")})`), 0, 0));
		}
		return box;
	});

	pi.registerCommand(COMMAND, {
		description: "Show where the system prompt was captured and check its health",
		getArgumentCompletions: (prefix) => {
			const value = prefix.trim();
			return value === "" || "capture".startsWith(value)
				? [{ value: "capture", label: "capture", description: "Write a snapshot of the current base prompt now" }]
				: null;
		},
		handler: async (args, ctx) => {
			const action = args.trim();
			if (action === "capture") {
				state = captureNow(pi, ctx, state, captureDir);
				return;
			}
			if (action) {
				ctx.ui.notify("Usage: /prompt-doctor [capture]", "warning");
				return;
			}

			const report = buildReport(pi, ctx, state, captureDir);
			if (ctx.mode === "tui") {
				pi.appendEntry(ENTRY_TYPE, report);
			} else {
				ctx.ui.notify(plainReport(report), "info");
			}
		},
	});
}

function contentFromMessages(messages: Parameters<typeof getCurrentSystemPrompt>[0]): PromptContent {
	const text = getCurrentSystemPrompt(messages);
	const head = getCurrentSystemMessage(messages);
	const sections: PromptContent["sections"] = [];
	if (head) {
		const contentChars = contentLength(head.content);
		if (contentChars > 0) sections.push({ name: "content", chars: contentChars });
		for (const [name, value] of Object.entries(head.sections ?? {})) {
			if (value !== null) sections.push({ name, chars: value.length });
		}
	}
	const tools = getCurrentTools(messages).map((tool) => ({
		name: tool.name,
		description: tool.description ?? "",
		bytes: declarationBytes(tool),
	}));
	return { text, sections, tools };
}

function contentLength(content: unknown): number {
	if (typeof content === "string") return content.length;
	if (Array.isArray(content)) {
		return content.reduce((total, part) => {
			if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
				return total + part.text.length;
			}
			return total;
		}, 0);
	}
	return 0;
}

function captureNow(
	pi: ExtensionAPI,
	ctx: ExtensionCommandContext,
	state: Snapshot,
	captureDir: string,
): Snapshot {
	const text = ctx.getSystemPrompt();
	if (!text) {
		ctx.ui.notify("prompt doctor: the current system prompt is empty", "warning");
		return state;
	}
	const capturedAt = new Date();
	try {
		const result = writeCapture(captureDir, metadata(ctx, capturedAt, "manual"), {
			text,
			tools: activeTools(pi),
		});
		ctx.ui.notify(`system prompt captured · ${result.path}`, "info");
		return {
			...state,
			manual: {
				path: result.path,
				trigger: "manual",
				at: capturedAt,
				chars: result.chars,
				tools: result.tools.map((tool) => ({ name: tool.name, bytes: tool.bytes })),
			},
			error: undefined,
		};
	} catch (error) {
		ctx.ui.notify(`prompt doctor: ${errorMessage(error)}`, "warning");
		return { ...state, error: errorMessage(error) };
	}
}

function buildReport(pi: ExtensionAPI, ctx: ExtensionCommandContext, state: Snapshot, captureDir: string): DoctorReport {
	const options = ctx.getSystemPromptOptions();
	const sessionId = ctx.sessionManager.getSessionId();
	const store = inspectCaptureDir(captureDir);
	const livePromptChars = ctx.getSystemPrompt().length;
	const fromDisk = !state.firstRequest && !state.manual ? findSessionCapture(store, sessionId) : undefined;
	const capture: CaptureSummary | undefined =
		state.firstRequest ??
		state.manual ??
		(fromDisk
			? {
					path: fromDisk.path,
					trigger: "earlier",
					at: fromDisk.modifiedAt,
					chars: livePromptChars,
					tools: [],
				}
			: undefined);
	const currentTools = activeTools(pi).map((tool) => ({ name: tool.name, bytes: tool.bytes }));
	const declaredTools = capture && capture.tools.length > 0 ? capture.tools : currentTools;
	const contextFiles = (options.contextFiles ?? []).map((file) => ({ path: file.path, chars: file.content.length }));
	const skills = (options.skills ?? []).map((skill) => ({ name: skill.name }));

	return buildDoctorReport({
		now: new Date(),
		sessionId,
		sessionName: ctx.sessionManager.getSessionName(),
		sessionFile: ctx.sessionManager.getSessionFile(),
		provider: ctx.model?.provider,
		model: ctx.model?.id,
		thinking: ctx.thinkingLevel,
		contextWindow: ctx.model?.contextWindow,
		promptChars: capture ? capture.chars : livePromptChars,
		promptFromCapture: capture !== undefined && capture.trigger !== "earlier",
		capture,
		latestCapture: store.latest
			? { path: store.latest.path, at: store.latest.modifiedAt }
			: undefined,
		captureError: state.error,
		sections: capture?.sections,
		contextFiles,
		skills,
		activeTools: pi.getActiveTools(),
		declaredTools,
		customPrompt: Boolean(options.customPrompt),
		appendSystemPromptChars: options.appendSystemPrompt?.length ?? 0,
		customSections: Object.keys(options.sections ?? {}),
		logDir: store.dir,
		logDirError: store.error,
		logCaptures: store.captures.length,
		logBytes: store.bytes,
	});
}

function activeTools(pi: ExtensionAPI): DeclaredTool[] {
	const active = new Set(pi.getActiveTools());
	return pi
		.getAllTools()
		.filter((tool) => active.has(tool.name))
		.map((tool) => ({
			name: tool.name,
			description: tool.description,
			bytes: declarationBytes(tool),
		}));
}

function declarationBytes(tool: { name: string; description: string; parameters: unknown }): number {
	try {
		return JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }).length;
	} catch {
		return 0;
	}
}

function metadata(ctx: ExtensionContext, capturedAt: Date, trigger: CaptureTrigger): CaptureMetadata {
	const model = ctx.model;
	return {
		capturedAt,
		trigger,
		sessionId: ctx.sessionManager.getSessionId(),
		sessionFile: ctx.sessionManager.getSessionFile() ?? undefined,
		model: model ? `${model.provider}/${model.id}` : undefined,
		thinking: ctx.thinkingLevel,
		cwd: ctx.cwd,
	};
}

function fresh(): Snapshot {
	return { attempted: false };
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
