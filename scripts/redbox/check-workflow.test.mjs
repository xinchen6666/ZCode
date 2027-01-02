// Accidental workflow drift checks, not a trust boundary against self-modifying code.
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";
import { parse } from "yaml";
import { checkReplay } from "./candidate-artifacts.mjs";

const root = new URL("../../", import.meta.url);
const yaml = await readFile(new URL(".github/workflows/windows-x64.yml", root), "utf8");
const config = parse(yaml);
const { verify, candidate } = config.jobs;
const fork = "github.repository_id == '1512711852' && github.repository_owner_id == '316807651'";
const manual = "github.event_name == 'workflow_dispatch' && inputs.candidate_build";
const commands = (job) =>
  job.steps
    .filter((step) => step.run && !step.if)
    .map((step) => step.run)
    .join("\n");
const normalize = (text) => text.trim().replace(/\s+/g, " ");

test("I04: only M1 and M2 branch pushes verify; candidates stay manual and PRs stay same-repo", () => {
  assert.deepEqual(Object.keys(config.on).sort(), ["pull_request", "push", "workflow_dispatch"]);
  assert.deepEqual(config.on.push, {
    branches: ["feature/model-discovery", "feature/redbox-identity"],
  });
  assert.deepEqual(config.on.pull_request, { branches: ["main"] });
  const inputs = config.on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), [
    "candidate_build",
    "electron_e2e",
    "source_commit",
  ]);
  for (const field of [inputs.electron_e2e, inputs.candidate_build]) {
    assert.equal(field.default, false);
    assert.equal(field.type, "boolean");
  }
  assert.equal(inputs.source_commit.type, "string");
  assert.equal(inputs.source_commit.default, "");
  assert.deepEqual(Object.keys(config.jobs), ["verify", "candidate"]);
  assert.equal(
    normalize(verify.if),
    `${fork} && (github.event_name == 'workflow_dispatch' || ` +
      "(github.event_name == 'push' && !github.event.deleted && " +
      "(github.ref == 'refs/heads/feature/model-discovery' || github.ref == 'refs/heads/feature/redbox-identity')) || " +
      "(github.event_name == 'pull_request' && github.event.pull_request.head.repo.id == 1512711852))",
  );
  const source = verify.steps.find((step) => step.id === "source");
  assert.match(
    source.run,
    /if \(\$env:CANDIDATE -eq 'true' -or \$env:GITHUB_REF -ceq 'refs\/heads\/feature\/redbox-identity'\) \{\s+git merge-base --is-ancestor 97455ccb1234e796d48da0ebf0d5681ba6842245 HEAD\s+if \(\$LASTEXITCODE\) \{ throw/,
  );
  assert.doesNotMatch(
    JSON.stringify(verify.steps),
    /upload-artifact|run bundle|electron-builder|ZCODE_REDBOX_IDENTITY/,
  );
});

test("I04: read-only, pinned toolchain in both clean jobs; no credentials or external publication", () => {
  assert.deepEqual(config.permissions, { contents: "read" });
  assert.doesNotMatch(
    yaml,
    /\bsecrets\b|\bwrite\b|continue-on-error|gh release|pull_request_target|git push|--publish|CSC_LINK|SIGNING_KEY/i,
  );
  assert.equal(config.env.ZCODE_ENV, "production");
  assert.equal(config.env.ZCODE_AUTO_UPDATE, "0");
  assert.equal(config.env.ZCODE_ENABLE_WINDOWS_SIGN, "0");
  assert.equal(config.env.CSC_IDENTITY_AUTO_DISCOVERY, "false");
  assert.equal(config.env.ARCHITECTURE_BASE, "82a618d43999f50b22115cfba5d602ec2c6b9e8b");
  assert.equal(config.env.ZCODE_REDBOX_IDENTITY, undefined);
  assert.equal(verify.env?.ZCODE_REDBOX_IDENTITY, undefined);
  for (const job of [verify, candidate]) {
    for (const prop of ["permissions", "environment", "uses", "secrets"])
      assert.equal(job[prop], undefined);
    assert.equal(job["runs-on"], "windows-2022");
    const actions = job.steps.filter((step) => step.uses);
    assert.deepEqual(
      actions.map((step) => step.uses),
      [
        "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce",
        ...(job === candidate
          ? ["actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9"]
          : []),
      ],
    );
    assert.deepEqual(actions[0].with, {
      "persist-credentials": false,
      "fetch-depth": 0,
      ref: "${{ github.sha }}",
    });
    assert.deepEqual(actions[1].with, {
      "node-version": "24.14.0",
      "package-manager-cache": false,
    });
    assert.match(
      commands(job),
      /core.longpaths true.+core.autocrlf false.+git rev-parse HEAD.+merge-base --is-ancestor.+pnpm@10\.33\.2.+--frozen-lockfile/s,
    );
    assert.match(
      commands(job),
      /PSModulePath.+powershell\.exe.+Expand-Archive.+prepare:desktop-runtime.+build:no-runtime-assets/s,
    );
  }
});

test("I04: verify both M3 cases on pushes and require all gates before handing off the SHA", async () => {
  const { steps } = verify;
  const replay = steps.find((step) => step.id === "replay");
  const required =
    "github.event_name == 'push' || (github.event_name == 'workflow_dispatch' && (inputs.electron_e2e || inputs.candidate_build))";
  assert.equal(replay.if, required);
  assert.equal(replay.env.E2E_PROVIDER_HTTP_MODE, "replay");
  assert.equal(
    replay.env.ZCODE_E2E_SPEC,
    "./test/e2e/settings/providers/deepseek-model-discovery.test.ts",
  );
  assert.equal(replay.env.CANDIDATE, "${{ inputs.candidate_build }}");
  assert.equal(replay.env.ZCODE_E2E_ARTIFACT_DIR, "${{ runner.temp }}/m3-replay");
  // 不能只在手动出包步骤检查报告；push 和显式回放也必须在 WDIO 成功后逐条核对。
  assert.deepEqual(replay.run.trim().split("\n"), [
    `pnpm --dir packages/desktop run test:e2e:serial --logLevel=warn --spec ${replay.env.ZCODE_E2E_SPEC}`,
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
    "node scripts/redbox/candidate-artifacts.mjs replay",
    "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
  ]);
  const spec = await readFile(
    new URL(replay.env.ZCODE_E2E_SPEC, new URL("packages/desktop/", root)),
    "utf8",
  );
  const cases = Array.from(spec.matchAll(/^\s*it\(\s*"([^"]+)"/gm), ([, title]) =>
    JSON.stringify({ title, passed: true, status: "passed" }),
  );
  assert.equal(cases.length, 2);
  checkReplay(cases.join("\n"));
  const gate = steps.find((step) => step.id === "verified");
  assert.equal(gate.if, manual);
  assert.equal(verify.outputs.verified_sha, "${{ steps.verified.outputs.sha }}");
  assert.ok(steps.indexOf(replay) < steps.indexOf(gate));
  const cliChecks = [
    "pnpm --filter zcode-cli --fail-if-no-match run typecheck",
    "pnpm --dir apps/zcode-cli lint",
    "pnpm --filter @zcode/bootstrap exec vitest run tests/storage-worker-isolation.test.ts",
  ];
  assert.equal(
    steps.find((step) => step.id === "guardrails").run,
    "node --test scripts/redbox/check-workflow.test.mjs scripts/redbox/candidate-artifacts.test.mjs scripts/redbox/trusted-update.test.mjs",
  );
  const checks = [
    "trusted-update.test.mjs",
    "check-workflow.test.mjs",
    "candidate-artifacts.test.mjs",
    "identity.test.mjs",
    "storage-isolation.test.mjs",
    "identity-smoke.mjs",
    "architecture:check --changed",
    "run build",
    ...cliChecks,
    "storage-restart.ts",
    "build:no-runtime-assets",
    "pnpm run typecheck",
    "pnpm run lint",
    "discovery-smoke.ts",
    "discovery-restart.ts",
    "deepseek-discovery.test.mjs",
  ];
  for (const check of checks) {
    const step = steps.find((s) => !s.if && s.run?.includes(check));
    assert.ok(step?.id && steps.indexOf(step) < steps.indexOf(replay), check);
    assert.ok(gate.env.OUTCOMES.includes(`steps.${step.id}.outcome`), check);
  }
  for (const match of commands(verify).matchAll(
    /(?:scripts\/redbox|packages\/ui\/test\/browser)\/[\w.-]+\.(?:mjs|ts)\b/g,
  )) {
    await access(new URL(match[0], root));
  }
  await access(
    new URL("apps/zcode-cli/packages/bootstrap/tests/storage-worker-isolation.test.ts", root),
  );
  const cli = steps.find((step) => step.id === "cli");
  assert.ok(steps.indexOf(cli) > steps.findIndex((step) => step.id === "dependencies"));
  // 不能仅包含命令片段：dry-run、缺少选择目标或漏掉任一步退出码都不是成功验收。
  assert.deepEqual(
    cli.run.trim().split("\n"),
    cliChecks.flatMap((command) => [command, "if ($LASTEXITCODE) { exit $LASTEXITCODE }"]),
  );
  const previewCommands = [
    "identity-smoke",
    "update-preview-smoke",
    "update-bridge-smoke",
    "update-github-smoke",
    "update-staging-smoke",
    "update-release-smoke",
  ];
  assert.deepEqual(
    steps
      .find((step) => step.id === "compatibility")
      .run.trim()
      .split("\n"),
    previewCommands.flatMap((name) => [
      `node scripts/redbox/${name}.mjs`,
      "if ($LASTEXITCODE) { exit $LASTEXITCODE }",
    ]),
  );
  const browser = steps.find((step) => step.id === "browser");
  assert.match(
    browser.run.trim(),
    /node --test --test-timeout=240000 packages\/ui\/test\/browser\/redbox-update\.test\.mjs\s+if \(\$LASTEXITCODE\) \{ exit \$LASTEXITCODE \}$/,
  );
  assert.match(
    browser.run,
    /deepseek-discovery\.test\.mjs\s+if \(\$LASTEXITCODE\) \{ exit \$LASTEXITCODE \}\s+node --test [^\n]*redbox-data-directory\.test\.mjs\s+if \(\$LASTEXITCODE\) \{ exit \$LASTEXITCODE \}/,
  );
  const outcomes = steps
    .slice(0, steps.indexOf(gate))
    .filter((s) => s.id)
    .map((s) => `\${{ steps.${s.id}.outcome }}`);
  assert.deepEqual(gate.env.OUTCOMES.split(/(?<=\}\}) /), outcomes);
  assert.equal(outcomes.length, 17);
  assert.deepEqual(gate.run.trim().split("\n"), [
    String.raw`if ($env:OUTCOMES -cnotmatch '\A(success ){16}success\z') { throw 'A mandatory gate did not run successfully' }`,
    '"sha=$env:GITHUB_SHA" >> $env:GITHUB_OUTPUT',
  ]);
});

test("I05: manual same-SHA handoff, rebuild Redbox then audit and upload exactly the candidate set", () => {
  assert.equal(candidate.needs, "verify");
  assert.equal(
    normalize(candidate.if),
    `${fork} && ${manual} && ` +
      "(github.ref == 'refs/heads/main' || github.ref == 'refs/heads/feature/redbox-identity') && " +
      "needs.verify.result == 'success' && needs.verify.outputs.verified_sha == github.sha && inputs.source_commit == github.sha",
  );
  assert.deepEqual(candidate.env, { ZCODE_REDBOX_IDENTITY: "1", ZCODE_PRODUCT_VERSION: "1.0.1" });
  assert.match(config.on.workflow_dispatch.inputs.candidate_build.description, /Redbox 1\.0\.1\b/);
  assert.doesNotMatch(yaml, /\b1\.0\.0\b/);
  assert.equal(config.env.SOURCE_COMMIT, "${{ inputs.source_commit }}");
  assert.equal(
    candidate.steps.every((s) => !s.if),
    true,
  );
  assert.match(
    commands(candidate),
    /candidate-artifacts\.mjs source.+--frozen-lockfile.+build:no-runtime-assets.+candidate-artifacts\.mjs metadata.+bundle -- --os win --arch x64 --skip-prepare --skip-build.+candidate-artifacts\.mjs assemble/s,
  );
  assert.match(commands(candidate), /Get-AuthenticodeSignature.+NotSigned.+ProductVersion/s);
  const upload = candidate.steps.at(-1);
  assert.match(upload.uses, /^actions\/upload-artifact@/);
  assert.equal(upload.with["if-no-files-found"], "error");
  assert.equal(upload.with["retention-days"], 7);
  assert.equal(
    upload.with.name,
    "ZCode-Redbox-1.0.1-Win-x64-unsigned-candidate-${{ github.sha }}-${{ github.run_attempt }}",
  );
  assert.equal(
    upload.with.path.trim(),
    "${{ steps.files.outputs.zip }}\n${{ steps.files.outputs.setup }}\n${{ steps.files.outputs.manifest }}\n${{ steps.files.outputs.sums }}",
  );
});
