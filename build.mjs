import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";

const ROOT = process.cwd();
const SCRIPTS_DIR = path.join(ROOT, "scripts");
const ASSETS_DIR = path.join(ROOT, "assets");

fs.mkdirSync(SCRIPTS_DIR, { recursive: true });
fs.mkdirSync(ASSETS_DIR, { recursive: true });

// ESM banner so transitive CJS dependencies using createRequire/require work cleanly
const NODE_ESM_BANNER = `import { createRequire as __createRequire } from "node:module";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const require = __createRequire(import.meta.url);
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathDirname(__filename);`;

async function buildNodeBundles() {
  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/mcp/server.ts")],
    outfile: path.join(SCRIPTS_DIR, "mcp-server.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: true,
    banner: { js: NODE_ESM_BANNER },
  });

  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/hook/main.ts")],
    outfile: path.join(SCRIPTS_DIR, "router-hook.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: true,
    banner: { js: NODE_ESM_BANNER },
  });

  await esbuild.build({
    entryPoints: [path.join(ROOT, "src/proxy/server.ts")],
    outfile: path.join(SCRIPTS_DIR, "router-proxy.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    minify: true,
    banner: { js: NODE_ESM_BANNER },
  });
}

async function buildSingleFileHtml({ htmlPath, cssPath, tsPath, outPath }) {
  const htmlTemplate = fs.readFileSync(htmlPath, "utf8");
  const cssRaw = fs.readFileSync(cssPath, "utf8");

  const cssRes = await esbuild.transform(cssRaw, {
    loader: "css",
    minify: true,
  });

  const jsRes = await esbuild.build({
    entryPoints: [tsPath],
    bundle: true,
    write: false,
    platform: "browser",
    target: "es2022",
    format: "iife",
    minify: true,
  });

  const jsCode = jsRes.outputFiles?.[0]?.text ?? "";
  // Escape </script> sequences safely inside inline script
  const safeJs = jsCode.replace(/<\/script/gi, "<\\/script");

  const finalHtml = htmlTemplate
    .replace("<!-- INLINE_CSS -->", () => `<style>${cssRes.code}</style>`)
    .replace("<!-- INLINE_JS -->", () => `<script>${safeJs}</script>`);

  fs.writeFileSync(outPath, finalHtml, "utf8");
}

async function main() {
  await buildNodeBundles();

  await buildSingleFileHtml({
    htmlPath: path.join(ROOT, "src/ui/studio/index.html"),
    cssPath: path.join(ROOT, "src/ui/studio/styles.css"),
    tsPath: path.join(ROOT, "src/ui/studio/app.ts"),
    outPath: path.join(ASSETS_DIR, "router-app.html"),
  });

  await buildSingleFileHtml({
    htmlPath: path.join(ROOT, "src/ui/card/index.html"),
    cssPath: path.join(ROOT, "src/ui/card/styles.css"),
    tsPath: path.join(ROOT, "src/ui/card/card.ts"),
    outPath: path.join(ASSETS_DIR, "router-card.html"),
  });

  for (const rel of [
    "scripts/mcp-server.mjs",
    "scripts/router-hook.mjs",
    "scripts/router-proxy.mjs",
    "assets/router-app.html",
    "assets/router-card.html",
  ]) {
    const sizeKb = (fs.statSync(path.join(ROOT, rel)).size / 1024).toFixed(1);
    console.log(`Built ${rel} (${sizeKb} KB)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
