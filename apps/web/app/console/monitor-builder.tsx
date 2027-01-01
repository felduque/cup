"use client";

import type { ReactNode } from "react";
import {
	type Confirmation,
	type Leaf,
	type V2,
	MonitorDefinition,
	checkPath,
	newLeaf,
	parseStatuses,
} from "../lib/monitor-editor";
import { useApp } from "./context";
import { describeStep } from "./step-text";

const labels = {
	string: ["Text", "Texto"],
	number: ["Number", "Número"],
	boolean: ["Boolean", "Booleano"],
	null: ["Null", "Nulo"],
	true: ["True", "Verdadero"],
	false: ["False", "Falso"],
	ALWAYS: ["Always", "Siempre"],
	ON_SUCCESS: ["On success", "Tras un éxito"],
	ON_FAILURE: ["On failure", "Tras un fallo"],
	ON_TIMEOUT: ["On timeout", "Al agotar el tiempo"],
	ON_ASSERTION_FAILED: ["On failed assertion", "Al fallar una validación"],
	ON_HTTP_STATUS: ["On HTTP status", "Por estado HTTP"],
	ON_RESPONSE_TIME_EXCEEDED: ["On slow response", "Por respuesta lenta"],
	STOP: ["Stop", "Detener"],
	WARN: ["Warn and continue", "Avisar y continuar"],
	exists: ["Exists", "Existe"],
	absent: ["Absent", "Ausente"],
	nonNull: ["Not null", "No nulo"],
	gt: ["Greater than", "Mayor que"],
	lt: ["Less than", "Menor que"],
	eq: ["Equals", "Igual a"],
	ne: ["Not equal", "Distinto de"],
	type: ["Type", "Tipo"],
	length: ["Length", "Longitud"],
	in: ["One of", "Uno de"],
} as const;

function Choice<T extends string>({
	title,
	value,
	options,
	change,
}: {
	title: string;
	value: T;
	options: readonly T[];
	change: (next: T) => void;
}) {
	const { locale } = useApp();
	return (
		<label className="field">
			{title}
			<select value={value} onChange={(e) => change(e.target.value as T)}>
				{options.map((key) => (
					<option key={key} value={key}>
						{labels[key as keyof typeof labels]?.[locale === "es" ? 1 : 0] ??
							key}
					</option>
				))}
			</select>
		</label>
	);
}
function Numeric({
	title,
	value,
	min = 0,
	max,
	change,
	optional = false,
}: {
	title: string;
	value?: number;
	min?: number;
	max: number;
	change: (value: number) => void;
	optional?: boolean;
}) {
	return (
		<label className="field">
			{title}
			<input
				type="number"
				required={!optional}
				min={min}
				max={max}
				value={Number.isNaN(value) ? "" : (value ?? "")}
				onChange={(e) => change(e.target.valueAsNumber)}
			/>
		</label>
	);
}
function Remove({ action }: { action: () => void }) {
	const { t } = useApp();
	return (
		<button type="button" className="btn btn-ghost" onClick={action}>
			{t("common.remove")}
		</button>
	);
}
// Editor identities follow a row through edits and reordering, never into JSON.
const identities = new WeakMap<object, string>();
function identity(row: object) {
	let key = identities.get(row);
	if (!key) {
		key = crypto.randomUUID();
		identities.set(row, key);
	}
	return key;
}
function replace<T extends object>(items: T[], index: number, next: T) {
	identities.set(next, identity(items[index]));
	return items.map((item, i) => (i === index ? next : item));
}
export function Rules({
	rules,
	change,
	id,
}: {
	rules: Confirmation[];
	change: (next: Confirmation[]) => void;
	id?: string;
}) {
	const { t, overview } = useApp();
	const targets = overview?.journeys.filter((j) => j.id !== id) ?? [];
	const available = targets.find((j) => !rules.some((r) => r.target === j.id));
	return (
		<fieldset className="monitor-panel">
			<legend>{t("monitor.rules")}</legend>
			{rules.map((rule, i) => {
				const update = (patch: Partial<Confirmation>) =>
					change(replace(rules, i, { ...rule, ...patch }));
				return (
					<fieldset className="form-grid" key={rule.target}>
						<legend>
							{t("monitor.rules")} {i + 1}
						</legend>
						<label className="field">
							{t("monitor.target")}
							<select
								required
								value={rule.target}
								onChange={(e) => update({ target: e.target.value })}
							>
								{targets.map((j) => (
									<option
										key={j.id}
										value={j.id}
										disabled={rules.some(
											(r, k) => k !== i && r.target === j.id,
										)}
									>
										{j.name}
									</option>
								))}
							</select>
						</label>
						<Choice
							title={t("monitor.when")}
							value={rule.when}
							options={
								[
									"ON_SUCCESS",
									"ON_FAILURE",
									"ON_TIMEOUT",
									"ON_ASSERTION_FAILED",
									"ON_HTTP_STATUS",
									"ON_RESPONSE_TIME_EXCEEDED",
								] as const
							}
							change={(when) =>
								update({
									when,
									status: when === "ON_HTTP_STATUS" ? 500 : undefined,
								})
							}
						/>
						{rule.when === "ON_HTTP_STATUS" && (
							<Numeric
								title={t("runs.httpStatus")}
								value={rule.status}
								min={100}
								max={599}
								change={(status) => update({ status })}
							/>
						)}
						<Numeric
							title={t("monitor.cooldown")}
							value={rule.cooldown}
							min={60}
							max={86400}
							change={(cooldown) => update({ cooldown })}
						/>
						<Numeric
							title={t("monitor.depth")}
							value={rule.maxDepth}
							min={1}
							max={3}
							change={(maxDepth) => update({ maxDepth })}
						/>
						<Remove action={() => change(rules.filter((r) => r !== rule))} />
					</fieldset>
				);
			})}
			<button
				className="btn btn-secondary"
				type="button"
				disabled={!available || rules.length >= 3}
				onClick={() =>
					available &&
					change([
						...rules,
						{
							target: available.id,
							when: "ON_FAILURE",
							maxDepth: 1,
							cooldown: 300,
						},
					])
				}
			>
				{t("monitor.rule")}
			</button>
		</fieldset>
	);
}

type Api = Extract<Leaf, { engine: "API" }>;
type Check = Api["checks"][number];
type Scalar = string | number | boolean | null;
function Expected({
	value,
	change,
}: {
	value: Scalar;
	change: (v: Scalar) => void;
}) {
	const { t } = useApp();
	const kind =
		value === null
			? "null"
			: typeof value === "string"
				? "string"
				: typeof value === "boolean"
					? "boolean"
					: "number";
	return (
		<>
			<Choice
				title={t("monitor.valueType")}
				value={kind}
				options={["string", "number", "boolean", "null"] as const}
				change={(next) =>
					change(
						next === "null"
							? null
							: next === "boolean"
								? true
								: next === "number"
									? 0
									: "",
					)
				}
			/>
			{typeof value === "boolean" ? (
				<Choice
					title={t("monitor.value")}
					options={["true", "false"] as const}
					value={value ? "true" : "false"}
					change={(v) => change(v === "true")}
				/>
			) : (
				value !== null && (
					<label className="field">
						{t("monitor.value")}
						<input
							type={kind === "number" ? "number" : "text"}
							step={kind === "number" ? "any" : undefined}
							required
							value={Number.isNaN(value) ? "" : value}
							onChange={(e) =>
								change(
									kind === "number" ? e.target.valueAsNumber : e.target.value,
								)
							}
						/>
					</label>
				)
			)}
		</>
	);
}

function Alternatives({
	values,
	change,
}: {
	values: Scalar[];
	change: (next: Scalar[]) => void;
}) {
	const { t } = useApp();
	return (
		<div className="field-wide">
			{values.map((value, i) => (
				<fieldset className="form-grid" key={String(i + 1)}>
					<legend>
						{t("monitor.value")} {i + 1}
					</legend>
					<Expected
						value={value}
						change={(v) => change(values.map((old, k) => (k === i ? v : old)))}
					/>
					{values.length > 1 && (
						<Remove action={() => change(values.filter((_, k) => k !== i))} />
					)}
				</fieldset>
			))}
			<button
				type="button"
				className="btn btn-secondary"
				disabled={values.length >= 20}
				onClick={() => change([...values, ""])}
			>
				{t("common.add")}
			</button>
		</div>
	);
}
function Checks({
	task,
	change,
	storeId,
}: {
	task: Api;
	change: (next: Leaf) => void;
	storeId: string;
}) {
	const { t, overview } = useApp();
	const origin = overview?.stores.find((s) => s.id === storeId)?.url;
	const credentials =
		overview?.secrets.filter((s) => s.origin && s.origin === origin) ?? [];
	const set = (checks: Check[]) => change({ ...task, checks });
	return (
		<>
			<label className="field">
				{t("monitor.credential")}
				<select
					value={task.auth?.secretId ?? ""}
					onChange={(e) =>
						change({
							...task,
							auth: e.target.value
								? {
										secretId: e.target.value,
										kind: task.auth?.kind ?? "bearer",
									}
								: undefined,
						})
					}
				>
					<option value="">{t("common.none")}</option>
					{credentials.map((s) => (
						<option key={s.id} value={s.id}>
							{s.name}
						</option>
					))}
				</select>
			</label>
			{task.auth && (
				<Choice
					title="Authorization"
					value={task.auth.kind}
					options={["bearer", "x-api-key"] as const}
					change={(kind) =>
						task.auth && change({ ...task, auth: { ...task.auth, kind } })
					}
				/>
			)}
			{task.checks.map((check, i) => {
				const update = (next: Check) => set(replace(task.checks, i, next));
				const path = check.path;
				return (
					<fieldset className="monitor-panel field-wide" key={identity(check)}>
						<legend>API · {i + 1}</legend>
						<div className="form-grid">
							<label className="field">
								{t("monitor.property")}
								<input
									value={path.join(".")}
									onChange={(e) =>
										update({ ...check, path: checkPath(e.target.value) })
									}
								/>
							</label>
							<Choice
								title={t("monitor.operator")}
								value={check.op}
								options={
									[
										"exists",
										"absent",
										"nonNull",
										"eq",
										"ne",
										"gt",
										"lt",
										"length",
										"type",
										"in",
									] as const
								}
								change={(op) => {
									if (op === "exists" || op === "absent" || op === "nonNull")
										update({ path, op });
									else if (op === "type") update({ path, op, value: "string" });
									else if (op === "in") update({ path, op, value: [""] });
									else if (op === "eq" || op === "ne")
										update({ path, op, value: "" });
									else update({ path, op, value: 0 });
								}}
							/>
							{"value" in check &&
								(check.op === "type" ? (
									<Choice
										title={t("monitor.value")}
										options={
											[
												"string",
												"number",
												"boolean",
												"array",
												"object",
												"null",
											] as const
										}
										value={check.value}
										change={(value) => update({ ...check, value })}
									/>
								) : check.op === "gt" ||
									check.op === "lt" ||
									check.op === "length" ? (
									<label className="field">
										{t("monitor.value")}
										<input
											type="number"
											step="any"
											required
											value={Number.isNaN(check.value) ? "" : check.value}
											onChange={(e) =>
												update({ ...check, value: e.target.valueAsNumber })
											}
										/>
									</label>
								) : check.op === "in" ? (
									<Alternatives
										values={check.value}
										change={(value) => update({ ...check, value })}
									/>
								) : (
									<Expected
										value={check.value}
										change={(value) =>
											update({
												path,
												op: check.op === "eq" ? "eq" : "ne",
												value,
											})
										}
									/>
								))}
							<Remove
								action={() => set(task.checks.filter((c) => c !== check))}
							/>
						</div>
					</fieldset>
				);
			})}
			<button
				className="btn btn-secondary"
				type="button"
				disabled={task.method === "HEAD" || task.checks.length >= 32}
				onClick={() => set([...task.checks, { op: "exists", path: [] }])}
			>
				{t("monitor.assertion")}
			</button>
		</>
	);
}

function TaskFields({
	task,
	storeId,
	change,
}: {
	task: Leaf;
	storeId: string;
	change: (next: Leaf) => void;
}) {
	const { t, overview } = useApp();
	if (task.engine === "BROWSER") {
		const templates = (overview?.journeys ?? []).flatMap((j) => {
			const parsed = MonitorDefinition.safeParse(j.definition);
			return j.store_id === storeId &&
				parsed.success &&
				parsed.data.version === 1
				? [{ ...j, definition: parsed.data }]
				: [];
		});
		return (
			<div className="form-grid">
				<label className="field">
					{t("monitor.copy")}
					<select
						value=""
						onChange={(e) => {
							const source = templates.find((j) => j.id === e.target.value);
							if (source) change({ ...task, journey: source.definition });
						}}
					>
						<option value="">—</option>
						{templates.map((j) => (
							<option key={j.id} value={j.id}>
								{j.name} · v{j.revision}
							</option>
						))}
					</select>
				</label>
				<label className="field">
					{t("monitor.path")}
					<input
						required
						value={task.journey.steps[0].value ?? ""}
						onChange={(e) =>
							change({
								...task,
								journey: {
									...task.journey,
									steps: replace(task.journey.steps, 0, {
										...task.journey.steps[0],
										value: e.target.value,
									}),
								},
							})
						}
					/>
				</label>
				<p className="hint field-wide">{t("monitor.copyHint")}</p>
				<ol className="field-wide">
					{task.journey.steps.map((step) => (
						<li key={step.id}>{describeStep(step, t)}</li>
					))}
				</ol>
			</div>
		);
	}
	return (
		<div className="form-grid">
			<Choice
				title={t("monitor.method")}
				value={task.method}
				options={["GET", "HEAD"] as const}
				change={(method) => change({ ...task, method })}
			/>
			<label className="field">
				{t("monitor.path")}
				<input
					required
					maxLength={1024}
					value={task.path}
					onChange={(e) => change({ ...task, path: e.target.value })}
				/>
			</label>
			<label className="field">
				{t("monitor.status")}
				<input
					required
					defaultValue={task.statuses
						.map((s) => (Array.isArray(s) ? s.join("-") : s))
						.join(", ")}
					onChange={(e) => {
						try {
							change({ ...task, statuses: parseStatuses(e.target.value) });
							e.target.setCustomValidity("");
						} catch {
							e.target.setCustomValidity(t("monitor.invalid"));
						}
					}}
				/>
			</label>
			<Numeric
				title={t("monitor.redirects")}
				value={task.redirects}
				max={5}
				change={(redirects) => change({ ...task, redirects })}
			/>
			<Numeric
				optional
				title={t("monitor.latency")}
				value={task.maxResponseMs}
				min={1}
				max={120000}
				change={(v) =>
					change({ ...task, maxResponseMs: Number.isNaN(v) ? undefined : v })
				}
			/>
			<Numeric
				optional
				title={t("monitor.tls")}
				value={task.minTlsDays}
				max={365}
				change={(v) =>
					change({ ...task, minTlsDays: Number.isNaN(v) ? undefined : v })
				}
			/>
			<label className="field">
				Content-Type
				<input
					value={task.contentType ?? ""}
					onChange={(e) =>
						change({ ...task, contentType: e.target.value || undefined })
					}
				/>
			</label>
			{(["accept", "accept-language"] as const).map((name) => (
				<label key={name} className="field">
					{name}
					<input
						value={task.headers[name] ?? ""}
						onChange={(e) =>
							change({
								...task,
								headers: {
									...task.headers,
									[name]: e.target.value || undefined,
								},
							})
						}
					/>
				</label>
			))}
			{task.query.map((pair, i) => (
				<fieldset key={identity(pair)} className="field-wide form-grid">
					<legend>
						{t("monitor.key")} {i + 1}
					</legend>
					{(["name", "value"] as const).map((key) => (
						<label key={key} className="field">
							{key === "name" ? t("monitor.key") : t("common.value")}
							<input
								required
								value={pair[key]}
								onChange={(e) =>
									change({
										...task,
										query: replace(task.query, i, {
											...pair,
											[key]: e.target.value,
										}),
									})
								}
							/>
						</label>
					))}
					<Remove
						action={() =>
							change({ ...task, query: task.query.filter((p) => p !== pair) })
						}
					/>
				</fieldset>
			))}
			<button
				type="button"
				className="btn btn-secondary"
				disabled={task.query.length >= 16}
				onClick={() =>
					change({ ...task, query: [...task.query, { name: "", value: "" }] })
				}
			>
				{t("monitor.addQuery")}
			</button>
			{task.expectedHeaders.map((header, i) => (
				<fieldset className="field-wide form-grid" key={identity(header)}>
					<legend>
						{t("monitor.headerName")} {i + 1}
					</legend>
					<Choice
						title={t("monitor.headerName")}
						value={header.name}
						options={
							[
								"content-type",
								"content-language",
								"cache-control",
								"x-content-type-options",
							] as const
						}
						change={(name) =>
							change({
								...task,
								expectedHeaders: replace(task.expectedHeaders, i, {
									...header,
									name,
								}),
							})
						}
					/>
					<label className="field">
						{t("monitor.value")}
						<input
							required
							maxLength={256}
							value={header.value}
							onChange={(e) =>
								change({
									...task,
									expectedHeaders: replace(task.expectedHeaders, i, {
										...header,
										value: e.target.value,
									}),
								})
							}
						/>
					</label>
					<Remove
						action={() =>
							change({
								...task,
								expectedHeaders: task.expectedHeaders.filter(
									(h) => h !== header,
								),
							})
						}
					/>
				</fieldset>
			))}
			<button
				className="btn btn-secondary"
				type="button"
				disabled={task.expectedHeaders.length >= 8}
				onClick={() =>
					change({
						...task,
						expectedHeaders: [
							...task.expectedHeaders,
							{ name: "content-type", value: "" },
						],
					})
				}
			>
				{t("monitor.header")}
			</button>
			{task.engine === "API" ? (
				<Checks task={task} storeId={storeId} change={change} />
			) : (
				<>
					{(["contains", "excludes"] as const).map((key) => (
						<label className="field" key={key}>
							{t(`monitor.${key}`)}
							<textarea
								value={task[key].join("\n")}
								onChange={(e) =>
									change({
										...task,
										[key]: e.target.value ? e.target.value.split("\n") : [],
									})
								}
							/>
						</label>
					))}
					<label className="check-row">
						<input
							type="checkbox"
							checked={task.html}
							onChange={(e) => change({ ...task, html: e.target.checked })}
						/>
						HTML
					</label>
					{(["minBytes", "maxBytes"] as const).map((key) => (
						<Numeric
							key={key}
							title={t(`monitor.${key}`)}
							value={task[key]}
							max={1048576}
							change={(v) => change({ ...task, [key]: v })}
						/>
					))}
				</>
			)}
		</div>
	);
}

export function MonitorBuilder({
	draft,
	change,
	storeId,
}: {
	draft: V2;
	change: (next: V2) => void;
	storeId: string;
}) {
	const { t } = useApp();
	const task = draft.task;
	let fields: ReactNode;
	if (task.engine === "HYBRID") {
		const segments = task.segments;
		const set = (next: typeof segments) =>
			change({ ...draft, task: { ...task, segments: next } });
		function move(i: number, delta: number) {
			const next = [...segments];
			next.splice(i + delta, 0, ...next.splice(i, 1));
			set(next);
		}
		fields = (
			<>
				{segments.map((segment, i) => {
					const update = (patch: Partial<typeof segment>) =>
						set(replace(segments, i, { ...segment, ...patch }));
					return (
						<fieldset
							key={`${identity(segment)}-${segment.task.engine}`}
							className="monitor-panel"
						>
							<legend>
								{t("monitor.segment")} {i + 1} · {segment.task.engine}
							</legend>
							<div className="form-grid">
								<Choice
									title={t("monitor.engine")}
									value={segment.task.engine}
									options={["HTTP", "API", "BROWSER"] as const}
									change={(engine) => update({ task: newLeaf(engine) })}
								/>
								<Choice
									title={t("monitor.when")}
									value={segment.when}
									options={["ALWAYS", "ON_SUCCESS", "ON_FAILURE"] as const}
									change={(when) => update({ when })}
								/>
								<Choice
									title={t("monitor.failure")}
									value={segment.onFailure}
									options={["STOP", "WARN"] as const}
									change={(onFailure) => update({ onFailure })}
								/>
								<Numeric
									optional
									title={`${t("common.timeout")} (ms)`}
									min={1000}
									max={120000}
									value={segment.timeoutMs}
									change={(n) =>
										update({ timeoutMs: Number.isNaN(n) ? undefined : n })
									}
								/>
								<label className="check-row">
									<input
										type="checkbox"
										checked={segment.enabled}
										onChange={(e) => update({ enabled: e.target.checked })}
									/>
									{t("monitor.enabled")}
								</label>
							</div>
							<TaskFields
								task={segment.task}
								storeId={storeId}
								change={(task) => update({ task })}
							/>
							<div className="form-actions">
								<button
									className="btn btn-ghost"
									type="button"
									disabled={!i}
									onClick={() => move(i, -1)}
								>
									{t("monitor.up")}
								</button>
								<button
									className="btn btn-ghost"
									type="button"
									disabled={i === segments.length - 1}
									onClick={() => move(i, 1)}
								>
									{t("monitor.down")}
								</button>
								{segments.length > 2 && (
									<Remove
										action={() => set(segments.filter((s) => s !== segment))}
									/>
								)}
							</div>
						</fieldset>
					);
				})}
				<div className="form-actions">
					{(["HTTP", "API", "BROWSER"] as const).map((engine) => (
						<button
							key={engine}
							type="button"
							className="btn btn-secondary"
							disabled={segments.length >= 12}
							onClick={() =>
								set([
									...segments,
									{
										enabled: true,
										task: newLeaf(engine),
										when: "ALWAYS",
										onFailure: "STOP",
									},
								])
							}
						>
							{t("monitor.addSegment")} · {engine}
						</button>
					))}
				</div>
			</>
		);
	} else
		fields = (
			<TaskFields
				task={task}
				storeId={storeId}
				change={(task) => change({ ...draft, task })}
			/>
		);
	return (
		<fieldset className="monitor-panel">
			<legend>{task.engine}</legend>
			{(task.engine === "HYBRID" || task.engine === "BROWSER") && (
				<label className="check-row">
					<input
						type="checkbox"
						checked={draft.evidence}
						onChange={(event) =>
							change({ ...draft, evidence: event.target.checked })
						}
					/>
					{t("common.evidence")}
				</label>
			)}
			<div className="form-grid">
				<Numeric
					title={`${t("common.timeout")} (ms)`}
					min={1000}
					max={120000}
					value={draft.timeoutMs}
					change={(timeoutMs) => change({ ...draft, timeoutMs })}
				/>
				<Numeric
					title={t("common.retries")}
					max={3}
					value={draft.retries}
					change={(retries) => change({ ...draft, retries })}
				/>
			</div>
			{fields}
			{!MonitorDefinition.safeParse(draft).success && (
				<p role="alert">{t("monitor.invalid")}</p>
			)}
		</fieldset>
	);
}
