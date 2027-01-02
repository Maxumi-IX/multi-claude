// Cross-platform wrapper around electron-builder for the publish scripts.
// npm scripts can't prefix env vars on Windows (cmd.exe), so anything that
// needs to reach electron-builder through an environment variable is set
// here instead:
//
//   --prerelease  EP_PRE_RELEASE=true - the GitHub release is marked as a
//                 prerelease, so releases/latest skips it (stable-channel
//                 clients never see betas) while beta-channel clients find it.
//                 Also repoints the release (and its tag) at the Staging branch,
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
const PRERELEASE_BRANCH = "Staging";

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

// the release immediately before this one, so the change notes can cover
// exactly the commits it adds. null when this is the first release.
async function previousTag(currentTag, api, headers) {
  const res = await ghFetch(`${api}/releases?per_page=30`, { headers });
  if (!res.ok) return null;
  const releases = await res.json();
  const earlier = releases.filter(
    (r) => !r.draft && r.tag_name !== currentTag,
  );
  return earlier[0]?.tag_name ?? null;
}

function commitLine(owner, repo, commit) {
  const message = (commit.commit?.message || "").split("\n")[0].trim();
  const sha = commit.sha.slice(0, 7);
  return `- ${message} ([\`${sha}\`](https://github.com/${owner}/${repo}/commit/${commit.sha}))`;
}

// The release body is the commits behind this release: everything since the
// previous release tag, or just the newest commit when there's no earlier tag
// to diff against.
async function changeNotes(api, headers, owner, repo, tag, previous) {
  const range = previous ? `${previous}...${tag}` : tag;
  const res = await ghFetch(`${api}/compare/${range}`, { headers });
  if (res.ok) {
    const comparison = await res.json();
    const commits = comparison.commits || [];
    if (commits.length) {
      return commits
        .map((c) => commitLine(owner, repo, c))
        .join("\n");
    }
  }
  // no comparison available (deleted tag, identical trees) - fall back to the
  // single commit the release points at
  const one = await ghFetch(
    `${api}/commits?sha=${encodeURIComponent(tag)}&per_page=1`,
    { headers },
  );
  if (!one.ok) return null;
  const list = await one.json();
  return list.length ? commitLine(owner, repo, list[0]) : null;
}

// Fixes up the release electron-builder just created:
//   - the title gets a "v" prefix (the tag deliberately stays un-prefixed,
//     since electron-builder names it straight from package.json version)
//   - an empty body is filled with the commits since the previous release
//   - electron-builder's createRelease() never sends target_commitish, so
//     GitHub pins every release - and the tag it auto-creates - to the repo's
//     default branch (main). For prereleases we repoint both at Staging.
// `branch` null = stable ship, which stays on the repo's default branch
async function finalizeRelease(branch) {
  const token = resolveToken();
  if (!token) {
    console.warn("[publish] no GitHub token found; skipping release fixup");
    return;
  }
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const publish =
    (pkg.build && pkg.build.publish && pkg.build.publish[0]) || {};
  const { owner, repo } = publish;
  if (!owner || !repo) {
    console.warn("[publish] no owner/repo in build.publish; skipping fixup");
    return;
  }
  const tag = (publish.vPrefixedTagName === false ? "" : "v") + pkg.version;
  const headers = {
    Authorization: `token ${token}`,
    Accept: "application/vnd.github+json",
    "User-Agent": "conclave-publish",
  };
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };
  const api = `https://api.github.com/repos/${owner}/${repo}`;

  const relRes = await ghFetch(
    `${api}/releases/tags/${encodeURIComponent(tag)}`,
    { headers },
  );
  if (!relRes.ok) {
    console.warn(
      `[publish] release ${tag} not found on GitHub (${relRes.status}); skipping fixup`,
    );
    return;
  }
  const release = await relRes.json();

  const patch = branch ? { target_commitish: branch } : {};
  // GitHub shows release.name as the title and tag_name as the tag, so only
  // the name takes the prefix
  if (release.name !== `v${pkg.version}`) {
    patch.name = `v${pkg.version}`;
  }
  // no hand-written notes? list the commits this release carries
  if (!release.body || !release.body.trim()) {
    const notes = await changeNotes(
      api,
      headers,
      owner,
      repo,
      tag,
      await previousTag(tag, api, headers),
    );
    if (notes) patch.body = notes;
    else console.warn("[publish] could not build change notes");
  }

  const patchRes = await ghFetch(`${api}/releases/${release.id}`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify(patch),
  });
  console.log(
    patchRes.ok
      ? `[publish] release ${tag} updated${patch.name ? ` (title "${patch.name}")` : ""}${branch ? ` (targets "${branch}")` : ""}`
      : `[publish] failed to update release ${tag} (${patchRes.status})`,
  );

  if (!branch) return;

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
      "-c.appId=com.maxumi.conclave.beta",
      "-c.directories.output=release-beta",
    ]
  : [];
const cli = path.join(root, "node_modules", "electron-builder", "cli.js");
const result = spawnSync(
  process.execPath,
  [cli, ...stagingArgs, ...passthrough],
  { stdio: "inherit", env, cwd: root },
);

// title + change notes for every publish, plus the branch retarget that only
// prereleases need. A fixup hiccup shouldn't fail the build, so the exit code
// stays electron-builder's.
(async () => {
  if (result.status === 0) {
    try {
      await finalizeRelease(prerelease ? PRERELEASE_BRANCH : null);
    } catch (e) {
      console.warn(`[publish] release fixup failed: ${e.message}`);
    }
  }
  process.exit(result.status ?? 1);
})();