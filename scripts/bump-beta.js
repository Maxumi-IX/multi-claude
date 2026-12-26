// One command for beta version bumps - rewrites package.json (and the lock
// file) through npm, without creating a git tag:
//
//   stable version     1.1.0        -> npm version prepatch + prerelease --preid=beta -> 1.1.1-beta.1
//   prerelease version 1.1.1-beta.1 -> npm version prerelease --preid=beta            -> 1.1.1-beta.2
//
// npm counts prereleases from 0, so a fresh cycle bumps twice to make its
// first beta -beta.1 (betas count 1, 2, 3... like releases do).
//
// Run `npm run prerelease:bump` before each prerelease publish. The release
// scripts finalize the version themselves when stable ships, so this is the
// only version command the beta cycle needs. To beta a minor/major instead,
// set it manually first (e.g. `npm version 1.2.0-beta.0 --no-git-tag-version`)
// - the script then just increments it.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const version = String(
  JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version,
);

function runNpm(args) {
  if (process.env.npm_execpath) {
    return spawnSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: root,
      stdio: "inherit",
    });
  }
  return spawnSync("npm", args, {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

// a prerelease component means we're mid-cycle: increment it. a clean version
// starts the next cycle at the next patch.
const isClean = !version.includes("-");
const firstBump = isClean ? "prepatch" : "prerelease";

const first = runNpm([
  "version",
  firstBump,
  "--preid=beta",
  "--no-git-tag-version",
]);
if (first.status !== 0) process.exit(first.status ?? 1);

// npm starts prerelease counters at 0; bump once more so a fresh cycle's
// first beta is -beta.1 rather than -beta.0
if (isClean) {
  const second = runNpm([
    "version",
    "prerelease",
    "--preid=beta",
    "--no-git-tag-version",
  ]);
  if (second.status !== 0) process.exit(second.status ?? 1);
}