const paths: Record<string, unknown> = {};
for (const route of [
	"GET health",
	"GET ready",
	"GET openapi.json",
	"GET api/me",
	"POST api/workspaces name",
	...[
		"sign-in/email email,password",
		"sign-up/email name,email,password",
		"sign-out",
		"request-password-reset email,redirectTo",
		"reset-password token,newPassword",
		"update-user name",
	].map((x) => `POST api/auth/${x}`),
	...[
		"GET overview",
		"GET runs/{id}",
		"GET artifacts/{id}",
		"GET incidents/{id}",
		"POST settings name,failures,recoveries,concurrency,minMinutes,muteUntil,maintenanceStart,maintenanceEnd",
		"POST members email,role",
		"POST stores name,url,timezone,environment,active,origins,assets",
		"POST stores/{id} name,url,timezone,environment,active,origins,assets",
		"POST stores/{id}/archive",
		"POST domains/{id}/verify",
		"POST journeys storeId,name,description,active,minutes,definition,confirmations",
		"POST journeys/{id} storeId,name,description,active,minutes,definition,confirmations",
		"POST journeys/{id}/run until",
		"POST runs/{id}/cancel",
		"POST incidents/{id}/ack",
		"POST channels kind,target,token",
		"POST channels/{id}/test",
		"POST secrets name,value,storeId",
	].map((s) => s.replace(" ", " api/w/{workspace}/")),
]) {
	const [method, path, fields] = route.split(" ");
	paths[`/${path}`] = {
		[method.toLowerCase()]: {
			summary: `${method} ${path}`,
			security:
				path.startsWith("api/w") || path === "api/me" ? [{ session: [] }] : [],
			parameters: [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
				name: m[1],
				in: "path",
				required: true,
				schema: { type: "string", format: "uuid" },
			})),
			requestBody: fields
				? {
						content: {
							"application/json": {
								schema: {
									type: "object",
									properties: Object.fromEntries(
										fields
											.split(",")
											.map((k) => [
												k,
												["origins", "assets"].includes(k)
													? { type: "array", items: { type: "string" } }
													: {
															type:
																k === "definition"
																	? "object"
																	: k === "active"
																		? "boolean"
																		: [
																					"minutes",
																					"minMinutes",
																					"concurrency",
																					"failures",
																					"recoveries",
																				].includes(k)
																			? "integer"
																			: "string",
														},
											]),
									),
								},
							},
						},
					}
				: undefined,
			responses: {
				"200": {
					description: path.startsWith("api/w/")
						? "Workspace-scoped result (see docs/planning/contracts.md)"
						: "Success",
				},
				default: {
					description: "Invalid input, permission, conflict or service error",
				},
			},
		},
	};
}
export const openapi = {
	openapi: "3.1.0",
	info: { title: "Commerce Reliability", version: "1.0.0" },
	paths,
	components: {
		securitySchemes: {
			session: {
				type: "apiKey",
				in: "cookie",
				name: "better-auth.session_token",
			},
		},
	},
};
const overviewOperation = paths["/api/w/{workspace}/overview"] as {
	get: Record<string, unknown>;
};
overviewOperation.get.description =
	"`days`, `store`, `journey` and `engine` (BROWSER, HTTP, API, HYBRID) scope runs, headline metrics, monitoring and physical `consumption.actual`; `status` and `page` apply to the run list only. `metrics.total` counts all scoped runs, `metrics.measured` counts terminal non-PREVIEW/non-DERIVED runs, `metrics.open_incidents` is scoped and `metrics.workspace_open_incidents` is workspace-wide. The `incidents` list contains open incidents regardless of the window plus resolved incidents overlapping it, ordered open first and capped at 250. `monitoring` includes lag, queue, omissions, reservations, reliability, configurable indicators and per-store/journey/engine dimensions. `consumption` includes workspace network budgets, forecast, estimated rates and scoped measured actuals. `basis: \"indicator\"` thresholds are local guidance, not a service level agreement; estimates are never invoiced. See docs/planning/contracts.md and docs/architecture/metrics-semantics.md.";
