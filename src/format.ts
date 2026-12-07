/** Shared, dependency-free formatting for capture headers and the doctor report. */

export function formatBytes(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) return "?";
	if (bytes < 1024) return `${Math.round(bytes)} B`;
	const kb = bytes / 1024;
	if (kb < 1024) return `${trimZero(kb < 10 ? kb.toFixed(1) : String(Math.round(kb)))} KB`;
	const mb = kb / 1024;
	return `${trimZero(mb < 10 ? mb.toFixed(1) : String(Math.round(mb)))} MB`;
}

export function formatChars(chars: number): string {
	return `${chars.toLocaleString("en-US")} chars`;
}

/** Rough prompt-size estimate; real tokenizers vary, so callers label it as an estimate. */
export function estimateTokens(chars: number): number {
	return Math.ceil(chars / 4);
}

export function formatTokens(tokens: number): string {
	if (tokens >= 1_000_000) return `~${trimZero((tokens / 1_000_000).toFixed(1))}M tokens`;
	if (tokens < 1000) return `~${tokens} tokens`;
	const k = tokens / 1000;
	return `~${trimZero(k < 10 ? k.toFixed(1) : String(Math.round(k)))}k tokens`;
}

export function formatPercent(fraction: number): string {
	if (!Number.isFinite(fraction) || fraction < 0) return "?";
	const pct = fraction * 100;
	return `${pct >= 10 ? Math.round(pct) : trimZero(pct.toFixed(1))}%`;
}

export function formatWindow(tokens: number): string {
	if (tokens >= 1_000_000) return `${trimZero((tokens / 1_000_000).toFixed(2))}M`;
	if (tokens < 1000) return String(tokens);
	return `${trimZero((tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0))}k`;
}

export function formatClock(date: Date): string {
	return [date.getHours(), date.getMinutes(), date.getSeconds()]
		.map((part) => String(part).padStart(2, "0"))
		.join(":");
}

function trimZero(value: string): string {
	return value.replace(/\.0$/, "");
}
