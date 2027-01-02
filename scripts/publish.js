// Cross-platform wrapper around electron-builder for the publish scripts.
// npm scripts can't prefix env vars on Windows (cmd.exe), so anything that
// needs to reach electron-builder through an environment variable is set
// here instead:
//
//   --prerelease  EP_PRE_RELEASE=true - the GitHub release is marked as a
//                 prerelease, so releases/latest skips it (stable-channel
//                 clients never see betas) while beta-channel clients find it.
//
// The GitHub release itself is created here as a draft before electron-builder
// runs, and published afterwards - see createDraftRelease/publishRelease.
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

// The release body is the latest local commit: full message plus a link.
function changeNotes(owner, repo) {
  const res = spawnSync("git", ["log", "-1", "--format=%H%n%B"], {
    cwd: root,
    encoding: "utf8",
  });
  if (res.status !== 0) return null;
  const [sha, ...message] = res.stdout.trim().split("\n");
  const link = `[\`${sha.slice(0, 7)}\`](https://github.com/${owner}/${repo}/commit/${sha})`;
  return `${message.join("\n").trim()}\n\n${link}`;
}

// GitHub's /releases/tags/{tag} never returns drafts, so search the list
async function findRelease({ api, headers, tag }) {
  const res = await ghFetch(`${api}/releases?per_page=30`, { headers });
  if (!res.ok) return null;
  return (await res.json()).find((r) => r.tag_name === tag) ?? null;
}

// Everything the release needs, resolved once so both the pre-build create and
// the post-build publish agree on it.
function releaseContext() {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const publish =
    (pkg.build && pkg.build.publish && pkg.build.publish[0]) || {};
  const token = resolveToken();
  if (!token || !publish.owner || !publish.repo) return null;
  return {
    pkg,
    token,
    api: `https://api.github.com/repos/${publish.owner}/${publish.repo}`,
    owner: publish.owner,
    repo: publish.repo,
    // the tag deliberately stays un-prefixed; only the title takes the "v"
    tag: (publish.vPrefixedTagName === false ? "" : "v") + pkg.version,
    headers: {
      Authorization: `token ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "conclave-publish",
    },
  };
}

// Create the release *before* electron-builder runs, as a draft.
//
// electron-builder publishes twice (once per artifact group) and each
// publisher independently calls createRelease() when it can't find the tag -
// two concurrent POSTs to /releases for the same tag, and GitHub rejects the
// loser with 422 "Published releases must have a valid tag" even though the
// winner succeeded. Making the release up front means both publishers just
// find it and upload into it. Draft also keeps a half-finished build from
// showing up as a published release; publishRelease() flips it afterwards.
async function createDraftRelease(branch) {
  const ctx = releaseContext();
  if (!ctx) {
    console.warn("[publish] no GitHub token/owner/repo; skipping draft release");
    return;
  }
  const { api, headers, tag, pkg } = ctx;
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };

  if (await findRelease(ctx)) {
    console.log(`[publish] release ${tag} already exists; reusing it`);
    return;
  }

  const body = changeNotes(ctx.owner, ctx.repo);

  const res = await ghFetch(`${api}/releases`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      tag_name: tag,
      name: `v${pkg.version}`,
      draft: true,
      prerelease,
      ...(branch ? { target_commitish: branch } : {}),
      ...(body ? { body } : {}),
    }),
  });
  console.log(
    res.ok
      ? `[publish] draft release v${pkg.version} created for tag ${tag}`
      : `[publish] could not create draft release (${res.status}); electron-builder will try instead`,
  );
}

// Publish the draft once the artifacts are uploaded, and point it (and its
// tag) at the right branch. `branch` null = stable, which stays on the repo's
// default branch.
async function publishRelease(branch) {
  const ctx = releaseContext();
  if (!ctx) return;
  const { api, headers, tag, pkg } = ctx;
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };

  const release = await findRelease(ctx);
  if (!release) {
    console.warn(`[publish] release ${tag} not found on GitHub; nothing to publish`);
    return;
  }

  const patch = { draft: false, prerelease };
  if (branch) patch.target_commitish = branch;
  if (release.name !== `v${pkg.version}`) patch.name = `v${pkg.version}`;
  const notes = changeNotes(ctx.owner, ctx.repo);
  if (notes) patch.body = notes;
  else console.warn("[publish] could not read the latest commit");

  const patchRes = await ghFetch(`${api}/releases/${release.id}`, {
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify(patch),
  });
  console.log(
    patchRes.ok
      ? `[publish] release v${pkg.version} published${branch ? ` (targets "${branch}")` : ""}`
      : `[publish] failed to publish release ${tag} (${patchRes.status})`,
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
// the release already exists by the time electron-builder publishes, and a
// re-run can land hours after the first attempt - without this the 2-hour
// freshness check would make it skip the upload entirely
env.EP_GH_IGNORE_TIME = "true";

const stagingArgs = staging
  ? [
      "-c.extraMetadata.channel=staging",
      "-c.appId=com.maxumi.conclave.beta",
      "-c.directories.output=release-beta",
    ]
  : [];
// prereleases are cut from the Staging branch; stable ships stay wherever the
// repo's default branch points
const targetBranch = prerelease ? PRERELEASE_BRANCH : null;

const cli = path.join(root, "node_modules", "electron-builder", "cli.js");

(async () => {
  // the release has to exist before electron-builder runs, or its two
  // publishers race to create it and one dies on a 422
  try {
    await createDraftRelease(targetBranch);
  } catch (e) {
    console.warn(`[publish] draft release failed: ${e.message}`);
  }

  const result = spawnSync(
    process.execPath,
    [cli, ...stagingArgs, ...passthrough],
    { stdio: "inherit", env, cwd: root },
  );

  // publish the draft (title + change notes + branch retarget). A fixup
  // hiccup shouldn't fail the build, so the exit code stays electron-builder's.
  if (result.status === 0) {
    try {
      await publishRelease(targetBranch);
    } catch (e) {
      console.warn(`[publish] release publish failed: ${e.message}`);
    }
  }
  process.exit(result.status ?? 1);
})();