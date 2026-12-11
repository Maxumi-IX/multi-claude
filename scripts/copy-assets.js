// Copies the static UI files tsc doesn't touch into dist/, next to renderer.js.
const fs = require("node:fs");
const path = require("node:path");

const files = [
  ["src/renderer/index.html", "dist/index.html"],
  ["src/renderer/styles.css", "dist/styles.css"],
  ["public/app-icon.png", "dist/app-icon.png"],
];

for (const [from, to] of files) {
  const src = path.join(__dirname, "..", from);
  const dest = path.join(__dirname, "..", to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest);
  console.log(`copied ${from} -> ${to}`);
}
