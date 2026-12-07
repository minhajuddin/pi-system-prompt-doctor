import assert from "node:assert/strict";
import { test } from "node:test";
import {
	estimateTokens,
	formatBytes,
	formatChars,
	formatPercent,
	formatTokens,
	formatWindow,
} from "../src/format.ts";

test("formatBytes stays compact across the unit boundary", () => {
	assert.equal(formatBytes(0), "0 B");
	assert.equal(formatBytes(999), "999 B");
	assert.equal(formatBytes(1024), "1 KB");
	assert.equal(formatBytes(1536), "1.5 KB");
	assert.equal(formatBytes(10 * 1024), "10 KB");
	assert.equal(formatBytes(1024 * 1024), "1 MB");
	assert.equal(formatBytes(-1), "?");
});

test("token, window and percent formatting are stable", () => {
	assert.equal(estimateTokens(10_000), 2_500);
	assert.equal(formatTokens(999), "~999 tokens");
	assert.equal(formatTokens(2_500), "~2.5k tokens");
	assert.equal(formatTokens(11_329), "~11k tokens");
	assert.equal(formatTokens(1_200_000), "~1.2M tokens");
	assert.equal(formatWindow(1_040_000), "1.04M");
	assert.equal(formatWindow(128_000), "128k");
	assert.equal(formatPercent(0.023), "2.3%");
	assert.equal(formatPercent(0.12), "12%");
	assert.equal(formatChars(45_314), "45,314 chars");
});
