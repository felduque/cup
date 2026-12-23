import {
  Definition as DefinitionSchema,
  type Definition as ContractDefinition,
  type Step as ContractStep,
  actions as contractActions,
  frequencies as contractFrequencies,
  locators as contractLocators,
} from "../../../../packages/contracts/index";

export const ACTIONS = contractActions;
export const LOCATORS = contractLocators;
export const FREQUENCIES = contractFrequencies;
export const DEVICES = ["desktop", "mobile"] as const;
export const LOCALES = ["en-US", "es-ES"] as const;
export const PRESS_KEYS = ["Enter", "Tab", "Escape", "Space", "ArrowDown", "ArrowUp"] as const;

export type EditorAction = ContractStep["action"];
export type EditorLocatorBy = NonNullable<ContractStep["locator"]>["by"];
export type EditorDevice = ContractDefinition["device"];
export type EditorLocale = ContractDefinition["locale"];

export type EditorLocator = {
  by: EditorLocatorBy;
  value: string;
  name?: string;
};

export type EditorStep = {
  id: string;
  action: EditorAction;
  enabled: boolean;
  locator?: EditorLocator;
  value?: string;
  attribute?: string;
  secretId?: string;
  timeoutMs: number;
};

export type EditorDefinition = {
  version: 1;
  steps: EditorStep[];
  device: EditorDevice;
  locale: EditorLocale;
  width?: number;
  height?: number;
  timeoutMs: number;
  retries: number;
  evidence: boolean;
};

export type StepSeed = {
  id?: string;
  locator?: EditorLocator;
  value?: string;
  attribute?: string;
  secretId?: string;
  timeoutMs?: number;
  enabled?: boolean;
};

export type ValidationReport =
  | {valid: true; definition: ContractDefinition; issues: []}
  | {valid: false; definition: null; issues: string[]};

const VALUE_ACTIONS: ReadonlySet<EditorAction> = new Set([
  "navigate",
  "select",
  "press",
  "scroll",
  "condition",
  "text",
  "url",
  "attribute",
  "http",
]);

const LOCATORLESS_ACTIONS: ReadonlySet<EditorAction> = new Set([
  "navigate",
  "screenshot",
  "url",
  "http",
  "scroll",
]);

const ACTION_NAMES: Record<EditorAction, string> = {
  navigate: "Navigate",
  click: "Click",
  fill: "Fill",
  select: "Select",
  check: "Check",
  uncheck: "Uncheck",
  press: "Press",
  scroll: "Scroll",
  wait: "Wait",
  condition: "Wait for condition",
  text: "Check text",
  visible: "Check visibility",
  url: "Check URL",
  attribute: "Check attribute",
  http: "Check HTTP status",
  screenshot: "Capture screenshot",
};

export function stepUsesLocator(action: EditorAction): boolean {
  return !LOCATORLESS_ACTIONS.has(action);
}

export function stepUsesValue(action: EditorAction): boolean {
  return VALUE_ACTIONS.has(action);
}

export function createDefinition(): EditorDefinition {
  return {
    version: 1,
    steps: [
      {
        id: "home",
        action: "navigate",
        enabled: true,
        value: "/",
        timeoutMs: 6000,
      },
    ],
    device: "desktop",
    locale: "en-US",
    timeoutMs: 45000,
    retries: 0,
    evidence: true,
  };
}

export function newStepId(existing: readonly string[], base: string): string {
  const cleaned = base
    .toLowerCase()
    .replace(/[^\w-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "step";
  const used = new Set(existing);
  if (!used.has(cleaned)) return cleaned;
  let counter = 2;
  while (used.has(`${cleaned}-${counter}`)) counter += 1;
  return `${cleaned}-${counter}`;
}

function defaultLocator(action: EditorAction): EditorLocator {
  switch (action) {
    case "fill":
      return {by: "label", value: "Email"};
    case "select":
      return {by: "label", value: "Option"};
    case "check":
    case "uncheck":
      return {by: "role", value: "checkbox"};
    case "press":
      return {by: "role", value: "textbox"};
    case "wait":
      return {by: "text", value: "Ready"};
    case "condition":
    case "text":
      return {by: "text", value: "Ready"};
    case "visible":
      return {by: "css", value: "#app"};
    case "attribute":
      return {by: "css", value: "a"};
    case "navigate":
    case "scroll":
    case "url":
    case "http":
    case "screenshot":
      return {by: "role", value: "button"};
    default:
      return {by: "role", value: "button"};
  }
}

function defaultValue(action: EditorAction): string | undefined {
  switch (action) {
    case "navigate":
    case "url":
      return "/";
    case "select":
      return "option";
    case "press":
      return "Enter";
    case "scroll":
      return "600";
    case "condition":
    case "text":
      return "Ready";
    case "attribute":
      return "/";
    case "http":
      return "200";
    default:
      return undefined;
  }
}

function normalizeStep(input: EditorStep, action: EditorAction): EditorStep {
  const step: EditorStep = {
    id: input.id,
    action,
    enabled: input.enabled,
    timeoutMs: input.timeoutMs,
  };
  if (stepUsesLocator(action)) {
    step.locator = input.locator ? {...input.locator} : defaultLocator(action);
  }
  if (action === "fill") {
    if (input.secretId) step.secretId = input.secretId;
  } else if (stepUsesValue(action)) {
    step.value = input.value ?? defaultValue(action);
  }
  if (action === "attribute") step.attribute = input.attribute ?? "href";
  return step;
}

function seedStep(action: EditorAction, id: string, seed: StepSeed = {}): EditorStep {
  return normalizeStep(
    {
      id,
      action,
      enabled: seed.enabled ?? true,
      locator: seed.locator,
      value: seed.value,
      attribute: seed.attribute,
      secretId: seed.secretId,
      timeoutMs: seed.timeoutMs ?? 6000,
    },
    action,
  );
}

export function addStep(
  definition: EditorDefinition,
  action: EditorAction,
  seed: StepSeed = {},
): EditorDefinition {
  const id = newStepId(
    definition.steps.map((step) => step.id),
    seed.id ?? action,
  );
  return {...definition, steps: [...definition.steps, seedStep(action, id, seed)]};
}

export function updateStep(
  definition: EditorDefinition,
  id: string,
  patch: Partial<Omit<EditorStep, "id">>,
): EditorDefinition {
  const index = definition.steps.findIndex((step) => step.id === id);
  if (index === -1) return definition;
  const current = definition.steps[index];
  if (!current) return definition;
  const action = patch.action ?? current.action;
  const merged: EditorStep = {...current, ...patch, id: current.id, action};
  const next = normalizeStep(merged, action);
  const steps = definition.steps.slice();
  steps[index] = next;
  return {...definition, steps};
}

export function removeStep(definition: EditorDefinition, id: string): EditorDefinition {
  if (!definition.steps.some((step) => step.id === id)) return definition;
  return {...definition, steps: definition.steps.filter((step) => step.id !== id)};
}

export function duplicateStep(definition: EditorDefinition, id: string): EditorDefinition {
  const index = definition.steps.findIndex((step) => step.id === id);
  if (index === -1) return definition;
  const source = definition.steps[index];
  if (!source) return definition;
  const copy: EditorStep = {
    ...source,
    id: newStepId(
      definition.steps.map((step) => step.id),
      `${source.id}-copy`,
    ),
    locator: source.locator ? {...source.locator} : undefined,
  };
  const steps = definition.steps.slice();
  steps.splice(index + 1, 0, copy);
  return {...definition, steps};
}

export function moveStep(
  definition: EditorDefinition,
  id: string,
  direction: -1 | 1,
): EditorDefinition {
  const index = definition.steps.findIndex((step) => step.id === id);
  const target = index + direction;
  if (index === -1 || target < 0 || target >= definition.steps.length) return definition;
  const steps = definition.steps.slice();
  const [step] = steps.splice(index, 1);
  if (!step) return definition;
  steps.splice(target, 0, step);
  return {...definition, steps};
}

export function setStepEnabled(
  definition: EditorDefinition,
  id: string,
  enabled: boolean,
): EditorDefinition {
  if (!definition.steps.some((step) => step.id === id)) return definition;
  return {
    ...definition,
    steps: definition.steps.map((step) => (step.id === id ? {...step, enabled} : step)),
  };
}

export type DefinitionRule = "duplicateId" | "navigateFirst";

export function definitionRuleViolations(definition: EditorDefinition): DefinitionRule[] {
  const violations: DefinitionRule[] = [];
  const ids = definition.steps.map((step) => step.id);
  if (new Set(ids).size !== ids.length) violations.push("duplicateId");
  const firstEnabled = definition.steps.find((step) => step.enabled);
  if (firstEnabled?.action !== "navigate") violations.push("navigateFirst");
  return violations;
}

export function validateDefinition(value: unknown): ValidationReport {
  const parsed = DefinitionSchema.safeParse(value);
  if (parsed.success) return {valid: true, definition: parsed.data, issues: []};
  return {
    valid: false,
    definition: null,
    issues: parsed.error.issues.map((issue) => {
      const path = issue.path.join(".");
      return path ? `${path}: ${issue.message}` : issue.message;
    }),
  };
}

export function toEditorDefinition(value: unknown): EditorDefinition | null {
  const report = validateDefinition(value);
  if (!report.valid) return null;
  return report.definition;
}

export function sealDefinition(value: EditorDefinition): ContractDefinition {
  return DefinitionSchema.parse(value);
}

function locatorSummary(step: EditorStep): string {
  if (!step.locator) return "the page";
  const named = step.locator.name ? ` named "${step.locator.name}"` : "";
  return `${step.locator.by} "${step.locator.value}"${named}`;
}

export function stepSummary(step: EditorStep): string {
  const action = ACTION_NAMES[step.action];
  switch (step.action) {
    case "navigate":
      return `${action} to ${step.value ?? "/"}`;
    case "fill":
      return `${action} ${locatorSummary(step)} using a secret`;
    case "url":
      return `${action} contains ${step.value ?? "/"}`;
    case "http":
      return `${action} ${step.value ?? "200"}`;
    case "scroll":
      return `${action} by ${step.value ?? "600"} pixels`;
    case "screenshot":
      return `${action} of the current viewport`;
    case "attribute":
      return `${action} ${step.attribute ?? "attribute"} of ${locatorSummary(step)} is ${step.value ?? ""}`;
    default:
      return step.value
        ? `${action} ${locatorSummary(step)} with ${step.value}`
        : `${action} ${locatorSummary(step)}`;
  }
}
