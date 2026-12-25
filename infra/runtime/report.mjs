// Read only the numeric load-test records. Never include container logs or environment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const round = (value) => Math.round(value * 100) / 100;
function describe(values) {
	values.sort((a, b) => a - b);
	const average = mean(values);
	const rank = (p) => values[Math.ceil(p * values.length) - 1];
	return {
		n: values.length,
		mean: round(average),
		median: rank(0.5),
		p95: rank(0.95),
		p99: values.length >= 100 ? rank(0.99) : null,
		sd: round(Math.sqrt(mean(values.map((v) => (v - average) ** 2)))),
	};
}
const read = (file) =>
	readFileSync(`${file}.jsonl`, "utf8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));
for (const file of process.argv.slice(2)) {
	assert.match(file, /^(A1|B2|C2|D4|E3|fixtures|staging)$/);
	const batches = read(file).filter((row) => row.index >= 0);
	const groups =
		file === "fixtures" ? [...new Set(batches.map((r) => r.name))] : ["mixed"];
	for (const group of groups) {
		const selected = batches.filter(
			(row) => group === "mixed" || row.name === group,
		);
		const runs = selected.flatMap((row) => row.results);
		assert.ok(
			runs.length &&
				runs.every((r) => Number.isFinite(r.ms) && Number.isFinite(r.queueMs)),
		);
		const wallMs = selected.reduce((s, b) => s + b.wallMs, 0);
		console.log(
			JSON.stringify({
				file,
				group,
				duration: describe(runs.map((r) => r.ms)),
				queue: describe(runs.map((r) => r.queueMs)),
				runsPerMinute: round((runs.length * 60000) / wallMs),
				notPassed: runs.filter((r) => r.status !== "PASSED").length,
				infra: runs.filter((r) => r.status === "INFRA_ERROR").length,
				meanBytes: round(mean(runs.map((r) => r.bytes))),
			}),
		);
	}
}
