// Install the repository's tracked hooks via core.hooksPath.
// Runs from npm's prepare script, or manually with `npm run hooks:install`.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS_DIR = '.githooks';

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

try {
  const gitRoot = resolve(git(['rev-parse', '--show-toplevel']));
  const sameRoot = process.platform === 'win32'
    ? gitRoot.toLowerCase() === ROOT.toLowerCase()
    : gitRoot === ROOT;
  if (!sameRoot) {
    // Installed as a dependency (node_modules/asu-skills): never touch the host repo.
    process.exit(0);
  }

  let current = '';
  try {
    current = git(['config', '--get', 'core.hooksPath']);
  } catch {
    current = '';
  }
  if (current && current !== HOOKS_DIR) {
    console.warn('[hooks] core.hooksPath 已设置为 ' + current + '，跳过安装，避免覆盖现有钩子。');
    process.exit(0);
  }

  const hook = join(ROOT, HOOKS_DIR, 'pre-push');
  if (!existsSync(hook)) {
    console.warn('[hooks] 缺少 ' + HOOKS_DIR + '/pre-push，跳过安装。');
    process.exit(0);
  }

  execFileSync('git', ['config', 'core.hooksPath', HOOKS_DIR], { cwd: ROOT, stdio: 'inherit' });
  try {
    chmodSync(hook, 0o755);
  } catch {
    // Windows filesystems may not support POSIX modes; Git for Windows still runs hooks.
  }
  console.log('[hooks] 已安装 pre-push 钩子（core.hooksPath=' + HOOKS_DIR + '）。');
} catch {
  // Not a git checkout (tarball, CI sandbox, etc.): do not fail npm install.
}