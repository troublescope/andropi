/**
 * browser_* tools: drive the in-app WebView (a single HeadlessInAppWebView
 * in the Flutter UI) so the agent can open, inspect and interact with web
 * pages — typically a local dev server — and verify what it sees.
 *
 * The WebView lives in the app process, so each tool call becomes a
 * `browser_request` record over the host's JSONL channel; the app executes
 * it against the WebView and replies with a `browser_reply` command.
 * Failures come back as tool errors; the host never crashes on them.
 */

import { Type } from "typebox";

export type BrowserSend = (record: object) => void;

interface Pending {
	resolve: (data: any) => void;
	reject: (err: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

export class BrowserBridge {
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private readonly send: BrowserSend;

	// Explicit field: Node's type stripping rejects parameter properties.
	constructor(send: BrowserSend) {
		this.send = send;
	}

	/** Asks the app to run one browser action and waits for its reply. */
	request(action: string, params: Record<string, unknown>, timeoutMs = 45_000): Promise<any> {
		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				if (this.pending.delete(id)) reject(new Error(`Browser action "${action}" timed out after ${Math.round(timeoutMs / 1000)}s`));
			}, timeoutMs);
			this.pending.set(id, { resolve, reject, timer });
			try {
				this.send({ type: "browser_request", id, action, params });
			} catch (e) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(e instanceof Error ? e : new Error(String(e)));
			}
		});
	}

	/** Settles a pending request from the app's `browser_reply` command. */
	reply(requestId: number, ok: boolean, data?: any, error?: string) {
		const p = this.pending.get(requestId);
		if (!p) return;
		this.pending.delete(requestId);
		clearTimeout(p.timer);
		if (ok) p.resolve(data);
		else p.reject(new Error(error || "Browser action failed"));
	}

	/** Drops everything in flight (session rebuild, shutdown). */
	cancelAll(reason = "Browser session ended") {
		for (const p of this.pending.values()) {
			clearTimeout(p.timer);
			p.reject(new Error(reason));
		}
		this.pending.clear();
	}

	get inFlight() {
		return this.pending.size;
	}
}

const text = (t: string, details?: any) => ({ content: [{ type: "text" as const, text: t }], details });

function fmtConsole(entries: any[]): string {
	if (!entries.length) return "No console output captured since the page was opened.";
	return entries
		.map((e) => {
			const level = String(e?.level ?? "log");
			const mark = level === "error" ? "✗" : level === "warning" ? "!" : "·";
			return `${mark} [${level}] ${e?.message ?? ""}`;
		})
		.join("\n");
}

/** The browser tool definitions; `enabled()` gates them per session. */
export function browserTools(bridge: BrowserBridge) {
	return [
		{
			name: "browser_open",
			label: "Open page",
			description:
				"Open a URL in the in-app browser (one WebView per session). Viewport presets: mobile (390x844, default), tablet (768x1024), desktop (1280x800). A preset change recreates the WebView and reloads the page. Waits for the load to finish (30s) and clears the console buffer. Use http://127.0.0.1:<port> for local dev servers.",
			promptSnippet: "browser_open: open a page in the in-app browser for UI testing",
			promptGuidelines: [
				"For UI testing, start with browser_open (mobile by default), then browser_wait and browser_screenshot; check browser_console after load and after every interaction.",
			],
			parameters: Type.Object({
				url: Type.String({ description: "The URL to open" }),
				viewport: Type.Optional(Type.Union([Type.Literal("mobile"), Type.Literal("tablet"), Type.Literal("desktop")], { description: "Viewport preset (default mobile)" })),
			}),
			async execute(_id: string, params: { url: string; viewport?: string }) {
				const r = await bridge.request("open", { url: params.url, viewport: params.viewport }, 40_000);
				const errors = Number(r?.consoleErrors ?? 0);
				const head = [`Opened ${r?.url ?? params.url}`, r?.title ? `Title: ${r.title}` : null, `Viewport: ${r?.viewport ?? "mobile"} (${r?.width}x${r?.height})`]
					.filter(Boolean)
					.join("\n");
				return text(errors > 0 ? `${head}\nNote: ${errors} console error(s) already — see browser_console.` : head);
			},
		},
		{
			name: "browser_screenshot",
			label: "Screenshot",
			description:
				"Take a screenshot of the current page in the in-app browser. Saves a PNG under <cwd>/.andropi/browser/ and returns it as an image (vision models see it; others get the path). The chat shows a thumbnail. Take one per meaningful state change, not more.",
			promptSnippet: "browser_screenshot: screenshot the in-app browser page",
			parameters: Type.Object({}),
			async execute() {
				const r = await bridge.request("screenshot", {}, 30_000);
				const path = String(r?.path ?? "");
				const shotText = `Screenshot saved to ${path} (${r?.width}x${r?.height}, ${Math.round((Number(r?.bytes ?? 0)) / 1024)} KB)${r?.url ? ` of ${r.url}` : ""}.`;
				const content: any[] = [{ type: "text", text: shotText }];
				if (typeof r?.base64 === "string" && r.base64) content.push({ type: "image", data: r.base64, mimeType: "image/png" });
				return { content, details: { screenshotPath: path, url: r?.url, viewport: r?.viewport } };
			},
		},
		{
			name: "browser_click",
			label: "Click",
			description: "Click the first element matching a CSS selector in the in-app browser. Scrolls it into view first. Fails with a clear error if the selector matches nothing.",
			promptSnippet: "browser_click: click an element by CSS selector",
			parameters: Type.Object({
				selector: Type.String({ description: "CSS selector" }),
			}),
			async execute(_id: string, params: { selector: string }) {
				const r = await bridge.request("click", { selector: params.selector });
				return text(`Clicked ${params.selector}${r?.tag ? ` (<${r.tag}>)` : ""}${r?.text ? ` — "${r.text}"` : ""}`);
			},
		},
		{
			name: "browser_type",
			label: "Type text",
			description: "Set the value of the input/textarea matching a CSS selector (focuses it and fires input/change events, so React/Vue form state updates). Replaces any existing value.",
			promptSnippet: "browser_type: fill an input by CSS selector",
			parameters: Type.Object({
				selector: Type.String({ description: "CSS selector" }),
				text: Type.String({ description: "Text to set" }),
			}),
			async execute(_id: string, params: { selector: string; text: string }) {
				await bridge.request("type", { selector: params.selector, text: params.text });
				return text(`Typed into ${params.selector} (${params.text.length} chars)`);
			},
		},
		{
			name: "browser_scroll",
			label: "Scroll page",
			description: "Scroll the in-app browser page to a vertical offset in pixels (window.scrollTo).",
			promptSnippet: "browser_scroll: scroll the page to a Y offset",
			parameters: Type.Object({
				y: Type.Number({ description: "Vertical scroll offset in pixels" }),
			}),
			async execute(_id: string, params: { y: number }) {
				await bridge.request("scroll", { y: Math.round(params.y) });
				return text(`Scrolled to y=${Math.round(params.y)}`);
			},
		},
		{
			name: "browser_get_dom",
			label: "Read DOM",
			description:
				"Condensed DOM read: innerText plus cleaned HTML (script/style/svg stripped, capped at 12k chars) of a CSS selector, or the whole body when omitted. Use when a screenshot is not enough.",
			promptSnippet: "browser_get_dom: condensed DOM text/HTML of the page or a selector",
			parameters: Type.Object({
				selector: Type.Optional(Type.String({ description: "CSS selector (default: whole body)" })),
			}),
			async execute(_id: string, params: { selector?: string }) {
				const r = await bridge.request("get_dom", { selector: params.selector });
				const head = [`URL: ${r?.url ?? ""}`, r?.title ? `Title: ${r.title}` : null, `Viewport: ${r?.viewport ?? ""}`].filter(Boolean).join("\n");
				return text(`${head}\n\nText:\n${r?.text ?? ""}\n\nHTML:\n${r?.html ?? ""}`);
			},
		},
		{
			name: "browser_eval",
			label: "Run JavaScript",
			description:
				"Evaluate JavaScript in the page and return the result (JSON-encoded, capped at 12k chars). Use for manual checks the other tools can't do. JS errors are returned as errors.",
			promptSnippet: "browser_eval: evaluate JavaScript in the page",
			parameters: Type.Object({
				js: Type.String({ description: "JavaScript to evaluate; use `return ...` for a value" }),
			}),
			async execute(_id: string, params: { js: string }) {
				const r = await bridge.request("eval", { js: params.js });
				return text(String(r?.result ?? "undefined"));
			},
		},
		{
			name: "browser_console",
			label: "Console output",
			description:
				"Console logs and JS errors captured since the page was opened (level, message, time; buffer held in the app). Errors are marked ✗, warnings !. Check after load and after every interaction.",
			promptSnippet: "browser_console: console logs and JS errors since the page opened",
			parameters: Type.Object({}),
			async execute() {
				const r = await bridge.request("console", {});
				const entries = Array.isArray(r?.entries) ? r.entries : [];
				const errors = entries.filter((e: any) => e?.level === "error").length;
				return text(`${fmtConsole(entries)}${errors ? `\n\n${errors} error(s)` : ""}`);
			},
		},
		{
			name: "browser_wait",
			label: "Wait for element",
			description:
				"Wait until an element matching a CSS selector exists (polls every 100ms). Default timeout 10s, max 30s. Fails with a clear timeout error naming the selector.",
			promptSnippet: "browser_wait: wait for an element to appear",
			parameters: Type.Object({
				selector: Type.String({ description: "CSS selector" }),
				timeout: Type.Optional(Type.Number({ description: "Timeout in milliseconds (default 10000, max 30000)" })),
			}),
			async execute(_id: string, params: { selector: string; timeout?: number }) {
				const t = Math.min(Math.max(Math.round(params.timeout ?? 10_000), 100), 30_000);
				const r = await bridge.request("wait", { selector: params.selector, timeout: t }, t + 15_000);
				return text(`Found ${params.selector} after ${r?.waitedMs ?? 0}ms`);
			},
		},
	];
}

export const BROWSER_TOOL_NAMES = [
	"browser_open",
	"browser_screenshot",
	"browser_click",
	"browser_type",
	"browser_scroll",
	"browser_get_dom",
	"browser_eval",
	"browser_console",
	"browser_wait",
] as const;
