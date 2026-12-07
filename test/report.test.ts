import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDoctorReport, plainReport, type DoctorFacts } from "../src/report.ts";

const base: DoctorFacts = {
	now: new Date("2026-12-07T12:50:00.000Z"),
	sessionId: "01a2519e-62e3-75f0-acdd-82a1193d4e7e",
	sessionName: "fix the parser",
	sessionFile: "/home/me/.pi/agent/sessions/s.jsonl",
	provider: "open-weights",
	model: "example-model",
	thinking: "off",
	contextWindow: 128_000,
	promptChars: 10_000,
	promptFromCapture: true,
	capture: {
		path: "/home/me/.pi/agent/prompt-doctor/2026-12-07T12-47-03-120Z-01a2519e.md",
		trigger: "first-request",
		at: new Date("2026-12-07T12:47:03.120Z"),
		chars: 10_000,
		sections: [
			{ name: "preamble", chars: 126 },
			{ name: "tools", chars: 2_000 },
			{ name: "project_context", chars: 4_000 },
		],
		tools: [{ name: "read", bytes: 2_000 }],
	},
	latestCapture: {
		path: "/home/me/.pi/agent/prompt-doctor/2026-12-07T12-47-03-120Z-01a2519e.md",
		at: new Date("2026-12-07T12:47:03.120Z"),
	},
	sections: [
		{ name: "preamble", chars: 126 },
		{ name: "tools", chars: 2_000 },
		{ name: "project_context", chars: 4_000 },
	],
	contextFiles: [{ path: "/home/me/work/AGENTS.md", chars: 4_000 }],
	skills: [{ name: "code-review" }],
	activeTools: ["read", "bash"],
	declaredTools: [{ name: "read", bytes: 2_000 }],
	customPrompt: false,
	appendSystemPromptChars: 0,
	customSections: [],
	logDir: "/home/me/.pi/agent/prompt-doctor",
	logCaptures: 1,
	logBytes: 30_000,
};

test("a healthy captured prompt reports no warnings", () => {
	const report = buildDoctorReport(base);
	assert.equal(report.checks.filter((check) => check.level === "warn" || check.level === "bad").length, 0);
	assert.deepEqual(
		report.checks.map((check) => check.text),
		["captured on the first request"],
	);
	const row = (label: string) => report.rows.find((entry) => entry.label === label)?.value ?? "";
	assert.match(row("session"), /fix the parser · 01a2519e · open-weights\/example-model · thinking off/);
	assert.match(row("capture"), /first request · .*2026-12-07T12-47-03-120Z-01a2519e\.md/);
	assert.match(row("prompt"), /9\.8 KB · ~2\.5k tokens/);
	assert.match(row("window"), /~3k tokens of 128k · 2\.3%/);
	assert.match(row("sections"), /preamble 126 B · tools 2 KB · project_context 3\.9 KB/);
	assert.match(row("context"), /1 file · 3\.9 KB · 40% of the prompt · largest AGENTS\.md 3\.9 KB/);
	assert.match(row("skills"), /1 loaded · code-review/);
	assert.match(row("tools"), /2 active · 2 KB of declarations/);
	assert.match(row("store"), /1 capture · 29 KB/);
});

test("no capture yet is a warning with the manual capture hint", () => {
	const { capture: _capture, ...withoutCapture } = base;
	const report = buildDoctorReport({
		...withoutCapture,
		promptFromCapture: false,
		sections: undefined,
		latestCapture: undefined,
	});
	const captureRow = report.rows.find((row) => row.label === "capture")?.value ?? "";
	assert.match(captureRow, /none yet · send a message, or run \/prompt-doctor capture/);
	assert.ok(report.checks.some((check) => check.level === "warn" && check.text.includes("no capture yet this session")));
	const sectionsRow = report.rows.find((row) => row.label === "sections")?.value ?? "";
	assert.match(sectionsRow, /available after the first request/);
});

test("capture failures and an unusable store are hard findings", () => {
	const report = buildDoctorReport({ ...base, captureError: "EACCES: permission denied", logDirError: "ENOENT" });
	assert.equal(report.checks[0]?.level, "bad");
	assert.match(report.checks[0]?.text ?? "", /last capture failed: EACCES/);
	assert.match(report.checks[1]?.text ?? "", /capture directory unavailable: ENOENT/);
	assert.match(
		report.rows.find((row) => row.label === "store")?.value ?? "",
		/unavailable · ENOENT/,
	);
});

test("large context and a large request produce actionable warnings", () => {
	const report = buildDoctorReport({
		...base,
		promptChars: 100_000,
		contextFiles: [
			{ path: "/home/me/work/AGENTS.md", chars: 80_000 },
			{ path: "/home/me/work/.pi/AGENTS.md", chars: 5_000 },
		],
		contextWindow: 40_000,
	});
	assert.ok(report.checks.some((check) => check.text === "project context is 85% of the prompt; largest is AGENTS.md (78 KB)"));
	assert.ok(report.checks.some((check) => check.text.includes("of the model's context window")));
});

test("missing tools, custom prompts and extension sections are diagnosed", () => {
	const report = buildDoctorReport({
		...base,
		activeTools: [],
		declaredTools: [],
		customPrompt: true,
		appendSystemPromptChars: 2_048,
		customSections: ["team_rules", "mcp"],
	});
	assert.ok(report.checks.some((check) => check.level === "warn" && check.text.includes("no tools are active")));
	assert.ok(report.checks.some((check) => check.level === "info" && check.text.includes("custom system prompt")));
	assert.ok(report.checks.some((check) => check.level === "info" && check.text.includes("--append-system-prompt adds 2 KB")));
	assert.ok(report.checks.some((check) => check.level === "info" && check.text.includes("extra prompt sections: team_rules, mcp")));
});

test("a manual capture says its prompt is not split into sections", () => {
	const report = buildDoctorReport({
		...base,
		capture: { ...base.capture!, trigger: "manual", sections: undefined },
		sections: undefined,
	});
	assert.match(report.rows.find((row) => row.label === "capture")?.value ?? "", /^manual · /);
	assert.match(report.rows.find((row) => row.label === "sections")?.value ?? "", /not split \(manual capture\)/);
	assert.ok(report.details.some((line) => line.startsWith("manual captures read pi's current base prompt")));
});

test("a live prompt is labelled and explained", () => {
	const { capture: _capture, ...withoutCapture } = base;
	const report = buildDoctorReport({
		...withoutCapture,
		promptFromCapture: false,
		sections: undefined,
		latestCapture: undefined,
	});
	assert.match(report.rows.find((row) => row.label === "prompt")?.value ?? "", /live prompt/);
	assert.ok(report.details.some((line) => line.startsWith("this is the live base prompt")));
});

test("a capture found after a reload is labelled and its sections are explained", () => {
	const report = buildDoctorReport({
		...base,
		capture: { ...base.capture!, trigger: "earlier", sections: undefined },
		promptFromCapture: false,
		sections: undefined,
	});
	assert.match(report.rows.find((row) => row.label === "capture")?.value ?? "", /^earlier this session · /);
	assert.match(
		report.rows.find((row) => row.label === "sections")?.value ?? "",
		/not loaded \(captured before this runtime\)/,
	);
	assert.match(report.rows.find((row) => row.label === "prompt")?.value ?? "", /live prompt/);
});

test("expanded details list the files and tools, and plainReport includes the checks", () => {
	const report = buildDoctorReport(base);
	assert.ok(report.details.some((line) => line.includes("session file")));
	assert.ok(report.details.some((line) => line.includes("/home/me/work/AGENTS.md")));
	assert.ok(report.details.some((line) => line.includes("read  2 KB")));
	assert.ok(report.details.some((line) => line.includes("prompt sections")));
	const plain = plainReport(report);
	assert.match(plain, /^prompt doctor/);
	assert.match(plain, /✓ captured on the first request/);
});
