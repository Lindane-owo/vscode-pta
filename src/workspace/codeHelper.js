'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const TEMPLATE_LANGS = [
  { label: 'C (GCC)', compiler: 'GCC', langKey: 'c' },
  { label: 'C++ (GXX / CLANGXX)', compiler: 'GXX', langKey: 'cpp' },
  { label: 'Python 3 (PYTHON3)', compiler: 'PYTHON3', langKey: 'python' },
  { label: 'Java (JAVAC)', compiler: 'JAVAC', langKey: 'java' },
  { label: 'Rust (RUSTC)', compiler: 'RUSTC', langKey: 'rust' }
];

function getExtensionForCompiler(compiler) {
  switch (String(compiler || 'GXX').toUpperCase()) {
    case 'GCC':
      return '.c';
    case 'PYTHON3':
      return '.py';
    case 'JAVAC':
      return '.java';
    case 'RUSTC':
      return '.rs';
    default:
      return '.cpp';
  }
}

function getTemplateLangKey(compiler) {
  switch (String(compiler || 'GXX').toUpperCase()) {
    case 'GCC':
      return 'c';
    case 'PYTHON3':
      return 'python';
    case 'JAVAC':
      return 'java';
    case 'RUSTC':
      return 'rust';
    default:
      return 'cpp';
  }
}

function getCommentPrefix(compiler) {
  return String(compiler || '').toUpperCase() === 'PYTHON3' ? '#' : '//';
}

function getBuiltinTemplateBody(compiler) {
  const upperCompiler = String(compiler || 'GXX').toUpperCase();
  if (upperCompiler === 'PYTHON3') {
    return 'def solve():\n    $0pass\n\nif __name__ == "__main__":\n    solve()\n';
  }
  if (upperCompiler === 'GCC') {
    return '#include <stdio.h>\n\nint main(void) {\n    $0\n    return 0;\n}\n';
  }
  if (upperCompiler === 'JAVAC') {
    return 'import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        $0\n    }\n}\n';
  }
  if (upperCompiler === 'RUSTC') {
    return 'fn main() {\n    $0\n}\n';
  }
  return '#include <iostream>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    $0\n    return 0;\n}\n';
}

function formatLocalDateParts(now = new Date()) {
  const d = now instanceof Date ? now : new Date(now);
  const pad = (n) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return { date, datetime: `${date} ${time}` };
}

function renderTemplateContent(templateText, vars = {}) {
  const allowed = new Set(['title', 'label', 'fullTitle', 'url', 'date', 'datetime', 'compiler']);
  return String(templateText || '').replace(/\$\{([a-zA-Z]+)\}/g, (match, key) => {
    if (!allowed.has(key) || !(key in vars)) {
      return match;
    }
    return String(vars[key] ?? '');
  });
}

function extractCursorPosition(text) {
  const raw = String(text || '');
  const idx = raw.indexOf('$0');
  if (idx === -1) {
    return { content: raw, cursor: null };
  }
  const before = raw.slice(0, idx);
  const lines = before.split(/\r?\n/);
  const cursor = {
    line: lines.length - 1,
    character: lines[lines.length - 1].length
  };
  return {
    content: raw.slice(0, idx) + raw.slice(idx + 2),
    cursor
  };
}

function expandTemplatePath(rawPath, activeFolder) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed === '~') {
    return os.homedir();
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }
  return activeFolder ? path.resolve(activeFolder, trimmed) : path.resolve(trimmed);
}

function getManagedTemplatePath(globalStorageDir, compiler) {
  if (!globalStorageDir) {
    return '';
  }
  return path.join(globalStorageDir, 'templates', `template${getExtensionForCompiler(compiler)}`);
}

function readFileIfRegular(filePath) {
  if (!filePath) {
    return null;
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function resolveCustomTemplate({ compiler, configuredFiles, globalStorageDir, activeFolder } = {}) {
  const langKey = getTemplateLangKey(compiler);
  const configuredRaw =
    configuredFiles && typeof configuredFiles === 'object' ? configuredFiles[langKey] : '';
  if (typeof configuredRaw === 'string' && configuredRaw.trim()) {
    const resolvedPath = expandTemplatePath(configuredRaw, activeFolder);
    const content = readFileIfRegular(resolvedPath);
    if (content !== null) {
      return { content, source: 'configured', filePath: resolvedPath };
    }
  }

  const managedPath = getManagedTemplatePath(globalStorageDir, compiler);
  const managedContent = readFileIfRegular(managedPath);
  if (managedContent !== null) {
    return { content: managedContent, source: 'managed', filePath: managedPath };
  }

  return null;
}

function sanitizeFileName(name) {
  return String(name || 'problem')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
}

function sanitizeAsciiToken(str) {
  return String(str || '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '');
}

function getShortProblemId(problemMeta) {
  const raw = String(problemMeta.problemSetProblemId || problemMeta.problemId || '0').replace(/[^A-Za-z0-9]/g, '');
  if (!raw) {
    return '0';
  }
  return raw.slice(-6);
}

function isSameProblemFile(filePath, problemMeta) {
  const content = readFileIfRegular(filePath);
  if (content === null) {
    return false;
  }
  const header = parsePtaHeader(content);
  if (!header) {
    return false;
  }
  return (
    String(header.problemSetId) === String(problemMeta.problemSetId) &&
    String(header.problemSetProblemId) === String(problemMeta.problemSetProblemId)
  );
}

function resolveSolutionFilePath({ targetDir, problemMeta, compiler, fileNameStyle = 'ascii' }) {
  const ext = getExtensionForCompiler(compiler);
  const shortId = getShortProblemId(problemMeta);
  const fullId = sanitizeAsciiToken(problemMeta.problemSetProblemId || problemMeta.problemId || '0') || '0';
  const asciiLabel = sanitizeAsciiToken(problemMeta.label);

  const pickUnique = (dir, candidates) => {
    for (const name of candidates) {
      const candidatePath = path.join(dir, name);
      if (!fs.existsSync(candidatePath) || isSameProblemFile(candidatePath, problemMeta)) {
        return candidatePath;
      }
    }
    return path.join(dir, candidates[candidates.length - 1]);
  };

  if (fileNameStyle === 'title') {
    const baseName = sanitizeFileName(
      [problemMeta.label, problemMeta.title || problemMeta.problemSetProblemId].filter(Boolean).join('_')
    );
    return path.join(targetDir, `${baseName}${ext}`);
  }

  if (fileNameStyle === 'id') {
    return path.join(targetDir, `${fullId}${ext}`);
  }

  const candidates = asciiLabel
    ? [`${asciiLabel}${ext}`, `${asciiLabel}_${shortId}${ext}`, `${asciiLabel}_${fullId}${ext}`]
    : [`pta_${shortId}${ext}`, `pta_${fullId}${ext}`];

  if (fileNameStyle === 'byProblemSet') {
    const psDir = path.join(targetDir, sanitizeAsciiToken(problemMeta.problemSetId) || 'default');
    return pickUnique(psDir, candidates);
  }

  return pickUnique(targetDir, candidates);
}

function extractJudgePreamble(judgeProgram) {
  const normalized = String(judgeProgram || '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return '';
  }

  let cutIndex = normalized.length;
  const placeholderMatch = normalized.match(
    /\/\*\s*(?:你的代码将被嵌在这里|请在这里填写答案|Your code will be embedded here)[\s\S]*?\*\//i
  );
  if (placeholderMatch && placeholderMatch.index < cutIndex) {
    cutIndex = placeholderMatch.index;
  }

  const mainMatch = normalized.match(/(?:^|\n)[ \t]*(?:int|void|signed)\s+main\s*\(/);
  if (mainMatch && mainMatch.index < cutIndex) {
    cutIndex = mainMatch.index;
  }

  const lines = normalized.slice(0, cutIndex).split('\n');
  const codeStartRegex =
    /^\s*(?:#|\/\/|\/\*|int\b|void\b|char\b|double\b|float\b|long\b|short\b|unsigned\b|signed\b|struct\b|typedef\b|enum\b|const\b|static\b|extern\b|class\b|using\b|namespace\b|template\b|bool\b)/;

  let startIdx = 0;
  while (startIdx < lines.length) {
    const line = lines[startIdx];
    if (!line.trim()) {
      startIdx += 1;
      continue;
    }
    if (codeStartRegex.test(line) || !/[\u4e00-\u9fff]/.test(line)) {
      break;
    }
    startIdx += 1;
  }

  return lines.slice(startIdx).join('\n').trim();
}

function stripPtaContext(code) {
  const raw = String(code || '');
  if (!raw.includes('@pta-context')) {
    return raw;
  }
  const regionRegex =
    /^[ \t]*(?:\/\/|#)[ \t]*#region[ \t]+@pta-context[^\r\n]*\r?\n[\s\S]*?^[ \t]*(?:\/\/|#)[ \t]*#endregion[ \t]+@pta-context[^\r\n]*(?:\r?\n)?/gm;
  return raw.replace(regionRegex, '').replace(/\n{3,}/g, '\n\n');
}

function parsePtaHeader(text) {
  const head = String(text || '').split(/\r?\n/).slice(0, 20);
  for (const line of head) {
    if (!line.includes('@pta')) {
      continue;
    }
    const psMatch = line.match(/problemSetId=([^\s]+)/);
    const pspMatch = line.match(/problemSetProblemId=([^\s]+)/);
    const pidMatch = line.match(/problemId=([^\s]+)/);
    const typeMatch = line.match(/problemType=([^\s]+)/);
    if (psMatch && pspMatch) {
      return {
        problemSetId: psMatch[1],
        problemSetProblemId: pspMatch[1],
        problemId: pidMatch ? pidMatch[1] : '0',
        problemType: typeMatch ? typeMatch[1] : 'PROGRAMMING'
      };
    }
  }
  return null;
}

function buildStarterCodeWithCursor({
  problemSetId,
  problemSetProblemId,
  problemId = '0',
  problemType = 'PROGRAMMING',
  title = '',
  label = '',
  compiler = 'GXX',
  skeleton = '',
  judgeProgram = '',
  customTemplate = '',
  url = '',
  now = new Date()
}) {
  const comment = getCommentPrefix(compiler);
  const header = `${comment} @pta problemSetId=${problemSetId} problemSetProblemId=${problemSetProblemId} problemId=${problemId || '0'} problemType=${problemType}`;
  const fullTitle = [label, title].filter(Boolean).join(' ');
  const titleLine = fullTitle ? `${comment} ${fullTitle}` : '';
  const top = [header, titleLine].filter(Boolean).join('\n');

  if (problemType === 'CODE_COMPLETION') {
    const body = skeleton && skeleton.trim() ? skeleton.trim() : `${comment} 在此处实现题目要求的函数`;
    const bodyWithCursor = body.replace(/\{\n([ \t]*)\n\}/, '{\n$1$0\n}');
    const preamble = extractJudgePreamble(judgeProgram);
    if (preamble) {
      const regionStart = `${comment} #region @pta-context (仅用于本地补全与语法检查，提交与本地测试时自动移除)`;
      const regionEnd = `${comment} #endregion @pta-context`;
      const contextFoldLine = top.split('\n').length;
      const rawOutput = `${top}\n${regionStart}\n${preamble}\n${regionEnd}\n\n${bodyWithCursor}\n`;
      const { content, cursor } = extractCursorPosition(rawOutput);
      return { content, cursor, contextFoldLine };
    }
    const rawOutput = `${top}\n\n${bodyWithCursor}\n`;
    const { content, cursor } = extractCursorPosition(rawOutput);
    return { content, cursor, contextFoldLine: null };
  }

  const upperCompiler = String(compiler || 'GXX').toUpperCase();
  const resolvedUrl =
    url || `https://pintia.cn/problem-sets/${problemSetId}/exam/problems/${problemSetProblemId}`;
  const { date, datetime } = formatLocalDateParts(now);

  let rawOutput;
  if (typeof customTemplate === 'string' && customTemplate.trim() !== '') {
    const rendered = renderTemplateContent(customTemplate, {
      title,
      label,
      fullTitle,
      url: resolvedUrl,
      date,
      datetime,
      compiler: upperCompiler
    });
    const hasHeader = rendered.includes('@pta');
    const combined = hasHeader ? rendered : `${header}\n\n${rendered}`;
    rawOutput = combined.endsWith('\n') ? combined : `${combined}\n`;
  } else {
    rawOutput = `${top}\n\n${getBuiltinTemplateBody(upperCompiler)}`;
  }

  return extractCursorPosition(rawOutput);
}

function buildStarterCode(options) {
  return buildStarterCodeWithCursor(options).content;
}

function resolveTargetDirectory(configuredDir, activeFolder) {
  const custom = String(configuredDir || '').trim();
  if (custom) {
    return custom;
  }

  if (activeFolder) {
    if (path.basename(activeFolder).toLowerCase() === 'pta') {
      return activeFolder;
    }
    try {
      const entries = fs.readdirSync(activeFolder, { withFileTypes: true });
      const existing = entries.find(
        (entry) => entry.isDirectory() && entry.name.toLowerCase() === 'pta'
      );
      if (existing) {
        return path.join(activeFolder, existing.name);
      }
    } catch {
      // Ignore read errors and fall back to default PTA subfolder
    }
    return path.join(activeFolder, 'PTA');
  }

  return path.join(os.homedir(), 'PTA');
}

async function createOrOpenSolutionFile(problemMeta, compiler, vscode, context = null) {
  const cfg = vscode.workspace.getConfiguration('pta');
  const configuredDir = String(cfg.get('workspaceFolder') || '').trim();
  const configuredFiles = cfg.get('templateFiles', {});
  const fileNameStyle = String(cfg.get('fileNameStyle', 'ascii') || 'ascii').trim();
  const globalStorageDir = context && context.globalStorageUri ? context.globalStorageUri.fsPath : '';
  const activeFolder = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  const targetDir = resolveTargetDirectory(configuredDir, activeFolder);

  const filePath = resolveSolutionFilePath({ targetDir, problemMeta, compiler, fileNameStyle });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  let cursor = null;
  let contextFoldLine = null;
  if (!fs.existsSync(filePath)) {
    const custom =
      problemMeta.problemType === 'CODE_COMPLETION'
        ? null
        : resolveCustomTemplate({ compiler, configuredFiles, globalStorageDir, activeFolder });
    const built = buildStarterCodeWithCursor({
      ...problemMeta,
      compiler,
      customTemplate: custom ? custom.content : ''
    });
    fs.writeFileSync(filePath, built.content, 'utf8');
    cursor = built.cursor;
    contextFoldLine = built.contextFoldLine ?? null;
  }

  const doc = await vscode.workspace.openTextDocument(filePath);
  const editor = await vscode.window.showTextDocument(doc, {
    viewColumn: vscode.ViewColumn.One,
    preview: false
  });
  if (contextFoldLine !== null && editor) {
    try {
      await vscode.commands.executeCommand('editor.fold', { selectionLines: [contextFoldLine] });
    } catch {
      // Folding is best-effort
    }
  }
  if (cursor && editor) {
    const pos = new vscode.Position(cursor.line, cursor.character);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos));
  }
  return filePath;
}

async function editStarterTemplate(vscode, context) {
  const cfg = vscode.workspace.getConfiguration('pta');
  const configuredFiles = cfg.get('templateFiles', {});
  const defaultCompiler = String(cfg.get('defaultCompiler', 'GCC')).toUpperCase();
  const globalStorageDir = context && context.globalStorageUri ? context.globalStorageUri.fsPath : '';
  const activeFolder = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;

  const items = TEMPLATE_LANGS.map((lang) => {
    const resolved = resolveCustomTemplate({
      compiler: lang.compiler,
      configuredFiles,
      globalStorageDir,
      activeFolder
    });
    const isCurrent = getTemplateLangKey(defaultCompiler) === lang.langKey;
    let status = '使用内置默认';
    if (resolved && resolved.source === 'configured') {
      status = `外部文件: ${resolved.filePath}`;
    } else if (resolved && resolved.source === 'managed') {
      status = '已自定义（插件模板文件）';
    }
    return {
      label: `${lang.label}${isCurrent ? '（当前默认）' : ''}`,
      description: status,
      lang
    };
  });

  items.push({
    label: '$(discard) 重置某语言缺省源为内置默认',
    description: '移除插件保存的自定义模板文件',
    action: 'reset'
  });

  const picked = await vscode.window.showQuickPick(items, {
    title: '编辑 PTA 自定义缺省源（仅对编程题生效）',
    placeHolder: '选择要编辑的语言模板'
  });
  if (!picked) {
    return;
  }

  if (picked.action === 'reset') {
    const resetTarget = await vscode.window.showQuickPick(
      TEMPLATE_LANGS.map((lang) => ({ label: lang.label, lang })),
      { title: '选择要重置的语言模板' }
    );
    if (!resetTarget) {
      return;
    }
    const managedPath = getManagedTemplatePath(globalStorageDir, resetTarget.lang.compiler);
    let deleted = false;
    if (managedPath && fs.existsSync(managedPath)) {
      fs.unlinkSync(managedPath);
      deleted = true;
    }
    const extPath =
      configuredFiles && typeof configuredFiles === 'object'
        ? String(configuredFiles[resetTarget.lang.langKey] || '').trim()
        : '';
    if (extPath) {
      vscode.window.showInformationMessage(
        `${resetTarget.lang.label} 的插件模板已重置；注意设置项 pta.templateFiles.${resetTarget.lang.langKey} 仍指向外部文件，如需完全恢复默认请在设置中清空。`
      );
    } else if (deleted) {
      vscode.window.showInformationMessage(`已将 ${resetTarget.lang.label} 缺省源重置为内置默认。`);
    } else {
      vscode.window.showInformationMessage(`${resetTarget.lang.label} 当前已使用内置默认模板。`);
    }
    return;
  }

  const { compiler, langKey, label } = picked.lang;
  const configuredRaw =
    configuredFiles && typeof configuredFiles === 'object' ? String(configuredFiles[langKey] || '').trim() : '';
  const targetPath = configuredRaw
    ? expandTemplatePath(configuredRaw, activeFolder)
    : getManagedTemplatePath(globalStorageDir, compiler);

  if (!targetPath) {
    vscode.window.showErrorMessage('未能确定模板文件路径，请检查 pta.templateFiles 设置。');
    return;
  }

  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  if (!fs.existsSync(targetPath)) {
    fs.writeFileSync(targetPath, getBuiltinTemplateBody(compiler), 'utf8');
  }

  const doc = await vscode.workspace.openTextDocument(targetPath);
  await vscode.window.showTextDocument(doc, { preview: false });
  vscode.window.showInformationMessage(
    `已打开 ${label} 缺省源模板（支持占位符: \${title}, \${label}, \${fullTitle}, \${url}, \${date}, \${datetime}, \${compiler} 及光标定位 $0；仅对编程题生效）。`
  );
}

module.exports = {
  getExtensionForCompiler,
  getTemplateLangKey,
  getBuiltinTemplateBody,
  renderTemplateContent,
  extractCursorPosition,
  resolveCustomTemplate,
  extractJudgePreamble,
  stripPtaContext,
  parsePtaHeader,
  buildStarterCodeWithCursor,
  buildStarterCode,
  resolveTargetDirectory,
  resolveSolutionFilePath,
  createOrOpenSolutionFile,
  editStarterTemplate
};
