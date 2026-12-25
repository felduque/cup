// Offline rendering only. No listener, DB credential, or application endpoint.
import { createInterface } from "node:readline";

const lang = process.argv[2] ?? "en";
if (lang === "--help" || !["en", "es"].includes(lang)) {
	console.log("Usage: node infra/runtime/operator-view.mjs [en|es] < private-snapshot.txt");
	process.exit(lang === "--help" ? 0 : 2);
}
const label = (en, es) => lang === "es" ? es : en;
const num = (value) => Number.isFinite(value) ? Math.round(value * 100) / 100 : "—";
const reason = (value) => typeof value === "string" && /^[a-z_.:,]{1,80}$/i.test(value)
	? value : "—";
let healthy, sample, cpu, ram, deferred;
let count = 0;
let occupancy = 0;
const tenants = new Map();
for await (const line of createInterface({ input: process.stdin })) {
	const columns = line.split("|");
	if (columns.length === 10 && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(columns[0])) {
		const [id, , throughput, errors, lag, , bytes, browser, , cost] = columns;
		tenants.set(id, [throughput, errors, lag, bytes, browser, cost]
			.map((s) => s === "" ? "—" : num(Number(s))));
		continue;
	}
	let row;
	try {
		row = JSON.parse(line);
	} catch {
		continue;
	}
	if (row?.protocol === 1) healthy = row.healthy;
	if (Array.isArray(row?.services?.browser)) [cpu, ram] = row.services.browser;
	if (row?.event === "capacity.sample") sample = row;
	if (row?.event === "capacity.deferred") deferred = row.reason;
	if (row?.event === "execution.profile" && Number.isFinite(row.ms?.occupancy)) {
		count++;
		occupancy += row.ms.occupancy;
	}
}

const s = sample?.lastSample;
console.log(label("Workers", "Trabajadores"), num(healthy));
console.log(label("Browser CPU % / RAM MiB", "CPU % / RAM MiB del navegador"), num(cpu), num(ram));
console.log(label("CPU pressure %", "Presión de CPU %"), num(s?.cpuPressurePct));
console.log(label("Tasks", "Tareas"), `${num(s?.pidCurrent)}/${num(s?.pidLimit)}`);
console.log(label("Slots: configured / free / restricted / occupied", "Slots: configurados / libres / restringidos / ocupados"),
	...[sample?.configured, sample?.available, sample?.restricted, sample?.occupied].map(num));
console.log(label("Browsers: active / recycled (cold mode)", "Navegadores: activos / reciclados (modo aislado)"),
	num(s?.activeBrowsers), 0);
console.log(label("Mean occupancy ms", "Ocupación media en ms"), num(occupancy / count));
console.log(label("Limit / last deferral", "Límite / último aplazamiento"), reason(sample?.limiting), reason(deferred));
console.log(label("Workspace | runs/min | infra errors | lag P95 ms | bytes | browser ms | browser USD",
	"Espacio | ejecuciones/min | errores de infraestructura | retraso P95 ms | bytes | navegador ms | navegador USD"));
for (const [id, values] of tenants) console.log([id, ...values].join(" | "));
