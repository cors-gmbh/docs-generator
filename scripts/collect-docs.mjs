#!/usr/bin/env node
// Collects the documentation of every bundle listed in bundles.json into docs/<slug>/.
//
// For each bundle the repository is fetched at its branch into tmp/<repo>, then
//   README.md                 -> docs/<slug>/index.md (banner stripped, title + license notice added)
//   docs/**                   -> docs/<slug>/**       (minus "exclude", minus *.de.md, *.en.md -> *.md)
//   "include" entries         -> docs/<slug>/<to>     (extra repo files such as SETUP.md)
//   CHANGELOG.md              -> docs/<slug>/changelog.md
// Sections named in "stripSections" (global and per bundle, e.g. "Development") are removed.
// and every relative link is rewritten so it works on the docs site (see rewriteUrl()).
//
// Fetching:
//   DOCS_GENERATOR_ACCESS_TOKEN set (CI) -> git clone over HTTPS with that token
//   otherwise (local)                    -> gh repo clone (uses your gh login)
//   in CI (CI / WORKERS_CI set) without the token the script stops with an error.
//
// Bundles with "enabled": false in bundles.json are skipped.
//
// Usage: node scripts/collect-docs.mjs [--skip-fetch] [--only slug,slug] [--allow-missing]

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG = JSON.parse(fs.readFileSync(path.join(ROOT, 'bundles.json'), 'utf8'));
const TMP_DIR = path.join(ROOT, 'tmp');
const DOCS_DIR = path.join(ROOT, 'docs');
const STATIC_DIR = path.join(ROOT, 'generated-static');
const STATIC_PREFIX = 'bundle-assets';

const args = process.argv.slice(2);
const SKIP_FETCH = args.includes('--skip-fetch');
const ALLOW_MISSING = args.includes('--allow-missing');
const onlyIndex = args.indexOf('--only');
const ONLY = onlyIndex >= 0 ? args[onlyIndex + 1].split(',').map((s) => s.trim()) : null;

const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif)$/i;
const BANNER_LINE = /^\s*\[!\[[^\]]*\]\([^)]*cors-banner[^)]*\)\]\([^)]*\)\s*$/;

const warnings = [];
const warn = (bundle, msg) => {
  warnings.push(`[${bundle.slug}] ${msg}`);
};

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

async function fetchRepo(bundle) {
  const target = path.join(TMP_DIR, bundle.repo);
  const branch = bundle.branch || CONFIG.branch;
  if (SKIP_FETCH && fs.existsSync(target)) {
    return target;
  }
  fs.rmSync(target, { recursive: true, force: true });
  const fullName = `${CONFIG.organization}/${bundle.repo}`;
  const token = process.env.DOCS_GENERATOR_ACCESS_TOKEN;
  if (token) {
    // Same mechanism actions/checkout uses: the token travels in a header, never in the URL.
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    await execFileAsync('git', [
      '-c', `http.https://github.com/.extraheader=AUTHORIZATION: basic ${basic}`,
      'clone', '--quiet', '--depth', '1', '--branch', branch,
      `https://github.com/${fullName}.git`, target,
    ]);
  } else if (process.env.CI || process.env.WORKERS_CI) {
    throw new Error(
      'DOCS_GENERATOR_ACCESS_TOKEN is not set. In Cloudflare Workers Builds add it under ' +
        'Settings → Builds → Variables and secrets (GitHub token with Contents: read on the bundle repositories).',
    );
  } else {
    await execFileAsync('gh', ['repo', 'clone', fullName, target, '--', '--quiet', '--depth', '1', '--branch', branch]);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Planning: which repo file ends up where
// ---------------------------------------------------------------------------

function walk(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walk(abs, base));
    } else if (entry.isFile()) {
      out.push(path.relative(base, abs).split(path.sep).join('/'));
    }
  }
  return out;
}

function globToRegExp(glob) {
  const escaped = glob
    .split('**').map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*'))
    .join('.*');
  return new RegExp(`^${escaped}$`);
}

/**
 * Builds the file plan of a bundle: a map of repo path -> { out, kind } where
 * out is the path below docs/<slug>/ and kind is 'page' or 'asset'.
 */
function planBundle(bundle, repoDir) {
  const plan = new Map();
  const excluded = [];
  const skippedTranslations = [];
  const excludes = (bundle.exclude || []).map(globToRegExp);

  if (!fs.existsSync(path.join(repoDir, 'README.md'))) {
    throw new Error(`${bundle.repo} has no README.md`);
  }
  plan.set('README.md', { out: 'index.md', kind: 'page', isIndex: true });

  const docsDir = path.join(repoDir, 'docs');
  if (fs.existsSync(docsDir)) {
    for (const rel of walk(docsDir)) {
      if (excludes.some((re) => re.test(rel))) {
        excluded.push(`docs/${rel}`);
        continue;
      }
      if (/\.de\.md$/i.test(rel)) {
        skippedTranslations.push(`docs/${rel}`);
        continue;
      }
      let out = rel;
      if (/\.md$/i.test(rel)) {
        out = out.replace(/\.en\.md$/i, '.md');
        // docs/README.md or docs/index.md would collide with the bundle's index page.
        if (/^(readme|index)\.md$/i.test(out)) {
          out = 'overview.md';
        }
        plan.set(`docs/${rel}`, { out, kind: 'page' });
      } else if (/\.mdx$/i.test(rel)) {
        plan.set(`docs/${rel}`, { out, kind: 'page' });
      } else {
        plan.set(`docs/${rel}`, { out, kind: 'asset' });
      }
    }
  }

  for (const include of bundle.include || []) {
    if (!fs.existsSync(path.join(repoDir, include.from))) {
      warn(bundle, `include "${include.from}" does not exist in the repository, skipped`);
      continue;
    }
    plan.set(include.from, { out: include.to, kind: 'page' });
  }

  if (fs.existsSync(path.join(repoDir, 'CHANGELOG.md'))) {
    plan.set('CHANGELOG.md', { out: 'changelog.md', kind: 'page' }); // sorted last by docusaurus.config.js
  }

  // Two sources mapped onto the same output path is a configuration error.
  const seen = new Map();
  for (const [from, entry] of plan) {
    const key = entry.out.toLowerCase();
    if (seen.has(key)) {
      throw new Error(`${bundle.slug}: "${from}" and "${seen.get(key)}" both map to ${entry.out}`);
    }
    seen.set(key, from);
  }

  return { plan, excluded, skippedTranslations };
}

// ---------------------------------------------------------------------------
// Link rewriting
// ---------------------------------------------------------------------------

const posix = path.posix;

function splitUrl(url) {
  const m = url.match(/^([^#?]*)([?#].*)?$/);
  return { pathname: m[1], suffix: m[2] || '' };
}

function relativeLink(fromOut, toOut) {
  let rel = posix.relative(posix.dirname(fromOut), toOut);
  if (!rel.startsWith('.')) {
    rel = `./${rel}`;
  }
  return rel;
}

function githubUrl(bundle, repoPath, isDir) {
  const branch = bundle.branch || CONFIG.branch;
  return `https://github.com/${CONFIG.organization}/${bundle.repo}/${isDir ? 'tree' : 'blob'}/${branch}/${repoPath}`;
}

/**
 * Decides what a link or image URL becomes. Returns
 *   { url }        rewritten (or unchanged) URL
 *   { text: true } drop the link, keep its text (target is not reachable for readers)
 */
function rewriteUrl(ctx, rawUrl, { isImage = false, isHtmlImage = false } = {}) {
  const { bundle, repoDir, sourcePath, outPath, plans, bundlesByRepo } = ctx;
  const url = rawUrl.trim();

  // Links to repositories of other (or this) bundle on GitHub.
  const gh = url.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/(blob|tree)\/[^/]+\/([^#?]*))?\/?([#?].*)?$/i);
  if (gh && gh[1].toLowerCase() === CONFIG.organization.toLowerCase() && bundlesByRepo.has(gh[2])) {
    const target = bundlesByRepo.get(gh[2]);
    const targetPath = gh[4] ? decodeURIComponent(gh[4]).replace(/\/$/, '') : '';
    const suffix = gh[5] || '';
    const targetEntry = targetPath === '' ? { out: 'index.md' } : plans.get(target.slug)?.plan.get(targetPath);
    const isSelfRoot = target.slug === bundle.slug && targetPath === '';
    if (targetEntry && targetEntry.kind !== 'asset' && !isSelfRoot && plans.has(target.slug)) {
      return { url: relativeLink(`${bundle.slug}/${outPath}`, `${target.slug}/${targetEntry.out}`) + suffix };
    }
    return target.visibility === 'public' ? { url } : { text: true };
  }

  // In-page link to a section that stripSections removed.
  if (url.startsWith('#') && ctx.removedAnchors?.has(decodeURIComponent(url.slice(1)).toLowerCase())) {
    return { text: true };
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(url) || url.startsWith('//') || url.startsWith('#') || url === '') {
    return { url };
  }

  const { pathname, suffix } = splitUrl(url);
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    decoded = pathname;
  }

  // Resolve like GitHub does: relative to the file, "/..." relative to the repository root.
  const candidates = [];
  if (decoded.startsWith('/')) {
    candidates.push(posix.normalize(decoded.slice(1)));
  } else {
    candidates.push(posix.normalize(posix.join(posix.dirname(sourcePath), decoded)));
    // Common slip: docs pages linking "docs/images/x.png" as if they were the README.
    candidates.push(posix.normalize(decoded));
  }
  const repoPath = candidates
    .map((c) => c.replace(/\/$/, ''))
    .find((c) => !c.startsWith('..') && fs.existsSync(path.join(repoDir, c)));

  if (repoPath === undefined) {
    warn(ctx.bundle, `${sourcePath}: link target "${rawUrl}" does not exist, link removed`);
    return { text: true };
  }

  const isDir = fs.statSync(path.join(repoDir, repoPath)).isDirectory();
  const plan = plans.get(bundle.slug).plan;
  const entry = plan.get(repoPath);

  if (isHtmlImage) {
    // Raw HTML is not run through Docusaurus' asset pipeline: serve it as a static file instead.
    const staticRel = `${STATIC_PREFIX}/${bundle.slug}/${entry ? entry.out : `_repo/${repoPath}`}`;
    copyFile(path.join(repoDir, repoPath), path.join(STATIC_DIR, staticRel));
    return { url: `/${staticRel}` };
  }

  if (entry) {
    return { url: relativeLink(outPath, entry.out) + suffix };
  }

  if (!isDir && (isImage || IMAGE_EXT.test(repoPath))) {
    // An image outside docs/ (for example in assets/): copy it along.
    const out = `_repo/${repoPath}`;
    plan.set(repoPath, { out, kind: 'asset' });
    copyFile(path.join(repoDir, repoPath), path.join(DOCS_DIR, bundle.slug, out));
    return { url: relativeLink(outPath, out) + suffix };
  }

  // Repository file that is not part of the docs (LICENSE, src/, excluded dev notes, …).
  if (bundle.visibility === 'public') {
    return { url: githubUrl(bundle, repoPath, isDir) + suffix };
  }
  return { text: true };
}

function copyFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

// Inline links/images: [text](url "title") with one level of nested brackets in the text.
const LINK_RE = /(!?)\[((?:[^[\]]|\[[^[\]]*\])*)\]\(\s*(<[^>]*>|[^)\s]+)(\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const IMAGE_RE = /!\[([^[\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const HTML_IMG_RE = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi;
const REF_DEF_RE = /^(\s{0,3}\[[^\]]+\]:\s*)(<[^>]*>|\S+)(.*)$/;

function rewriteLinksInText(ctx, text) {
  const handle = (match, bang, label, rawTarget, title) => {
    const target = rawTarget.startsWith('<') ? rawTarget.slice(1, -1) : rawTarget;
    const result = rewriteUrl(ctx, target, { isImage: bang === '!' });
    // Unreachable target: keep the link text (or the image's alt text).
    return result.text ? label : `${bang}[${label}](${result.url}${title || ''})`;
  };
  // Images first, so a badge "[![img](src)](href)" gets both parts handled.
  let out = text.replace(IMAGE_RE, (m, label, target, title) => handle(m, '!', label, target, title));
  out = out.replace(LINK_RE, (m, bang, label, target, title) => (bang === '!' ? m : handle(m, bang, label, target, title)));
  out = out.replace(HTML_IMG_RE, (m, prefix, quote, src) => {
    const result = rewriteUrl(ctx, src, { isImage: true, isHtmlImage: true });
    return result.text ? m : `${prefix}${quote}${result.url}${quote}`;
  });
  return out;
}

/**
 * Applies fn to a line with its inline code spans masked, so code is never rewritten
 * while links whose text contains code ("[`LICENSE`](LICENSE)") are still found.
 */
function mapOutsideCodeSpans(line, fn) {
  const spans = [];
  const masked = line.replace(/(`+)[^`]*?\1/g, (span) => {
    spans.push(span);
    return `\u0001${spans.length - 1}\u0001`;
  });
  return fn(masked).replace(/\u0001(\d+)\u0001/g, (m, i) => spans[Number(i)]);
}

/** Applies fn to the prose of a markdown document, leaving fenced code blocks alone. */
function mapProse(markdown, fn) {
  const lines = markdown.split('\n');
  let fence = null;
  return lines.map((line) => {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1]) {
        fence = null;
      }
      return line;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      return line;
    }
    return fn(line);
  }).join('\n');
}

// ---------------------------------------------------------------------------
// Page transformation
// ---------------------------------------------------------------------------

const ALERT_TYPES = { NOTE: 'note', TIP: 'tip', IMPORTANT: 'info', WARNING: 'warning', CAUTION: 'danger' };

/** GitHub alerts ("> [!NOTE]") -> Docusaurus admonitions. */
function convertAlerts(markdown) {
  const lines = markdown.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
    if (!m) {
      out.push(lines[i]);
      continue;
    }
    out.push(`:::${ALERT_TYPES[m[1].toUpperCase()]}`);
    while (i + 1 < lines.length && /^>/.test(lines[i + 1])) {
      i++;
      out.push(lines[i].replace(/^>\s?/, ''));
    }
    out.push(':::');
  }
  return out.join('\n');
}

/** Removes links to German translations, which are not published (English only for now). */
function dropTranslationLinks(markdown) {
  const DROP = '\u0000drop-line';
  return mapProse(markdown, (line) => {
    // A language switcher line such as "[Deutsch](concept.de.md) · English".
    if (/^\s*\[[^\]]+\]\([^)]*\.de\.md\)\s*·\s*\S+\s*$/.test(line)) {
      return DROP;
    }
    return mapOutsideCodeSpans(line, (part) => part
      .replace(/\s*\(\[[^\]]*\]\([^)]*\.de\.md\)\)/g, '')
      .replace(/\s*\/\s*\[[^\]]*\]\([^)]*\.de\.md\)/g, ''));
  }).split('\n').filter((line) => line !== DROP).join('\n');
}

/**
 * Removes sections whose heading matches one of the names (case-insensitive, leading numbering ignored),
 * from the heading up to the next heading of the same or a higher level. Used for "Development" sections
 * that only describe the repository's own dev harness.
 */
function stripSections(markdown, names, removedAnchors = new Set()) {
  if (!names.length) return markdown;
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const lines = markdown.split('\n');
  const out = [];
  let fence = null;
  let skipLevel = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    let heading = null;
    if (fence) {
      if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length && line.trim() === fenceMatch[1]) fence = null;
    } else if (fenceMatch) {
      fence = fenceMatch[1];
    } else {
      const atx = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (atx) heading = { level: atx[1].length, text: atx[2] };
      else if (line.trim() !== '' && i + 1 < lines.length && /^\s*(={3,}|-{3,})\s*$/.test(lines[i + 1]) && !/^\s*[-*>|]/.test(line)) {
        heading = { level: lines[i + 1].trim()[0] === '=' ? 1 : 2, text: line.trim() };
      }
    }
    if (heading && skipLevel && heading.level <= skipLevel) skipLevel = 0;
    if (heading && !skipLevel && wanted.has(heading.text.replace(/^\d+[.)]?\s*/, '').toLowerCase())) skipLevel = heading.level;
    if (skipLevel && heading) removedAnchors.add(slugify(heading.text));
    if (!skipLevel) out.push(line);
  }
  return out.join('\n');
}

/** Approximation of the heading ids Docusaurus generates (github-slugger). */
function slugify(text) {
  return text.toLowerCase().replace(/[`*_~]/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
}

function stripFrontMatter(markdown) {
  const m = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  return m ? { frontMatter: m[1], body: markdown.slice(m[0].length) } : { frontMatter: '', body: markdown };
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

function licenseNotice(bundle) {
  const pkg = bundle.composer ? `Composer package: \`${bundle.composer}\`. ` : '';
  if (bundle.category === 'commercial') {
    const product = bundle.website ? ` Product page: [${bundle.website.replace(/^https?:\/\//, '')}](${bundle.website}).` : '';
    return [
      ':::info[Commercial extension]',
      `${pkg}This is a commercial extension by CORS GmbH, licensed under the CORS License. Using it requires a license.`,
      `For licensing, visit [www.cors.gmbh](https://www.cors.gmbh) or contact [office@cors.gmbh](mailto:office@cors.gmbh).${product}`,
      ':::',
    ].join('\n');
  }
  const source = bundle.visibility === 'public'
    ? ` Source code on [GitHub](https://github.com/${CONFIG.organization}/${bundle.repo}).`
    : '';
  return [':::tip[Open source]', `${pkg}Released under the MIT license.${source}`, ':::'].join('\n');
}

/** README -> bundle index page: drop the banner and the repo title, add our title and the notice. */
function transformIndex(bundle, markdown) {
  const lines = markdown.split('\n');
  let i = 0;
  const skipBlank = () => {
    while (i < lines.length && lines[i].trim() === '') i++;
  };
  skipBlank();
  while (i < lines.length && BANNER_LINE.test(lines[i])) {
    i++;
    skipBlank();
  }
  if (i < lines.length && /^#\s+/.test(lines[i])) {
    i++; // ATX title
  } else if (i + 1 < lines.length && lines[i].trim() !== '' && /^\s*(-{3,}|={3,})\s*$/.test(lines[i + 1])) {
    i += 2; // setext title ("CORS Adminer Bundle\n--------")
  }
  const rest = lines.slice(i).join('\n').replace(/^\s+/, '');
  const frontMatter = [
    '---',
    `title: ${yamlString(bundle.name)}`,
    `description: ${yamlString(bundle.description)}`,
    `sidebar_label: ${yamlString(bundle.name)}`,
    '---',
  ].join('\n');
  return `${frontMatter}\n\n# ${bundle.name}\n\n${licenseNotice(bundle)}\n\n${rest}`;
}

function transformPage(ctx, markdown, entry) {
  let { frontMatter, body } = stripFrontMatter(markdown.replace(/\r\n/g, '\n'));
  ctx.removedAnchors = new Set();
  body = stripSections(body, [...(CONFIG.stripSections || []), ...(ctx.bundle.stripSections || [])], ctx.removedAnchors);
  body = dropTranslationLinks(body);
  body = convertAlerts(body);
  body = mapProse(body, (line) => {
    const ref = line.match(REF_DEF_RE);
    if (ref) {
      const target = ref[2].startsWith('<') ? ref[2].slice(1, -1) : ref[2];
      const result = rewriteUrl(ctx, target);
      return result.text ? line : `${ref[1]}${result.url}${ref[3]}`;
    }
    return mapOutsideCodeSpans(line, (part) => rewriteLinksInText(ctx, part));
  });
  if (entry.isIndex) {
    return transformIndex(ctx.bundle, body);
  }
  return frontMatter ? `---\n${frontMatter}\n---\n\n${body}` : body;
}

function titleCase(name) {
  return name.replace(/^\d+[-_]/, '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const enabled = CONFIG.bundles.filter((b) => b.enabled !== false);
  const bundles = enabled.filter((b) => !ONLY || ONLY.includes(b.slug));
  if (ONLY && bundles.length !== ONLY.length) {
    throw new Error(`--only: unknown or disabled slug in ${ONLY.join(',')}`);
  }
  // Disabled bundles are not on the site, so links to them are treated like any other repository.
  const bundlesByRepo = new Map(enabled.map((b) => [b.repo, b]));

  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.rmSync(DOCS_DIR, { recursive: true, force: true });
  fs.rmSync(STATIC_DIR, { recursive: true, force: true });
  fs.mkdirSync(DOCS_DIR, { recursive: true });
  fs.mkdirSync(STATIC_DIR, { recursive: true });

  console.log(`Fetching ${bundles.length} repositories (${SKIP_FETCH ? 'reusing existing clones' : 'fresh clones'}) …`);
  // Fetch everything before failing, so one run names every repository the token cannot read.
  const failures = [];
  const fetched = await Promise.all(bundles.map(async (bundle) => {
    try {
      return { bundle, repoDir: await fetchRepo(bundle) };
    } catch (error) {
      const msg = `cannot fetch ${CONFIG.organization}/${bundle.repo}@${bundle.branch || CONFIG.branch}: ${(error.stderr || error.message).trim()}`;
      if (!ALLOW_MISSING) {
        failures.push(msg);
        return null;
      }
      warn(bundle, `${msg} (skipped)`);
      return null;
    }
  }));
  if (failures.length) {
    throw new Error(
      `${failures.length} of ${bundles.length} repositories could not be fetched ` +
        '(with a fine-grained token, "Write access to repository not granted" means the repository is not selected):\n' +
        failures.map((f) => `  - ${f}`).join('\n'),
    );
  }

  // Phase 1: plans for every bundle, so cross-bundle links can be resolved.
  const plans = new Map();
  for (const item of fetched.filter(Boolean)) {
    plans.set(item.bundle.slug, { ...planBundle(item.bundle, item.repoDir), repoDir: item.repoDir });
  }

  // Phase 2: copy assets and write the transformed pages.
  const summary = [];
  for (const item of fetched.filter(Boolean)) {
    const { bundle, repoDir } = item;
    const { plan, excluded, skippedTranslations } = plans.get(bundle.slug);
    const bundleDir = path.join(DOCS_DIR, bundle.slug);
    let pages = 0;
    for (const [from, entry] of [...plan]) {
      const src = path.join(repoDir, from);
      const dest = path.join(bundleDir, entry.out);
      if (entry.kind === 'asset') {
        copyFile(src, dest);
        continue;
      }
      const ctx = { bundle, repoDir, sourcePath: from, outPath: entry.out, plans, bundlesByRepo };
      const content = transformPage(ctx, fs.readFileSync(src, 'utf8'), entry);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content.endsWith('\n') ? content : `${content}\n`);
      pages++;
    }

    // Readable sidebar labels for sub folders ("import" -> "Import").
    for (const entry of plan.values()) {
      let dir = posix.dirname(entry.out);
      while (entry.kind === 'page' && dir !== '.') {
        const categoryFile = path.join(bundleDir, dir, '_category_.json');
        if (!fs.existsSync(categoryFile)) {
          fs.writeFileSync(categoryFile, `${JSON.stringify({ label: titleCase(posix.basename(dir)) }, null, 2)}\n`);
        }
        dir = posix.dirname(dir);
      }
    }

    summary.push({ slug: bundle.slug, pages, excluded, skippedTranslations });
  }

  console.log('\nCollected:');
  for (const s of summary) {
    const extra = [
      s.pages === 1 ? 'README only' : `${s.pages} pages`,
      s.excluded.length ? `excluded: ${s.excluded.join(', ')}` : '',
      s.skippedTranslations.length ? `skipped German: ${s.skippedTranslations.join(', ')}` : '',
    ].filter(Boolean).join(' | ');
    console.log(`  ${s.slug.padEnd(34)} ${extra}`);
  }
  if (warnings.length) {
    console.log(`\n${warnings.length} warning(s):`);
    for (const w of warnings) console.log(`  ${w}`);
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});
