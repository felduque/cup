import { z } from "zod";
import { seal, type Tx } from "../../packages/database/index.ts";

const channel = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("SMTP"), target: z.email() }),
	z.object({
		kind: z.literal("TELEGRAM"),
		target: z.string().regex(/^-?\d{1,20}$/),
		token: z.string().regex(/^\d{5,15}:[\w-]{20,100}$/),
	}),
	z.object({
		kind: z.literal("DISCORD"),
		target: z
			.string()
			.max(256)
			.regex(
				/^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/[1-9]\d{16,19}\/[\w-]{32,128}$/,
			),
	}),
]);

export async function saveChannel(c: Tx, workspace: string, body: unknown) {
	const data = channel.parse(body);
	let target = data.target;
	let token: string | null = null;
	if (data.kind === "TELEGRAM")
		token = seal(data.token, `${workspace}:telegram`);
	if (data.kind === "DISCORD") {
		// Only the public ID may appear in overview, audit and delivery history.
		const [id, secret] = target.split("/").slice(-2);
		target = id;
		token = seal(secret, `${workspace}:discord:${id}`);
	}
	return (
		await c.query(
			"insert into channels(workspace_id,kind,target,token) values($1,$2,$3,$4) returning id",
			[workspace, data.kind, target, token],
		)
	).rows[0];
}
