import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension from "../src/index.ts";
import type { DoctorReport } from "../src/report.ts";

type Renderer = (
	entry: { data?: DoctorReport },
	options: { expanded: boolean; keyHint: (id: string, description: string) => string },
	theme: unknown,
) => { render(width: number): string[] };

const report: DoctorReport = {
	generatedAt: "2026-12-07T12:50:00.000Z",
	rows: [
		{ label: "capture", value: "first request · 12:47:03 · /tmp/prompt-doctor/latest.md" },
		{ label: "prompt", value: "45 KB · ~11k tokens (estimate)" },
		{ label: "tools", value: "2 active · 2 KB of declarations" },
	],
	checks: [
		{ level: "warn", text: "project context is 96% of the prompt" },
		{ level: "ok", text: "captured on the first request" },
	],
	details: ["context files", "  /work/AGENTS.md  38 KB", "tool declarations", "  read  2 KB"],
};

const theme = {
	fg: (_color: string, text: string) => text,
	bg: (_color: string, text: string) => text,
	bold: (text: string) => text,
};

function rendererFromExtension(): Renderer {
	let renderer: Renderer | undefined;
	const fake = {
		on: () => () => {},
		registerEntryRenderer: (_type: string, next: Renderer) => {
			renderer = next;
		},
		registerCommand: () => {},
	} as unknown as ExtensionAPI;
	extension(fake);
	assert.ok(renderer, "the extension registers an entry renderer");
	return renderer;
}

test("the doctor card renders collapsed and expanded without throwing", () => {
	const renderer = rendererFromExtension();
	const collapsed = renderer({ data: report }, { expanded: false, keyHint: () => "ctrl+e to expand" }, theme)
		.render(100)
		.join("\n");
	assert.match(collapsed, /prompt doctor/);
	assert.match(collapsed, /first request · 12:47:03/);
	assert.match(collapsed, /project context is 96% of the prompt/);
	assert.match(collapsed, /ctrl\+e to expand/);
	assert.doesNotMatch(collapsed, /\/work\/AGENTS\.md/);

	const expanded = renderer({ data: report }, { expanded: true, keyHint: () => "ctrl+e" }, theme)
		.render(100)
		.join("\n");
	assert.match(expanded, /\/work\/AGENTS\.md/);
	assert.match(expanded, /read  2 KB/);
});

test("the doctor card handles a narrow terminal", () => {
	const renderer = rendererFromExtension();
	const lines = renderer({ data: report }, { expanded: true, keyHint: () => "ctrl+e" }, theme).render(24);
	assert.ok(lines.length > 0);
	for (const line of lines) {
		// Text wraps; no renderer path may throw or emit an empty width.
		assert.ok(typeof line === "string");
	}
});
