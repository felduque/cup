import express, { type Request, type ErrorRequestHandler } from "express";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { z } from "zod";
import { auth } from "./auth.ts";
import { schemaStatus } from "../../packages/database/schema.ts";
import {
	db,
	ensure,
	origin,
	Problem,
	seal,
	tx,
	type Tx,
} from "../../packages/database/index.ts";
import { enqueue } from "../../packages/database/queue.ts";
import { get } from "../../packages/database/storage.ts";
import { name, saveJourney, saveStore, stopStore, verify } from "./catalog.ts";
import { overview, runFields } from "./overview.ts";
import { saveChannel } from "./channels.ts";
import { networkFrequencies } from "../../packages/contracts/monitor.ts";
import { openapi } from "./spec.ts";

const date = z.iso.datetime({ offset: true }).nullable();
const settings = z.object({
	name,
	failures: z.int().min(1).max(10),
	recoveries: z.int().min(1).max(10),
	concurrency: z.int().min(1).max(4),
	minMinutes: z.int().refine((v) => networkFrequencies.includes(v)),
	muteUntil: date,
	maintenanceStart: date,
	maintenanceEnd: date,
});
// Run history is a read-only projection. Retain the shape expected by
// historical step renderers without disclosing a usable credential ID.
function historyDefinition(definition: unknown) {
	return JSON.parse(JSON.stringify(definition, (key, value) =>
		key === "secretId" ? "00000000-0000-0000-0000-000000000000" : value,
	));
}
async function scoped(c: Tx, req: Request, w: string, role: string) {
	const [, area, raw, action, extra] = req.path.split("/");
	ensure(extra === undefined);
	const id = raw ? z.uuid().parse(raw) : undefined;
	const body = req.body ?? {};
	const args = [w, id];
	const list = async (sql: string) => (await c.query(sql, args)).rows;
	const ok = { ok: true };
	if (req.method === "GET") {
		if (area === "overview" && !id) return overview(c, w, req.query, role);
		if (area === "runs" && id) {
			const row = (
				await list(`select ${runFields},v.definition from executions e join versions v on v.journey_id=e.journey_id and v.revision=e.revision
        where e.workspace_id=$1 and e.id=$2`)
			)[0];
			ensure(row);
			const { definition, ...run } = row;
			const attempts = (
				await c.query(
					"select * from attempts where run_id=$1 order by number",
					[id],
				)
			).rows;
			const artifacts = (
				await c.query(
					"select id,step_id,bytes,attempt from artifacts where run_id=$1 and expires_at>now()",
					[id],
				)
			).rows;
			const related=await list(`select ${runFields} from executions e where e.workspace_id=$1 and
				(e.parent_id=$2 or e.id=(select parent_id from executions where workspace_id=$1 and id=$2)) order by e.queued_at`);
			const usage=(await c.query("select * from usage where workspace_id=$1 and run_id=$2",[w,id])).rows[0];
			return { run, definition: historyDefinition(definition), attempts, artifacts,related,usage };
		}
		if (area === "artifacts" && id) {
			ensure(
				(
					await list(`select a.id from artifacts a join executions e on e.id=a.run_id
        where e.workspace_id=$1 and a.id=$2 and a.expires_at>now()`)
				)[0],
			);
			return get(id);
		}
		if (area === "incidents" && id) {
			const incident = (
				await list("select * from incidents where workspace_id=$1 and id=$2")
			)[0];
			ensure(incident);
			return {
				incident,
				events: (
					await c.query(
						"select * from events where incident_id=$1 order by at,id",
						[id],
					)
				).rows,
			};
		}
		throw new Problem(404, "Not found");
	}
	ensure(req.method === "POST" && role !== "VIEWER", 403, "Access denied");
	if (area === "settings" || area === "members") {
		ensure(role === "OWNER", 403, "Owner only");
		if (area === "settings") {
			const s = settings.parse(body);
			ensure(
				(!s.maintenanceStart && !s.maintenanceEnd) ||
					(s.maintenanceStart &&
						s.maintenanceEnd &&
						Date.parse(s.maintenanceStart) < Date.parse(s.maintenanceEnd)),
				400,
				"Invalid maintenance window",
			);
			await c.query(
				`update workspaces set name=$2,failures=$3,recoveries=$4,concurrency=$5,min_minutes=$6,mute_until=$7,maintenance_start=$8,maintenance_end=$9 where id=$1`,
				[
					w,
					s.name,
					s.failures,
					s.recoveries,
					s.concurrency,
					s.minMinutes,
					s.muteUntil,
					s.maintenanceStart,
					s.maintenanceEnd,
				],
			);
			return ok;
		}
		const m = z
			.object({ email: z.email(), role: z.enum(["ADMIN", "VIEWER"]) })
			.parse(body);
		ensure(
			(
				await c.query(
					`insert into members select $1,id,$3 from "user" where email=lower($2) and "emailVerified"
      on conflict(workspace_id,user_id) do update set role=excluded.role where members.role<>'OWNER'`,
					[w, m.email, m.role],
				)
			).rowCount,
			409,
			"Verified account required",
		);
		return ok;
	}
	if (area === "stores" && !action) return saveStore(c, w, id, body);
	if (area === "stores" && id && action === "archive") {
		ensure(
			(
				await list(
					"update stores set archived=true,active=false where workspace_id=$1 and id=$2 returning id",
				)
			)[0],
		);
		await stopStore(c, id);
		return ok;
	}
	if (area === "domains" && id && action === "verify") return verify(c, w, id);
	if (area === "journeys" && !action) return saveJourney(c, w, id, body);
	if (area === "journeys" && id && action === "run") {
		const until = z.string().min(1).max(64).optional().parse(body.until);
		return enqueue(
			c,
			w,
			id,
			true,
			until,
			z.uuid().optional().parse(req.get("Idempotency-Key")),
		);
	}
	if (area === "runs" && action === "cancel") {
		ensure(
			(
				await list(`update executions set cancel=true,finished_at=case when status='QUEUED' then now() end,
      status=case when status='QUEUED' then 'CANCELLED' else status end
      where workspace_id=$1 and id=$2 and status in ('RUNNING','QUEUED') returning id`)
			)[0],
		);
		return ok;
	}
	if (area === "incidents" && action === "ack") {
		ensure(
			(
				await list(
					"update incidents set ack_at=now() where workspace_id=$1 and id=$2 and ack_at is null returning id",
				)
			)[0],
		);
		await c.query(
			"insert into events(incident_id,kind) values($1,'ACKNOWLEDGED')",
			[id],
		);
		return ok;
	}
	if (area === "secrets" && !id) {
		const s = z
			.object({
				name,
				storeId: z.uuid().optional(),
				value: z
					.string()
					.min(1)
					.max(256)
					.refine((v) => !/(?:\d[ -]?){13,19}/.test(v)),
			})
			.parse(body);
		let destination: string | null = null;
		if (s.storeId) {
			const store = (await c.query(`select s.url from stores s join domains d on d.store_id=s.id and d.origin=s.url
				where s.workspace_id=$1 and s.id=$2 and not s.archived and d.kind='interaction'
				and d.verified_at>now()-interval '30 days'`,[w,s.storeId])).rows[0];
			ensure(store?.url.startsWith("https:") && /^[\x21-\x7e]+$/.test(s.value),400,"Verified HTTPS store required");
			destination = store.url;
		}
		return (
			await c.query(
				"insert into secrets(workspace_id,name,value,origin) values($1,$2,$3,$4) returning id",
				[w, s.name, seal(s.value, destination ? `${w}:api:${destination}` : `${w}:secret`),destination],
			)
		).rows[0];
	}
	if (area === "channels" && !id) return saveChannel(c, w, body);
	if (area === "channels" && action === "test") {
		const row = (
			await list(`insert into deliveries(channel_id,kind,body,dedupe)
      select id,'TEST','Commerce Reliability · test notification','test:'||floor(extract(epoch from now())/60)
      from channels where workspace_id=$1 and id=$2 returning id`)
		)[0];
		ensure(row);
		return row;
	}
	throw new Problem(404, "Not found");
}
export function app() {
	const server = express();
	server.disable("x-powered-by");
	server.use((req, res, next) => {
		const id = crypto.randomUUID();
		res.set({
			"X-Request-Id": id,
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
			"X-Frame-Options": "DENY",
		});
		if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
		res.on("finish", () =>
			console.log(
				JSON.stringify({ id, method: req.method, status: res.statusCode }),
			),
		);
		if (
			req.method !== "GET" &&
			req.method !== "HEAD" &&
			req.get("origin") !== origin
		) {
			res.status(403).json({ error: "Invalid origin" });
			return;
		}
		next();
	});
	server.get("/health", (_, res) => {
		res.json({ ok: true, instance: process.env.CRP_INSTANCE_ID ?? null });
	});
	server.use(async (_, res, next) => {
		const status = await schemaStatus();
		if (status !== "READY") {
			res.status(503).json({ error: status });
			return;
		}
		next();
	});
	server.get("/ready", async (_, res) => {
		// Readiness is execution capability, not general liveness: another role's
		// heartbeat must never make a missing execution worker look healthy, and a
		// recent process heartbeat is not proof that it completed a cycle.
		const stats = (
			await db.query(`select
      (select count(*)::int from workers where role='execution' and state='ready'
        and seen>now()-interval '45 seconds' and last_success>now()-interval '180 seconds') workers,
      (select coalesce(sum(occupied),0)::int from workers where role='execution'
        and seen>now()-interval '45 seconds') occupied,
      count(*) filter(where status='QUEUED')::int queued,
      count(*) filter(where status='RUNNING')::int running from executions`)
		).rows[0];
		res.status(stats.workers ? 200 : 503).json({ postgres: true, ...stats });
	});
	server.get("/openapi.json", (_, res) => {
		res.json(openapi);
	});
	server.all("/api/auth/*splat", toNodeHandler(auth));
	server.use(express.json({ limit: "96kb" }));
	server.use("/api", async (req, res, next) => {
		const session = await auth.api.getSession({
			headers: fromNodeHeaders(req.headers),
		});
		ensure(session, 401, "Sign in required");
		res.locals.user = session.user;
		next();
	});
	server.get("/api/me", async (_, res) => {
		const user = res.locals.user;
		res.json({
			user,
			workspaces: (
				await db.query(
					"select w.id,w.name,m.role from members m join workspaces w on w.id=m.workspace_id where user_id=$1 order by w.name",
					[user.id],
				)
			).rows,
		});
	});
	server.post("/api/workspaces", async (req, res) => {
		const result = await tx(async (c) => {
			const row = (
				await c.query("insert into workspaces(name) values($1) returning id", [
					name.parse(req.body.name),
				])
			).rows[0];
			await c.query("insert into members values($1,$2,'OWNER')", [
				row.id,
				res.locals.user.id,
			]);
			return row;
		});
		res.json(result);
	});
	server.use("/api/w/:workspace", async (req, res) => {
		const w = z.uuid().parse(req.params.workspace);
		const user = res.locals.user.id;
		const result = await tx(async (c) => {
			const member = (
				await c.query(
					"select role from members where workspace_id=$1 and user_id=$2 for share",
					[w, user],
				)
			).rows[0];
			ensure(member, 403, "Access denied");
			const data = await scoped(c, req, w, member.role);
			if (req.method === "POST")
				await c.query(
					"insert into audit(workspace_id,actor,action) values($1,$2,$3)",
					[w, user, req.path],
				);
			return data;
		});
		if (Buffer.isBuffer(result)) res.type("png").send(result);
		else res.json(result);
	});
	server.use(express.static("apps/web/out"));
	const errors: ErrorRequestHandler = (err, _req, res, _next) => {
		if (err instanceof Problem) {
			res.status(err.status).json({ error: err.message });
			return;
		}
		if (
			err instanceof z.ZodError ||
			err instanceof SyntaxError ||
			err.code === "ERR_INVALID_URL"
		) {
			res.status(400).json({ error: "Invalid configuration" });
			return;
		}
		if (err.code === "23505") {
			res.status(409).json({ error: "Already exists" });
			return;
		}
		console.error(
			JSON.stringify({
				id: res.get("X-Request-Id"),
				event: "api.failure",
				code: err.code ?? err.name,
			}),
		);
		res.status(500).json({ error: "Internal failure" });
	};
	server.use(errors);
	return server;
}
