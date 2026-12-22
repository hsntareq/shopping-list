// Builds the static site into dist/ for GitHub Pages:
//   dist/index.html + dist/assets/app.js (bundled with Bun) + dist/assets/app.css
//
// The CSS is the compiled stylesheet from the original app (src/theme.css
// is its source); the bundle does not rebuild Tailwind, so new Tailwind
// classes must not be added to the markup without rebuilding app.css.
// Firebase is NOT bundled: the app imports the official Google-hosted
// SDK from the gstatic CDN at runtime (see src/firebase.ts), which is
// also why there is no `firebase` npm dependency in package.json.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

mkdirSync("./dist/assets", { recursive: true });

const result = await Bun.build({
  entrypoints: ["./src/main.tsx"],
  outdir: "./dist/assets",
  naming: "app.js",
  target: "browser",
  minify: true,
  sourcemap: "none",
  jsx: { runtime: "automatic" },
  define: { "process.env.NODE_ENV": "'production'" },
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

copyFileSync("./app.css", "./dist/assets/app.css");
writeFileSync("./dist/index.html", readFileSync("./index.html", "utf8"));
copyFileSync("./shopping-list-logo-512.png", "./dist/shopping-list-logo-512.png");
copyFileSync("./shopping-list-logo-192.png", "./dist/shopping-list-logo-192.png");
copyFileSync("./manifest.json", "./dist/manifest.json");

for (const o of result.outputs) console.log("built", o.path, `(${o.size} bytes)`);
console.log("copied dist/assets/app.css, dist/index.html, dist/shopping-list-logo-512.png, dist/shopping-list-logo-192.png, dist/manifest.json");
