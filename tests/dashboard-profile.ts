import assert from "node:assert/strict";
import type { Tx } from "../packages/database/index.ts";

export type QueryRecord = {
	label: string;
	sql: string;
	params: unknown[];
	ms: number;
};

type Overview = (
	c: Tx,
	w: string,
	query: unknown,
	role: string,
) => Promise<{ runs: unknown[] }>;

type Queryable = {
	query: (
		sql: string,
		params?: unknown[],
	) => Promise<{ rows: Record<string, unknown>[] }>;
};

const round = (value: number) => Math.round(value * 1000) / 1000;

const RULES: [string, string][] = [
	["workspace", "from workspaces where id=$1"],
	[
		"stores",
		"from stores s where s.workspace_id=$1 and not archived order by name",
	],
	["journeys", "from journeys j join stores s on s.id=j.store_id"],
	["history", "order by queued_at desc,id limit 25 offset $7"],
	["incidents", "from incidents where workspace_id=$1 and status not in"],
	["channels", "from channels where workspace_id=$1"],
	["deliveries", "from deliveries d join channels c"],
	["secrets", "from secrets where workspace_id=$1"],
	["members", 'from members m join "user" u'],
	[
		"availability",
		"with selected as (select e.id,e.journey_id,e.status,e.duration_ms,e.queued_at",
	],
	["lag-percentiles", "within group(order by lag) p50"],
	["queue-time", "filter(where e.status='QUEUED')::int depth"],
	[
		"reliability",
		"count(*) filter(where e.status in ('PASSED','FAILED','TIMED_OUT','INFRA_ERROR'))::int terminal",
	],
	[
		"coverage",
		"select (100.0*count(*) filter(where status in ('PASSED','FAILED','TIMED_OUT'))",
	],
	[
		"coverage-reasons",
		"select reason,count(*)::int occurrences,sum(slots)::int slots",
	],
	["usage-budget", "from workspace_budget b join"],
	[
		"usage-dimensions",
		"with grouped as ( select e.store_id,e.journey_id,e.engine engine_group",
	],
	[
		"usage-runs",
		"u.http_requests,u.api_requests,u.transfer_bytes,u.browser_launches",
	],
	[
		"forecast",
		"select w.daily_runs,w.daily_seconds,w.period_hours,w.estimate_ms",
	],
];

export const EXPECTED_LABELS = RULES.map(([label]) => label);

export function labelQuery(sql: string) {
	const flat = sql.replace(/\s+/g, " ").trim();
	for (const [label, marker] of RULES) {
		if (flat.includes(marker)) return label;
	}
	return `unmapped:${flat.slice(0, 80)}`;
}

export function stats(values: number[]) {
	assert.ok(values.length > 0, "No samples");
	const sorted = values.toSorted((a, b) => a - b);
	const rank = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	return {
		n: values.length,
		p50: round(rank(0.5)),
		p95: round(rank(0.95)),
		max: round(sorted[sorted.length - 1]),
		mean: round(mean),
	};
}

function closeParen(sql: string, open: number) {
	let depth = 0;
	for (let i = open; i < sql.length; i++) {
		if (sql[i] === "(") depth++;
		if (sql[i] === ")") {
			depth--;
			if (depth === 0) return i;
		}
	}
	throw Error("Unbalanced percentile expression");
}

// Keep every non-percentile column and alias so timing remains comparable.
export function neutralizePercentiles(sql: string) {
	let out = "";
	let i = 0;
	for (;;) {
		const at = sql.toLowerCase().indexOf("percentile_cont(", i);
		if (at < 0) {
			out += sql.slice(i);
			break;
		}
		out += sql.slice(i, at);
		let cursor = closeParen(sql, at + "percentile_cont".length) + 1;
		const within = sql.slice(cursor).match(/^\s+within\s+group\s*\(/i);
		if (!within) throw Error("Unsupported percentile syntax");
		cursor += within[0].length - 1;
		cursor = closeParen(sql, cursor) + 1;
		const filter = sql.slice(cursor).match(/^\s*filter\s*\(/i);
		if (filter) {
			cursor += filter[0].length - 1;
			cursor = closeParen(sql, cursor) + 1;
		}
		out += "null::float";
		i = cursor;
	}
	return out;
}

type PlanNode = {
	"Node Type": string;
	"Relation Name"?: string;
	"Index Name"?: string;
	"Actual Rows"?: number;
	"Actual Loops"?: number;
	"Sort Method"?: string;
	"Sort Space Type"?: string;
	"Sort Space Used"?: number;
	"Shared Hit Blocks"?: number;
	"Shared Read Blocks"?: number;
	"Shared Dirtied Blocks"?: number;
	"Temp Read Blocks"?: number;
	"Temp Written Blocks"?: number;
	Plans?: PlanNode[];
};

type ExplainRoot = {
	"Planning Time"?: number;
	"Execution Time"?: number;
	Plan: PlanNode;
};

export function summarizePlan(raw: ExplainRoot) {
	const root = raw.Plan;
	const seqScans: { relation: string; rows: number }[] = [];
	const indexes = new Set<string>();
	const sorts: {
		type: string;
		method: string;
		spaceType: string;
		kb: number;
	}[] = [];
	const repetitions: {
		node: string;
		relation: string | null;
		index: string | null;
		loops: number;
	}[] = [];
	let rows = 0;
	let repeatedOperations = 0;
	let maxLoops = 1;
	const visit = (node: PlanNode) => {
		const loops = Number(node["Actual Loops"] ?? 1);
		const actualRows = Number(node["Actual Rows"] ?? 0);
		if (node["Relation Name"]) {
			rows += actualRows * loops;
			if (node["Node Type"] === "Seq Scan") {
				seqScans.push({
					relation: node["Relation Name"],
					rows: Math.round(actualRows * loops),
				});
			}
		}
		if (node["Index Name"]) indexes.add(node["Index Name"]);
		if (node["Node Type"] === "Sort" || node["Node Type"] === "Incremental Sort") {
			sorts.push({
				type: node["Node Type"],
				method: node["Sort Method"] ?? "unknown",
				spaceType: node["Sort Space Type"] ?? "unknown",
				kb: round(Number(node["Sort Space Used"] ?? 0)),
			});
		}
		if (loops > 1) {
			repeatedOperations++;
			maxLoops = Math.max(maxLoops, loops);
			if (repetitions.length < 8) {
				repetitions.push({
					node: node["Node Type"],
					relation: node["Relation Name"] ?? null,
					index: node["Index Name"] ?? null,
					loops,
				});
			}
		}
		for (const child of node.Plans ?? []) visit(child);
	};
	visit(root);
	return {
		executionMs: round(Number(raw["Execution Time"] ?? 0)),
		planningMs: round(Number(raw["Planning Time"] ?? 0)),
		hits: Math.round(Number(root["Shared Hit Blocks"] ?? 0)),
		reads: Math.round(Number(root["Shared Read Blocks"] ?? 0)),
		dirtied: Math.round(Number(root["Shared Dirtied Blocks"] ?? 0)),
		tempRead: Math.round(Number(root["Temp Read Blocks"] ?? 0)),
		tempWritten: Math.round(Number(root["Temp Written Blocks"] ?? 0)),
		rows: Math.round(rows),
		seqScans,
		indexes: [...indexes].sort(),
		sorts,
		repeatedOperations,
		maxLoops,
		repetitions,
	};
}

export function assertDeterministicProfile() {
	assert.deepEqual(stats([4, 1, 3, 2]), {
		n: 4,
		p50: 2,
		p95: 4,
		max: 4,
		mean: 2.5,
	});
	const ordered = Array.from({ length: 30 }, (_, i) => i + 1);
	assert.equal(stats(ordered).p50, 15);
	assert.equal(stats(ordered).p95, 29);
	const percentile =
		"select percentile_cont(0.95) within group(order by x) filter(where y is not null and z>=now()-make_interval(days=>$2)) p95, 1";
	assert.equal(
		neutralizePercentiles(percentile),
		"select null::float p95, 1",
	);
	assert.equal(
		neutralizePercentiles(
			"(percentile_cont(0.5) within group(order by x) filter(where y is not null))::float p50",
		),
		"(null::float)::float p50",
	);
}

function observe(c: Tx, sink: QueryRecord[]): Tx {
	const target = c as unknown as Queryable;
	return new Proxy(target, {
		get(object, key) {
			if (key === "query") {
				return async (sql: string, params?: unknown[]) => {
					const start = performance.now();
					const result = await object.query(sql, params);
					sink.push({
						label: labelQuery(sql),
						sql,
						params: params ?? [],
						ms: round(performance.now() - start),
					});
					return result;
				};
			}
			const value = Reflect.get(object, key, object);
			return typeof value === "function" ? value.bind(object) : value;
		},
	}) as unknown as Tx;
}

async function explain(c: Tx, sql: string, params: unknown[]) {
	const result = await c.query(
		`explain (analyze,buffers,format json) ${sql}`,
		params,
	);
	const root = (
		result.rows[0] as { "QUERY PLAN": [ExplainRoot] }
	)["QUERY PLAN"][0];
	return summarizePlan(root);
}

async function timed(c: Tx, sql: string, params: unknown[]) {
	const start = performance.now();
	const result = await c.query(sql, params);
	return { ms: round(performance.now() - start), rows: result.rows.length };
}

export async function profileDashboard(
	c: Tx,
	w: string,
	read: Overview,
	options: {
		days?: number;
		page?: number;
		role?: string;
		samples?: number;
	} = {},
) {
	assertDeterministicProfile();
	const days = options.days ?? 30;
	const page = options.page ?? 1;
	const role = options.role ?? "OWNER";
	const samples = options.samples ?? 30;
	assert.ok(samples >= 30, "At least 30 warm samples required");

	const warm: QueryRecord[] = [];
	const warmed = await read(observe(c, warm), w, { days, page }, role);
	assert.equal(warmed.runs.length, 25);
	assert.equal(warm.length, EXPECTED_LABELS.length);
	const captured = new Map<string, { sql: string; params: unknown[] }>();
	for (const record of warm) {
		captured.set(record.label, { sql: record.sql, params: record.params });
	}
	assert.deepEqual(
		[...captured.keys()].toSorted(),
		EXPECTED_LABELS.toSorted(),
	);

	const overviewTimes: number[] = [];
	const byLabel = new Map<string, number[]>();
	for (let i = 0; i < samples; i++) {
		const records: QueryRecord[] = [];
		const start = performance.now();
		const result = await read(observe(c, records), w, { days, page }, role);
		overviewTimes.push(round(performance.now() - start));
		assert.equal(result.runs.length, 25);
		assert.equal(records.length, EXPECTED_LABELS.length);
		for (const record of records) {
			assert.ok(
				EXPECTED_LABELS.includes(record.label),
				`Unmapped dashboard query: ${record.sql.slice(0, 80)}`,
			);
			const times = byLabel.get(record.label) ?? [];
			times.push(record.ms);
			byLabel.set(record.label, times);
		}
	}
	const wallTotal = overviewTimes.reduce((sum, value) => sum + value, 0);
	const queries = EXPECTED_LABELS.map((label) => {
		const times = byLabel.get(label) ?? [];
		assert.equal(times.length, samples, `${label} sample count`);
		const total = times.reduce((sum, value) => sum + value, 0);
		return {
			label,
			...stats(times),
			totalMs: round(total),
			sharePct: round((100 * total) / wallTotal),
		};
	});
	const top5 = queries
		.toSorted((a, b) => b.sharePct - a.sharePct)
		.slice(0, 5)
		.map(({ label, sharePct, p50, p95, max }) => ({
			label,
			sharePct,
			p50,
			p95,
			max,
		}));

	const plans: Record<string, ReturnType<typeof summarizePlan>> = {};
	for (const label of EXPECTED_LABELS) {
		const record = captured.get(label);
		assert.ok(record);
		plans[label] = await explain(c, record.sql, record.params);
	}

	const percentileLabels = EXPECTED_LABELS.filter((label) =>
		captured.get(label)?.sql.includes("percentile_cont"),
	);
	assert.deepEqual(percentileLabels, [
		"availability",
		"lag-percentiles",
		"queue-time",
		"usage-dimensions",
	]);
	const percentileImpact = [];
	for (const label of percentileLabels) {
		const record = captured.get(label);
		assert.ok(record);
		const neutralized = neutralizePercentiles(record.sql);
		assert.ok(!neutralized.includes("percentile_cont"));
		const baselineRows = (await c.query(record.sql, record.params)).rows.length;
		const neutralRows = (await c.query(neutralized, record.params)).rows.length;
		assert.equal(neutralRows, baselineRows);
		const baselineTimes: number[] = [];
		const neutralTimes: number[] = [];
		for (let i = 0; i < samples; i++) {
			if (i % 2 === 0) {
				baselineTimes.push((await timed(c, record.sql, record.params)).ms);
				neutralTimes.push((await timed(c, neutralized, record.params)).ms);
			} else {
				neutralTimes.push((await timed(c, neutralized, record.params)).ms);
				baselineTimes.push((await timed(c, record.sql, record.params)).ms);
			}
		}
		const baseline = stats(baselineTimes);
		const withoutPercentile = stats(neutralTimes);
		const saved = baseline.p50 - withoutPercentile.p50;
		const neutralizedPlan = await explain(c, neutralized, record.params);
		percentileImpact.push({
			label,
			baseline,
			neutralized: withoutPercentile,
			p50SavedMs: round(saved),
			p50SavedPct:
				baseline.p50 > 0 ? round((100 * saved) / baseline.p50) : 0,
			p95SavedMs: round(baseline.p95 - withoutPercentile.p95),
			p95SavedPct:
				baseline.p95 > 0
					? round((100 * (baseline.p95 - withoutPercentile.p95)) / baseline.p95)
					: 0,
			baselineSorts: plans[label].sorts.length,
			neutralizedSorts: neutralizedPlan.sorts.length,
		});
	}

	return {
		days,
		page,
		role,
		samples,
		overview: stats(overviewTimes),
		queries,
		top5,
		plans,
		percentileImpact,
	};
}
