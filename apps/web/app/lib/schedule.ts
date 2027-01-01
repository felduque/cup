import { FREQUENCIES } from "./editor";
import type { MessageKey } from "./i18n";
import { networkFrequencies } from "./monitor-editor";

export type ScheduleMode = "manual" | "scheduled" | "paused";

export type ScheduleDraft = {
	mode: ScheduleMode;
	minutes: string;
};

export type SchedulePayload = {
	active: boolean;
	minutes: number | null;
};

/**
 * Server contract: `minutes` stores cadence (null removes the schedule row) and
 * `active` gates automatic runs. Manual runs bypass `active`, so a paused
 * journey keeps its cadence and still allows Run now.
 */
export function scheduleMode(
	minutes: number | null | undefined,
	active: boolean,
): ScheduleMode {
	if (!active) return "paused";
	return minutes == null ? "manual" : "scheduled";
}

export function scheduleDraft(
	minutes: number | null | undefined,
	active: boolean,
): ScheduleDraft {
	return {
		mode: scheduleMode(minutes, active),
		minutes: minutes === null || minutes === undefined ? "" : String(minutes),
	};
}

export function schedulePayload(draft: ScheduleDraft): SchedulePayload {
	if (draft.mode === "manual") return { active: true, minutes: null };
	const minutes = Number(draft.minutes);
	return {
		active: draft.mode === "scheduled",
		minutes:
			draft.minutes.trim() !== "" && Number.isFinite(minutes) ? minutes : null,
	};
}

export function scheduleFrequencies(engine?: string): readonly number[] {
	return engine === "HTTP" || engine === "API" ? networkFrequencies : FREQUENCIES;
}

export function frequencyOptions(
	allowed: readonly number[],
	current: string,
): number[] {
	const options = [...allowed];
	const parsed = Number(current);
	if (
		current.trim() !== "" &&
		Number.isFinite(parsed) &&
		!options.includes(parsed)
	)
		options.push(parsed);
	return options.sort((a, b) => a - b);
}

export function changeScheduleMode(
	draft: ScheduleDraft,
	mode: ScheduleMode,
	allowed: readonly number[],
): ScheduleDraft {
	if (mode === "manual") return { ...draft, mode };
	const minutes =
		draft.minutes.trim() !== ""
			? draft.minutes
			: String(allowed.includes(5) ? 5 : (allowed[0] ?? ""));
	return { mode, minutes };
}

export function scheduleInvalid(
	draft: ScheduleDraft,
	allowed: readonly number[],
): boolean {
	if (draft.mode === "manual") return false;
	if (draft.minutes.trim() === "") return draft.mode !== "paused";
	const minutes = Number(draft.minutes);
	return !Number.isInteger(minutes) || !allowed.includes(minutes);
}

export function scheduleLabelKey(mode: ScheduleMode): MessageKey {
	if (mode === "scheduled") return "journeys.scheduleScheduled";
	if (mode === "paused") return "journeys.schedulePaused";
	return "journeys.scheduleManual";
}

export function scheduleHintKey(mode: ScheduleMode): MessageKey {
	if (mode === "scheduled") return "journeys.scheduleHintScheduled";
	if (mode === "paused") return "journeys.scheduleHintPaused";
	return "journeys.scheduleHintManual";
}
