export function checkoutBrowser(
	platform: NodeJS.Platform,
	actions: string | undefined,
	workflow: string | undefined,
) {
	// Ubuntu's Chrome profile covers the installed binary, not a cached shell.
	const installed =
		platform === "linux" && actions === "true" && workflow === "ci";
	return {
		chromiumSandbox: true,
		...(installed ? { channel: "chrome" } : {}),
	};
}
