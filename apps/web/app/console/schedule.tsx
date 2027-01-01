"use client";

import {
	changeScheduleMode,
	frequencyOptions,
	scheduleHintKey,
	scheduleInvalid,
	scheduleLabelKey,
	type ScheduleDraft,
	type ScheduleMode,
} from "../lib/schedule";
import { Badge } from "../lib/ui";
import { useApp } from "./context";

export function ScheduleStateBadge({ mode }: { mode: ScheduleMode }) {
	const { t } = useApp();
	const tone =
		mode === "scheduled" ? "ok" : mode === "paused" ? "warn" : "neutral";
	return <Badge tone={tone}>{t(scheduleLabelKey(mode))}</Badge>;
}

export function ScheduleField({
	id,
	value,
	allowed,
	onChange,
}: {
	id: string;
	value: ScheduleDraft;
	allowed: readonly number[];
	onChange: (next: ScheduleDraft) => void;
}) {
	const { t } = useApp();
	const options = frequencyOptions(allowed, value.minutes);
	const invalid = scheduleInvalid(value, allowed);
	return (
		<>
			<div className="field">
				<label htmlFor={`${id}-schedule`}>{t("journeys.scheduleField")}</label>
				<select
					id={`${id}-schedule`}
					value={value.mode}
					onChange={(event) =>
						onChange(
							changeScheduleMode(
								value,
								event.target.value as ScheduleMode,
								allowed,
							),
						)
					}
				>
					<option value="manual">{t("journeys.scheduleManual")}</option>
					<option value="scheduled">{t("journeys.scheduleScheduled")}</option>
					<option value="paused">{t("journeys.schedulePaused")}</option>
				</select>
				<p className="hint">{t(scheduleHintKey(value.mode))}</p>
			</div>
			{value.mode !== "manual" ? (
				<div className="field">
					<label htmlFor={`${id}-frequency`}>
						{t("journeys.scheduleFrequency")}
					</label>
					<select
						id={`${id}-frequency`}
						value={value.minutes}
						onChange={(event) =>
							onChange({ ...value, minutes: event.target.value })
						}
					>
						{value.mode === "paused" && !value.minutes ? (
							<option value="">{t("journeys.unscheduled")}</option>
						) : null}
						{options.map((frequency) => (
							<option key={frequency} value={frequency}>
								{t("journeys.scheduleEvery", { minutes: frequency })}
							</option>
						))}
					</select>
					{invalid ? <p className="hint">{t("error.minutes")}</p> : null}
				</div>
			) : null}
		</>
	);
}
