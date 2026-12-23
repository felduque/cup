import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	S3Client,
	GetObjectCommand,
	PutObjectCommand,
	DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { z } from "zod";
const dir = process.env.ARTIFACT_DIR ?? ".local/artifacts";
const Bucket = process.env.S3_BUCKET;
const s3 = Bucket
	? new S3Client({ endpoint: process.env.S3_ENDPOINT, forcePathStyle: true })
	: null;
function key(id: string) {
	return { Bucket, Key: `${z.uuid().parse(id)}.png` };
}
export async function put(id: string, png: Buffer) {
	if (s3)
		return s3.send(
			new PutObjectCommand({ ...key(id), Body: png, ContentType: "image/png" }),
		);
	await mkdir(dir, { recursive: true, mode: 0o700 });
	await writeFile(join(dir, key(id).Key), png, { flag: "wx", mode: 0o600 });
}
export async function get(id: string) {
	if (!s3) return readFile(join(dir, key(id).Key));
	const { Body } = await s3.send(new GetObjectCommand(key(id)));
	if (!Body) throw Error("Missing object");
	return Buffer.from(await Body.transformToByteArray());
}
export async function remove(id: string) {
	if (s3) return s3.send(new DeleteObjectCommand(key(id)));
	await unlink(join(dir, key(id).Key)).catch((err) => {
		if (err.code !== "ENOENT") throw err;
	});
}
