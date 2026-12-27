import { expect, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "../bridge/json.ts";
import { jsonRecord, jsonStringField } from "../bridge/stt/json.ts";

function workflow(name: string): JsonValue {
	const yaml = Bun.YAML.parse(readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), "utf8"));
	// Normalize YAML to JSON for the repository's JSON field readers.
	return JSON.parse(JSON.stringify(yaml));
}

function runStep(name: string, job: string, step: string) {
	const jobs = jsonRecord(jsonRecord(workflow(name))?.jobs);
	const steps = jsonRecord(jobs?.[job])?.steps;
	assert(Array.isArray(steps));
	const found = steps.map(jsonRecord).find((entry) => entry?.name === step);
	const script = jsonStringField(found?.run);
	assert(script, `Missing ${name} step ${step}`);
	return script;
}

// Git Bash takes /tmp from the temp folder of the first Git Bash process of the session and keeps
// it while any such process runs. scripts/test-preload.ts gives each `bun test` run its own temp
// folder and removes it, so on Windows a later bash can find /tmp gone and say so on stderr. That
// line is about the runner, not about the script under test, so it is dropped. Nothing else is.
const GIT_BASH_TMP_WARNING = /^bash(?:\.exe)?: warning: could not find \/tmp, please create!\r?\n/m;

function shell(script: string, env: NodeJS.ProcessEnv = {}) {
	// Actions uses appendable files. Git Bash has no /dev/fd/3, and Bun's captured
	// stdout socket cannot be reopened for appending on POSIX either.
	const root = mkdtempSync(join(tmpdir(), "collie workflow output-"));
	const output = join(root, "output");
	writeFileSync(output, "");
	try {
		// Git Bash accepts drive paths with forward slashes, including paths with spaces.
		const shellPath = output.replaceAll("\\", "/");
		const result = Bun.spawnSync(["bash", "-e", "-c", script], {
			env: { ...process.env, GITHUB_OUTPUT: shellPath, GITHUB_STEP_SUMMARY: shellPath, ...env },
		});
		return { code: result.exitCode, stdout: result.stdout.toString() + readFileSync(output, "utf8"), stderr: result.stderr.toString().replace(GIT_BASH_TMP_WARNING, "") };
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

test("workflow outputs and summaries support append redirection", () => {
	const result = shell('printf "first\\n" >> "$GITHUB_OUTPUT"\nprintf "second\\n" >> "$GITHUB_STEP_SUMMARY"');
	expect(result.stderr).toBe("");
	expect(result.code).toBe(0);
	expect(result.stdout).toBe("first\nsecond\n");
});

test("release verification has no publishing permission and can retry an explicit tag", () => {
	expect(workflow("release")).toMatchObject({
		permissions: { contents: "read" },
		on: { workflow_dispatch: { inputs: { tag: { required: true, type: "string" } } } },
		jobs: { verify: { steps: expect.arrayContaining([
			{ uses: "actions/checkout@v4", with: { "persist-credentials": false } },
			{ uses: "actions/checkout@v4", with: { ref: "${{ steps.tag.outputs.oid }}", path: "release-source", "persist-credentials": false } },
		]) } },
	});
	const source = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
	expect(source).not.toMatch(/gh release (create|upload|edit|delete)|contents: write/);
});

test("published notes are checked against the pinned release changelog", () => {
	const script = runStep("release", "verify", "Verify manual publication (wait up to ten minutes)");
	const result = shell(`bun() { printf '%s\\n' "$@"; }\n${script}`, {
		TAG: "v1.10.1+ys.1", RUNNER_TEMP: "/tmp/release-test",
	});
	expect(result.code).toBe(0);
	expect(result.stdout.trim().split("\n")).toEqual([
		".github/scripts/verify-release.ts", "v1.10.1+ys.1", "/tmp/release-test/expected-release.json", "release-source/CHANGELOG.md",
	]);
});

test("triage labels nothing without a key, and still labels and stays red on a configured failure", () => {
	expect(workflow("triage")).toMatchObject({
		jobs: {
			classify: {
				steps: expect.arrayContaining([
					{ uses: "actions/checkout@v7" },
					expect.objectContaining({ id: "key", env: { OPENROUTER_API_KEY: "${{ secrets.OPENROUTER_API_KEY }}" } }),
					expect.objectContaining({ name: "Classify and label", if: "steps.key.outputs.configured == 'true'", run: "node .github/scripts/triage.mjs" }),
					expect.objectContaining({ name: "Note the classifier is off", if: "steps.key.outputs.configured == 'false'" }),
					expect.objectContaining({ name: "Fall back to manual triage", if: "failure()" }),
				]),
			},
		},
	});
	const source = readFileSync(new URL("../.github/workflows/triage.yml", import.meta.url), "utf8");
	expect(source).not.toMatch(/^\s*continue-on-error:/m);
	expect(source).not.toMatch(/^\s*ref:/m);
	expect(source).toContain("GITHUB_STEP_SUMMARY");
});

test("key detection reports only presence, never the secret", () => {
	const script = runStep("triage", "classify", "Check classifier configuration");
	for (const [key, configured] of [["", "false"], ["secret-test-value", "true"]]) {
		const result = shell(script, { OPENROUTER_API_KEY: key });
		expect(result.code).toBe(0);
		expect(result.stdout).toBe(`configured=${configured}\n`);
		expect(result.stderr).toBe("");
	}
});

test("without a key the run explains itself and labels nothing", () => {
	const script = runStep("triage", "classify", "Note the classifier is off");
	expect(script).not.toContain("gh ");
	const result = shell(`gh() { printf 'gh %s\\n' "$*"; }\n${script}`, { NUMBER: "12", GITHUB_REPOSITORY: "owner/repo" });
	expect(result.code).toBe(0);
	expect(result.stdout).not.toContain("needs triage");
	expect(result.stdout).not.toContain("gh ");
	expect(result.stdout).toContain("classifier was not run and no label was added");
	expect(result.stdout).toContain("dispatch Triage");
});

test("a configured failure labels needs triage and explains the manual path", () => {
	const script = runStep("triage", "classify", "Fall back to manual triage");
	const result = shell(`gh() { printf '%s\\n' "$*"; }\n${script}`, { NUMBER: "12", GITHUB_REPOSITORY: "owner/repo" });
	expect(result.code).toBe(0);
	expect(result.stdout).toContain("repos/owner/repo/issues/12/labels -X POST -f labels[]=needs triage");
	expect(result.stdout).toContain("Automated triage failed");
	expect(result.stdout).toContain("apply labels manually");
});

test("manual labeling API failure stays red", () => {
	const script = runStep("triage", "classify", "Fall back to manual triage");
	const result = shell(`gh() { return 22; }\n${script}`, { NUMBER: "12", GITHUB_REPOSITORY: "owner/repo" });
	expect(result.code).toBe(22);
	expect(result.stdout).not.toContain("Added");
});

test("tag pinning only accepts canonical existing fork tags", () => {
	const script = runStep("release", "verify", "Pin the existing tag");
	const fakeGitHub = 'gh() { echo \'{"object":{"sha":"0123456789012345678901234567890123456789"}}\'; }';
	for (const tag of ["v1.10.1+ys.1", "v0.0.0+ys.42"]) {
		const result = shell(`${fakeGitHub}\n${script}`, { TAG: tag, FORCED: "false", DELETED: "false", GITHUB_REPOSITORY: "owner/repo" });
		expect(result.code).toBe(0);
		expect(result.stdout).toContain(`tag=${tag}`);
	}
	for (const tag of ["dev-joe", "v1.10.1", "v01.10.1+ys.1", "v1.10.1+ys.0", "v1.10.1+ys.1\ninjected=true", "$(exit 0)"]) {
		expect(shell(script, { TAG: tag, FORCED: "false", DELETED: "false" }).code).not.toBe(0);
	}
	for (const env of [{ FORCED: "true", DELETED: "false" }, { FORCED: "false", DELETED: "true" }]) {
		expect(shell(script, { TAG: "v1.10.1+ys.1", ...env }).code).not.toBe(0);
	}
});

test("a missing tag or failed lookup cannot become a new release", () => {
	const script = runStep("release", "verify", "Pin the existing tag");
	for (const fakeGitHub of ["gh() { return 1; }", "gh() { echo '{}'; }"]) {
		const result = shell(`${fakeGitHub}\n${script}`, {
			TAG: "v1.10.1+ys.1", FORCED: "false", DELETED: "false", GITHUB_REPOSITORY: "owner/repo",
		});
		expect(result.code).not.toBe(0);
		expect(result.stdout).not.toContain("oid=");
	}
});

test("tag movement is rejected instead of recreating the tag", () => {
	const script = runStep("release", "verify", "Ensure the tag has not moved");
	const result = shell(`gh() { echo '{"object":{"sha":"different"}}'; }\n${script}`, {
		TAG: "v1.10.1+ys.1", EXPECTED_OID: "original", GITHUB_REPOSITORY: "owner/repo",
	});
	expect(result.code).not.toBe(0);
	expect(result.stderr).toContain("tag moved");
});
