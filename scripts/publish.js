// Cross-platform wrapper around electron-builder for the publish scripts.
// npm scripts can't prefix env vars on Windows (cmd.exe), so anything that
// needs to reach electron-builder through an environment variable is set
// here instead:
//
//   --prerelease  EP_PRE_RELEASE=true - the GitHub release is marked as a
//                 prerelease, so releases/latest skips it (stable-channel
//                 clients never see betas) while beta-channel clients find it.
//                 Also repoints the release (and its tag) at the beta branch,
//                 since electron-builder otherwise pins them to the repo's
//                 default branch (main).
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

// branch that prerelease releases + tags are repointed at (see retargetRelease)
const PRERELEASE_BRANCH = "beta";

// parse KEY=VALUE lines from electron-builder.env and fill in any var not
// already set, so GH_TOKEN reaches electron-builder and the retarget step even
// when it isn't exported in the shell (there's no dotenv dependency).
function loadEnvFile() {
  const file = path.join(root, "electron-builder.env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}

// same resolution order electron-builder uses for its GitHub token
function resolveToken() {
  return (
    process.env.GITHUB_RELEASE_TOKEN ||
    process.env.GH_TOKEN ||
    process.env.GITHUB_TOKEN ||
    ""
  ).trim();
}

// fetch with a timeout so a network hiccup can't hang the publish
function ghFetch(url, opts) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(20000) });
}

// electron-builder's createRelease() never sends target_commitish, so GitHub
// pins every release - and the tag it auto-creates - to the repo's default
// branch (main). For prereleases we repoint both at the beta branch, matching
// how the older beta releases (e.g. 1.0.4-beta2) are set up.
async function retargetRelease(branch) {
  const token = resolveToken();
  if (!token) {
    console.warn("[publish] no GitHub token found; skipping release retarget");
    return;
  }
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const publish =
    (pkg.build && pkg.build.publish && pkg.build.publish[0]) || {};
  const { owner, repo } = publish;
  if (!owner || !repo) {
    console.warn("[publish] no owner/repo in build.publish; skipping retarget");
    return;
  }
  const tag = (publish.vPrefixedTagName === false ? "" : "v") + pkg.version;
  const headers = {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "multi-claude-publish",
  };
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };
  const api = `https://api.github.com/repos/${owner}/${repo}`;

  const relRes = await ghFetch(
    `${api}/releases/tags/${encodeURIComponent(tag)}`,
    { headers },
  );
  if (!relRes.ok) {
    console.warn(
      `[publish] release ${tag} not found on GitHub (${relRes.status}); skipping retarget`,
    );
    return;
  }
  const release = await relRes.json();

  const patchRes = await ghFetch(`${api}/releases/${release.id}`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify({ target_commitish: branch }),
  });
  console.log(
    patchRes.ok
      ? `[publish] release ${tag} now targets branch "${branch}"`
      : `[publish] failed to retarget release ${tag} (${patchRes.status})`,
  );

  // move the tag onto the branch head so checking it out lands on the branch
  const branchRes = await ghFetch(`${api}/branches/${branch}`, { headers });
  if (!branchRes.ok) {
    console.warn(
      `[publish] branch "${branch}" not found (${branchRes.status}); tag left as-is`,
    );
    return;
  }
  const sha = (await branchRes.json()).commit?.sha;
  if (!sha) return;
  const tagRes = await ghFetch(
    `${api}/git/refs/tags/${encodeURIComponent(tag)}`,
    {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ sha, force: true }),
    },
  );
  console.log(
    tagRes.ok
      ? `[publish] tag ${tag} moved to ${branch} head (${sha.slice(0, 7)})`
      : `[publish] failed to move tag ${tag} (${tagRes.status})`,
  );
}

loadEnvFile();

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

// repoint a freshly published prerelease at the beta branch, then exit with
// electron-builder's status (a retarget hiccup shouldn't fail the build)
(async () => {
  if (prerelease && result.status === 0) {
    try {
      await retargetRelease(PRERELEASE_BRANCH);
    } catch (e) {
      console.warn(`[publish] retarget failed: ${e.message}`);
    }
  }
  process.exit(result.status ?? 1);
})();