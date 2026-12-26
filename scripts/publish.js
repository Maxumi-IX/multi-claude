// Cross-platform wrapper around electron-builder for the publish scripts.
// npm scripts can't prefix env vars on Windows (cmd.exe), so anything that
// needs to reach electron-builder through an environment variable is set
// here instead:
//
//   --prerelease  EP_PRE_RELEASE=true - the GitHub release is marked as a
//                 prerelease, so releases/latest skips it (stable-channel
//                 clients never see betas) while beta-channel clients find it.
//   --staging     the beta build overrides (same as beta-builder):
//                 channel=staging, the .beta appId, release-beta output dir.
//
// A plain (non-prerelease) run also auto-finalizes the version: shipping
// stable from a "1.2.0-beta.2" package.json runs `npm version release`
// first, so the stable release always carries a clean version number.
// Everything else is passed through to electron-builder untouched.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const argv = process.argv.slice(2);
const prerelease = argv.includes("--prerelease");
const staging = argv.includes("--staging");
const passthrough = argv.filter(
  (a) => a !== "--prerelease" && a !== "--staging",
);

// runs npm the same way whether invoked via `npm run ...` (npm_execpath set)
// or directly with node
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

// auto-finalize: a stable ship from a prerelease version strips the suffix
// (1.2.0-beta.2 -> 1.2.0) so the release tag and update info are clean
if (!prerelease) {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  if (String(pkg.version).includes("-")) {
    const finalized = runNpm(["version", "release", "--no-git-tag-version"]);
    if (finalized.status !== 0) process.exit(finalized.status ?? 1);
  }
}

const env = { ...process.env };
if (prerelease) env.EP_PRE_RELEASE = "true";

const stagingArgs = staging
  ? [
      "-c.extraMetadata.channel=staging",
      "-c.appId=com.maxumi.multiclaude.beta",
      "-c.directories.output=release-beta",
    ]
  : [];
const cli = path.join(root, "node_modules", "electron-builder", "cli.js");
const result = spawnSync(
  process.execPath,
  [cli, ...stagingArgs, ...passthrough],
  { stdio: "inherit", env, cwd: root },
);
process.exit(result.status ?? 1);