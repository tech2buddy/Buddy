import { readdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const projectRoot = process.cwd();
const envFile = resolve(projectRoot, '.env.local');

const browserScripts = (await readdir(resolve(projectRoot, 'dist'))).filter(file => file.endsWith('.js'));
for (const file of browserScripts) {
  const result = spawnSync(process.execPath, ['--check', resolve(projectRoot, 'dist', file)], { encoding: 'utf8' });
  if (result.status !== 0) {
    console.error(`JavaScript syntax check failed for dist/${file}.`);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exit(result.status || 1);
  }
}

// Legal disclosures: the production site must not go live with unfilled legal placeholders.
const pagesWithPlaceholders = [];
for (const file of (await readdir(resolve(projectRoot, 'dist'))).filter(name => name.endsWith('.html'))) {
  const count = ((await readFile(resolve(projectRoot, 'dist', file), 'utf8')).match(/data-legal-placeholder/g) || []).length;
  if (count) pagesWithPlaceholders.push(`dist/${file} (${count})`);
}
if (pagesWithPlaceholders.length) {
  // Set BUDDY_REQUIRE_LEGAL=true in Vercel to block builds until the legal text is approved.
  const blockBuild = process.env.BUDDY_REQUIRE_LEGAL === 'true';
  console[blockBuild ? 'error' : 'warn'](`Unfilled legal placeholders: ${pagesWithPlaceholders.join(', ')}.`);
  if (blockBuild) {
    console.error('Build blocked: complete and approve the privacy policy, terms and footer disclosures first.');
    process.exit(1);
  }
}

try {
  const contents = await readFile(envFile, 'utf8');
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    const value = match[2].replace(/^(["'])(.*)\1$/, '$2');
    process.env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const supabaseUrl = process.env.BUDDY_SUPABASE_URL;
const publishableKey = process.env.BUDDY_SUPABASE_PUBLISHABLE_KEY;

if (!supabaseUrl || !publishableKey) {
  console.error('Build needs BUDDY_SUPABASE_URL and BUDDY_SUPABASE_PUBLISHABLE_KEY.');
  console.error('Set them in Vercel Project Settings or in a local .env.local file.');
  process.exit(1);
}

let parsedUrl;
try {
  parsedUrl = new URL(supabaseUrl);
} catch {
  console.error('BUDDY_SUPABASE_URL must be a valid HTTPS URL.');
  process.exit(1);
}

if (parsedUrl.protocol !== 'https:') {
  console.error('BUDDY_SUPABASE_URL must use HTTPS.');
  process.exit(1);
}

if (!publishableKey.startsWith('sb_publishable_')) {
  console.error('Use the Supabase publishable key only. Never use a secret or service-role key in the browser.');
  process.exit(1);
}

const runtimeConfig = {
  supabaseUrl: parsedUrl.origin,
  supabasePublishableKey: publishableKey
};

await writeFile(
  resolve(projectRoot, 'dist/runtime-config.js'),
  `window.BuddyConfig = Object.freeze(${JSON.stringify(runtimeConfig)});\n`,
  'utf8'
);

console.log(`Buddy Loans static site is ready in dist/ (${browserScripts.length} JavaScript files checked).`);
