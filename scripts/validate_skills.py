#!/usr/bin/env python3
"""ASu-skills 静态校验器。

扫描仓库内的 skills 目录，对每个 skill 做确定性静态检查，并对
插件清单做合法性校验。不依赖任何第三方库，所有检查
都能给出确定的 Pass/Fail 结论，适合在 CI 中无条件信任。

校验范围（第一层，仅做黑盒确定的检查）：
  1. SKILL.md 是否存在；
  2. YAML frontmatter 可解析，且包含 name 与 description；
  3. frontmatter 的 name 与所在目录名一致；
  4. description 非空、长度合理（<= 500 字符，避免 description 过长导致
     命令菜单截断或路由混乱）；
  5. agents/openai.yaml 存在且可解析为合法 YAML，并包含可用的
     interface.display_name、interface.short_description、interface.default_prompt；
  6. SKILL.md 中引用的本地 references / assets 路径实际存在
     （仅检查相对路径，跳过 http(s)/mailto/锚点）；
  7. 6 个 *-plugin/plugin.json 是合法 JSON、内容完全一致，且符合
     Agent Plugins 1.0.0 核心字段与共享 extensions；marketplace.json 有效；
  8. assets/templates-html/ 外框解耦结构完整：assets/frame/ 公共部件存在、
     壳文件数量 == 18。交付产物的一致性由 inline-template.mjs 的确定性
     内联保证，不做产物与历史基准的比对。

退出码：0 表示全部通过，1 表示存在失败项。
"""

from __future__ import annotations

import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional, Tuple, Union

REPO_ROOT = Path(__file__).resolve().parent.parent
SKILLS_DIR = REPO_ROOT / "skills"
CODEX_PLUGIN_MANIFEST = REPO_ROOT / ".codex-plugin" / "plugin.json"
TRAE_PLUGIN_MANIFEST = REPO_ROOT / ".trae-plugin" / "plugin.json"
CLAUDE_PLUGIN_MANIFEST = REPO_ROOT / ".claude-plugin" / "plugin.json"
CLAUDE_MARKETPLACE_MANIFEST = REPO_ROOT / ".claude-plugin" / "marketplace.json"
OPENCODE_PLUGIN_MANIFEST = REPO_ROOT / ".opencode-plugin" / "plugin.json"
QODER_PLUGIN_MANIFEST = REPO_ROOT / ".qoder-plugin" / "plugin.json"
ZCODE_PLUGIN_MANIFEST = REPO_ROOT / ".zcode-plugin" / "plugin.json"
REGISTRY_MANIFEST = REPO_ROOT / "skills.registry.json"

PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
PLUGIN_EXTENSION_NAMESPACE = "com.github.hisn00w.asu-skills"
UNIFIED_PLUGIN_MANIFESTS = [
    CLAUDE_PLUGIN_MANIFEST,
    CODEX_PLUGIN_MANIFEST,
    TRAE_PLUGIN_MANIFEST,
    OPENCODE_PLUGIN_MANIFEST,
    QODER_PLUGIN_MANIFEST,
    ZCODE_PLUGIN_MANIFEST,
]
PLUGIN_MANIFEST_KEYS = {
    "$schema", "name", "version", "description", "author", "homepage",
    "repository", "license", "keywords", "extensions",
}
PLUGIN_AUTHOR_KEYS = {"name", "email", "url"}
REGISTRY_KEYS = {
    "comment", "name", "displayName", "description", "developerName",
    "category", "capabilities", "brandColor", "composerIcon", "logo",
    "websiteURL", "homepage", "repository", "license", "author",
    "keywordsBase", "entries",
}
ENTRY_KEYS = {"name", "zh", "en", "site", "excludeFrom"}
ZH_KEYS = {"menuLabel", "prompt", "deliverables"}
MARKETPLACE_CONFLICT_KEYS = {
    "version", "author", "homepage", "repository", "license", "keywords",
    "displayName", "description",
}

DESCRIPTION_MAX_LEN = 500

FRONTMATTER_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*\n", re.DOTALL)
MARKDOWN_LINK_RE = re.compile(r"\[[^\]]+\]\(([^)]+)\)")

INLINE_CODE_RE = re.compile(r"`([^`]+)`")
RESOURCE_PATH_RE = re.compile(
    r"(?<![\w@])(?:\.\.?/|[\w.-]+/)*[\w.-]+\.(?:html?|svg|png|jpe?g|gif|json|js|mjs|css|ya?ml|md)"
    r"(?:#[^\s)]+)?",
    re.IGNORECASE,
)
RESOURCE_EXTENSIONS = {
    ".css", ".gif", ".html", ".htm", ".jpeg", ".jpg", ".js", ".json",
    ".md", ".mjs", ".png", ".svg", ".yaml", ".yml",
}
IGNORED_DOCUMENT_BASENAMES = {"AGENTS.md", "AI_POLICY.md", "CONTRIBUTING.md"}


def extract_documented_resource_paths(text: str) -> List[str]:
    targets: List[str] = []

    def add(raw_target: str) -> None:
        target = raw_target.strip().split("#", 1)[0].rstrip(".,;:")
        if (not target or is_remote_or_anchor(target) or target.startswith("@")
                or any(marker in target for marker in ("<", ">", "{", "}", "*"))):
            return
        if Path(target).suffix.lower() not in RESOURCE_EXTENSIONS:
            return
        if Path(target).name in IGNORED_DOCUMENT_BASENAMES or target in targets:
            return
        targets.append(target)

    for match in MARKDOWN_LINK_RE.finditer(text):
        add(match.group(1))
    for match in INLINE_CODE_RE.finditer(text):
        for resource_match in RESOURCE_PATH_RE.finditer(match.group(1)):
            add(resource_match.group(0))
    return targets


def resolve_documented_resource(skill_dir: Path, target: str) -> Path:
    target = target.split("#", 1)[0]
    repo_root = REPO_ROOT.resolve()
    path = Path(target)
    if path.is_absolute():
        return path
    if "/" in target or "\\" in target or target.startswith((".", "..")):
        skill_path = (skill_dir / target).resolve()
        if skill_path.is_file():
            return skill_path
        repo_path = (repo_root / target).resolve()
        if repo_path.is_file():
            return repo_path
        return skill_path
    for root_name in ("assets", "references", "scripts", "lib"):
        root = repo_root / root_name
        if root.is_dir():
            matches = sorted(root.rglob(target))
            if matches:
                return matches[0].resolve()
    return (repo_root / target).resolve()


def is_repository_file(path: Path) -> bool:
    """Return whether a resolved file is contained by the repository."""
    repo_root = REPO_ROOT.resolve()
    try:
        path.resolve().relative_to(repo_root)
    except ValueError:
        return False
    return path.is_file()


def check_documented_resources(skill_dir: Path, report: Report, text: str) -> None:
    targets = extract_documented_resource_paths(text)
    if not targets:
        report.add(True, skill_dir.name, "SKILL.md 无明确的本地资源文件引用（跳过资源检查）")
        return
    missing = [
        target
        for target in targets
        if not is_repository_file(resolve_documented_resource(skill_dir, target))
    ]
    if missing:
        report.add(
            False,
            skill_dir.name,
            "SKILL.md 记录的资源文件不存在或位于仓库外：" + ", ".join(missing),
        )
    else:
        report.add(True, skill_dir.name, f"SKILL.md 记录的 {len(targets)} 个资源文件均存在")

REMOTE_RE = re.compile(r"^(?:https?|mailto):", re.IGNORECASE)


@dataclass
class CheckResult:
    """单条检查结果。"""

    ok: bool
    skill: str
    message: str

    def format(self) -> str:
        mark = "PASS" if self.ok else "FAIL"
        target = f"[{self.skill}]" if self.skill else "[repo]"
        return f"  {mark}  {target} {self.message}"


@dataclass
class Report:
    results: List[CheckResult] = field(default_factory=list)

    def add(self, ok: bool, skill: str, message: str) -> None:
        self.results.append(CheckResult(ok, skill, message))

    @property
    def passed(self) -> bool:
        return all(r.ok for r in self.results)

    def summary(self) -> str:
        total = len(self.results)
        failed = sum(1 for r in self.results if not r.ok)
        passed = total - failed
        head = f"skills validation: {passed}/{total} checks passed"
        if failed:
            head += f", {failed} failed"
        lines = [head, ""] + [r.format() for r in self.results]
        return "\n".join(lines)


# --------------------------------------------------------------------------- #
# 极简 YAML frontmatter 解析
# --------------------------------------------------------------------------- #
#
# 标准 yaml 第三方库并非在所有环境都可用，且 SKILL.md 的 frontmatter 只用
# 了最朴素的 `key: value` 形式。这里实现一个只覆盖这一形式的子集解析器：
#   - 只解析顶层标量键值；
#   - 值可带双引号或不带引号；
#   - 不解析嵌套结构、列表、多行字符串。
# 如果 frontmatter 使用了这些特性，解析会失败并报错，由调用方作为
# 检查失败处理 —— 这正是我们想要的"确定性"行为。
# --------------------------------------------------------------------------- #


def _strip_quotes(value: str) -> str:
    v = value.strip()
    if len(v) >= 2 and v[0] == v[-1] and v[0] in ('"', "'"):
        return v[1:-1]
    return v


def parse_frontmatter(text: str) -> Tuple[dict, str]:
    """解析 SKILL.md 顶部的 YAML frontmatter。

    返回 (dict, error_message)。dict 为空且 error_message 非空时表示解析失败。
    """
    match = FRONTMATTER_RE.match(text)
    if not match:
        return {}, "缺少 YAML frontmatter（应以 --- 开始并以 --- 结束）"

    body = match.group(1)
    data: dict = {}
    for raw_line in body.splitlines():
        line = raw_line.rstrip()
        if not line.strip() or line.strip().startswith("#"):
            continue
        if ":" not in line:
            return {}, f"frontmatter 行无法解析为 key: value：{line!r}"
        key, _, value = line.partition(":")
        key = key.strip()
        value = value.strip()
        if not key:
            return {}, f"frontmatter 行缺少 key：{line!r}"
        data[key] = _strip_quotes(value)
    return data, ""


# --------------------------------------------------------------------------- #
# 极简 agents/openai.yaml 解析
# --------------------------------------------------------------------------- #
#
# openai.yaml supports the top-level keys and one nested mapping used by the
# OpenAI skill metadata schema. A small parser keeps validation dependency-free;
# unsupported YAML constructs fail deterministically instead of being ignored.


def parse_simple_yaml(text: str) -> Tuple[dict, str]:
    """解析 openai.yaml 使用的顶层键和一层嵌套映射。"""
    data: dict = {}
    nested_key = None
    nested_indent = None

    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        indent = len(line) - len(line.lstrip())
        if ":" not in line:
            return {}, f"YAML 行无法解析为 key: value：{line!r}"
        key, _, value = line.strip().partition(":")
        key = key.strip()
        value = _strip_quotes(value)
        if not key:
            return {}, f"YAML 行缺少 key：{line!r}"

        if indent == 0:
            if key in data:
                return {}, f"YAML 重复键：{key!r}"
            if value:
                data[key] = value
                nested_key = None
                nested_indent = None
            else:
                data[key] = {}
                nested_key = key
                nested_indent = None
            continue

        if nested_key is None:
            return {}, f"YAML 存在没有顶层父键的嵌套键：{key!r}"
        if nested_indent is None:
            nested_indent = indent
        elif indent != nested_indent:
            return {}, "YAML 仅支持一层嵌套映射"
        if not value:
            return {}, f"YAML 不支持更深层嵌套或空值：{key!r}"
        nested = data[nested_key]
        if not isinstance(nested, dict):
            return {}, f"YAML 父键不是映射：{nested_key!r}"
        if key in nested:
            return {}, f"YAML 重复键：{nested_key}.{key}"
        nested[key] = value

    return data, ""


# --------------------------------------------------------------------------- #
# 检查项
# --------------------------------------------------------------------------- #


def is_remote_or_anchor(target: str) -> bool:
    if REMOTE_RE.match(target):
        return True
    if target.startswith("#") or target == "":
        return True
    return False


def resolve_local_link(skill_dir: Path, target: str) -> Path:
    """把 markdown 链接中的相对路径解析为仓库内的真实路径。

    链接可能带 # 锚点，先剥离；相对路径以 SKILL.md 所在目录为基准。
    """
    target = target.split("#", 1)[0]
    return (skill_dir / target).resolve()


def check_openai_interface(skill_dir: Path, skill_name: str, manifest: dict, report: Report) -> None:
    """校验 agents/openai.yaml 的 interface 元数据。

    OpenAI skill 元数据使用一层 interface 映射；即使 YAML 语法有效，
    缺失这些字段也会导致宿主无法展示或路由 skill。
    """
    interface = manifest.get("interface")
    if not isinstance(interface, dict):
        report.add(False, skill_name, "agents/openai.yaml 缺少 interface 对象")
        return
    report.add(True, skill_name, "agents/openai.yaml interface 为对象")

    required_fields = ("display_name", "short_description", "default_prompt")
    for field_name in required_fields:
        value = interface.get(field_name)
        if isinstance(value, str) and value.strip():
            report.add(True, skill_name, f"agents/openai.yaml interface.{field_name} 非空")
        else:
            report.add(False, skill_name, f"agents/openai.yaml interface.{field_name} 缺失或为空")

    for field_name in ("icon_small", "icon_large"):
        value = interface.get(field_name)
        if value is None:
            continue
        if not isinstance(value, str) or not value.strip():
            report.add(False, skill_name, f"agents/openai.yaml interface.{field_name} 必须是非空字符串")
            continue
        resolved = (skill_dir / value).resolve()
        if is_repository_file(resolved):
            report.add(True, skill_name, f"agents/openai.yaml interface.{field_name} 指向存在的资源（{value}）")
        else:
            report.add(
                False,
                skill_name,
                f"agents/openai.yaml interface.{field_name} 指向不存在或位于仓库外的资源：{value}",
            )


def check_skill(skill_dir: Path, report: Report) -> None:
    skill_name = skill_dir.name
    skill_md = skill_dir / "SKILL.md"

    if not skill_md.is_file():
        report.add(False, skill_name, "缺少 SKILL.md")
        return
    report.add(True, skill_name, "SKILL.md 存在")

    try:
        text = skill_md.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        report.add(False, skill_name, f"SKILL.md 非 UTF-8 编码：{exc}")
        return

    fm, err = parse_frontmatter(text)
    if err:
        report.add(False, skill_name, f"frontmatter 解析失败：{err}")
        return
    report.add(True, skill_name, "frontmatter 可解析")

    name = fm.get("name", "")
    description = fm.get("description", "")

    if not name:
        report.add(False, skill_name, "frontmatter 缺少 name 字段")
    elif name != skill_name:
        report.add(
            False,
            skill_name,
            f"frontmatter name ({name!r}) 与目录名 ({skill_name!r}) 不一致",
        )
    else:
        report.add(True, skill_name, f"name 与目录名一致（{name}）")

    if not description:
        report.add(False, skill_name, "description 为空")
    elif len(description) > DESCRIPTION_MAX_LEN:
        report.add(
            False,
            skill_name,
            f"description 过长（{len(description)} > {DESCRIPTION_MAX_LEN}），"
            "可能导致命令菜单截断或路由混乱",
        )
    else:
        report.add(True, skill_name, f"description 非空（{len(description)} 字符）")

    agents_yaml = skill_dir / "agents" / "openai.yaml"
    if not agents_yaml.is_file():
        report.add(False, skill_name, "缺少 agents/openai.yaml")
    else:
        try:
            yaml_text = agents_yaml.read_text(encoding="utf-8")
            parsed, yaml_err = parse_simple_yaml(yaml_text)
            if yaml_err:
                report.add(False, skill_name, f"agents/openai.yaml 解析失败：{yaml_err}")
            elif not parsed:
                report.add(False, skill_name, "agents/openai.yaml 为空或无有效键")
            else:
                report.add(True, skill_name, "agents/openai.yaml 可解析")
                check_openai_interface(skill_dir, skill_name, parsed, report)
        except UnicodeDecodeError as exc:
            report.add(False, skill_name, f"agents/openai.yaml 非 UTF-8 编码：{exc}")

    # 本地引用路径检查
    local_links: List[str] = []
    for match in MARKDOWN_LINK_RE.finditer(text):
        target = match.group(1)
        if is_remote_or_anchor(target):
            continue
        local_links.append(target)

    if not local_links:
        report.add(True, skill_name, "SKILL.md 无本地引用（跳过路径检查）")
    else:
        missing = []
        for target in local_links:
            resolved = resolve_local_link(skill_dir, target)
            if not resolved.exists():
                missing.append(target)
        if missing:
            report.add(
                False,
                skill_name,
                "SKILL.md 引用了不存在的本地路径：" + ", ".join(missing),
            )
        else:
            report.add(
                True,
                skill_name,
                f"SKILL.md 的 {len(local_links)} 个本地引用路径均存在",
            )


    check_documented_resources(skill_dir, report, text)


def read_json_manifest(
    path: Path,
    label: str,
    report: Report,
) -> Optional[Union[dict, list]]:
    if not path.is_file():
        report.add(False, "", f"缺少 {label}")
        return None
    report.add(True, "", f"{label} 存在")
    try:
        manifest = json.loads(path.read_text(encoding="utf-8-sig"))
    except json.JSONDecodeError as exc:
        report.add(False, "", f"{label} 非合法 JSON：{exc}")
        return None
    except UnicodeDecodeError as exc:
        report.add(False, "", f"{label} 非 UTF-8 编码：{exc}")
        return None
    report.add(True, "", f"{label} 为合法 JSON")
    return manifest


def check_marketplace_manifest(path: Path, label: str, report: Report) -> None:
    """校验 Claude marketplace.json：必填字段齐全，且不回写 plugin.json 元数据。"""
    manifest = read_json_manifest(path, label, report)
    if manifest is None:
        return
    if not isinstance(manifest, dict):
        report.add(False, "", f"{label} 顶层不是对象")
        return

    name = manifest.get("name")
    if isinstance(name, str) and name.strip():
        report.add(True, "", f"{label} name={name!r}")
    else:
        report.add(False, "", f"{label} 缺少 name")

    owner = manifest.get("owner")
    if isinstance(owner, dict) and isinstance(owner.get("name"), str) and owner["name"].strip():
        report.add(True, "", f"{label} owner.name 非空")
    else:
        report.add(False, "", f"{label} owner 缺失或 owner.name 为空")

    plugins = manifest.get("plugins")
    if not isinstance(plugins, list) or not plugins:
        report.add(False, "", f"{label} plugins 必须是非空数组")
        return

    for index, entry in enumerate(plugins, start=1):
        if not isinstance(entry, dict):
            report.add(False, "", f"{label} plugins[{index}] 不是对象")
            continue
        entry_name = entry.get("name")
        if isinstance(entry_name, str) and entry_name.strip():
            report.add(True, "", f"{label} plugins[{index}].name={entry_name!r}")
        else:
            report.add(False, "", f"{label} plugins[{index}] 缺少 name")

        source = entry.get("source")
        if isinstance(source, str) and source.startswith("./"):
            report.add(True, "", f"{label} plugins[{index}].source={source!r}")
        elif isinstance(source, dict) and source.get("source"):
            report.add(True, "", f"{label} plugins[{index}].source 为对象")
        else:
            report.add(False, "", f"{label} plugins[{index}].source 缺失或不是合法相对路径")

        conflicts = sorted(set(entry) & MARKETPLACE_CONFLICT_KEYS)
        if conflicts:
            report.add(False, "", f"{label} plugins[{index}] 含与 plugin.json 重复的字段：" + ", ".join(conflicts))
        else:
            report.add(True, "", f"{label} plugins[{index}] 未重复 plugin.json 元数据")


def check_unified_plugin_manifest(report: Report) -> None:
    """校验 6 个 *-plugin/plugin.json 完全一致且符合 Agent Plugins 1.0.0。"""
    manifests: List[dict] = []
    for path in UNIFIED_PLUGIN_MANIFESTS:
        label = str(path.relative_to(REPO_ROOT))
        manifest = read_json_manifest(path, label, report)
        if manifest is None:
            continue
        if not isinstance(manifest, dict):
            report.add(False, "", f"{label} 顶层不是对象")
            continue
        manifests.append(manifest)

    if len(manifests) != len(UNIFIED_PLUGIN_MANIFESTS):
        return

    serialized = {
        json.dumps(manifest, ensure_ascii=False, sort_keys=True)
        for manifest in manifests
    }
    if len(serialized) == 1:
        report.add(True, "", "6 个 plugin.json 内容完全一致")
    else:
        report.add(False, "", "6 个 plugin.json 内容不完全一致")
        return

    manifest = manifests[0]
    label = "统一 plugin.json"
    if manifest.get("$schema") == PLUGIN_SCHEMA:
        report.add(True, "", f"{label} $schema 指向 Agent Plugins 1.0.0")
    else:
        report.add(False, "", f"{label} $schema 不是 Agent Plugins 1.0.0")

    name = manifest.get("name")
    if (
        isinstance(name, str)
        and 1 <= len(name) <= 64
        and re.fullmatch(r"(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", name)
    ):
        report.add(True, "", f"{label} name={name!r}")
    else:
        report.add(False, "", f"{label} name 不符合 Agent Plugins 命名规则")

    unknown = sorted(set(manifest) - PLUGIN_MANIFEST_KEYS)
    if unknown:
        report.add(False, "", f"{label} 含不允许的顶层字段：" + ", ".join(unknown))
    else:
        report.add(True, "", f"{label} 顶层字段合法")

    author = manifest.get("author")
    if isinstance(author, dict) and not (set(author) - PLUGIN_AUTHOR_KEYS):
        report.add(True, "", f"{label} author 字段合法")
    else:
        report.add(False, "", f"{label} author 缺失或含不允许的字段")

    keywords = manifest.get("keywords")
    if isinstance(keywords, list) and all(isinstance(item, str) for item in keywords):
        report.add(True, "", f"{label} keywords 为字符串数组")
    else:
        report.add(False, "", f"{label} keywords 不是字符串数组")

    extensions = manifest.get("extensions")
    extension = (
        extensions.get(PLUGIN_EXTENSION_NAMESPACE)
        if isinstance(extensions, dict)
        else None
    )
    if not isinstance(extension, dict):
        report.add(False, "", f"{label} 缺少共享扩展 {PLUGIN_EXTENSION_NAMESPACE}")
        return
    report.add(True, "", f"{label} 共享扩展存在")

    capabilities = extension.get("capabilities")
    if isinstance(capabilities, list) and capabilities:
        report.add(True, "", f"{label} extension.capabilities={capabilities}")
    else:
        report.add(False, "", f"{label} extension.capabilities 为空或非列表")

    default_prompt = extension.get("defaultPrompt")
    has_project_guide = isinstance(default_prompt, list) and any(
        "/project-guide" in str(item) for item in default_prompt
    )
    has_interview = isinstance(default_prompt, list) and any(
        "/interview" in str(item) for item in default_prompt
    )
    if has_project_guide and has_interview:
        report.add(True, "", f"{label} defaultPrompt 覆盖 project-guide/interview")
    else:
        report.add(False, "", f"{label} defaultPrompt 未覆盖 project-guide/interview")

    for icon_field in ("composerIcon", "logo"):
        icon_path = extension.get(icon_field)
        if isinstance(icon_path, str) and (REPO_ROOT / icon_path).resolve().exists():
            report.add(True, "", f"{label} extension.{icon_field} 指向存在的资源（{icon_path}）")
        else:
            report.add(False, "", f"{label} extension.{icon_field} 缺失或指向不存在的资源")


def check_registry(skill_dirs: List[Path], report: Report) -> None:
    """校验 skills.registry.json：顶层仅含通用字段，且与 skills/ 目录一一对应。"""
    label = "skills.registry.json"
    manifest = read_json_manifest(REGISTRY_MANIFEST, label, report)
    if manifest is None:
        return
    if not isinstance(manifest, dict):
        report.add(False, "", f"{label} 顶层不是对象")
        return

    unknown = sorted(set(manifest) - REGISTRY_KEYS)
    if unknown:
        report.add(False, "", f"{label} 含宿主专用字段：" + ", ".join(unknown))
    else:
        report.add(True, "", f"{label} 只含通用字段")

    description = manifest.get("description")
    if isinstance(description, str) and description.strip():
        report.add(True, "", f"{label} description 非空")
    else:
        report.add(False, "", f"{label} 缺少通用 description")

    capabilities = manifest.get("capabilities")
    if isinstance(capabilities, list) and capabilities:
        report.add(True, "", f"{label} capabilities 非空")
    else:
        report.add(False, "", f"{label} 缺少非空 capabilities")

    entries = manifest.get("entries")
    if not isinstance(entries, list) or not entries:
        report.add(False, "", f"{label} 缺少非空 entries 列表")
        return
    seen = set()
    actual: set = set()
    for index, entry in enumerate(entries, start=1):
        if not isinstance(entry, dict):
            report.add(False, "", f"{label} entries[{index}] 不是对象")
            continue
        name = entry.get("name")
        if not isinstance(name, str) or not name:
            report.add(False, "", f"{label} entries[{index}] 缺少 name")
            continue
        if name in seen:
            report.add(False, "", f"{label} 重复入口: {name}")
        seen.add(name)
        actual.add(name)
        unknown_entry = sorted(set(entry) - ENTRY_KEYS)
        if unknown_entry:
            report.add(False, "", f"{label} 入口 {name} 含宿主专用字段：" + ", ".join(unknown_entry))
        zh = entry.get("zh")
        if isinstance(zh, dict):
            unknown_zh = sorted(set(zh) - ZH_KEYS)
            if unknown_zh:
                report.add(False, "", f"{label} 入口 {name} 的 zh 含宿主专用字段：" + ", ".join(unknown_zh))
        en = entry.get("en")
        for field in ("menuLabel", "prompt", "deliverables"):
            value = zh.get(field) if isinstance(zh, dict) else None
            if not isinstance(value, str) or not value.strip():
                report.add(False, "", f"{label} 入口 {name} 缺少 zh.{field}")
        for field in ("menu", "deliverables"):
            value = en.get(field) if isinstance(en, dict) else None
            if not isinstance(value, str) or not value.strip():
                report.add(False, "", f"{label} 入口 {name} 缺少 en.{field}")
    expected = {d.name for d in skill_dirs}
    if expected != actual:
        report.add(
            False,
            "",
            f"{label} 与 skills/ 目录不一致：registry 多出={sorted(actual - expected)}，目录多出={sorted(expected - actual)}",
        )
    else:
        report.add(True, "", f"{label} 覆盖全部 {len(actual)} 个 skill")

def check_templates(report: Report) -> None:
    """校验 assets/templates-html/ 的外框解耦结构。

    - assets/frame/ 公共部件存在（base.css / toolbar.css / toolbar.html / editor.js）；
    - 壳文件数量 == 18。

    交付产物的一致性由 skills/make-resume/scripts/inline-template.mjs 的确定性内联保证，
    不做产物与历史基准的比对。
    """
    templates_dir = REPO_ROOT / "assets" / "templates-html"
    if not templates_dir.is_dir():
        report.add(False, "templates", "缺少 assets/templates-html/")
        return

    frame_dir = REPO_ROOT / "assets" / "frame"
    for part in ("base.css", "toolbar.css", "toolbar.html", "editor.js"):
        report.add(
            (frame_dir / part).is_file(),
            "templates",
            f"frame/{part} 存在",
        )

    shells = sorted(p.name for p in templates_dir.glob("*.html"))
    report.add(
        len(shells) == 18,
        "templates",
        f"壳文件数量 == 18（当前 {len(shells)}）",
    )


def main() -> int:
    if not SKILLS_DIR.is_dir():
        print(f"skills 目录不存在：{SKILLS_DIR}", file=sys.stderr)
        return 1

    report = Report()

    skill_dirs = sorted(
        p for p in SKILLS_DIR.iterdir() if p.is_dir() and not p.name.startswith(".")
    )
    if not skill_dirs:
        report.add(False, "", "skills 目录下没有 skill 子目录")

    for skill_dir in skill_dirs:
        check_skill(skill_dir, report)

    check_unified_plugin_manifest(report)
    check_marketplace_manifest(
        CLAUDE_MARKETPLACE_MANIFEST,
        ".claude-plugin/marketplace.json",
        report,
    )
    check_registry(skill_dirs, report)
    check_templates(report)

    print(report.summary())
    return 0 if report.passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
