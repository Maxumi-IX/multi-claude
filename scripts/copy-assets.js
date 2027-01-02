// Copies the static renderer files (html/css) that tsc doesn't touch into
// dist/renderer, next to the compiled renderer.js, after every build.
const fs = require("node:fs");
const path = require("node:path");

const files = [
  ["src/renderer/index.html", "dist/renderer/index.html"],
  ["src/renderer/styles.css", "dist/renderer/styles.css"],
];

for (const [from, to] of files) {
  const src = path.join(__dirname, "..", from);
  const dest = path.join(__dirname, "..", to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log(`copied ${from} -> ${to}`);
}

// brand icons (Claude / ChatGPT / Gemini) live in their own directory and are
// referenced from the html as <img src="icons/..."> - copy the whole folder
const iconsFrom = path.join(__dirname, "..", "src/renderer/icons");
const iconsTo = path.join(__dirname, "..", "dist/renderer/icons");
fs.mkdirSync(iconsTo, { recursive: true });
for (const file of fs.readdirSync(iconsFrom)) {
  fs.copyFileSync(path.join(iconsFrom, file), path.join(iconsTo, file));
  console.log(`copied src/renderer/icons/${file} -> dist/renderer/icons/${file}`);
}
