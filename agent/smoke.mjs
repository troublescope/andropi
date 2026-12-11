import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// esbuild leaves Pi external, so only running the packaged host catches missing
// SDK exports and runtime assets removed during pruning.
export function smokeTest(out, piVersion) {
	const home = mkdtempSync(join(tmpdir(), "andropi-bundle-"));
	try {
		const stdout = execFileSync(process.execPath, [join(out, "host.mjs")], {
			cwd: home,
			env: {
				PATH: process.env.PATH,
				SystemRoot: process.env.SystemRoot,
				HOME: home,
				USERPROFILE: home,
				ANDROPI_WORKSPACE: join(home, "workspace"),
				ANDROPI_FILES: home,
				PI_CODING_AGENT_DIR: join(home, ".pi", "agent"),
				PI_OFFLINE: "1",
				PI_TELEMETRY: "0",
			},
			input: '{"id":1,"type":"hello"}\n',
			encoding: "utf8",
			timeout: 30_000,
		});
		const records = stdout.trim().split("\n").map((line) => JSON.parse(line));
		assert.equal(records.find((r) => r.type === "ready")?.version, piVersion, "Wrong bundled Pi version");
		const hello = records.find((r) => r.type === "response" && r.id === 1);
		assert.ok(hello?.ok, hello?.error ?? "The host did not respond to hello");
		assert.ok(hello.data.tools.includes("web_fetch"), "The host did not register web_fetch");
		// The browser tools are on by default for the interactive session.
		assert.ok(hello.data.tools.includes("browser_open"), "The host did not register browser_open");
		console.log(`smoke test: Pi ${piVersion} answered hello with web_fetch and browser_open enabled`);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}
