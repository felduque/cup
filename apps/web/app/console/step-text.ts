import type {EditorStep} from "../lib/editor";
import type {MessageKey, Translator} from "../lib/i18n";

function locatorText(step: EditorStep, t: Translator): string {
  if (!step.locator) return "";
  const strategy = t(`locator.${step.locator.by}` as MessageKey);
  const name = step.locator.name ? ` (${step.locator.name})` : "";
  return `${strategy} «${step.locator.value}»${name}`;
}

export function describeStep(step: EditorStep, t: Translator): string {
  const action = t(`action.${step.action}` as MessageKey);
  const target = locatorText(step, t);
  switch (step.action) {
    case "navigate":
      return `${action}: ${step.value ?? "/"}`;
    case "fill":
      return `${action}: ${target} · ${t("journeys.stepSecret")}`;
    case "screenshot":
      return action;
    case "scroll":
      return `${action}: ${step.value ?? "600"} ${t("common.pixels")}`;
    case "http":
      return `${action}: ${step.value ?? "200"}`;
    case "url":
      return `${action}: ${step.value ?? "/"}`;
    case "attribute":
      return `${action}: ${target} · ${step.attribute ?? "href"} = ${step.value ?? ""}`;
    default:
      return step.value ? `${action}: ${target} · ${step.value}` : `${action}: ${target}`;
  }
}

export function stepFieldLabel(action: EditorStep["action"], t: Translator): string {
  switch (action) {
    case "navigate":
      return t("journeys.valueNavigate");
    case "select":
      return t("journeys.valueSelect");
    case "press":
      return t("journeys.valuePress");
    case "condition":
      return t("journeys.valueCondition");
    case "text":
      return t("journeys.valueText");
    case "url":
      return t("journeys.valueUrl");
    case "attribute":
      return t("journeys.valueAttribute");
    case "http":
      return t("journeys.valueHttp");
    case "scroll":
      return t("journeys.valueScroll");
    default:
      return t("journeys.stepValue");
  }
}
