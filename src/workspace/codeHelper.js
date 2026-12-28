'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

function getExtensionForCompiler(compiler) {
  switch (String(compiler || 'GXX').toUpperCase()) {
    case 'GCC':
      return '.c';
    case 'PYTHON3':
      return '.py';
    case 'JAVAC':
      return '.java';
    default:
      return '.cpp';
  }
}

function getCommentPrefix(compiler) {
  return String(compiler || '').toUpperCase() === 'PYTHON3' ? '#' : '//';
}

function sanitizeFileName(name) {
  return String(name || 'problem')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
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

function buildStarterCode({
  problemSetId,
  problemSetProblemId,
  problemId = '0',
  problemType = 'PROGRAMMING',
  title = '',
  label = '',
  compiler = 'GXX',
  skeleton = ''
}) {
  const comment = getCommentPrefix(compiler);
  const header = `${comment} @pta problemSetId=${problemSetId} problemSetProblemId=${problemSetProblemId} problemId=${problemId || '0'} problemType=${problemType}`;
  const titleLine = label || title ? `${comment} ${[label, title].filter(Boolean).join(' ')}` : '';
  const top = [header, titleLine].filter(Boolean).join('\n');

  const upperCompiler = String(compiler || 'GXX').toUpperCase();
  if (problemType === 'CODE_COMPLETION') {
    const body = skeleton && skeleton.trim() ? skeleton.trim() : `${comment} 在此处实现题目要求的函数`;
    return `${top}\n\n${body}\n`;
  }

  if (upperCompiler === 'PYTHON3') {
    return `${top}\n\ndef solve():\n    pass\n\nif __name__ == "__main__":\n    solve()\n`;
  }

  if (upperCompiler === 'GCC') {
    return `${top}\n\n#include <stdio.h>\n\nint main(void) {\n    \n    return 0;\n}\n`;
  }

  if (upperCompiler === 'JAVAC') {
    return `${top}\n\nimport java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n    }\n}\n`;
  }

  return `${top}\n\n#include <iostream>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    \n    return 0;\n}\n`;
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

async function createOrOpenSolutionFile(problemMeta, compiler, vscode) {
  const cfg = vscode.workspace.getConfiguration('pta');
  const configuredDir = String(cfg.get('workspaceFolder') || '').trim();
  const activeFolder = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath;
  const targetDir = resolveTargetDirectory(configuredDir, activeFolder);

  fs.mkdirSync(targetDir, { recursive: true });

  const ext = getExtensionForCompiler(compiler);
  const baseName = sanitizeFileName(
    [problemMeta.label, problemMeta.title || problemMeta.problemSetProblemId].filter(Boolean).join('_')
  );
  const filePath = path.join(targetDir, `${baseName}${ext}`);

  if (!fs.existsSync(filePath)) {
    const content = buildStarterCode({ ...problemMeta, compiler });
    fs.writeFileSync(filePath, content, 'utf8');
  }

  const doc = await vscode.workspace.openTextDocument(filePath);
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, preview: false });
  return filePath;
}

module.exports = {
  getExtensionForCompiler,
  parsePtaHeader,
  buildStarterCode,
  resolveTargetDirectory,
  createOrOpenSolutionFile
};
