import assert from 'node:assert/strict';
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(repoRoot, ...parts), 'utf8');

test('make-resume delivery HTML includes local save and photo-frame states', () => {
  const toolbar = read('assets', 'frame', 'toolbar.html');
  const editor = read('assets', 'frame', 'editor.js');
  const css = read('assets', 'frame', 'base.css');

  assert.match(toolbar, /data-action="save"[^>]*>保存 HTML</);
  assert.match(toolbar, /data-action="autofit"[^>]*>自动一页</);
  assert.match(toolbar, /data-fit-status/);
  assert.match(toolbar, /data-action="font-size"/);
  assert.match(toolbar, /data-action="reset"/);
  assert.match(toolbar, /data-save-status/);
  assert.match(editor, /showSaveFilePicker/);
  assert.match(editor, /localStorage\.setItem\(contentStorageKey/);
  assert.match(editor, /setSaveStatus\('已恢复文件初始内容'\)/);
  assert.match(editor, /link\.download = name/);
  assert.match(editor, /clone\.outerHTML/);
  assert.match(editor, /classList\.add\('has-photo'\)/);
  assert.match(editor, /roots\.length === 1 && !document\.body\.classList\.contains\('variant-two-page'\)/);
  assert.match(editor, /自动一页（双页不可用）/);
  assert.match(editor, /const MIN_SCALE = 0\.9/);
  assert.match(css, /\.photo-frame\.has-photo\s*\{[^}]*border-color:transparent/);
  assert.match(css, /@media print\s*\{[\s\S]*?\.photo-frame\s*\{[^}]*border-color:transparent/);

  const templatesDir = join(repoRoot, 'assets', 'templates-html');
  const shells = readdirSync(templatesDir).filter((name) => name.endsWith('.html')).sort();
  assert.equal(shells.length, 18);
  shells.forEach((name) => assert.match(readFileSync(join(templatesDir, name), 'utf8'), /class="photo-frame"/));

  const result = spawnSync(
    process.execPath,
    ['skills/make-resume/scripts/inline-template.mjs', join('assets', 'templates-html', shells[0])],
    { cwd: repoRoot, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /frame\/base\.css/);
  assert.match(result.stdout, /data-action="save"[^>]*>保存 HTML</);
  assert.match(result.stdout, /showSaveFilePicker/);
});

test('inline-template finds the real body tag before inserting the toolbar', () => {
  const temp = mkdtempSync(join(tmpdir(), 'resume-inline-body-'));
  try {
    const template = '01-大厂极简简历模板.html';
    const source = read('assets', 'templates-html', template);
    const decoys = [
      '<!-- 插入工具栏的位置是 <body> 标签之后 -->',
      '<style>.example::before { content: "<body>"; }</style>',
      '<script>const example = "<body>";</script>',
    ].join('\n');
    const withDecoys = source.replace('</head>', decoys + '\n</head>');
    const sameLine = source.replace(/(<body[^>]*)>\r?\n[ \t]*/, '$1 data-label="a > b">');
    const fixtures = [
      {
        name: 'same-line-body.html',
        source: sameLine,
        bodyTag: 'data-label="a > b">',
      },
      {
        name: 'decoy-body-text.html',
        source: withDecoys,
        bodyTag: '<body class="variant-blue-line">',
      },
    ];

    for (const fixture of fixtures) {
      const shell = join(temp, fixture.name);
      writeFileSync(shell, fixture.source);
      const result = spawnSync(process.execPath, ['skills/make-resume/scripts/inline-template.mjs', shell], {
        cwd: repoRoot,
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      const bodyTagStart = result.stdout.indexOf(fixture.bodyTag);
      const bodyEnd = result.stdout.indexOf('</body>', bodyTagStart);
      const toolbarStart = result.stdout.indexOf('<div class="resume-toolbar"', bodyTagStart);
      assert.ok(bodyTagStart >= 0, fixture.name + ': the real body tag is missing');
      assert.ok(toolbarStart >= bodyTagStart + fixture.bodyTag.length && toolbarStart < bodyEnd, fixture.name + ': toolbar is outside body');
      assert.match(result.stdout.slice(toolbarStart, bodyEnd), /data-action="save"[^>]*>保存 HTML</, fixture.name);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('make-resume default ASu template saves HTML and hides the photo placeholder when appropriate', () => {
  const html = read('assets', 'asu-resume-template.html');
  const source = read('assets', 'asu-resume', 'template.html');

  const result = spawnSync(process.execPath, ['skills/make-resume/scripts/build-asu-resume.mjs', '--check'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(source, /<base href="\.\.\/">/);
  assert.match(source, /href="frame\/asu\/base\.css"/);
  assert.match(source, /<!-- @ASU_TOOLBAR -->/);
  assert.match(source, /<!-- @ASU_EDITOR -->/);
  assert.doesNotMatch(source, /<style>/);
  const sharedEditor = read('assets', 'frame', 'editor.js').trim();
  assert.ok(html.replace(/\r\n/g, '\n').includes(sharedEditor.replace(/\r\n/g, '\n')));
  assert.doesNotMatch(read('assets', 'frame', 'asu', 'editor.js'), /showSaveFilePicker|registerLocalFont|execCommand|contentStorage|saveContent|scheduleSave|fontSize|resetEditor|resetButton/);

  assert.match(html, /data-action="save"[^>]*>保存 HTML</);
  assert.match(html, /data-action="autofit"[^>]*>自动一页</);
  assert.match(html, /自动一页（双页不可用）/);
  assert.match(html, /showSaveFilePicker/);
  assert.match(html, /link\.download = name/);
  assert.match(html, /\.profile-photo-slot\.has-photo\s*\{[^}]*border-color:\s*transparent/);
  assert.match(html, /@media print\s*\{[\s\S]*?\.profile-photo-slot\s*\{[^}]*border-color:\s*transparent/);
  assert.match(html, /\.profile-photo-slot::after, \.profile-photo-slot \.photo-placeholder\s*\{\s*display:\s*none !important/);
});

test('build-asu-resume rejects a symlink alias of the source template', () => {
  const temp = mkdtempSync(join(tmpdir(), 'asu-guard-'));
  const templatePath = join(repoRoot, 'assets', 'asu-resume', 'template.html');
  const before = readFileSync(templatePath, 'utf8');
  try {
    const shell = join(temp, 'content.html');
    writeFileSync(shell, before);
    const alias = join(temp, 'alias.html');
    symlinkSync(templatePath, alias);

    const result = spawnSync(process.execPath, ['skills/make-resume/scripts/build-asu-resume.mjs', shell, alias], {
      cwd: repoRoot,
      encoding: 'utf8',
    });

    assert.notEqual(result.status, 0, 'symlink alias should be rejected');
    assert.match(result.stderr, /覆盖内容壳或仓库母版/);
    assert.equal(readFileSync(templatePath, 'utf8'), before, 'source template must not be overwritten');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('copied user shells build with shared functionality without modifying the mother', () => {
  const temp = mkdtempSync(join(tmpdir(), 'resume-user-shell-'));
  const mother = read('assets', 'asu-resume-template.html');
  const templates = readdirSync(join(repoRoot, 'assets', 'templates-html')).filter((name) => name.endsWith('.html'));
  try {
    for (const template of ['asu', ...templates]) {
      const source = template === 'asu' ? read('assets', 'asu-resume', 'template.html') : read('assets', 'templates-html', template);
      const shell = join(temp, 'content.html');
      const output = join(temp, 'delivery.html');
      writeFileSync(shell, source.replace(/<title>.*?<\/title>/, '<title>User content test</title>'));
      const result = spawnSync(process.execPath, [template === 'asu' ? 'skills/make-resume/scripts/build-asu-resume.mjs' : 'skills/make-resume/scripts/inline-template.mjs', shell, output], { cwd: repoRoot, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      const html = readFileSync(output, 'utf8');
      assert.match(html, /<title>User content test<\/title>/);
      assert.equal((html.match(/const registerLocalFont =/g) || []).length, 1);
      assert.equal((html.match(/data-action="save"/g) || []).length, 2); // markup and its shared event binding
      assert.equal((html.match(/data-action="font-size"/g) || []).length, 2); // markup and its shared event binding
      assert.equal((html.match(/data-action="reset"/g) || []).length, 2); // markup and its shared event binding
      assert.equal((html.match(/data-action="autofit"/g) || []).length, 2); // markup and its shared event binding
      assert.equal((html.match(/localStorage\.setItem\(contentStorageKey/g) || []).length, 1);
      assert.doesNotMatch(html, /@import|<link rel="stylesheet"/);
      assert.ok(html.replace(/\r\n/g, '\n').includes(read('assets', 'frame', 'editor.js').trim().replace(/\r\n/g, '\n')));
    }
    assert.equal(read('assets', 'asu-resume-template.html'), mother);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
