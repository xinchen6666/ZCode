// M3 I04–05: synthetic admission, embedded metadata and report records only; no packaging.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkCandidateSource,
  checkEmbeddedMetadata,
  checkReplay,
  checkReplaySource,
  checkZipListing,
  createCandidateReport,
  describeFile,
} from "./candidate-artifacts.mjs";

const commit = "abcd1234".repeat(5);
const source = {
  GITHUB_REPOSITORY_ID: "1512711852",
  GITHUB_REPOSITORY_OWNER_ID: "316807651",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/feature/redbox-identity",
  GITHUB_SHA: commit,
  SOURCE_COMMIT: commit,
};
const metadata = {
  appVersion: "4.2.0",
  productVersion: "1.0.1",
  productFlavor: "redbox",
  minCompatibleVersion: "4.2.0",
  buildCommitId: commit,
  buildTime: "2026-12-27T00:00:00.000Z",
};
const pkg = {
  name: "zcode-redbox-1512711852",
  productName: "ZCode Redbox",
  version: "1.0.1",
  zcodeProductFlavor: "redbox",
};

test("I04: only manual, exact full SHA on this Fork's selected branch", () => {
  for (const branch of ["main", "feature/redbox-identity"]) {
    assert.equal(checkCandidateSource({ ...source, GITHUB_REF: `refs/heads/${branch}` }), commit);
  }
  for (const override of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REPOSITORY_ID: "1" },
    { GITHUB_REPOSITORY_OWNER_ID: "2" },
    { GITHUB_REF: "refs/heads/feature/model-discovery" },
    { GITHUB_REF: "refs/tags/main" },
    { SOURCE_COMMIT: "a".repeat(40) },
    ...[
      "",
      commit.slice(0, 8),
      commit.toUpperCase(),
      `${commit}\n`,
      ` ${commit}`,
      "x".repeat(40),
    ].map((sha) => ({ SOURCE_COMMIT: sha, GITHUB_SHA: sha })),
  ])
    assert.throws(() => checkCandidateSource({ ...source, ...override }));
});

test("I04: push checks replay evidence without gaining candidate admission", () => {
  const push = { ...source, GITHUB_EVENT_NAME: "push", SOURCE_COMMIT: "" };
  for (const branch of ["feature/model-discovery", "feature/redbox-identity"]) {
    const env = { ...push, GITHUB_REF: `refs/heads/${branch}` };
    assert.equal(checkReplaySource(env), commit);
    assert.throws(() => checkCandidateSource(env));
  }
  for (const patch of [
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_REF: "refs/heads/main" },
    { GITHUB_REPOSITORY_ID: "1" },
    { GITHUB_REPOSITORY_OWNER_ID: "2" },
    { GITHUB_SHA: commit.slice(0, 8) },
    { CANDIDATE: "true" },
  ])
    assert.throws(() => checkReplaySource({ ...push, ...patch }));
  assert.equal(checkReplaySource({ ...source, CANDIDATE: "false", SOURCE_COMMIT: "" }), commit);
  assert.equal(checkReplaySource({ ...source, CANDIDATE: "true" }), commit);
  assert.throws(() => checkReplaySource({ ...source, CANDIDATE: "true", SOURCE_COMMIT: "" }));
});

test("M3: require both named Electron cases exactly once with successful WDIO results", () => {
  const official = {
    title:
      "does not reuse a gateway key, discovers with the draft key and keeps manual add available",
    passed: true,
    status: "passed",
  };
  const custom = {
    ...official,
    title:
      "discovers and persists selected models on a new template-free Responses provider without sharing credentials",
  };
  const report = (...rows) => rows.map((row) => JSON.stringify(row)).join("\r\n") + "\r\n";
  checkReplay(report(official, custom));
  checkReplay(report(custom, official));
  for (const bad of ["", "{}", "not-json", report(custom, official, custom)]) {
    assert.throws(() => checkReplay(bad));
  }
  for (const [first, second] of [
    [official, custom],
    [custom, official],
  ]) {
    assert.throws(() => checkReplay(report(first)));
    assert.throws(() => checkReplay(report(first, first)));
    for (const patch of [
      { title: "another spec" },
      { status: "skipped" },
      { status: "pending" },
      { status: "failed" },
      { status: undefined },
      { skipped: true },
      { passed: false },
      { passed: "true" },
    ])
      assert.throws(() => checkReplay(report(first, { ...second, ...patch })));
  }
});

test("I05: reject stale or missing build identity in app.asar, even if the external file is valid", () => {
  checkEmbeddedMetadata(pkg, metadata, metadata, commit);
  for (const patch of [
    { name: "@zcode/desktop" },
    { productName: "ZCode" },
    { productName: undefined },
    { version: "4.2.0" },
    { version: "1.0.0" },
    { zcodeProductFlavor: "production" },
  ]) {
    assert.throws(() => checkEmbeddedMetadata({ ...pkg, ...patch }, metadata, metadata, commit));
  }
  for (const patch of [
    { buildCommitId: commit.slice(0, 8) },
    { buildCommitId: commit.slice(0, 39) + "0" },
    { appVersion: "1.0.1" },
    { productVersion: "1.0.0" },
    { productFlavor: "preview" },
    { minCompatibleVersion: "" },
  ]) {
    const stale = { ...metadata, ...patch };
    assert.throws(() => checkEmbeddedMetadata(pkg, stale, metadata, commit));
    assert.throws(() => checkEmbeddedMetadata(pkg, stale, stale, commit));
  }
  assert.throws(() =>
    checkEmbeddedMetadata(pkg, metadata, { ...metadata, buildTime: "stale" }, commit),
  );
});

test("I05: 7z Windows paths must be rooted directly in the portable ZIP", () => {
  const files = ["ZCode Redbox.exe", "resources\\app.asar", "resources\\THIRD-PARTY-NOTICES.md"];
  const listing = (paths) => paths.map((file) => `Path = ${file}\r\nSize = 99\r\n`).join("\r\n");
  checkZipListing(listing(files));
  assert.throws(() => checkZipListing(listing(files.slice(0, 2))));
  assert.throws(() => checkZipListing(listing(files.map((file) => `win-unpacked\\${file}`))));
});

test("I05: stream size/hash, fail missing files; no paths, updater or signing in the candidate manifest", async () => {
  const file = fileURLToPath(import.meta.url);
  const record = await describeFile(file);
  const { readFile } = await import("node:fs/promises");
  const data = await readFile(file);
  assert.equal(record.size, data.length);
  assert.equal(record.sha256, createHash("sha256").update(data).digest("hex"));
  await assert.rejects(describeFile(`${file}.missing`));
  await assert.rejects(describeFile(import.meta.dirname));
  const report = createCandidateReport(metadata, [record]);
  assert.equal(report.signed, false);
  assert.equal(report.automaticInstall, false);
  assert.equal(report.candidate, true);
  assert.equal(report.sourceCommit, commit);
  assert.equal(report.productVersion, "1.0.1");
  assert.equal(report.appVersion, "4.2.0");
  assert.equal(report.appId, "io.github.zcodefork1512711852.redbox");
  assert.deepEqual(report.files, [record]);
  assert.ok(!JSON.stringify(report).includes(import.meta.dirname));
});
