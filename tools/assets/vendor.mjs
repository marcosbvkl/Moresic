/* Copies three.js and the fonts into static, so the app never loads anything from a CDN. After changing versions:
     npm install --prefix build/vendor three@0.188.0 @fontsource/cinzel@6.0.0 @fontsource/alegreya-sans@6.0.0 @fontsource/cormorant@6.0.0 @fontsource-variable/dm-sans@6.0.0
     node tools/assets/vendor.mjs */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", ".."), mods = join(root, "build", "vendor", "node_modules"), out = join(root, "static");
const put = (from, to) => { mkdirSync(dirname(join(out, to)), { recursive: true }); copyFileSync(join(mods, from), join(out, to)); };

put("three/build/three.module.js", "vendor/three.module.js");
put("three/build/three.core.js", "vendor/three.core.js");
put("three/LICENSE", "vendor/three-LICENSE.txt");
for (const f of ["loaders/GLTFLoader.js", "utils/BufferGeometryUtils.js", "utils/SkeletonUtils.js"]) {
  const from = join(mods, "three/examples/jsm", f);
  if (existsSync(from)) put(`three/examples/jsm/${f}`, `vendor/jsm/${f}`);
}

/* family, package, weights, styles, scripts */
const FONTS = [
  ["Cinzel", "cinzel", [400, 500, 600, 700], ["normal"], ["latin", "latin-ext"]],
  ["Alegreya Sans", "alegreya-sans", [400, 500, 700, 800], ["normal"], ["latin", "latin-ext", "greek", "greek-ext", "cyrillic", "cyrillic-ext"]],
  ["Alegreya Sans", "alegreya-sans", [400], ["italic"], ["latin", "latin-ext", "greek", "cyrillic"]],
  ["Cormorant", "cormorant", [500, 600], ["normal", "italic"], ["latin", "latin-ext", "cyrillic"]],
];
let css = "/* Made by tools/assets/vendor.mjs */\n";
for (const [family, pack, weights, styles, scripts] of FONTS) for (const weight of weights) for (const style of styles) {
  const sheet = readFileSync(join(mods, "@fontsource", pack, `${weight}${style === "italic" ? "-italic" : ""}.css`), "utf8");
  for (const script of scripts) {
    const file = `${pack}-${script}-${weight}-${style}.woff2`;
    const block = sheet.split("@font-face").find(b => b.includes(`/${file}`));
    if (!block) throw new Error("No " + file);
    put(`@fontsource/${pack}/files/${file}`, `fonts/${file}`);
    const range = block.match(/unicode-range:\s*([^;}]+)/)?.[1];
    css += `@font-face{font-family:"${family}";font-style:${style};font-weight:${weight};font-display:swap;src:url(${file}) format("woff2")${range ? `;unicode-range:${range.trim()}` : ""}}\n`;
  }
}
writeFileSync(join(out, "fonts/fonts.css"), css);
for (const pack of new Set(FONTS.map(row => row[1]))) {
  put(`@fontsource/${pack}/LICENSE`, `fonts/${pack}-LICENSE.txt`);
}
const dm = "@fontsource-variable/dm-sans";
const variable = readFileSync(join(mods, dm, "wght.css"), "utf8");
for (const [,file] of variable.matchAll(/\.\/files\/([\w-]+\.woff2)/g)) {
  put(`${dm}/files/${file}`, `fonts/${file}`);
}
put(`${dm}/LICENSE`, "fonts/dm-sans-LICENSE.txt");
writeFileSync(join(out, "fonts/dm-sans.css"), variable.replaceAll("./files/", ""));
console.log("vendor files are in static");
