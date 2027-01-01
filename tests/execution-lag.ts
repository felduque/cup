import assert from "node:assert/strict";
import test from "node:test";
import { assertMetric } from "./metric-assertion.ts";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("scheduling lag percentiles and coverage boundaries are exact", async (t) => {
	const h = await harness(t);
	const { db } = h;
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Lag",
		email: "lag@example.test",
		password: crypto.randomUUID(),
	});
	const w = (await api.post("/workspaces", { name: "Lag" })).id;
	const path = `/w/${w}`;
	const storeId = (await api.post(`${path}/stores`, storeInput)).id;
	const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
	h.fixture.token = domain.token;
	await api.post(`${path}/domains/${domain.id}/verify`);
	const journey = (
		await api.post(`${path}/journeys`, { ...journeyInput, storeId })
	).id;
	await db.query("update schedules set next_at=now()+interval '10 days'");

	// 100 intended slots whose starts are 1 000 .. 100 000 ms late.
	const ids = await db.query(
		`with runs as (insert into executions
			(workspace_id,store_id,journey_id,revision,kind,device,status,snapshot,queued_at,started_at,finished_at,duration_ms,attempts,browser)
		 select $1,$2,$3,1,'SCHEDULED','desktop','PASSED','{}'::jsonb,
			now()-interval '6 hours', now()-interval '6 hours'+make_interval(secs=>i/1000.0),
			now()-interval '6 hours'+make_interval(secs=>i/1000.0), 1000,1,'Chromium'
		 from generate_series(1,100) i returning id,started_at)
		 , occ as (insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,execution_id)
		 select $1,$3,1,r.started_at-make_interval(secs=>row_number() over(order by r.started_at)/1.0),5,1,r.id from runs r
		 returning intended_at)
		 select id from runs`,
		[w, storeId, journey],
	);
	assert.equal(ids.rowCount, 100);
	const first = await api.get(`${path}/overview?days=7`);
	const { lag, coverage, reliability, indicators } = first.monitoring;
	assert.equal(lag.samples, 100);
	assertMetric(lag.p50, 50500);
	assertMetric(lag.p95, 95050);
	assertMetric(lag.p99, 99010);
	assert.equal(coverage, 100);
	assert.equal(reliability.site, 100);
	assert.equal(reliability.internal, 100);
	assert.equal(first.metrics.availability, 100);
	const lagIndicator = indicators.find(
		(i: { key: string }) => i.key === "lag_p95",
	);
	assert.deepEqual(lagIndicator, {
		key: "lag_p95",
		value: 95050,
		threshold: 60000,
		ok: false,
	});

	// A slot older than the window is excluded, not counted or clipped into range.
	await db.query(
		`with run as (insert into executions
			(workspace_id,store_id,journey_id,revision,kind,device,status,snapshot,queued_at,started_at,finished_at,duration_ms,attempts,browser)
		 values($1,$2,$3,1,'SCHEDULED','desktop','PASSED','{}'::jsonb,now()-interval '3 days',now()-interval '3 days',now()-interval '3 days',1000,1,'Chromium') returning id)
		 insert into occurrences(workspace_id,journey_id,revision,intended_at,minutes,slot_count,execution_id)
		 select $1,$3,1,now()-interval '3 days',5,1,id from run`,
		[w, storeId, journey],
	);
	const short = await api.get(`${path}/overview?days=1`);
	assert.equal(short.monitoring.lag.samples, 100, "window excludes old intent");
	const long = await api.get(`${path}/overview?days=7`);
	assert.equal(long.monitoring.lag.samples, 101);

	// A failing third is visible, and an infrastructure error is separated from a
	// site failure while still counting as a terminal attempt.
	await db.query(
		"delete from occurrences where intended_at < now()-interval '2 days'",
	);
	await db.query(
		"delete from executions where queued_at < now()-interval '2 days'",
	);
	await db.query(
		"update executions set status='FAILED' where journey_id=$1 and id in (select id from executions where journey_id=$1 order by id limit 33)",
		[journey],
	);
	await db.query(
		"update executions set status='INFRA_ERROR' where journey_id=$1 and id in (select id from executions where journey_id=$1 and status='FAILED' order by id limit 1)",
		[journey],
	);
	const failed = await api.get(`${path}/overview?days=7`);
	const { coverage: cov, reliability: rel } = failed.monitoring;
	assert.ok(Math.abs(cov - 99) < 1e-9, `coverage ${cov}`);
	assert.ok(Math.abs(rel.site - (67 / 99) * 100) < 1e-9, `site ${rel.site}`);
	assert.equal(rel.terminal, 100);
	assert.equal(rel.infrastructure, 1);
	assert.equal(rel.internal, 99);
	assert.ok(Math.abs(failed.metrics.availability - (67 / 99) * 100) < 1e-9);
	assert.ok(
		Math.abs(failed.metrics.success - (67 / 99) * 100) < 1e-9,
		"success excludes infrastructure errors from its denominator",
	);
});
