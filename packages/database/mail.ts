import nodemailer from "nodemailer";
import { required } from "./index.ts";

export function mail(to: string, subject: string, text: string) {
	const url = new URL(required("SMTP_URL"));
	if (process.env.NODE_ENV === "production" && url.protocol !== "smtps:")
		throw Error("Require SMTPS");
	url.searchParams.set("connectionTimeout", "5000");
	url.searchParams.set("socketTimeout", "10000");
	const transport = nodemailer.createTransport(url.href);
	return transport.sendMail({ from: required("MAIL_FROM"), to, subject, text });
}
