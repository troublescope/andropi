import type { ModelRuntime } from "@earendil-works/pi-coding-agent";

const PROVIDER = "openrouter";
const REFRESH_INTERVAL_MS = 10 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 20_000;

/** Use Pi's catalog and OpenRouter account filtering without blocking startup. */
export function createOpenRouterCatalog(runtime: Pick<ModelRuntime, "hasConfiguredAuth" | "refresh">) {
	let checkedAt = 0;
	let pending: { controller: AbortController; result: Promise<void> } | undefined;

	return {
		async refresh(force = false) {
			if (!runtime.hasConfiguredAuth(PROVIDER)) throw new Error("Connect OpenRouter to refresh its models.");
			if (process.env.PI_OFFLINE !== undefined) throw new Error("Catalog refresh is unavailable in offline mode.");
			if (pending) return pending.result;
			if (!force && Date.now() - checkedAt < REFRESH_INTERVAL_MS) return;

			const controller = new AbortController();
			const timeout = AbortSignal.timeout(REFRESH_TIMEOUT_MS);
			const signal = AbortSignal.any([controller.signal, timeout]);
			const result = runtime.refresh({ providers: [PROVIDER], allowNetwork: true, force, signal }).then((refresh) => {
				if (timeout.aborted) throw new Error("OpenRouter model refresh timed out. Try again.");
				if (signal.aborted || refresh.aborted) throw new Error("OpenRouter model refresh was cancelled. Try again.");
				const error = refresh.errors.get(PROVIDER);
				if (error) throw new Error("Could not refresh OpenRouter models. Check your connection and try again.", { cause: error });
				checkedAt = Date.now();
			}).finally(() => {
				if (pending?.controller === controller) pending = undefined;
			});
			pending = { controller, result };
			return result;
		},
		reset() {
			checkedAt = 0;
			pending?.controller.abort();
			pending = undefined;
		},
	};
}
