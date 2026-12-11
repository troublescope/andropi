import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { clearHistory } from "../src/history.ts";

/** A phone's worth of state: agent dir, workspace with a quick chat and two project folders. */
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "andropi-history-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const agentDir = join(root, "agent");
	const workspace = join(root, "workspace");
	const projectA = join(workspace, "alpha");
	const projectB = join(workspace, "beta");
	const elsewhere = join(root, "elsewhere");
	const sessionsRoot = join(agentDir, "sessions");
	const checkpointsRoot = join(agentDir, "andropi", "checkpoints");
	const slug = (p) => `--${p.replace(/^\//, "").replaceAll("/", "-")}--`;
	const touch = (path, body = "x") => {
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, body);
	};
	const session = (cwd, name) => {
		const path = join(sessionsRoot, slug(cwd), `${name}.jsonl`);
		touch(path, `{"type":"session","cwd":${JSON.stringify(cwd)}}\n`);
		return { path, cwd };
	};

	const sessions = [session(workspace, "quick"), session(projectA, "one"), session(projectA, "two"), session(projectB, "solo")];
	const fresh = session(workspace, "fresh");
	touch(join(workspace, ".andropi", "browser", "screenshot-1.png"));
	touch(join(workspace, ".andropi", "browser", "nested", "screenshot-2.png"));
	touch(join(projectA, ".andropi", "browser", "screenshot-3.png"));
	touch(join(projectA, "lib", "main.dart"), "void main() {}\n");
	touch(join(projectB, ".andropi", "notes.txt"), "not a screenshot");
	touch(join(agentDir, "settings.json"), "{}");
	touch(join(agentDir, "auth.json"), "{}");
	touch(join(agentDir, "models.json"), "{}");
	touch(join(agentDir, "skills", "browser-ui-testing", "SKILL.md"), "---\nname: browser-ui-testing\n---\n");
	touch(join(agentDir, "prompts", "review.md"), "review");
	touch(join(agentDir, "andropi", "integrations.json"), "{}");
	touch(join(agentDir, "andropi", "runs.json"), "{}");
	touch(join(agentDir, "andropi", "checkpoints", "0123456789abcdef", "objects", "aa", "blob"));
	touch(join(agentDir, "andropi", "checkpoints", "fedcba9876543210", "HEAD"), "ref: refs/heads/main");
	touch(join(agentDir, "andropi", "checkpoints", "not-a-repo", "keep.txt"));
	touch(join(agentDir, "andropi", "starter-skills.json"), "[]");
	touch(join(elsewhere, ".andropi", "browser", "stray.png"));

	return { root, agentDir, workspace, projectA, projectB, elsewhere, sessionsRoot, checkpointsRoot, sessions, fresh };
}

function clear(f, extra = {}) {
	return clearHistory({
		sessions: [...f.sessions, { path: f.fresh.path, cwd: f.fresh.cwd }],
		cwds: [f.workspace],
		sessionsRoot: f.sessionsRoot,
		checkpointsRoot: f.checkpointsRoot,
		keep: f.fresh.path,
		...extra,
	});
}

test("removes sessions, screenshots and checkpoints, and nothing else", (t) => {
	const f = fixture(t);
	const r = clear(f);

	assert.deepEqual(r, { sessions: 4, screenshots: 3, checkpoints: 2, errors: [] });

	// Sessions: files gone, empty folders gone, the fresh session kept.
	for (const s of f.sessions) assert.equal(existsSync(s.path), false, s.path);
	assert.deepEqual(readdirSync(f.sessionsRoot), [f.fresh.path.split("/").at(-2)]);
	assert.equal(existsSync(f.fresh.path), true);

	// Screenshots: only `.andropi/browser/` is swept, in each project and the workspace.
	assert.equal(existsSync(join(f.workspace, ".andropi")), false);
	assert.equal(existsSync(join(f.projectA, ".andropi")), false);
	assert.equal(existsSync(join(f.projectB, ".andropi", "notes.txt")), true);

	// Checkpoints: the hash-named repos only.
	assert.deepEqual(readdirSync(f.checkpointsRoot), ["not-a-repo"]);

	// Untouched: project source, settings, keys, models, skills, prompts, MCP config, other state.
	for (const kept of [
		join(f.projectA, "lib", "main.dart"),
		join(f.agentDir, "settings.json"),
		join(f.agentDir, "auth.json"),
		join(f.agentDir, "models.json"),
		join(f.agentDir, "skills", "browser-ui-testing", "SKILL.md"),
		join(f.agentDir, "prompts", "review.md"),
		join(f.agentDir, "andropi", "integrations.json"),
		join(f.agentDir, "andropi", "runs.json"),
		join(f.agentDir, "andropi", "starter-skills.json"),
		join(f.elsewhere, ".andropi", "browser", "stray.png"),
	]) {
		assert.equal(existsSync(kept), true, kept);
	}
});

test("collects errors instead of throwing, and keeps going", (t) => {
	const f = fixture(t);
	const outside = join(f.root, "outside.jsonl");
	writeFileSync(outside, "{}");
	const r = clearHistory({
		sessions: [{ path: outside, cwd: "" }, { path: join(f.sessionsRoot, "missing", "gone.jsonl"), cwd: f.workspace }, ...f.sessions],
		cwds: ["relative/dir", "", f.workspace],
		sessionsRoot: f.sessionsRoot,
		checkpointsRoot: join(f.agentDir, "andropi", "no-such-checkpoints"),
	});
	assert.equal(r.sessions, 4);
	assert.equal(r.checkpoints, 0);
	assert.equal(r.errors.length, 1);
	assert.match(r.errors[0], /session outside .*outside\.jsonl/);
	assert.equal(existsSync(outside), true);
	assert.equal(existsSync(join(f.projectA, ".andropi")), false);
});

test("is safe to run twice", (t) => {
	const f = fixture(t);
	clear(f);
	assert.deepEqual(clear(f), { sessions: 0, screenshots: 0, checkpoints: 0, errors: [] });
});
