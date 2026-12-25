import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const syncScript = join(ROOT, 'scripts', 'sync-skill-catalog.mjs');
const zhNum = (n) => (n >= 1 && n <= 9 ? '零一二三四五六七八九'[n] : String(n));

function loadRegistry() {
  return JSON.parse(readFileSync(join(ROOT, 'skills.registry.json'), 'utf8'));
}

test('registry entries are unique and match skills/ directories one-to-one', () => {
  const reg = loadRegistry();
  const names = reg.entries.map((e) => e.name);
  assert.equal(new Set(names).size, names.length, 'duplicate entry names in registry');
  const dirs = readdirSync(join(ROOT, 'skills'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  assert.deepEqual([...names].sort(), dirs, 'skills/ dirs must equal registry entries');
  for (const e of reg.entries) {
    assert.ok(e.zh && e.en, 'entry ' + e.name + ' needs zh/en metadata');
    assert.ok(e.zh.menuLabel && e.zh.prompt && e.zh.deliverables, 'entry ' + e.name + ' incomplete zh fields');
    assert.ok(e.en.menu && e.en.deliverables, 'entry ' + e.name + ' incomplete en fields');
    assert.ok(e.site && e.site.title && e.site.description && e.site.color && e.site.readmeAnchor, 'entry ' + e.name + ' incomplete site fields');
    assert.ok(['cyan', 'violet', 'gold', 'pink', 'blue'].includes(e.site.color), 'entry ' + e.name + ' invalid site color');
    assert.ok(e.zh.prompt.startsWith('用 /' + e.name), 'prompt must start with 用 /name');
  }
});

const PLUGIN_PATHS = [
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.trae-plugin/plugin.json',
  '.opencode-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
  '.zcode-plugin/plugin.json',
];
const EXTENSION_NAMESPACE = 'com.github.hisn00w.asu-skills';

test('all *-plugin/plugin.json are byte-identical Agent Plugins manifests', () => {
  const reg = loadRegistry();
  const texts = PLUGIN_PATHS.map((rel) => readFileSync(join(ROOT, rel), 'utf8'));
  assert.equal(new Set(texts).size, 1, 'plugin manifests must be byte-identical');

  const manifest = JSON.parse(texts[0]);
  assert.equal(manifest.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  assert.match(manifest.name, /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/);
  assert.deepEqual(
    Object.keys(manifest).sort(),
    ['$schema', 'author', 'description', 'extensions', 'homepage', 'keywords', 'license', 'name', 'repository', 'version'].sort(),
  );
  assert.deepEqual(manifest.author, reg.author);
  assert.equal(manifest.description, reg.description);
  assert.equal(manifest.version, JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version);

  const extension = manifest.extensions[EXTENSION_NAMESPACE];
  assert.ok(extension, 'missing shared extension namespace');
  assert.equal(extension.displayName, reg.displayName);
  assert.equal(extension.developerName, reg.developerName);
  assert.equal(extension.category, reg.category);
  assert.deepEqual(extension.capabilities, reg.capabilities);
  assert.deepEqual(extension.defaultPrompt, reg.entries.map((entry) => entry.zh.prompt));
  assert.equal(extension.brandColor, reg.brandColor);
  assert.equal(extension.composerIcon, reg.composerIcon);
  assert.equal(extension.logo, reg.logo);
  assert.ok(extension.defaultPrompt.some((prompt) => prompt.includes('/project-guide')));
  assert.ok(extension.defaultPrompt.some((prompt) => prompt.includes('/interview')));
  for (const rel of [extension.composerIcon, extension.logo]) {
    assert.ok(existsSync(join(ROOT, rel)), rel + ' must exist');
  }
});

test('Claude marketplace entry only keeps marketplace-specific fields', () => {
  const reg = loadRegistry();
  const marketplace = JSON.parse(readFileSync(join(ROOT, '.claude-plugin', 'marketplace.json'), 'utf8'));
  assert.equal(marketplace.name, 'asu');
  assert.deepEqual(marketplace.owner, reg.author);
  assert.equal(marketplace.plugins.length, 1);

  const entry = marketplace.plugins[0];
  assert.deepEqual(Object.keys(entry).sort(), ['category', 'name', 'source']);
  assert.equal(entry.name, reg.name);
  assert.equal(entry.source, './');
  assert.equal(entry.category, reg.category);
});

test('registry top-level fields stay harness-agnostic', () => {
  const reg = loadRegistry();
  const registryKeys = ['comment', 'name', 'displayName', 'description', 'developerName', 'category', 'capabilities', 'brandColor', 'composerIcon', 'logo', 'websiteURL', 'homepage', 'repository', 'license', 'author', 'keywordsBase', 'entries'];
  assert.deepEqual(Object.keys(reg).sort(), [...registryKeys].sort());
  assert.ok(Array.isArray(reg.capabilities) && reg.capabilities.length > 0);

  const entryKeys = ['name', 'zh', 'en', 'site', 'excludeFrom'];
  const zhKeys = ['menuLabel', 'prompt', 'deliverables'];
  for (const entry of reg.entries) {
    for (const key of Object.keys(entry)) {
      assert.ok(entryKeys.includes(key), 'entry ' + entry.name + ' has host-specific field ' + key);
    }
    for (const key of Object.keys(entry.zh)) {
      assert.ok(zhKeys.includes(key), 'entry ' + entry.name + ' has host-specific zh field ' + key);
    }
  }
});

test('docs website catalog mirrors registry order and entry count', () => {
  const reg = loadRegistry();
  const names = reg.entries.map((e) => e.name);
  const html = readFileSync(join(ROOT, 'docs', 'index.html'), 'utf8');
  const commands = [...html.matchAll(/<span class="card-command">\/([^<]+)<\/span>/g)].map((match) => match[1]);
  const indexes = [...html.matchAll(/<span class="card-index">([^<]+)<\/span>/g)].map((match) => match[1]);

  assert.deepEqual(commands, names, 'docs skill cards must follow registry order');
  assert.deepEqual(indexes, names.map((_, index) => String(index + 1).padStart(2, '0')), 'docs card indexes must be continuous');
  assert.match(html, new RegExp('用' + zhNum(names.length) + '个独立入口'));
  assert.match(html, new RegExp('<strong>' + names.length + '</strong><span>独立入口</span>'));
  assert.match(html, new RegExp(zhNum(names.length) + '个技能，覆盖求职的关键节点'));
});

test('Cursor installer catalogs mirror registry order', () => {
  const reg = loadRegistry();
  const names = reg.entries
    .filter((e) => !e.excludeFrom || !e.excludeFrom.cursor)
    .map((e) => e.name);
  const shell = readFileSync(join(ROOT, '.cursor-skills', 'install.sh'), 'utf8');
  const powershell = readFileSync(join(ROOT, '.cursor-skills', 'install.ps1'), 'utf8');
  const shellMatch = shell.match(/SKILLS=\(([^)]*)\)/);
  const powershellMatch = powershell.match(/\$skills\s*=\s*@\(([^)]*)\)/);

  assert.ok(shellMatch, 'Cursor Bash installer needs a generated SKILLS array');
  assert.ok(powershellMatch, 'Cursor PowerShell installer needs a generated skills array');
  assert.deepEqual(shellMatch[1].trim().split(/\s+/), names);
  assert.deepEqual([...powershellMatch[1].matchAll(/'([^']+)'/g)].map((match) => match[1]), names);
});

test('sync --check passes: every generated artifact is in sync', () => {
  const out = execFileSync(process.execPath, [syncScript, '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /sync OK/);
});

test('generated catalog files use LF line endings', () => {
  const rels = [
    '.codex-plugin/plugin.json',
    '.trae-plugin/plugin.json',
    '.claude-plugin/plugin.json',
    '.claude-plugin/marketplace.json',
    '.opencode-plugin/plugin.json',
    '.qoder-plugin/plugin.json',
    '.zcode-plugin/plugin.json',
    'package.json',
    '.opencode-plugin/install-opencode.py',
    '.cursor-skills/install.sh',
    '.cursor-skills/install.ps1',
    '.cursor-skills/install.md',
    '.workbuddy-plugin/install.sh',
    '.workbuddy-plugin/install.ps1',
    '.workbuddy-plugin/install.md',
    'README.md',
    'README_en.md',
    'docs/index.html',
    '.github/ISSUE_TEMPLATE/bug_report.yml',
    '.github/ISSUE_TEMPLATE/feature_request.yml',
  ];
  for (const rel of rels) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    assert.ok(!text.includes('\r'), rel + ' must use LF line endings');
  }
});
