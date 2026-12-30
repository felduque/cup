import type { Locator, Page } from "playwright";

// An operator may narrow a job's permission, never grant a missing one.
// ALWAYS permits both existing triggers; it does not invent a new trigger.
export function capturePolicy(enabled: boolean) {
	const mode = process.env.CRP_EVIDENCE_MODE ?? "ALWAYS";
	const explicit = enabled && (mode === "ALWAYS" || mode === "EXPLICIT");
	const failure = enabled && (mode === "ALWAYS" || mode === "FAILURES_ONLY");
	return { explicit, failure };
}

// Hide field values, media, generated text and reflected text. Preserve layout
// without copying potentially private page content into diagnostics.
export const privacyStyle = `
  *, *::before, *::after {
    -webkit-text-fill-color: transparent !important;
    text-shadow: none !important;
    background-image: none !important;
  }
  *::before, *::after { content: none !important; }
  input, textarea, select, [contenteditable], iframe, object, embed,
  canvas, video, img, svg, [data-private] { visibility: hidden !important; }
`;

export async function evidenceMasks(page: Page, secrets: Locator[]) {
	try {
		const raw: unknown = JSON.parse(process.env.CRP_EVIDENCE_MASKS ?? "[]");
		if (!Array.isArray(raw) || raw.length > 20) return;
		const required = [...secrets];
		for (const selector of raw) {
			if (
				typeof selector !== "string" ||
				!selector.trim() ||
				selector.length > 200 ||
				selector.includes(">>")
			)
				return;
			required.push(page.locator(`css=${selector}`));
		}
		for (const mask of required) if (!(await mask.count())) return;
		return [
			...required,
			page.locator(
				"input, textarea, select, [contenteditable], iframe, [data-private]",
			),
		];
	} catch {
		// Invalid selectors, inaccessible pages and detached frames fail closed.
		return;
	}
}
