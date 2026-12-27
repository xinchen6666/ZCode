import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { parse } from "yaml";

const root = new URL("../../", import.meta.url);
const yaml = await readFile(new URL(".github/workflows/windows-x64.yml", root), "utf8");
const config = parse(yaml);
const { verify } = config.jobs;
const { steps } = verify;

// Scope: detect configuration drift in the checked-in verify workflow, not a trust
// boundary against a PR that edits its own checks. Never grant write or secrets.
test("only the M1 branch, a manual run or an internal PR to main may verify this Fork", () => {
  assert.deepEqual(Object.keys(config.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(config.on.push, { branches: ["feature/model-discovery"] });
  assert.deepEqual(config.on.pull_request, { branches: ["main"] });
  const inputs = config.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs), ["electron_e2e"]);
  assert.equal(inputs.electron_e2e.default, false);
  assert.equal(inputs.electron_e2e.type, "boolean");
  assert.deepEqual(Object.keys(config.jobs), ["verify"]);
  assert.equal(
    verify.if.trim().replace(/\s+/g, " "),
    "github.repository_id == '1512711852' && github.repository_owner_id == '316807651' && " +
      "(github.event_name == 'workflow_dispatch' || " +
      "(github.event_name == 'push' && github.ref == 'refs/heads/feature/model-discovery' && !github.event.deleted) || " +
      "(github.event_name == 'pull_request' && github.event.pull_request.head.repo.id == 1512711852))",
  );
});

test("read-only job, reviewed actions, no signing, publishing or artifact upload", () => {
  assert.deepEqual(config.permissions, { contents: "read" });
  for (const prop of ["permissions", "environment", "uses", "secrets"])
    assert.equal(verify[prop], undefined);
  assert.doesNotMatch(
    yaml,
    /\bsecrets\b|contents:\s*write|continue-on-error|gh release|upload-artifact|pull_request_target|git push|--publish/i,
  );
  assert.equal(verify.env.ZCODE_AUTO_UPDATE, "0");
  assert.equal(verify.env.ZCODE_ENABLE_WINDOWS_SIGN, "0");
  assert.equal(verify.env.CSC_IDENTITY_AUTO_DISCOVERY, "false");
  const actions = steps.filter((step) => step.uses);
  assert.deepEqual(
    actions.map((step) => step.uses),
    [
      "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
      "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
    ],
  );
  assert.equal(actions[0].with["persist-credentials"], false);
  assert.equal(actions[0].with["fetch-depth"], 0);
  assert.equal(actions[1].with["node-version"], "24.14.0");
  assert.equal(actions[1].with["package-manager-cache"], false);
});

test("pinned baseline, Windows toolchain and mandatory gates precede isolated opt-in replay", async () => {
  assert.equal(verify["runs-on"], "windows-2022");
  assert.equal(verify.env.ARCHITECTURE_BASE, "82a618d43999f50b22115cfba5d602ec2c6b9e8b");
  const commands = steps
    .filter((step) => step.run && !step.if)
    .map((step) => step.run)
    .join("\n");
  assert.match(
    commands,
    /core.longpaths true.+core.autocrlf false.+merge-base --is-ancestor.+pnpm@10\.33\.2.+--frozen-lockfile/s,
  );
  assert.match(
    commands,
    /PSModulePath.+powershell\.exe.+Expand-Archive.+prepare:desktop-runtime.+build:no-runtime-assets/s,
  );
  for (const check of ["pnpm run typecheck", "pnpm run lint", "architecture:check --changed"])
    assert.ok(commands.includes(check), check);
  for (const path of [
    "scripts/redbox/check-workflow.test.mjs",
    "scripts/redbox/discovery-smoke.ts",
    "scripts/redbox/discovery-restart.ts",
    "packages/ui/test/browser/deepseek-discovery.test.mjs",
  ]) {
    assert.ok(commands.includes(path), path);
    await access(new URL(path, root));
  }
  const replay = steps.find((step) => step.run?.includes("test:e2e:serial"));
  const required =
    "github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && inputs.electron_e2e)";
  assert.equal(replay.if, required);
  assert.equal(steps.at(-1).env.ELECTRON_CHECK, "${{ " + required + " }}");
  assert.equal(replay.env.E2E_PROVIDER_HTTP_MODE, "replay");
  assert.match(
    replay.run,
    /--spec \.\/test\/e2e\/settings\/providers\/deepseek-model-discovery\.test\.ts$/,
  );
  await access(new URL(replay.env.ZCODE_E2E_SPEC, new URL("packages/desktop/", root)));
});
