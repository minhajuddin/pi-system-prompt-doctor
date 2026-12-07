import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
	MAX_CAPTURES,
	MAX_PROMPT_CHARS,
	buildCaptureMarkdown,
	fenceFor,
	findSessionCapture,
	inspectCaptureDir,
	writeCapture,
	type CaptureMetadata,
} from "../src/capture.ts";

const meta: CaptureMetadata = {
	capturedAt: new Date("2026-12-07T12:47:03.120Z"),
	trigger: "first-request",
	sessionId: "01a2519e-62e3-75f0-acdd-82a1193d4e7e",
	sessionFile: "/home/me/.pi/agent/sessions/s.jsonl",
	model: "open-weights/example-model",
	thinking: "off",
	cwd: "/home/me/work",
};

function tempDir(): string {
	return mkdtempSync(join(tmpdir(), "prompt-doctor-test-"));
}

test("fenceFor outgrows every backtick run in the prompt", () => {
	assert.equal(fenceFor("plain prompt"), "```");
	assert.equal(fenceFor("a ` b"), "```");
	assert.equal(fenceFor("a ``` b"), "````");
	assert.equal(fenceFor("a ````` b"), "``````");
});

test("buildCaptureMarkdown records metadata, section sizes and the exact prompt", () => {
	const prompt = "You are a helpful assistant.\n\n<tools>\n- read: Read files\n</tools>";
	const { markdown, promptChars, truncated } = buildCaptureMarkdown(meta, {
		text: prompt,
		sections: [
			{ name: "preamble", chars: 31 },
			{ name: "tools", chars: 39 },
		],
		tools: [{ name: "read", description: "Read a file", bytes: 412 }],
	});

	assert.equal(promptChars, prompt.length);
	assert.equal(truncated, false);
	assert.match(markdown, /# pi prompt doctor capture/);
	assert.match(markdown, /trigger\s+first request of the session/);
	assert.match(markdown, /source\s+pi request context, before provider serialization/);
	assert.match(markdown, /session\s+01a2519e-62e3-75f0-acdd-82a1193d4e7e/);
	assert.match(markdown, /model\s+open-weights\/example-model/);
	assert.match(markdown, /sections\s+preamble 31 B · tools 39 B/);
	assert.ok(markdown.includes(prompt));
	assert.match(markdown, /\| read \| Read a file \| 412 B \|/);
	assert.match(markdown, /tools\s+1 declared · 412 B/);
});

test("buildCaptureMarkdown keeps a prompt with fences literal and escapes table cells", () => {
	const prompt = "before\n```ts\nconst x = 1;\n```\nafter";
	const { markdown } = buildCaptureMarkdown(meta, {
		text: prompt,
		sections: [],
		tools: [{ name: "a|b", description: "line one\nline | two", bytes: 1 }],
	});

	assert.ok(markdown.includes("````text\nbefore\n```ts\nconst x = 1;\n```\nafter\n````"));
	assert.match(markdown, /\| a\\\|b \| line one line \\\| two \| 1 B \|/);
	assert.match(markdown, /sections\s+none \(the prompt is one content block\)/);
});

test("buildCaptureMarkdown cuts a pathological prompt and says so", () => {
	const prompt = "x".repeat(MAX_PROMPT_CHARS + 10);
	const { markdown, promptChars, truncated } = buildCaptureMarkdown(meta, {
		text: prompt,
		sections: undefined,
		tools: [],
	});

	assert.equal(promptChars, MAX_PROMPT_CHARS + 10);
	assert.equal(truncated, true);
	assert.match(markdown, /sections\s+not split \(manual capture\)/);
	assert.match(markdown, /Prompt truncated to the first 1,000,000 chars of 1,000,010 chars/);
	assert.ok(markdown.length < MAX_PROMPT_CHARS + 2_000);
});

test("writeCapture writes a private capture and a latest pointer", () => {
	const dir = tempDir();
	try {
		const result = writeCapture(dir, meta, { text: "the prompt", sections: [], tools: [] });
		assert.match(result.path, /-01a2519e62e375f0acdd82a1193d4e7e\.md$/);
		const capture = readFileSync(result.path, "utf8");
		assert.equal(readFileSync(result.latestPath, "utf8"), capture);
		assert.equal(result.chars, "the prompt".length);
		if (process.platform !== "win32") {
			assert.equal(statSync(result.path).mode & 0o777, 0o600);
			assert.equal(statSync(dir).mode & 0o777, 0o700);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("writeCapture keeps the newest captures bounded", () => {
	const dir = tempDir();
	try {
		const start = new Date("2026-01-01T00:00:00.000Z").getTime();
		for (let index = 0; index < MAX_CAPTURES + 5; index++) {
			const capturedAt = new Date(start + index * 1000);
			writeCapture(dir, { ...meta, capturedAt, sessionId: `session-${index}` }, {
				text: `prompt ${index}`,
				sections: [],
				tools: [],
			});
		}
		const files = readdirSync(dir).filter((name) => name !== "latest.md");
		assert.equal(files.length, MAX_CAPTURES);
		const oldestKept = readFileSync(join(dir, files.sort()[0] ?? ""), "utf8");
		assert.match(oldestKept, /prompt 5/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("findSessionCapture finds the capture for this session", () => {
	const dir = tempDir();
	try {
		writeCapture(dir, { ...meta, sessionId: "aaaaaaaa-1111" }, { text: "a", sections: [], tools: [] });
		writeCapture(dir, { ...meta, sessionId: "bbbbbbbb-2222-3333" }, { text: "b", sections: [], tools: [] });
		const info = inspectCaptureDir(dir);
		const found = findSessionCapture(info, "bbbbbbbb-2222-3333");
		assert.ok(found);
		assert.match(readFileSync(found.path, "utf8"), /prompt/);
		assert.equal(findSessionCapture(info, "cccccccc-4444"), undefined);
		assert.equal(findSessionCapture(info, "bbbbbbbb-2222"), undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("inspectCaptureDir reports counts and an unusable directory without throwing", () => {
	const dir = tempDir();
	try {
		const empty = inspectCaptureDir(join(dir, "store"));
		assert.equal(empty.error, undefined);
		assert.equal(empty.captures.length, 0);
		assert.equal(empty.bytes, 0);

		writeCapture(join(dir, "store"), meta, { text: "hello", sections: [], tools: [] });
		const filled = inspectCaptureDir(join(dir, "store"));
		assert.equal(filled.captures.length, 1);
		assert.equal(filled.bytes, filled.captures[0]?.bytes);
		assert.ok(filled.latest);

		writeFileSync(join(dir, "blocker"), "not a directory");
		const blocked = inspectCaptureDir(join(dir, "blocker", "store"));
		assert.ok(blocked.error);
		assert.equal(blocked.captures.length, 0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
