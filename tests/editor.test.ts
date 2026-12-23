import assert from "node:assert/strict";
import test from "node:test";
import {actions, locators} from "../packages/contracts/index.ts";
import {
  ACTIONS,
  LOCATORS,
  addStep,
  createDefinition,
  duplicateStep,
  moveStep,
  newStepId,
  removeStep,
  sealDefinition,
  setStepEnabled,
  stepSummary,
  updateStep,
  validateDefinition,
  definitionRuleViolations,
} from "../apps/web/app/lib/editor.ts";

const secretId = "11111111-1111-4111-8111-111111111111";

function snapshot(value: unknown): string {
  return JSON.stringify(value);
}

function withStep(action: (typeof actions)[number], options: Record<string, unknown> = {}) {
  return addStep(createDefinition(), action, {id: action, ...options});
}

test("builder exposes the complete shared action and locator vocabulary", () => {
  assert.deepEqual([...ACTIONS], [...actions]);
  assert.deepEqual([...LOCATORS], [...locators]);
  assert.equal(ACTIONS.length, 16);
  assert.equal(LOCATORS.length, 6);
});

test("new definitions start with a valid initial navigation", () => {
  const definition = createDefinition();
  assert.equal(definition.steps.length, 1);
  assert.equal(definition.steps[0]?.id, "home");
  assert.equal(definition.steps[0]?.action, "navigate");
  assert.equal(definition.steps[0]?.value, "/");
  assert.equal(validateDefinition(definition).valid, true);
});

test("every contract action can be added as a valid, stably identified step", () => {
  for (const action of actions) {
    const definition = withStep(action, {secretId, value: undefined});
    const report = validateDefinition(definition);
    assert.equal(report.valid, true, `${action}: ${report.issues.join("; ")}`);
    assert.equal(definition.steps.at(-1)?.action, action);
    assert.equal(definition.steps.at(-1)?.id, action);
    assert.equal(new Set(definition.steps.map((step) => step.id)).size, definition.steps.length);
  }
});

test("fill steps require a secret reference and never accept a literal value", () => {
  const withoutSecret = addStep(createDefinition(), "fill", {
    id: "password",
    locator: {by: "label", value: "Password"},
    value: "not-a-secret",
  });
  const rejected = validateDefinition(withoutSecret);
  assert.equal(rejected.valid, false);
  assert.match(rejected.issues.join(" "), /Fill requires a secret reference only/);

  const accepted = updateStep(withoutSecret, "password", {secretId});
  const step = accepted.steps.find((item) => item.id === "password");
  assert.equal(step?.secretId, secretId);
  assert.equal(step?.value, undefined);
  assert.equal(validateDefinition(accepted).valid, true);
});

test("changing an action keeps the step id and removes incompatible options", () => {
  let definition = addStep(createDefinition(), "click", {
    id: "checkout",
    locator: {by: "role", value: "button", name: "Checkout"},
    timeoutMs: 9000,
  });
  definition = updateStep(definition, "checkout", {action: "fill", secretId});
  const filled = definition.steps.find((step) => step.id === "checkout");
  assert.equal(filled?.secretId, secretId);
  assert.equal(filled?.value, undefined);
  assert.equal(filled?.timeoutMs, 9000);

  definition = updateStep(definition, "checkout", {action: "navigate", value: "/cart"});
  const navigated = definition.steps.find((step) => step.id === "checkout");
  assert.equal(navigated?.id, "checkout");
  assert.equal(navigated?.locator, undefined);
  assert.equal(navigated?.secretId, undefined);
  assert.equal(navigated?.value, "/cart");
});

test("duplicate inserts a deep copy after the source with a new unique id", () => {
  let definition = addStep(createDefinition(), "attribute", {
    id: "cart-link",
    locator: {by: "css", value: "a.cart", name: "Cart link"},
    value: "/cart",
    attribute: "href",
    timeoutMs: 12000,
  });
  const before = snapshot(definition);
  definition = duplicateStep(definition, "cart-link");
  assert.equal(snapshot(definition) === before, false);
  assert.equal(definition.steps.length, 3);
  const source = definition.steps.find((step) => step.id === "cart-link");
  const copy = definition.steps[2];
  assert.equal(copy?.id, "cart-link-copy");
  assert.notEqual(copy?.id, source?.id);
  assert.deepEqual(copy?.locator, source?.locator);
  assert.equal(copy?.value, source?.value);
  assert.equal(copy?.attribute, source?.attribute);
  assert.equal(copy?.timeoutMs, source?.timeoutMs);
  assert.equal(validateDefinition(definition).valid, true);
});

test("reordering is immutable, bounded and still enforces the initial navigation", () => {
  const base = addStep(createDefinition(), "click", {id: "buy"});
  const before = snapshot(base);
  const movedUp = moveStep(base, "buy", -1);
  assert.equal(movedUp.steps[0]?.id, "buy");
  assert.equal(movedUp.steps[1]?.id, "home");
  assert.equal(snapshot(base), before);
  const report = validateDefinition(movedUp);
  assert.equal(report.valid, false);
  assert.match(report.issues.join(" "), /initial navigation required/);
  assert.equal(moveStep(base, "home", -1).steps[0]?.id, "home");
  assert.equal(moveStep(base, "buy", 1).steps[1]?.id, "buy");
  assert.equal(moveStep(base, "missing", 1), base);
});

test("disabling and re-enabling a step keeps its id and validates the enabled sequence", () => {
  let definition = addStep(createDefinition(), "click", {id: "buy"});
  definition = setStepEnabled(definition, "home", false);
  assert.equal(definition.steps[0]?.enabled, false);
  assert.equal(validateDefinition(definition).valid, false);
  definition = setStepEnabled(definition, "home", true);
  assert.equal(validateDefinition(definition).valid, true);
});

test("remove only changes the edited step and invalidates an empty sequence", () => {
  const base = createDefinition();
  const removed = removeStep(base, "home");
  assert.equal(removed.steps.length, 0);
  assert.equal(base.steps.length, 1);
  assert.equal(validateDefinition(removed).valid, false);
});

test("new ids stay within the contract pattern and remain unique", () => {
  assert.equal(newStepId(["home"], "home"), "home-2");
  assert.equal(newStepId(["home", "home-2"], "home"), "home-3");
  assert.equal(newStepId([], "Buy now!"), "buy-now");
  assert.equal(newStepId(["a".repeat(64)], "a".repeat(80)), `${"a".repeat(48)}`);
  assert.match(newStepId([], "x".repeat(80)), /^[\w-]{1,64}$/);
});

test("validation returns the shared schema messages for unsafe configurations", () => {
  const cases: Array<[unknown, RegExp]> = [
    [{version: 1, steps: [{id: "home", action: "navigate", value: "javascript:alert(1)"}]}, /clean HTTPS URL/],
    [{version: 1, steps: [{id: "home", action: "navigate", value: "/"}, {id: "key", action: "press", locator: {by: "role", value: "button"}, value: "Backspace"}]}, /Unsupported key/],
    [{version: 1, steps: [{id: "home", action: "navigate", value: "/"}, {id: "status", action: "http", value: "20"}]}, /HTTP status/],
    [{version: 1, steps: [{id: "home", action: "navigate", value: "/"}, {id: "attr", action: "attribute", locator: {by: "css", value: "a"}, value: "/"}]}, /Provide an attribute/],
    [{version: 1, steps: [{id: "home", action: "navigate", value: "/"}, {id: "dup", action: "click"}]}, /Select a target/],
    [{version: 1, steps: [{id: "home", action: "navigate", value: "/"}, {id: "home", action: "screenshot"}]}, /Unique IDs/],
  ];
  for (const [value, pattern] of cases) {
    const report = validateDefinition(value);
    assert.equal(report.valid, false);
    assert.match(report.issues.join(" "), pattern);
  }
});

test("sealing returns a parsed definition and preserves every editor option", () => {
  const definition = {
    ...createDefinition(),
    device: "mobile" as const,
    locale: "es-ES" as const,
    width: 390,
    height: 844,
    timeoutMs: 90000,
    retries: 2,
    evidence: false,
  };
  const sealed = sealDefinition(definition);
  assert.equal(sealed.device, "mobile");
  assert.equal(sealed.locale, "es-ES");
  assert.equal(sealed.width, 390);
  assert.equal(sealed.height, 844);
  assert.equal(sealed.timeoutMs, 90000);
  assert.equal(sealed.retries, 2);
  assert.equal(sealed.evidence, false);
});

test("step summaries describe the semantic target instead of the raw id", () => {
  const click = addStep(createDefinition(), "click", {
    id: "checkout",
    locator: {by: "role", value: "button", name: "Checkout"},
  }).steps[1];
  assert.ok(click);
  const summary = stepSummary(click);
  assert.match(summary, /Click/);
  assert.match(summary, /button/);
  assert.match(summary, /Checkout/);

  const fill = addStep(createDefinition(), "fill", {
    id: "email",
    secretId,
    locator: {by: "label", value: "Email"},
  }).steps[1];
  assert.ok(fill);
  assert.match(stepSummary(fill), /secret/);
});

test("definition rules name duplicate ids and a non-navigation start", () => {
  const base = createDefinition();
  assert.deepEqual(definitionRuleViolations(base), []);

  const first = base.steps[0];
  assert.ok(first);
  assert.deepEqual(
    definitionRuleViolations({...base, steps: [...base.steps, {...first}]}),
    ["duplicateId"],
  );

  assert.deepEqual(
    definitionRuleViolations(setStepEnabled(base, "home", false)),
    ["navigateFirst"],
  );
  assert.deepEqual(
    definitionRuleViolations(addStep(setStepEnabled(base, "home", false), "click")),
    ["navigateFirst"],
  );

  const both = addStep(setStepEnabled(base, "home", false), "click");
  const click = both.steps[1];
  assert.ok(click);
  assert.deepEqual(
    definitionRuleViolations({...both, steps: [...both.steps, {...click}]}),
    ["duplicateId", "navigateFirst"],
  );
});
