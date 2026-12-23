import test from "node:test";
import assert from "node:assert/strict";
import { transition } from "../apps/worker/incidents.ts";
test("only consecutive equivalent site failures and clean recoveries count", () => {
	let state = transition(undefined, "a", 2, 2);
	assert.equal(state.status, "SUSPECT");
	state = transition(state, "b", 2, 2);
	assert.equal(state.status, "SUSPECT");
	state = transition(state, "b", 2, 2);
	assert.equal(state.status, "OPEN");
	state = transition(state, null, 2, 2);
	assert.equal(state.status, "RECOVERING");
	assert.equal(transition(state, null, 2, 2).status, "RESOLVED");
});
