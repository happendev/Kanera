import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(scriptDir, "..");
const require = createRequire(import.meta.url);
const sourcePath = require.resolve("@tabler/icons-webfont/dist/tabler-icons.min.css");
const outputPath = resolve(projectRoot, "src/tabler-icons.generated.css");
const source = await readFile(sourcePath, "utf8");
const fontFace = '@font-face{font-family:"tabler-icons";font-style:normal;font-weight:400;src:url("../node_modules/@tabler/icons-webfont/dist/fonts/tabler-icons.woff2") format("woff2")}';
// Use the full WOFF2 face for the admin app and discard Tabler's category faces.
const iconCss = source.replace(/@font-face\s*\{[^}]+\}/g, "");
if (iconCss === source) throw new Error("Could not find Tabler @font-face rules to replace.");

await writeFile(outputPath, `${iconCss}\n${fontFace}\n`);
console.log("Generated WOFF2-only Tabler webfont CSS.");
