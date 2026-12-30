#!/usr/bin/env node
// 壳文件 -> 自包含 HTML。
//
// 背景：assets/templates-html/ 下 18 套模板的外框（style / 顶部工具栏 / script）已抽成共享
// assets/frame/ 公共部件，模板文件为纯设计稿壳文件（内容 + <link ../frame/base.css>）。本脚本把壳文件
// 确定性组装为包含共享功能的 HTML，交付用户前必须经过它。
//
// 用法：
//   node skills/make-resume/scripts/inline-template.mjs <壳文件> [输出文件]  # 无输出文件时打印到 stdout
//   node skills/make-resume/scripts/inline-template.mjs --all <输出目录>     # 内联资源目录下全部壳文件
//   node skills/make-resume/scripts/inline-template.mjs --check <基准目录>   # 内联全部壳文件并与基准目录同名文件逐字节比对
//
// 脚本随 skill 安装，模板目录按布局自动定位：仓库为 assets/templates-html/，
// 安装后为 skills 上一级目录的 assets/asu/templates-html/。
//
// 零依赖；内联是确定性的——交付统一走本脚本即得一致产物，不维护逐字节基准。
// --check 可对任意基准目录做临时逐字节比对，改动 frame/ 后用于人工自测。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { resolveAssetsRoot } from './resolve-assets.mjs';

const TEMPLATES_DIR = path.join(
  resolveAssetsRoot(path.dirname(fileURLToPath(import.meta.url))),
  'templates-html',
);
const FRAME_LINK = '<link rel="stylesheet" href="../frame/base.css">';

// 壳文件预览专用的 SHELL-ONLY 规则块（frame/base.css 末尾），交付时整块移除。
const SHELL_ONLY_RE = /\r?\n\/\* @@SHELL-ONLY-START@@[\s\S]*?@@SHELL-ONLY-END@@ \*\/\r?\n/;

const TEXT_ELEMENTS = new Set([
  'iframe', 'noembed', 'noframes', 'script', 'style', 'textarea', 'title', 'xmp',
]);

// 扫描真实的 body 开始标签，跳过注释与原始文本元素内容。
function findTagEnd(html, index) {
  let quote = '';
  for (let cursor = index; cursor < html.length; cursor += 1) {
    const character = html[cursor];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return cursor;
    }
  }
  return -1;
}

function findBodyTag(html) {
  let cursor = 0;
  while (cursor < html.length) {
    const start = html.indexOf('<', cursor);
    if (start === -1) return null;
    cursor = start;

    if (html.startsWith('<!--', cursor)) {
      const end = html.indexOf('-->', cursor + 4);
      if (end === -1) return null;
      cursor = end + 3;
      continue;
    }

    const match = /^<(\/)?([a-z][^\t\n\f\r />]*)/i.exec(html.slice(cursor));
    if (!match) {
      if (html.startsWith('<!', cursor) || html.startsWith('<?', cursor)) {
        const end = findTagEnd(html, cursor + 2);
        if (end === -1) return null;
        cursor = end + 1;
      } else {
        cursor += 1;
      }
      continue;
    }

    const isClosingTag = Boolean(match[1]);
    const tagName = match[2].toLowerCase();
    const tagEnd = findTagEnd(html, cursor + match[0].length);
    if (tagEnd === -1) return null;
    cursor = tagEnd + 1;

    if (!isClosingTag && tagName === 'body') {
      const lineBreak = html.slice(cursor).match(/^\r?\n/);
      return { end: cursor, lineBreak: lineBreak?.[0] ?? '' };
    }

    if (!isClosingTag && tagName === 'plaintext') return null;
    if (!isClosingTag && TEXT_ELEMENTS.has(tagName)) {
      const closeTag = new RegExp('</' + tagName + '(?=[\\t\\n\\f\\r />])', 'ig');
      closeTag.lastIndex = cursor;
      const closingMatch = closeTag.exec(html);
      if (!closingMatch) return null;
      const closingTagEnd = findTagEnd(html, closeTag.lastIndex);
      if (closingTagEnd === -1) return null;
      cursor = closingTagEnd + 1;
    }
  }
  return null;
}

function inlineOne(shellPath) {
  const frameDir = path.join(TEMPLATES_DIR, '..', 'frame');
  const html = fs.readFileSync(shellPath, 'utf8');

  if (!html.includes(FRAME_LINK)) {
    throw new Error(`不是壳文件（缺少 ${FRAME_LINK}）：${shellPath}`);
  }
  if (!html.includes(' design-preview')) {
    throw new Error(`不是壳文件（缺少 design-preview 类）：${shellPath}`);
  }

  const eol = html.includes('\r\n') ? '\r\n' : '\n';

  // 1) 移除 design-preview 类（壳文件无 toolbar 的观感处理，交付产物不带）
  let out = html.replace(' design-preview', '');

  // 2) 内联共享工具栏与版式 CSS，剥离壳文件预览专用规则。
  const css = fs.readFileSync(path.join(frameDir, 'base.css'), 'utf8')
    .replace('@import url("toolbar.css");', fs.readFileSync(path.join(frameDir, 'toolbar.css'), 'utf8'))
    .replace(SHELL_ONLY_RE, '');
  out = out.replace(FRAME_LINK, `<style>${eol}${css}</style>`);

  // 3) 注入顶部工具栏（壳文件 body 顶部）
  const toolbar = fs.readFileSync(path.join(frameDir, 'toolbar.html'), 'utf8');
  const bodyTag = findBodyTag(out);
  if (bodyTag) {
    const insertionPoint = bodyTag.end + bodyTag.lineBreak.length;
    const separator = bodyTag.lineBreak ? '' : eol;
    out = out.slice(0, insertionPoint) + separator + toolbar + out.slice(insertionPoint);
  }

  // 4) 注入编辑脚本（</body> 前）
  const editor = fs.readFileSync(path.join(frameDir, 'editor.js'), 'utf8');
  out = out.replace('</body>', `<script>${eol}${editor}</script></body>`);

  return out;
}

function inlineAll(outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  const files = fs.readdirSync(TEMPLATES_DIR).filter((f) => f.endsWith('.html')).sort();
  for (const f of files) {
    const out = inlineOne(path.join(TEMPLATES_DIR, f));
    fs.writeFileSync(path.join(outDir, f), out);
  }
  return files;
}

function checkAll(baselineDir) {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inline-template-'));
  const files = inlineAll(outDir);
  let ok = true;
  try {
    for (const f of files) {
      const baselinePath = path.join(baselineDir, f);
      if (!fs.existsSync(baselinePath)) {
        console.error(`缺少基准文件：${f}`);
        ok = false;
        continue;
      }
      const outBytes = fs.readFileSync(path.join(outDir, f));
      const baselineBytes = fs.readFileSync(baselinePath);
      if (Buffer.compare(outBytes, baselineBytes) !== 0) {
        console.error(`逐字节不一致：${f}`);
        ok = false;
      } else {
        console.log(`逐字节一致：${f}`);
      }
    }
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  return ok;
}

const [arg1, arg2] = process.argv.slice(2);

if (arg1 === '--all') {
  if (!arg2) {
    console.error('用法：node skills/make-resume/scripts/inline-template.mjs --all <输出目录>');
    process.exit(2);
  }
  inlineAll(arg2);
  console.log(`已内联 ${TEMPLATES_DIR} 下全部壳文件到 ${arg2}`);
} else if (arg1 === '--check') {
  if (!arg2) {
    console.error('用法：node skills/make-resume/scripts/inline-template.mjs --check <基准目录>');
    process.exit(2);
  }
  process.exit(checkAll(arg2) ? 0 : 1);
} else if (arg1) {
  const out = inlineOne(arg1);
  if (arg2) fs.writeFileSync(arg2, out);
  else process.stdout.write(out);
} else {
  console.error(`用法见文件头部注释。TEMPLATES_DIR=${TEMPLATES_DIR}`);
  process.exit(2);
}
