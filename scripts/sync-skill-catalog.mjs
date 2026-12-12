// @ts-check
/**
 * ASu-skills 入口目录同步器（单一事实源 = skills.registry.json）
 *
 * 用法：
 *   node scripts/sync-skill-catalog.mjs            # 生成全部派生文件/字段
 *   node scripts/sync-skill-catalog.mjs --check    # 只对账，不写盘；不一致时退出码 1
 *
 * 由 skills.registry.json 生成：
 *   - .claude-plugin/plugin.json / .codex-plugin/plugin.json / .trae-plugin/plugin.json /
 *     .opencode-plugin/plugin.json / .qoder-plugin/plugin.json（五份内容完全一致）
 *   - .claude-plugin/marketplace.json
 *   - package.json 的 keywords
 *   - .opencode-plugin/install-opencode.py 的 SKILL_NAMES 与触发词输出
 *   - .cursor-skills/install.sh / install.ps1 的技能数组、数量文案与输出
 *   - .cursor-skills/install.md 的入口清单区
 *   - .workbuddy-plugin/install.sh / install.ps1 的技能数组、数量文案与输出
 *   - .workbuddy-plugin/install.md 的目录清单区
 *   - README.md / README_en.md 的入口总览区
 *   - docs/index.html 的入口数量、标题与技能卡片
 *   - .github/ISSUE_TEMPLATE/*.yml 的“相关技能”选项
 *   - 输出统一以 LF 为行尾；--check 不受工作区 CRLF 检出影响
 *
 * 清单 version 取自 package.json（npm/release 需要）；其余 plugin.json 字段
 * 全部来自 skills.registry.json。registry 顶层不允许出现任何宿主专用字段；
 * entry.excludeFrom 仅用于安装器能力过滤，不进入任何 plugin.json。
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
const NL = '\n';

// ------------------------------------------------ utils
const zhNum = (n) => (n >= 1 && n <= 9 ? '零一二三四五六七八九'[n] : String(n));
const enNum = (n) => (['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'][n] ?? String(n));
const joinCn = (list) => (list.length <= 1 ? list.join('') : list.slice(0, -1).join('、') + '和' + list[list.length - 1]);
const uniq = (xs) => [...new Set(xs)];
const json = (obj) => JSON.stringify(obj, null, 2) + '\n';
const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function withRegion(text, id, kind, body) {
  const open = kind === 'html' ? '<!-- catalog:' + id + ':begin -->' : '# catalog:' + id + ':begin';
  const close = kind === 'html' ? '<!-- catalog:' + id + ':end -->' : '# catalog:' + id + ':end';
  const ib = text.indexOf(open);
  if (ib < 0) throw new Error('region marker not found: ' + open);
  const ie = text.indexOf(close);
  if (ie < ib) throw new Error('region end marker not found or misplaced: ' + close);
  const lineStart = text.lastIndexOf(NL, ib) + 1;
  const newlineAt = text.indexOf(NL, ie);
  const lineEnd = newlineAt === -1 ? text.length : newlineAt;
  const block = open + NL + body + NL + close;
  const tail = text.slice(lineEnd + 1);
  return text.slice(0, lineStart) + block + NL + tail;
}
function read(rel) { return readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n?/g, NL); }
function readRaw(rel) { return readFileSync(join(ROOT, rel), 'utf8'); }
function write(rel, text) {
  const lf = text.replace(/\r\n?/g, NL);
  writeFileSync(join(ROOT, rel), lf.endsWith(NL) ? lf : lf + NL);
}

// ------------------------------------------------ inputs
const registry = JSON.parse(read('skills.registry.json'));
const pkg = JSON.parse(read('package.json'));
const version = pkg.version;
const entries = registry.entries;
const names = entries.map((e) => e.name);
const slashList = names.map((n) => '/' + n).join('、');
const prompts = entries.map((e) => e.zh.prompt);
const keywords = uniq([...registry.keywordsBase, ...names]);
const cursor = entries.filter((e) => !e.excludeFrom || !e.excludeFrom.cursor);
const cursorNames = cursor.map((e) => e.name);
const workbuddy = entries.filter((e) => !e.excludeFrom || !e.excludeFrom.workbuddy);
const wbNames = workbuddy.map((e) => e.name);

const changes = [];
function stage(label, current, next) { if (current !== next) changes.push(label); return next; }

// ------------------------------------------------ unified plugin manifest
// 所有 *-plugin/plugin.json 共享同一份内容。version 是唯一的非 registry 输入：
// 它由 package.json 提供，供 npm/release 流程使用。
const PLUGIN_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const EXTENSION_NAMESPACE = 'com.github.hisn00w.asu-skills';
const pluginManifest = {
  $schema: PLUGIN_SCHEMA,
  name: registry.name,
  version,
  description: registry.description,
  author: registry.author,
  homepage: registry.homepage,
  repository: registry.repository,
  license: registry.license,
  keywords,
  extensions: {
    [EXTENSION_NAMESPACE]: {
      displayName: registry.displayName,
      shortDescription: '用 ' + slashList + ' 完成中文求职工作流',
      longDescription: registry.description,
      developerName: registry.developerName,
      category: registry.category,
      capabilities: registry.capabilities,
      websiteURL: registry.websiteURL,
      defaultPrompt: prompts,
      brandColor: registry.brandColor,
      composerIcon: registry.composerIcon,
      logo: registry.logo,
    },
  },
};

const marketplace = {
  name: 'asu',
  description: 'ASu 中文求职工作流插件市场。',
  owner: { name: registry.author.name, url: registry.author.url },
  plugins: [{
    name: registry.name,
    version,
    author: registry.author,
    homepage: registry.homepage,
    repository: registry.repository,
    license: registry.license,
    keywords,
    source: './',
    displayName: registry.displayName,
    description: '用 ' + slashList + ' 完成中文求职工作流。',
    category: registry.category,
  }],
};

const pkgKeywords = uniq(['dsh-plugin', 'deepseek-harness', 'agent-skill', ...keywords]);
const nextPkg = { ...pkg, keywords: pkgKeywords };

// ------------------------------------------------ content builders
function readmeBlock(lang) {
  const zh = lang === 'zh';
  const head = zh
    ? 'ASu-skills 现在是一个插件包。安装后会提供' + zhNum(entries.length) + '个可单独调用的入口：'
    : 'ASu-skills is now a plugin pack. Installing it provides ' + enNum(entries.length) + ' individually callable entry points:';
  const header = zh ? '| 入口 | 用途 | 主要交付 |' : '| Entry | Purpose | Primary deliverables |';
  const sep = '| --- | --- | --- |';
  const rows = entries.map((e) => {
    const cols = zh
      ? ['`/' + e.name + '`', e.zh.menuLabel, e.zh.deliverables]
      : ['`/' + e.name + '`', e.en.menu, e.en.deliverables];
    return '| ' + cols.join(' | ') + ' |';
  });
  return [head, '', header, sep].concat(rows).join(NL);
}

function docsHeroLede() {
  return '            <p class="hero-lede">从开源贡献、证据复盘到简历制作、岗位匹配、面试追问和校招跟进，用' + zhNum(entries.length) + '个独立入口，把求职过程拆成清晰、可执行、可核验的工作流。</p>';
}

function docsSkillCards() {
  return entries.map((e, index) => {
    const delay = index % 3 === 0 ? '' : ' reveal--delay-' + (index % 3);
    const href = registry.repository + '/blob/main/README.md#' + e.site.readmeAnchor;
    return [
      '            <a class="skill-card skill-card--' + escapeHtml(e.site.color) + ' reveal' + delay + '" href="' + escapeHtml(href) + '">',
      '              <span class="card-index">' + String(index + 1).padStart(2, '0') + '</span><span class="card-command">/' + escapeHtml(e.name) + '</span>',
      '              <h3>' + escapeHtml(e.site.title) + '</h3><p>' + escapeHtml(e.site.description) + '</p><span class="card-arrow">↗</span>',
      '            </a>',
    ].join(NL);
  }).join(NL);
}

function cursorIntro() {
  const listed = cursorNames.map((n) => '`' + n + '`').join(' / ');
  return 'ASu-skills 当前向 Cursor 桥接 ' + cursorNames.length + ' 个入口：' + listed + '。';
}

function cursorCopy() {
  return '2. 将 `skills/` 下的' + joinCn(cursorNames.map((n) => '`' + n + '`')) + '目录整体复制到目标 `skills/` 目录。';
}

function cursorVerify() {
  return '2. 新建 Agent 对话，输入 `/`，确认出现' + joinCn(cursorNames.map((n) => '`' + n + '`')) + '。';
}

function wbIntro() {
  const listed = wbNames.map((n) => '`' + n + '`').join(' / ');
  const lines = ['> 适用场景：WorkBuddy 用户想直接复用本仓库已有的 ' + wbNames.length + ' 个可桥接中文求职技能（' + listed + '），而无需等待完整移植。'];
  for (const e of workbuddy.length === 0 ? [] : entries.filter((x) => x.excludeFrom && x.excludeFrom.workbuddy)) {
    lines.push('> 未纳入桥接：`' + e.name + '`（' + e.excludeFrom.workbuddy + '）。');
  }
  return lines.join(NL);
}

function wbCopy() {
  const namesArg = wbNames.map((n) => 'skills/' + n).join(' ');
  return [
    '把仓库 `skills/` 下可桥接的 ' + wbNames.length + ' 个技能目录整体复制到 `~/.workbuddy/skills/`：',
    '',
    '```bash',
    'cp -r ' + namesArg + ' "$HOME/.workbuddy/skills/"',
    '```',
  ].join(NL);
}

function wbUninstall() {
  const items = wbNames.map((n) => '"$HOME/.workbuddy/skills/' + n + '"');
  return [
    '删除 `~/.workbuddy/skills/` 下对应的软链 / 目录即可：',
    '',
    '```bash',
    'rm -rf ' + items.join(' '),
    '```',
  ].join(NL);
}

const wbEchoTail = '  ' + wbNames.join(' / ');
const cursorEchoTail = '  ' + cursorNames.map((n) => '/' + n).join('  ');
const pySkillTuple = ['SKILL_NAMES = ('].concat(names.map((n) => '    "' + n + '",'), [')']).join(NL);
const pyEcho = 'TRIGGER_WORDS = "' + names.map((n) => '/' + n).join('  ') + '"';

const regionTargets = [
  { rel: '.opencode-plugin/install-opencode.py', kind: 'hash', id: 'opencode.skills', body: pySkillTuple },
  { rel: '.opencode-plugin/install-opencode.py', kind: 'hash', id: 'opencode.echo', body: pyEcho },
  { rel: '.cursor-skills/install.sh', kind: 'hash', id: 'cursor.sh.header', body: ['# ASu-skills → Cursor Skill bridge（macOS / Linux / Git Bash）', '# 把仓库原版 skills/ 下可桥接的 ' + cursorNames.length + ' 个技能软链到 Cursor Agent Skills 目录'].join(NL) },
  { rel: '.cursor-skills/install.sh', kind: 'hash', id: 'cursor.sh.skills', body: 'SKILLS=(' + cursorNames.join(' ') + ')' },
  { rel: '.cursor-skills/install.sh', kind: 'hash', id: 'cursor.sh.echo', body: ['echo ""', 'echo "Done. 在 Cursor 中新建 Agent 对话后可使用："', 'echo "' + cursorEchoTail + '"'].join(NL) },
  { rel: '.cursor-skills/install.ps1', kind: 'hash', id: 'cursor.ps1.header', body: '# 把仓库原版 skills/ 下可桥接的 ' + cursorNames.length + ' 个技能桥接到 Cursor Agent Skills 目录' },
  { rel: '.cursor-skills/install.ps1', kind: 'hash', id: 'cursor.ps1.skills', body: "$skills   = @('" + cursorNames.join("', '") + "')" },
  { rel: '.cursor-skills/install.ps1', kind: 'hash', id: 'cursor.ps1.echo', body: ['Write-Host ""', 'Write-Host "Done. Start a new Cursor Agent chat to use:"', 'Write-Host "' + cursorEchoTail + '"'].join(NL) },
  { rel: '.cursor-skills/install.md', kind: 'html', id: 'cursor.md.intro', body: cursorIntro() },
  { rel: '.cursor-skills/install.md', kind: 'html', id: 'cursor.md.copy', body: cursorCopy() },
  { rel: '.cursor-skills/install.md', kind: 'html', id: 'cursor.md.verify', body: cursorVerify() },
  { rel: '.workbuddy-plugin/install.sh', kind: 'hash', id: 'wb.sh.header', body: ['# ASu-skills → WorkBuddy 轻量安装入口（macOS / Linux）', '# 把仓库原版 skills/ 下可桥接的 ' + wbNames.length + ' 个技能软链到 ~/.workbuddy/skills/'].join(NL) },
  { rel: '.workbuddy-plugin/install.sh', kind: 'hash', id: 'wb.sh.skills', body: 'SKILLS=(' + wbNames.join(' ') + ')' },
  { rel: '.workbuddy-plugin/install.sh', kind: 'hash', id: 'wb.sh.echo', body: ['echo ""', 'echo "Done. 重启 WorkBuddy（或刷新技能列表）后即可触发："', 'echo "' + wbEchoTail + '"'].join(NL) },
  { rel: '.workbuddy-plugin/install.ps1', kind: 'hash', id: 'wb.ps1.header', body: '# 把仓库原版 skills/ 下可桥接的 ' + wbNames.length + ' 个技能桥接到 $HOME/.workbuddy/skills/' },
  { rel: '.workbuddy-plugin/install.ps1', kind: 'hash', id: 'wb.ps1.skills', body: "$skills   = @('" + wbNames.join("', '") + "')" },
  { rel: '.workbuddy-plugin/install.ps1', kind: 'hash', id: 'wb.ps1.echo', body: ['Write-Host ""', 'Write-Host "Done. 重启 WorkBuddy（或刷新技能列表）后即可触发："', 'Write-Host "' + wbEchoTail + '"'].join(NL) },
  { rel: '.workbuddy-plugin/install.md', kind: 'html', id: 'wb.md.intro', body: wbIntro() },
  { rel: '.workbuddy-plugin/install.md', kind: 'html', id: 'wb.md.copy', body: wbCopy() },
  { rel: '.workbuddy-plugin/install.md', kind: 'html', id: 'wb.md.uninstall', body: wbUninstall() },
  { rel: 'README.md', kind: 'html', id: 'readme.zh.intro', body: readmeBlock('zh') },
  { rel: 'README_en.md', kind: 'html', id: 'readme.en.intro', body: readmeBlock('en') },
  { rel: 'docs/index.html', kind: 'html', id: 'docs.hero.lede', body: docsHeroLede() },
  { rel: 'docs/index.html', kind: 'html', id: 'docs.hero.count', body: '              <div><strong>' + entries.length + '</strong><span>独立入口</span></div>' },
  { rel: 'docs/index.html', kind: 'html', id: 'docs.skills.heading', body: '            <h2>' + zhNum(entries.length) + '个技能，覆盖求职的关键节点</h2>' },
  { rel: 'docs/index.html', kind: 'html', id: 'docs.skills.cards', body: docsSkillCards() },
  { rel: '.github/ISSUE_TEMPLATE/bug_report.yml', kind: 'hash', id: 'issue.bug.options', body: entries.map((e) => '        - /' + e.name + ' ' + e.zh.menuLabel).join(NL) },
  { rel: '.github/ISSUE_TEMPLATE/feature_request.yml', kind: 'hash', id: 'issue.feature.options', body: entries.map((e) => '        - /' + e.name + ' ' + e.zh.menuLabel).join(NL) },
];

// ------------------------------------------------ cross-checks (before any write)
const skillDirs = readdirSync(join(ROOT, 'skills'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
  .map((d) => d.name)
  .sort();
const sortedNames = [...names].sort();
const problems = [];
const REGISTRY_KEYS = ['comment', 'name', 'displayName', 'description', 'developerName', 'category', 'capabilities', 'brandColor', 'composerIcon', 'logo', 'websiteURL', 'homepage', 'repository', 'license', 'author', 'keywordsBase', 'entries'];
const ENTRY_KEYS = ['name', 'zh', 'en', 'site', 'excludeFrom'];
const ZH_KEYS = ['menuLabel', 'prompt', 'deliverables'];
for (const key of Object.keys(registry)) {
  if (!REGISTRY_KEYS.includes(key)) problems.push('registry 顶层只允许通用字段，发现宿主专用字段: ' + key);
}
if (typeof registry.description !== 'string' || !registry.description.trim()) problems.push('registry 缺少通用 description');
if (!Array.isArray(registry.capabilities) || registry.capabilities.length === 0) problems.push('registry 缺少非空 capabilities');
if (JSON.stringify(skillDirs) !== JSON.stringify(sortedNames)) {
  problems.push('skills/ 目录与 registry 不一致：目录多出=' + skillDirs.filter((n) => !sortedNames.includes(n)).join(',') + '；registry 多出=' + sortedNames.filter((n) => !skillDirs.includes(n)).join(','));
}
const seen = new Set();
for (const e of entries) {
  if (seen.has(e.name)) problems.push('registry 存在重复入口: ' + e.name);
  seen.add(e.name);
  for (const key of Object.keys(e)) {
    if (!ENTRY_KEYS.includes(key)) problems.push('entry ' + e.name + ' 含未知字段: ' + key);
  }
  for (const key of Object.keys(e.zh || {})) {
    if (!ZH_KEYS.includes(key)) problems.push('entry ' + e.name + ' 的 zh 含未知字段: ' + key);
  }
  for (const field of ['zh.menuLabel', 'zh.prompt', 'zh.deliverables', 'en.menu', 'en.deliverables', 'site.title', 'site.description', 'site.color', 'site.readmeAnchor']) {
    const [a, b] = field.split('.');
    if (!e[a] || typeof e[a][b] !== 'string' || !e[a][b].trim()) problems.push('entry ' + e.name + ' 缺少 ' + field);
  }
  if (e.site && !['cyan', 'violet', 'gold', 'pink', 'blue'].includes(e.site.color)) problems.push('entry ' + e.name + ' 的 site.color 不受支持');
  if (e.excludeFrom && !Object.keys(e.excludeFrom).every((h) => ['cursor', 'workbuddy'].includes(h))) problems.push('entry ' + e.name + ' 的 excludeFrom 含未知宿主');
}

const PLUGIN_KEYS = ['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'];
const PLUGIN_NAME_RE = /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;
if (pluginManifest.$schema !== PLUGIN_SCHEMA) problems.push('pluginManifest.$schema 不是 Agent Plugins 1.0.0');
if (typeof pluginManifest.name !== 'string' || !PLUGIN_NAME_RE.test(pluginManifest.name)) problems.push('pluginManifest.name 不符合 Agent Plugins 命名规则');
for (const key of Object.keys(pluginManifest)) {
  if (!PLUGIN_KEYS.includes(key)) problems.push('pluginManifest 含不允许的顶层字段: ' + key);
}
for (const field of ['version', 'description', 'homepage', 'repository', 'license']) {
  if (typeof pluginManifest[field] !== 'string' || !pluginManifest[field].trim()) problems.push('pluginManifest.' + field + ' 缺失或不是字符串');
}
for (const key of Object.keys(pluginManifest.author || {})) {
  if (!['name', 'email', 'url'].includes(key)) problems.push('pluginManifest.author 含不允许的字段: ' + key);
}
if (!Array.isArray(pluginManifest.keywords) || pluginManifest.keywords.some((k) => typeof k !== 'string')) problems.push('pluginManifest.keywords 必须是字符串数组');
const extension = pluginManifest.extensions && pluginManifest.extensions[EXTENSION_NAMESPACE];
if (!extension || typeof extension !== 'object' || Array.isArray(extension)) {
  problems.push('pluginManifest.extensions.' + EXTENSION_NAMESPACE + ' 缺失或不是对象');
} else {
  if (!Array.isArray(extension.capabilities) || extension.capabilities.length === 0) problems.push('extension.capabilities 为空');
  if (!Array.isArray(extension.defaultPrompt) || extension.defaultPrompt.length !== entries.length) problems.push('extension.defaultPrompt 与 entries 数量不一致');
  for (const term of ['/project-guide', '/interview']) {
    if (!Array.isArray(extension.defaultPrompt) || !extension.defaultPrompt.some((p) => String(p).includes(term))) problems.push('extension.defaultPrompt 缺少 ' + term);
  }
  for (const field of ['composerIcon', 'logo']) {
    if (typeof extension[field] !== 'string' || !existsSync(join(ROOT, extension[field]))) problems.push('extension.' + field + ' 指向不存在的资源');
  }
}

for (const t of regionTargets) {
  const text = read(t.rel);
  const token = t.kind === 'html' ? '<!-- catalog:' + t.id + ':begin -->' : '# catalog:' + t.id + ':begin';
  if (!text.includes(token)) problems.push('缺少 catalog 标记: ' + t.rel + ' [' + t.id + ']（请先运行一次手动补标记或检查文件）');
}
if (problems.length) {
  console.error('skill catalog problems:');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

// ------------------------------------------------ write or stage
const manifestText = json(pluginManifest);
const PLUGIN_MANIFEST_TARGETS = [
  '.claude-plugin/plugin.json',
  '.codex-plugin/plugin.json',
  '.trae-plugin/plugin.json',
  '.opencode-plugin/plugin.json',
  '.qoder-plugin/plugin.json',
];
const fileTargets = [
  ...PLUGIN_MANIFEST_TARGETS.map((rel) => [rel, manifestText]),
  ['.claude-plugin/marketplace.json', json(marketplace)],
  ['package.json', json(nextPkg)],
];
for (const [rel, next] of fileTargets) stage(rel, read(rel), next);
for (const t of regionTargets) {
  const text = read(t.rel);
  stage(t.rel, text, withRegion(text, t.id, t.kind, t.body));
}

if (CHECK) {
  if (changes.length) {
    console.error('skill catalog drift detected:');
    for (const c of changes) console.error('  - ' + c);
    console.error('请运行 node scripts/sync-skill-catalog.mjs 后重新提交。');
    process.exit(1);
  }
  console.log('skill catalog sync OK (' + entries.length + ' entries, nothing to change)');
} else {
  const synced = [];
  for (const [rel, next] of fileTargets) {
    if (readRaw(rel) !== next) { write(rel, next); synced.push(rel); }
  }
  for (const t of regionTargets) {
    const text = read(t.rel);
    const next = withRegion(text, t.id, t.kind, t.body);
    if (readRaw(t.rel) !== next) { write(t.rel, next); synced.push(t.rel); }
  }
  const uniqSynced = [...new Set(synced)];
  if (uniqSynced.length) {
    console.log('synced ' + uniqSynced.length + ' file(s):');
    for (const c of uniqSynced) console.log('  - ' + c + (changes.includes(c) ? '' : '（行尾统一为 LF）'));
  } else {
    console.log('skill catalog sync OK (' + entries.length + ' entries, nothing to change)');
  }
}
