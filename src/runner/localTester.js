'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { stripPtaContext } = require('../workspace/codeHelper');

const LANGUAGE_BY_EXTENSION = new Map([
  ['.c', 'c'],
  ['.cpp', 'cpp'],
  ['.cc', 'cpp'],
  ['.cxx', 'cpp'],
  ['.py', 'python'],
  ['.java', 'java'],
  ['.rs', 'rust']
]);

function getLocalTestLanguage(filePath) {
  return LANGUAGE_BY_EXTENSION.get(path.extname(filePath).toLowerCase()) || '';
}

function getPtaConfigValue(vscode, key) {
  return String(vscode.workspace.getConfiguration('pta').get(key, '') || '').trim();
}

function swapCompilerExecutable(compilerPath, isC) {
  const lastSep = Math.max(compilerPath.lastIndexOf('/'), compilerPath.lastIndexOf('\\'));
  const base = lastSep === -1 ? compilerPath : compilerPath.slice(lastSep + 1);
  let swapped = base;
  if (isC && /g\+\+/i.test(base)) {
    swapped = base.replace(/g\+\+/i, 'gcc');
  } else if (!isC && /gcc/i.test(base)) {
    swapped = base.replace(/gcc/i, 'g++');
  }
  if (lastSep === -1) {
    return swapped;
  }
  return path.join(compilerPath.slice(0, lastSep), swapped);
}

function resolveCppCompiler(vscode, filePath) {
  const isC = path.extname(filePath).toLowerCase() === '.c';
  const ptaCfg = vscode.workspace.getConfiguration('pta');
  const customPath = String(ptaCfg.get('cppCompilerPath') || '').trim();
  if (customPath) {
    return swapCompilerExecutable(customPath, isC);
  }

  const cppCfg = vscode.workspace.getConfiguration('C_Cpp');
  const cppDefault = String(cppCfg.get('default.compilerPath') || '').trim();
  if (cppDefault) {
    return swapCompilerExecutable(cppDefault, isC);
  }

  return isC ? 'gcc' : 'g++';
}

function resolveJavaCompiler(vscode) {
  return getPtaConfigValue(vscode, 'javaCompilerPath') || 'javac';
}

function resolveJavaRuntime(vscode, compilerPath) {
  const customRuntime = getPtaConfigValue(vscode, 'javaRuntimePath');
  if (customRuntime) {
    return customRuntime;
  }
  const base = path.basename(compilerPath);
  if (!/^javac(?:\.exe)?$/i.test(base)) {
    return 'java';
  }
  const runtimeName = base.replace(/javac/i, 'java');
  const hasSep = compilerPath.includes('/') || compilerPath.includes('\\');
  if (!hasSep) {
    return runtimeName;
  }
  const siblingRuntime = path.join(path.dirname(compilerPath), runtimeName);
  return fs.existsSync(siblingRuntime) ? siblingRuntime : 'java';
}

function resolveRustCompiler(vscode) {
  return getPtaConfigValue(vscode, 'rustCompilerPath') || 'rustc';
}

function normalizeOutput(str) {
  return String(str || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '');
}

function compileWith(command, args, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error((stderr || stdout || error.message || '').trim()));
        return;
      }
      resolve();
    });
  });
}

function runCommand(command, args, input, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ stdout, stderr: err.message, exitCode: -1, timedOut: false, elapsedMs: Date.now() - start, spawnError: err });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode: code, timedOut, elapsedMs: Date.now() - start });
    });

    if (input !== undefined && input !== null) {
      child.stdin.write(String(input));
    }
    child.stdin.end();
  });
}

function resolvePythonCommand() {
  return new Promise((resolve) => {
    execFile('python', ['--version'], { timeout: 3000 }, (err) => {
      if (!err) {
        resolve('python');
        return;
      }
      resolve('python3');
    });
  });
}

function findMatchingBrace(code, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < code.length; i += 1) {
    if (code[i] === '{') {
      depth += 1;
    } else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        return code.slice(openIndex + 1, i);
      }
    }
  }
  return null;
}

function stripJavaCommentsAndStrings(source) {
  const text = String(source || '');
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    const next = text[i + 1];
    if (char === '/' && next === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') {
        i += 1;
      }
      out += ' ';
      continue;
    }
    if (char === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (char === '"' || char === "'") {
      const quote = char;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') {
          i += 2;
        } else if (text[i] === quote) {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      out += quote === '"' ? '""' : "''";
      continue;
    }
    out += char;
    i += 1;
  }
  return out;
}

function detectJavaMainInfo(source) {
  const code = stripJavaCommentsAndStrings(source);
  const packageMatch = /^\s*package\s+([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*;/m.exec(code);
  const packageName = packageMatch ? packageMatch[1].replace(/\s+/g, '') : '';

  const classRegex =
    /\b(?:(public)\s+)?(?:(?:final|abstract|static|strictfp|sealed|non-sealed)\s+)*(?:class|enum|record)\s+([A-Za-z_$][\w$]*)/g;
  const candidates = [];
  let match;
  while ((match = classRegex.exec(code))) {
    let depth = 0;
    for (let i = 0; i < match.index; i += 1) {
      if (code[i] === '{') {
        depth += 1;
      } else if (code[i] === '}') {
        depth -= 1;
      }
    }
    const openIndex = code.indexOf('{', match.index + match[0].length);
    const body = openIndex === -1 ? null : findMatchingBrace(code, openIndex);
    if (body === null) {
      continue;
    }
    candidates.push({
      className: match[2],
      isPublic: Boolean(match[1]),
      hasMain: /\bstatic\b[^;{}]*\bvoid\s+main\s*\(/.test(body),
      depth
    });
  }

  const topLevel = candidates.filter((candidate) => candidate.depth === 0);
  const pool = topLevel.length > 0 ? topLevel : candidates;
  const chosen =
    pool.find((candidate) => candidate.isPublic && candidate.hasMain) ||
    pool.find((candidate) => candidate.isPublic) ||
    pool.find((candidate) => candidate.hasMain) ||
    pool[0];
  if (!chosen) {
    return null;
  }

  return {
    className: chosen.className,
    packageName,
    qualifiedName: packageName ? `${packageName}.${chosen.className}` : chosen.className,
    hasMain: chosen.hasMain
  };
}

function sanitizeJudgeProgram(judgeProgram) {
  const lines = String(judgeProgram || '').replace(/\r\n/g, '\n').split('\n');
  const codeStartRegex =
    /^\s*(?:#|\/\/|\/\*|int\b|void\b|char\b|double\b|float\b|long\b|short\b|unsigned\b|signed\b|struct\b|typedef\b|enum\b|const\b|static\b|extern\b|class\b|using\b|namespace\b|template\b|bool\b|public\b|private\b|protected\b|import\b|package\b|fn\b|use\b|impl\b|mod\b|let\b)/;
  let reachedCode = false;
  return lines
    .map((line) => {
      if (reachedCode || !line.trim()) {
        return line;
      }
      if (codeStartRegex.test(line)) {
        reachedCode = true;
        return line;
      }
      if (/[\u4e00-\u9fff]/.test(line)) {
        return `// ${line}`;
      }
      reachedCode = true;
      return line;
    })
    .join('\n');
}

function spliceJudgeProgram(userCode, judgeProgram) {
  const judge = sanitizeJudgeProgram(judgeProgram);
  if (!judge) {
    return null;
  }
  const placeholderRegex =
    /\/\*\s*(?:你的代码将被嵌在这里|请在这里填写答案|Your code will be embedded here)[\s\S]*?\*\//i;
  if (!placeholderRegex.test(judge)) {
    return null;
  }
  const cleanCode = stripPtaContext(userCode);
  return judge.replace(placeholderRegex, () => cleanCode);
}

async function runLocalTests({
  vscode,
  outputChannel,
  filePath,
  samples,
  title,
  problemType,
  judgeProgram
}) {
  outputChannel.show(true);
  outputChannel.clear();
  outputChannel.appendLine(`=== PTA 本地样例测试: ${title || path.basename(filePath)} ===`);
  outputChannel.appendLine(`源文件: ${filePath}`);

  if (!samples || samples.length === 0) {
    outputChannel.appendLine('未从题面中提取到可用样例。');
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const language = getLocalTestLanguage(filePath);
  if (!language) {
    outputChannel.appendLine(
      `暂仅支持本地自动测试 C / C++ / Python / Java / Rust 文件（当前文件: ${ext || '无扩展名'}）。`
    );
    return;
  }

  const runTimeoutMs = language === 'java' ? 10000 : 3000;
  let workDir = null;
  try {
    let runCmd;
    let runArgs = [];

    if (language === 'python') {
      runCmd = await resolvePythonCommand();
      runArgs = [filePath];
      outputChannel.appendLine(`解释器: ${runCmd}`);
    } else {
      workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pta-local-'));
      let synthesizedSource = null;

      if (problemType === 'CODE_COMPLETION') {
        const userCode = fs.readFileSync(filePath, 'utf8');
        const cleanUserCode = stripPtaContext(userCode);
        if (!/\bmain\s*\(/.test(cleanUserCode)) {
          const combined = spliceJudgeProgram(cleanUserCode, judgeProgram);
          if (!combined) {
            outputChannel.appendLine(
              '当前为函数题且未检测到裁判测试程序占位符，无法单独本地编译运行，请直接点击「提交代码」由 PTA 裁判程序评测。'
            );
            return;
          }
          synthesizedSource = combined;
          outputChannel.appendLine('已自动将函数实现嵌入裁判测试程序进行本地编译。');
        }
      }

      let sourceToCompile = filePath;
      let compiler;
      let compileArgs;
      let runtimeInfo = '';

      if (language === 'java') {
        const sourceText = synthesizedSource !== null ? synthesizedSource : fs.readFileSync(filePath, 'utf8');
        const javaInfo = detectJavaMainInfo(sourceText);
        if (!javaInfo) {
          outputChannel.appendLine('未在 Java 源码中找到类定义，无法在本地编译运行。');
          return;
        }
        if (!javaInfo.hasMain) {
          outputChannel.appendLine('警告: 未检测到 static void main，编译通过后仍可能无法运行。');
        }
        sourceToCompile = path.join(workDir, `${javaInfo.className}.java`);
        fs.writeFileSync(sourceToCompile, sourceText, 'utf8');

        compiler = resolveJavaCompiler(vscode);
        const javaRuntime = resolveJavaRuntime(vscode, compiler);
        compileArgs = ['-encoding', 'UTF-8', '-d', workDir, sourceToCompile];
        runCmd = javaRuntime;
        runArgs = ['-Dfile.encoding=UTF-8', '-cp', workDir, javaInfo.qualifiedName];
        runtimeInfo = `运行器: ${javaRuntime} (主类 ${javaInfo.qualifiedName})`;
      } else if (language === 'rust') {
        if (synthesizedSource !== null) {
          sourceToCompile = path.join(workDir, `pta_judge_${Date.now()}.rs`);
          fs.writeFileSync(sourceToCompile, synthesizedSource, 'utf8');
        }
        compiler = resolveRustCompiler(vscode);
        const exePath = path.join(
          workDir,
          `pta_test_${Date.now()}${process.platform === 'win32' ? '.exe' : ''}`
        );
        compileArgs = ['--edition=2021', '-O', sourceToCompile, '-o', exePath];
        runCmd = exePath;
        runArgs = [];
      } else {
        if (synthesizedSource !== null) {
          sourceToCompile = path.join(workDir, `pta_judge_${Date.now()}${ext}`);
          fs.writeFileSync(sourceToCompile, synthesizedSource, 'utf8');
        }
        compiler = resolveCppCompiler(vscode, filePath);
        const exePath = path.join(
          workDir,
          `pta_test_${Date.now()}${process.platform === 'win32' ? '.exe' : ''}`
        );
        compileArgs =
          ext === '.c'
            ? ['-std=c11', '-O2', sourceToCompile, '-o', exePath]
            : ['-std=c++17', '-O2', sourceToCompile, '-o', exePath];
        runCmd = exePath;
        runArgs = [];
      }

      outputChannel.appendLine(`编译器: ${compiler}`);
      if (runtimeInfo) {
        outputChannel.appendLine(runtimeInfo);
      }
      outputChannel.appendLine('正在编译...');

      try {
        await compileWith(compiler, compileArgs, language === 'java' ? 30000 : 15000);
      } catch (err) {
        outputChannel.appendLine('\n[编译失败]');
        outputChannel.appendLine(err instanceof Error ? err.message : String(err));
        return;
      }
    }

    let passed = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const sample = samples[i];
      const result = await runCommand(runCmd, runArgs, `${sample.input}\n`, runTimeoutMs);
      const actual = normalizeOutput(result.stdout);
      const expected = normalizeOutput(sample.output);

      outputChannel.appendLine(`\n--- 样例 ${i + 1} ---`);
      if (result.timedOut) {
        outputChannel.appendLine(`结果: TLE (超时 > ${runTimeoutMs}ms)`);
      } else if (result.exitCode !== 0) {
        outputChannel.appendLine(`结果: RE (退出码 ${result.exitCode}, ${result.elapsedMs}ms)`);
        if (result.stderr) {
          outputChannel.appendLine(`stderr:\n${result.stderr.trim()}`);
        }
      } else if (actual === expected) {
        passed += 1;
        outputChannel.appendLine(`结果: PASS (${result.elapsedMs}ms)`);
      } else {
        outputChannel.appendLine(`结果: FAIL (${result.elapsedMs}ms)`);
        outputChannel.appendLine(`[期望输出]\n${expected}`);
        outputChannel.appendLine(`[实际输出]\n${actual}`);
      }
    }
    outputChannel.appendLine(`\n=== 完成: ${passed}/${samples.length} 通过 ===`);
  } finally {
    if (workDir) {
      try {
        fs.rmSync(workDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }
}

module.exports = {
  resolveCppCompiler,
  resolveJavaCompiler,
  resolveJavaRuntime,
  resolveRustCompiler,
  getLocalTestLanguage,
  detectJavaMainInfo,
  normalizeOutput,
  sanitizeJudgeProgram,
  spliceJudgeProgram,
  runLocalTests
};
