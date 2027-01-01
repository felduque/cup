import assert from "node:assert/strict";
import type { Page } from "playwright";
import type { harness } from "./support.ts";

type Services = Awaited<ReturnType<typeof harness>>;

/** Continue from a visual save and a manually queued run in the authenticated browser. */
export async function verifyLifecycle(h: Services, page: Page) {
	const api = page.context().request;
	const get = async (path: string) => {
		const r = await api.get(`${h.origin}/api${path}`);
		assert.equal(r.status(), 200, path);
		return r.json();
	};
	const [w] = (await get("/me")).workspaces;
	const root = `/w/${w.id}`;
	const overview = () => get(`${root}/overview`);
	const initial = await overview();
	assert.equal(initial.stores[0].domains[0].verified, true);
	const [journey] = initial.journeys;
	assert.equal(journey.minutes, 5);
	assert.equal(journey.active, true);
	assert.equal(journey.definition.steps.length, 7);
	assert.equal(initial.runs[0].kind, "MANUAL");
	assert.equal(initial.channels[0].kind, "SMTP");
	h.mail.length = 0;
	// The initial hash-based offset can be just one second. Keep the manual
	// tick separate from the four explicitly triggered schedule slots below.
	await h.db.query(
		"update schedules set next_at=now()+interval '5 minutes' where journey_id=$1",
		[journey.id],
	);
	await h.tick();
	assert.equal((await overview()).metrics.coverage, null);
	const first = (await overview()).runs[0];
	assert.equal(first.status, "PASSED", `${first.error} at ${first.step_id}`);
	assert.equal(
		(await get(`${root}/runs/${first.id}`)).attempts[0].steps.length,
		7,
	);
	const scheduled = async () => {
		// Move only the persisted due instant; production code claims, executes and delivers.
		await h.db.query(
			"update schedules set next_at=now()-interval '1 second' where journey_id=$1",
			[journey.id],
		);
		await h.tick();
		const state = await overview();
		assert.equal(state.runs[0].kind, "SCHEDULED");
		assert.equal(state.runs[0].revision, journey.revision);
		assert.ok(Date.parse(state.journeys[0].next_at) > Date.now());
		return state;
	};
	h.fixture.mode = "missing";
	const suspect = await scheduled();
	const failed = suspect.runs[0];
	assert.equal(failed.status, "FAILED");
	assert.equal(failed.step_id, journey.definition.steps[1].id);
	assert.equal(suspect.incidents.length, 0);
	const detail = await get(`${root}/runs/${failed.id}`);
	const [shot] = detail.artifacts;
	assert.equal(shot.step_id, failed.step_id);
	const png = await api.get(`${h.origin}/api${root}/artifacts/${shot.id}`);
	assert.equal(png.status(), 200);
	assert.equal((await png.body()).subarray(1, 4).toString(), "PNG");
	const opened = await scheduled();
	assert.equal(opened.incidents.length, 1);
	const [incident] = opened.incidents;
	assert.equal(incident.status, "OPEN");
	assert.equal(incident.occurrences, 2);
	assert.equal(h.mail.length, 1);
	assert.match(h.mail[0], /OPEN/);
	h.fixture.mode = "ok";
	assert.equal((await scheduled()).incidents[0].status, "RECOVERING");
	const final = await scheduled();
	assert.equal(final.incidents[0].status, "RESOLVED");
	assert.equal(final.incidents[0].id, incident.id);
	assert.equal(final.metrics.open_incidents, 0);
	assert.equal(final.metrics.availability, 50);
	assert.equal(final.metrics.success, 60);
	assert.equal(final.metrics.coverage, 100);
	assert.equal(final.runs.length, 5);
	assert.equal(h.mail.length, 2);
	assert.match(h.mail[1], /RECOVERED/);
	assert.equal(
		(await get(`${root}/incidents/${incident.id}`)).events.length,
		4,
	);
	return { failed, incident };
}
