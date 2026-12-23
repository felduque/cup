import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import nodemailer from "nodemailer";
import { db, origin, required } from "../../packages/database/index.ts";
import { z } from "zod";

export function mail(to: string, subject: string, text: string) {
	const url = new URL(required("SMTP_URL"));
	if (process.env.NODE_ENV === "production" && url.protocol !== "smtps:")
		throw Error("Require SMTPS");
	url.searchParams.set("connectionTimeout", "5000");
	url.searchParams.set("socketTimeout", "10000");
	const transport = nodemailer.createTransport(url.href);
	return transport.sendMail({ from: required("MAIL_FROM"), to, subject, text });
}
export const auth = betterAuth({
	baseURL: origin,
	secret: z.string().min(32).parse(required("BETTER_AUTH_SECRET")),
	database: db,
	trustedOrigins: [origin],
	hooks: {
		before: createAuthMiddleware(async (ctx) => {
			// Only the root handles verification and reset tokens in this SPA.
			for (const destination of [
				ctx.body?.redirectTo,
				ctx.body?.callbackURL,
				ctx.query?.callbackURL,
			]) {
				if (
					destination !== undefined &&
					destination !== "/" &&
					destination !== `${origin}/`
				) {
					throw new APIError("BAD_REQUEST", {
						message: "Invalid authentication destination",
					});
				}
			}
		}),
	},
	session: { expiresIn: 604800, updateAge: 86400 },
	emailVerification: {
		sendOnSignUp: true,
		sendVerificationEmail: async ({ user, url }) => {
			await mail(user.email, "Verify your email", url);
		},
	},
	emailAndPassword: {
		enabled: true,
		minPasswordLength: 12,
		revokeSessionsOnPasswordReset: true,
		sendResetPassword: async ({ user, url }) => {
			await mail(user.email, "Reset your password", url);
		},
	},
	rateLimit: { enabled: process.env.NODE_ENV !== "test", storage: "database" },
	advanced: { useSecureCookies: origin.startsWith("https:") },
	logger: { disabled: true },
});
