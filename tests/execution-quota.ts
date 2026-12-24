import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("denials, cadence math, coverage and tenant isolation", async (t) => {
	const h = await harness(t);
	const { db } = h;
	const { dispatch } = await import("../apps/worker/loop.ts");
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Quota",
		email: "quota@example.test",
		password: crypto.randomUUID(),
	});
	const tenant = async (name: string, minutes = 15, count = 1) => {
		const w = (await api.post("/workspaces", { name })).id;
		const path = `/w/${w}`;
		const storeId = (await api.post(`${path}/stores`, storeInput)).id;
		const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
		h.fixture.token = domain.token;
		await api.post(`${path}/domains/${domain.id}/verify`);
		const journeys: string[] = [];
		for (let n = 0; n < count; n++)
			journeys.push(
				(
					await api.post(`${path}/journeys`, {
						...journeyInput,
						name: `${name} ${n}`,
						minutes,
						storeId,
					})
				).id,
			);
		return { w, path, storeId, journeys };
	};
	const exec = async () =>
		(
			await db.query(
				"select string_agg(e::text,'|' order by e::text) v from executions e",
			)
		).rows[0].v;

	// S4: five journeys every fifteen minutes at ten seconds each exceed a 3,600 s day.
	const a = await tenant("Cadence", 15, 5);
	await db.query("update schedules set next_at=now()+interval '1 day'");
	const forecastOverview = await api.get(`${a.path}/overview`);
	assert.deepEqual(forecastOverview.consumption.forecast, {
		runs: 480,
		estimated_ms: 4800000,
		period_hours: 24,
	});
	assert.equal(forecastOverview.consumption.warning, true);
	assert.equal(forecastOverview.consumption.ms.limit, 3600000);
	assert.equal(forecastOverview.consumption.rates.invoiced, false);
	assert.equal(forecastOverview.consumption.rates.basis, "estimated");
	assert.equal(
		forecastOverview.consumption.estimated.cost,
		null,
		"no rate, no money claim",
	);

	// S2/S4: budget denial is distinct from capacity denial, and both are exact.
	await db.query("update workspaces set daily_seconds=10 where id=$1", [a.w]);
	await api.post(`${a.path}/journeys/${a.journeys[0]}/run`);
	const beforeRejected = await exec();
	const budgetDenied = await api.raw(
		`${a.path}/journeys/${a.journeys[1]}/run`,
		429,
		{},
	);
	assert.equal(budgetDenied.status, 429);
	assert.deepEqual(await budgetDenied.json(), { error: "Daily limit reached" });
	assert.equal(await exec(), beforeRejected);
	await db.query(
		"update workspaces set daily_seconds=3600,queue_limit=1 where id=$1",
		[a.w],
	);
	const capacityDenied = await api.raw(
		`${a.path}/journeys/${a.journeys[2]}/run`,
		429,
		{},
	);
	assert.equal(capacityDenied.status, 429);
	assert.deepEqual(await capacityDenied.json(), {
		error: "Queue capacity reached",
	});
	assert.equal(
		await exec(),
		beforeRejected,
		"a rejected command stores nothing",
	);

	// Scheduled denials become visible omissions, not silent skips.
	await db.query(
		"update schedules set next_at=now() where journey_id=any($1::uuid[])",
		[a.journeys.slice(2)],
	);
	await dispatch(10);
	const reasons = (
		await db.query(
			"select reason,count(*)::int n from occurrences where workspace_id=$1 group by 1 order by 1",
			[a.w],
		)
	).rows;
	assert.deepEqual(reasons, [{ reason: "CAPACITY_EXCEEDED", n: 3 }]);
	await db.query(
		"update executions set status='CANCELLED',finished_at=now() where status='QUEUED'",
	);
	await db.query(
		"update workspaces set queue_limit=100,daily_seconds=5 where id=$1",
		[a.w],
	);
	await db.query(
		"update schedules set next_at=now() where journey_id=any($1::uuid[])",
		[a.journeys.slice(2)],
	);
	await dispatch(10);
	assert.deepEqual(
		(
			await db.query(
				"select distinct reason from occurrences where workspace_id=$1 and reason is not null",
				[a.w],
			)
		).rows
			.map((r) => r.reason)
			.sort(),
		["CAPACITY_EXCEEDED", "QUOTA_EXCEEDED"],
	);
	const monitoringA = (await api.get(`${a.path}/overview?days=1`)).monitoring;
	assert.equal(monitoringA.omissions.denied, 6, "denied slots stay countable");

	// S2/S6: no measurement is never 100 %, and gaps alone are 0 %.
	const d = await tenant("Empty", 5, 1);
	const empty = await api.get(`${d.path}/overview?days=1`);
	assert.equal(empty.monitoring.coverage, null);
	assert.equal(empty.monitoring.reliability.internal, null);
	assert.equal(empty.monitoring.reliability.site, null);
	assert.equal(empty.monitoring.lag.samples, 0);
	assert.equal(empty.monitoring.lag.p95, null);
	assert.equal(empty.metrics.availability, null);
	assert.equal(empty.metrics.success, null);
	const coverage = empty.monitoring.indicators.find(
		(i: { key: string }) => i.key === "coverage",
	);
	assert.deepEqual(coverage, {
		key: "coverage",
		value: null,
		threshold: 95,
		ok: null,
	});
	await db.query(
		`insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,reason)
		select workspace_id,id,revision,now()-interval '1 minute',5,1,'MAINTENANCE' from journeys where id=$1`,
		[d.journeys[0]],
	);
	const gaps = await api.get(`${d.path}/overview?days=1`);
	assert.equal(
		gaps.monitoring.coverage,
		0,
		"known gaps are 0 %, not null and not 100 %",
	);
	assert.equal(gaps.monitoring.omissions.other, 1);
	assert.equal(gaps.monitoring.omissions.reasons[0].reason, "MAINTENANCE");

	// S6: no cross-tenant leakage in the read models.
	await api.post(`${a.path}/journeys/${a.journeys[3]}/run`, {}, 429);
	const isolated = await api.get(`${d.path}/overview?days=30`);
	assert.equal(isolated.runs.length, 0);
	assert.equal(isolated.consumption.actual.runs, 0);
	assert.equal(isolated.monitoring.omissions.missed, 0);
	assert.equal(isolated.monitoring.dimensions.runs.length, 0);
	assert.ok(!JSON.stringify(isolated.monitoring).includes("Cadence"));
	assert.ok(!JSON.stringify(isolated).includes(a.w));
});
