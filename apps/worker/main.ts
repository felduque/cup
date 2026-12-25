// One image, one entry point, one role per process. Execution stays the
// default so existing launchers and tests keep starting a claiming worker.
export {};
const roles = ["execution", "scheduler", "notification", "retention"] as const;
const role = process.argv[2] ?? process.env.CRP_ROLE ?? "execution";
if (!(roles as readonly string[]).includes(role)) {
	console.error(JSON.stringify({ event: "worker.invalid_role", role, roles }));
	process.exit(2);
}
process.env.CRP_ROLE = role;
// Fail before advertising readiness if the execution dependency is missing.
if (role === "execution") await import("../../packages/automation-engine/index.ts");
const { start } = await import("./runtime.ts");
const runtime = await start(role as (typeof roles)[number]);
let closing = false;
async function stop() {
	if (closing) return;
	closing = true;
	await runtime.stop();
	process.exit(0);
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.once(signal, () => {
		void stop();
	});
