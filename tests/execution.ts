import assert from "node:assert/strict";
import test from "node:test";
import { client, harness, journeyInput, storeInput } from "./support.ts";

test("concurrent scheduling, admission and fenced execution", async (t) => {
	process.env.CONCURRENCY = "2";
	const h = await harness(t);
	const { db } = h;
	const { dispatch, claim, perform, reconcile } = await import(
		"../apps/worker/loop.ts"
	);
	const api = client(h.origin);
	await api.post("/auth/sign-up/email", {
		name: "Owner",
		email: "owner@example.test",
		password: crypto.randomUUID(),
	});
	async function setup(name: string) {
		const w = (await api.post("/workspaces", { name })).id;
		const path = `/w/${w}`;
		const storeId = (await api.post(`${path}/stores`, storeInput)).id;
		const domain = (await api.get(`${path}/overview`)).stores[0].domains[0];
		h.fixture.token = domain.token;
		await api.post(`${path}/domains/${domain.id}/verify`);
		const ids: string[] = [];
		for (let n = 0; n < 3; n++)
			ids.push(
				(
					await api.post(`${path}/journeys`, {
						...journeyInput,
						name: `Check ${n}`,
						storeId,
					})
				).id,
			);
		return { w, ids, run: (i: number) => `${path}/journeys/${ids[i]}/run` };
	}
	const a = await setup("A");
	const b = await setup("B");
	await db.query("update schedules set next_at=now()-interval '16 minutes'");
	await Promise.all([dispatch(2), dispatch(2)]);
	assert.equal(
		(await db.query("select count(distinct workspace_id) n from executions"))
			.rows[0].n,
		"2",
	);
	await dispatch(10);
	const occurrences = await db.query(
		"select reason,sum(slot_count)::int n from occurrences group by reason",
	);
	assert.equal(occurrences.rows.find((r) => r.reason === "MISSED").n, 18);
	assert.equal(occurrences.rows.find((r) => !r.reason).n, 6);
	await dispatch(10);
	assert.equal(
		(await db.query("select count(*) n from executions")).rows[0].n,
		"6",
	);
	const owners = Array.from({ length: 6 }, () => crypto.randomUUID());
	const competing = await Promise.all(owners.map(() => claim(owners[0], 0)));
	assert.equal(competing.filter(Boolean).length, 1);
	// Put the already occupied owner first: its duplicate poll must not take
	// the last free fleet slot away from the only fresh claimant.
	const [duplicate, fresh] = await Promise.all([
		claim(owners[0], 0),
		claim(owners[1], 0),
	]);
	assert.equal(duplicate, undefined);
	assert.ok(fresh);
	const claims = [
		...competing,
		fresh,
		...(await Promise.all(owners.map((id) => claim(id, 0)))),
	].filter((x) => x !== undefined);
	assert.equal(claims.length, 2);
	assert.equal(new Set(claims.map((c) => c.workspace_id)).size, 2);
	assert.equal(await claim(owners[0], 0), undefined);
	const [lost, active] = claims;
	await db.query(
		"update executions set lease_until=now()-interval '1 second' where id=$1",
		[lost.id],
	);
	await perform(lost);
	assert.equal(
		(await db.query("select * from attempts where run_id=$1", [lost.id]))
			.rowCount,
		0,
	);
	await Promise.all([reconcile(), reconcile()]);
	assert.equal(
		(await db.query("select status from executions where id=$1", [lost.id]))
			.rows[0].status,
		"INFRA_ERROR",
	);
	await perform(active);
	await perform(active);
	assert.equal(
		(await db.query("select * from attempts where run_id=$1", [active.id]))
			.rowCount,
		1,
	);
	await db.query(
		"update executions set status='CANCELLED',finished_at=now() where status='QUEUED'",
	);
	await db.query("update workspaces set daily_seconds=10 where id=$1", [a.w]);
	await db.query(
		"update executions set queued_at=now()-interval '2 days' where workspace_id=$1",
		[a.w],
	);
	const outcomes = await Promise.all(
		[0, 1].map((i) =>
			api
				.raw(a.run(i), undefined, {})
				.then(() => 200)
				.catch((e) => {
					assert.match(e.message, /returned 429/);
					return 429;
				}),
		),
	);
	assert.deepEqual(outcomes.sort(), [200, 429]);
	const queued = (
		await db.query(
			"select id from executions where workspace_id=$1 and status='QUEUED'",
			[a.w],
		)
	).rows[0];
	await api.post(`/w/${a.w}/runs/${queued.id}/cancel`);
	await api.post(a.run(2));
	await db.query("update workspaces set queue_limit=1 where id=$1", [b.w]);
	await api.post(b.run(0));
	await api.post(b.run(1), {}, 429);
	const budget = (
		await db.query("select * from workspace_budget where workspace_id=$1", [
			a.w,
		])
	).rows[0];
	assert.equal(Number(budget.pending_ms), 10000);
	assert.equal(Number(budget.used_ms), 0);
	const forecast = await api.post(`/w/${a.w}/journeys`, {
		...journeyInput,
		name: "Budget check",
		minutes: 15,
		storeId: (await api.get(`/w/${a.w}/overview`)).stores[0].id,
	});
	assert.equal(forecast.budget.warning, true);
	assert.equal(forecast.budget.estimatedMs, (3 * 288 + 96) * 10000);
	await db.query(
		"update executions set status='CANCELLED',finished_at=now() where status='QUEUED'",
	);
	await db.query(
		"update workspaces set daily_seconds=3600, estimate_ms=1 where id=$1",
		[a.w],
	);
	await api.post(a.run(0));
	const stale = await claim(owners[0]);
	assert.ok(stale);
	h.fixture.mode = "slow";
	const inflight = perform(stale);
	await new Promise((resolve) => setTimeout(resolve, 150));
	await db.query(
		"update executions set lease_until=now()-interval '1 second' where id=$1",
		[stale.id],
	);
	await reconcile();
	await inflight;
	assert.equal(
		(await db.query("select * from attempts where run_id=$1", [stale.id]))
			.rowCount,
		0,
	);
	assert.equal(
		Number(
			(
				await db.query(
					"select pending_ms from workspace_budget where workspace_id=$1",
					[a.w],
				)
			).rows[0].pending_ms,
		),
		0,
	);
	h.fixture.mode = "ok";
	await api.post(a.run(1));
	const next = await claim(owners[0]);
	assert.ok(next);
	await perform(next);
	const after = (
		await db.query("select * from workspace_budget where workspace_id=$1", [
			a.w,
		])
	).rows[0];
	assert.ok(Number(after.used_ms) > 1);
	assert.equal(Number(after.pending_ms), 0);
	await db.query("update schedules set next_at=now()+interval '1 day'");
	async function checkOmission(expected: string) {
		await db.query(
			"update schedules set next_at=clock_timestamp() where journey_id=$1",
			[a.ids[0]],
		);
		assert.equal(await dispatch(1), 1);
		const row = (
			await db.query(
				`select reason,execution_id from occurrences
			where journey_id=$1 order by intended_at desc limit 1`,
				[a.ids[0]],
			)
		).rows[0];
		assert.deepEqual(row, { reason: expected, execution_id: null });
	}
	await db.query(
		`update workspaces set maintenance_start=now()-interval '1 minute',
		maintenance_end=now()+interval '1 hour' where id=$1`,
		[a.w],
	);
	await checkOmission("MAINTENANCE");
	await db.query(
		"update workspaces set maintenance_start=null,maintenance_end=null where id=$1",
		[a.w],
	);
	await api.post(a.run(0));
	await checkOmission("OVERLAP");
	const running = await claim(owners[1]);
	assert.ok(running);
	await api.post(`/w/${a.w}/runs/${running.id}/cancel`);
	await perform(running);
	assert.deepEqual(
		(
			await db.query("select status,attempts from executions where id=$1", [
				running.id,
			])
		).rows,
		[{ status: "CANCELLED", attempts: 0 }],
	);
	await db.query(
		"update domains set verified_at=null where store_id=(select store_id from journeys where id=$1)",
		[a.ids[0]],
	);
	await checkOmission("VERIFICATION_EXPIRED");
	// Cleanup must leave headroom for other database users between batches.
	await db.query(
		`insert into executions(workspace_id,store_id,journey_id,revision,kind,device,snapshot,status,queued_at,finished_at)
		select workspace_id,store_id,id,revision,'MANUAL','desktop','{}','CANCELLED',
			now()-interval '100 days',now()-interval '100 days' from journeys cross join generate_series(1,101)
		where id=$1`,
		[a.ids[0]],
	);
	await h.clean();
	assert.equal(
		(
			await db.query(
				"select id from executions where finished_at<now()-interval '90 days'",
			)
		).rowCount,
		1,
	);
});
