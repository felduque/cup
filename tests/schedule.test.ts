import assert from "node:assert/strict";
import test from "node:test";
import { FREQUENCIES } from "../apps/web/app/lib/editor.ts";
import { messages } from "../apps/web/app/lib/i18n.ts";
import { networkFrequencies } from "../apps/web/app/lib/monitor-editor.ts";
import {
	changeScheduleMode,
	frequencyOptions,
	scheduleDraft,
	scheduleFrequencies,
	scheduleHintKey,
	scheduleInvalid,
	scheduleLabelKey,
	scheduleMode,
	schedulePayload,
} from "../apps/web/app/lib/schedule.ts";

test("schedule state derives manual, scheduled and paused from stored cadence and active", () => {
	assert.equal(scheduleMode(null, true), "manual");
	assert.equal(scheduleMode(null, false), "paused");
	assert.equal(scheduleMode(undefined, true), "manual");
	assert.equal(scheduleMode(5, true), "scheduled");
	assert.equal(scheduleMode(1440, true), "scheduled");
	assert.equal(scheduleMode(5, false), "paused");
	assert.equal(scheduleMode(1440, false), "paused");
	assert.equal(scheduleLabelKey("manual"), "journeys.scheduleManual");
	assert.equal(scheduleLabelKey("scheduled"), "journeys.scheduleScheduled");
	assert.equal(scheduleLabelKey("paused"), "journeys.schedulePaused");
	assert.equal(scheduleHintKey("manual"), "journeys.scheduleHintManual");
	assert.equal(scheduleHintKey("scheduled"), "journeys.scheduleHintScheduled");
	assert.equal(scheduleHintKey("paused"), "journeys.scheduleHintPaused");
});

test("schedule payload preserves cadence and maps modes to the API contract", () => {
	assert.deepEqual(scheduleDraft(null, true), { mode: "manual", minutes: "" });
	assert.deepEqual(scheduleDraft(15, true), {
		mode: "scheduled",
		minutes: "15",
	});
	assert.deepEqual(scheduleDraft(15, false), { mode: "paused", minutes: "15" });
	assert.deepEqual(schedulePayload(scheduleDraft(null, true)), {
		active: true,
		minutes: null,
	});
	assert.deepEqual(schedulePayload(scheduleDraft(5, true)), {
		active: true,
		minutes: 5,
	});
	assert.deepEqual(schedulePayload(scheduleDraft(15, false)), {
		active: false,
		minutes: 15,
	});
});

test("switching schedule mode preserves saved cadence and defaults only when empty", () => {
	const saved = scheduleDraft(15, false);
	assert.deepEqual(changeScheduleMode(saved, "scheduled", FREQUENCIES), {
		mode: "scheduled",
		minutes: "15",
	});
	assert.deepEqual(changeScheduleMode(saved, "manual", FREQUENCIES), {
		mode: "manual",
		minutes: "15",
	});
	assert.deepEqual(
		changeScheduleMode(scheduleDraft(null, true), "scheduled", FREQUENCIES),
		{ mode: "scheduled", minutes: "5" },
	);
	assert.deepEqual(
		changeScheduleMode(scheduleDraft(null, true), "paused", [1, 2]),
		{ mode: "paused", minutes: "1" },
	);
	const manual = changeScheduleMode(saved, "manual", FREQUENCIES);
	assert.equal(schedulePayload(manual).minutes, null);
	assert.deepEqual(
		schedulePayload(changeScheduleMode(manual, "paused", FREQUENCIES)),
		{
			active: false,
			minutes: 15,
		},
	);
});

test("schedule labels and hints are equivalent in English and Spanish", () => {
	for (const mode of ["manual", "scheduled", "paused"] as const) {
		for (const key of [scheduleLabelKey(mode), scheduleHintKey(mode)]) {
			assert.ok(messages.en[key]);
			assert.ok(messages.es[key]);
		}
	}
	assert.equal(messages.en[scheduleLabelKey("manual")], "Manual");
	assert.equal(messages.es[scheduleLabelKey("manual")], "Manual");
	assert.equal(messages.en[scheduleLabelKey("scheduled")], "Scheduled");
	assert.equal(messages.es[scheduleLabelKey("scheduled")], "Programado");
	assert.equal(messages.en[scheduleLabelKey("paused")], "Paused");
	assert.equal(messages.es[scheduleLabelKey("paused")], "Pausado");
	assert.match(messages.en[scheduleHintKey("paused")], /Run now/);
	assert.match(messages.es[scheduleHintKey("paused")], /Ejecutar ahora/);
});

test("frequency options follow the engine contract and keep saved cadence visible", () => {
	assert.deepEqual(scheduleFrequencies("BROWSER"), FREQUENCIES);
	assert.deepEqual(scheduleFrequencies(undefined), FREQUENCIES);
	assert.deepEqual(scheduleFrequencies("HYBRID"), FREQUENCIES);
	assert.deepEqual(scheduleFrequencies("HTTP"), networkFrequencies);
	assert.deepEqual(scheduleFrequencies("API"), networkFrequencies);
	assert.deepEqual(
		frequencyOptions(FREQUENCIES, ""),
		[...FREQUENCIES].sort((a, b) => a - b),
	);
	assert.deepEqual(
		frequencyOptions(FREQUENCIES, "5"),
		[...FREQUENCIES].sort((a, b) => a - b),
	);
	assert.deepEqual(
		frequencyOptions(FREQUENCIES, "1"),
		[1, 5, 15, 30, 60, 360, 720, 1440],
	);
	assert.equal(
		scheduleInvalid({ mode: "manual", minutes: "1" }, FREQUENCIES),
		false,
	);
	assert.equal(
		scheduleInvalid({ mode: "scheduled", minutes: "5" }, FREQUENCIES),
		false,
	);
	assert.equal(
		scheduleInvalid({ mode: "scheduled", minutes: "1" }, FREQUENCIES),
		true,
	);
	assert.equal(
		scheduleInvalid({ mode: "scheduled", minutes: "" }, FREQUENCIES),
		true,
	);
	assert.equal(
		scheduleInvalid({ mode: "paused", minutes: "15" }, FREQUENCIES),
		false,
	);
});

test("editing a paused monitor without a cadence does not enable confirmations", () => {
	const paused = scheduleDraft(null, false);
	assert.deepEqual(schedulePayload(paused), { active: false, minutes: null });
	assert.equal(scheduleInvalid(paused, FREQUENCIES), false);
	assert.deepEqual(
		schedulePayload(changeScheduleMode(paused, "manual", FREQUENCIES)),
		{ active: true, minutes: null },
	);
});
