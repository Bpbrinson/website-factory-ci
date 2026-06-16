#!/usr/bin/env node
/**
 * build-site.js — precompile a Brinovax client site for production.
 *
 * The authoring/dev pattern is "no build step": index.html loads
 * @babel/standalone (~3 MB) and transpiles index.jsx in the browser on every
 * visit. Great for local editing, bad for production — it tanks Largest
 * Contentful Paint / Core Web Vitals and ships a megabyte of transpiler to
 * every visitor.
 *
 * This tool produces the production version WITHOUT changing the authoring
 * pattern. For each *.html in the website dir that loads a `type="text/babel"`
 * JSX file, it:
 *   1. transpiles the JSX with esbuild (offline, minified) → a plain .js file,
 *   2. removes the @babel/standalone <script> tag,
 *   3. rewrites the `type="text/babel"` tag to load the compiled .js directly,
 *   4. deletes the now-unused .jsx source so it isn't served.
 *
 * The committed source files are untouched — this only rewrites the working
 * copy in CI before the S3 sync. Local dev still uses the Babel CDN flow.
 *
 * Usage:  node build-site.js <website-dir>
 * Env:    SITE_BASE_URL (optional) — canonical https origin; when set, a
 *         sitemap.xml + robots.txt Sitemap line are generated for the site.
 *
 * Requires esbuild (CI installs it on the fly via `npx`, or `npm i` locally).
 */

const fs = require('fs');
const path = require('path');

let esbuild;
try {
  esbuild = require('esbuild');
} catch (_err) {
  console.error('  ✗ esbuild not found. In CI run `npx esbuild` first, or locally: npm install esbuild');
  process.exit(1);
}

const websiteDir = process.argv[2];
if (!websiteDir) {
  console.error('  Usage: node build-site.js <website-dir>');
  process.exit(1);
}
if (!fs.existsSync(websiteDir) || !fs.statSync(websiteDir).isDirectory()) {
  console.error(`  ✗ Not a directory: ${websiteDir}`);
  process.exit(1);
}

// Match a `type="text/babel"` script tag (attribute order-tolerant) and capture
// the .jsx src. Also used to strip the @babel/standalone loader.
const BABEL_SCRIPT_RE = /<script\b[^>]*\btype=["']text\/babel["'][^>]*><\/script>/gi;
const BABEL_CDN_RE = /\n?\s*<script\b[^>]*\bsrc=["'][^"']*babel(?:-standalone|\/standalone)?[^"']*["'][^>]*><\/script>/gi;

function srcFromScript(tag) {
  const m = tag.match(/\bsrc=["']([^"']+\.jsx)["']/i);
  return m ? m[1] : null;
}

function compileJsx(jsxPath) {
  const source = fs.readFileSync(jsxPath, 'utf8');
  const result = esbuild.transformSync(source, {
    loader: 'jsx',
    jsx: 'transform',
    jsxFactory: 'React.createElement',
    jsxFragment: 'React.Fragment',
    minify: true,
    target: 'es2018',
    legalComments: 'none',
  });
  return result.code;
}

const htmlFiles = fs.readdirSync(websiteDir).filter((f) => /\.html?$/i.test(f));
let compiledCount = 0;
const compiledJsxAbs = new Set();

for (const htmlFile of htmlFiles) {
  const htmlPath = path.join(websiteDir, htmlFile);
  let html = fs.readFileSync(htmlPath, 'utf8');
  const babelTags = html.match(BABEL_SCRIPT_RE) || [];

  let changed = false;
  for (const tag of babelTags) {
    const jsxSrc = srcFromScript(tag);
    if (!jsxSrc) continue;
    const jsxPath = path.join(websiteDir, jsxSrc);
    if (!fs.existsSync(jsxPath)) {
      console.warn(`  ⚠ ${htmlFile} references ${jsxSrc} but it does not exist — leaving as-is`);
      continue;
    }
    const jsName = jsxSrc.replace(/\.jsx$/i, '.js');
    fs.writeFileSync(path.join(websiteDir, jsName), compileJsx(jsxPath), 'utf8');
    compiledJsxAbs.add(jsxPath);

    // Swap the babel tag for a plain (deferred) script load of the compiled file.
    const compiledTag = `<script src="${jsName}" defer></script>`;
    html = html.replace(tag, compiledTag);
    changed = true;
    compiledCount += 1;
    console.log(`  ✓ ${htmlFile}: ${jsxSrc} → ${jsName} (precompiled)`);
  }

  if (changed) {
    // Drop the @babel/standalone CDN loader — no longer needed in production.
    html = html.replace(BABEL_CDN_RE, '');
    fs.writeFileSync(htmlPath, html, 'utf8');
  }
}

// Remove the .jsx sources so they aren't synced/served in production.
for (const jsxPath of compiledJsxAbs) {
  try { fs.unlinkSync(jsxPath); } catch (_err) { /* best effort */ }
}

// ── Optional sitemap.xml + robots Sitemap line ──────────────────────────────
const baseUrl = (process.env.SITE_BASE_URL || '').trim().replace(/\/+$/, '');
if (baseUrl) {
  // Fill canonical + og:url on every page from the real origin (dev = CloudFront
  // domain, prod = custom domain). These can't be known until deploy time.
  const pageUrl = (file) => (file.toLowerCase() === 'index.html' ? `${baseUrl}/` : `${baseUrl}/${file}`);
  for (const htmlFile of fs.readdirSync(websiteDir).filter((f) => /\.html$/i.test(f))) {
    const p = path.join(websiteDir, htmlFile);
    let h = fs.readFileSync(p, 'utf8');
    const url = pageUrl(htmlFile);
    h = h.replace(/(<link\s+rel=["']canonical["']\s+href=)["'][^"']*["']/i, `$1"${url}"`);
    h = h.replace(/(<meta\s+property=["']og:url["']\s+content=)["'][^"']*["']/i, `$1"${url}"`);
    fs.writeFileSync(p, h, 'utf8');
  }
  console.log(`  ✓ canonical + og:url set to ${baseUrl}`);

  const pages = fs.readdirSync(websiteDir)
    .filter((f) => /\.html$/i.test(f))
    // dashboard/login are app pages, not public marketing pages — keep them out of the sitemap
    .filter((f) => !/^(dashboard|login)\.html$/i.test(f));

  const urls = pages.map((f) => {
    const loc = f.toLowerCase() === 'index.html' ? `${baseUrl}/` : `${baseUrl}/${f}`;
    return `  <url><loc>${loc}</loc></url>`;
  }).join('\n');

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  fs.writeFileSync(path.join(websiteDir, 'sitemap.xml'), sitemap, 'utf8');
  console.log(`  ✓ sitemap.xml (${pages.length} page${pages.length === 1 ? '' : 's'}, base ${baseUrl})`);

  // Ensure robots.txt points at the sitemap.
  const robotsPath = path.join(websiteDir, 'robots.txt');
  let robots = fs.existsSync(robotsPath) ? fs.readFileSync(robotsPath, 'utf8') : 'User-agent: *\nAllow: /\n';
  robots = robots.replace(/^\s*Sitemap:.*$/gim, '').trimEnd();
  robots += `\nSitemap: ${baseUrl}/sitemap.xml\n`;
  fs.writeFileSync(robotsPath, robots, 'utf8');
  console.log('  ✓ robots.txt Sitemap line set');
} else {
  console.log('  • SITE_BASE_URL not set — skipping sitemap.xml (set it per client to enable)');
}

if (compiledCount === 0) {
  console.log('  • No type="text/babel" scripts found — nothing to precompile.');
}
console.log(`\n  Build complete: ${compiledCount} bundle(s) precompiled.`);
