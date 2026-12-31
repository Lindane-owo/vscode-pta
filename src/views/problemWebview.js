'use strict';

const vscode = require('vscode');
const {
  BASE_URL,
  extractSamples,
  extractJudgeProgramFromMarkdown,
  extractFunctionSkeleton,
  isHtmlContent,
  selectProblemBody
} = require('../api/ptaClient');

const PTA_IMAGE_BASE_URL = 'https://images.ptausercontent.com';

function resolvePtaImageUrl(rawUrl) {
  const url = String(rawUrl || '').trim();
  if (!url) {
    return '';
  }
  if (url.startsWith('~/')) {
    return `${PTA_IMAGE_BASE_URL}/${url.slice(2).replace(/^\/+/, '')}`;
  }
  if (url.startsWith('//')) {
    return `https:${url}`;
  }
  if (url.startsWith('/')) {
    return `${BASE_URL}${url}`;
  }
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  return '';
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getViewColumn() {
  const value = vscode.workspace.getConfiguration('pta').get('webviewViewColumn', 'Beside');
  switch (value) {
    case 'Active':
      return vscode.ViewColumn.Active;
    case 'One':
      return vscode.ViewColumn.One;
    case 'Two':
      return vscode.ViewColumn.Two;
    default:
      return vscode.ViewColumn.Beside;
  }
}

function renderInlineMarkdown(text) {
  let out = escapeHtml(text);
  const tokens = [];
  const stash = (value) => {
    const key = `\x00PTA_TOK_${tokens.length}\x00`;
    tokens.push(value);
    return key;
  };
  // Protect inline code
  out = out.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${code}</code>`));
  // Protect math spans so * / ** inside formulas aren't parsed as emphasis
  out = out.replace(
    /\$\$(?:(?!\$\$).)+\$\$|\$(?!\$)(?:\\.|[^$\\])+\$|\\\((?:(?!\\\)).)+\\\)|\\\[(?:(?!\\\]).)+\\\]/g,
    (match) => stash(match)
  );
  // Unescape and stash Markdown backslash-escaped HTML entities and punctuation
  out = out.replace(/\\(&lt;|&gt;|&quot;|&#39;)/g, (_, ent) => stash(ent));
  out = out.replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, (_, ch) => stash(ch));
  // Allow inline <br> / <br/> tags inside Markdown paragraphs
  out = out.replace(/&lt;br\s*\/?&gt;/gi, '<br>');
  // Images (supports https://, http://, ~/..., //..., and /... PTA paths)
  out = out.replace(
    /!\[([^\]]*)\]\(([^\s)]+)(?:\s+(?:&quot;[^&]*&quot;|&#39;[^&]*&#39;))?\)/g,
    (full, alt, rawUrl) => {
      const resolved = resolvePtaImageUrl(rawUrl);
      return resolved
        ? stash(`<img src="${resolved}" alt="${alt}" referrerpolicy="no-referrer" style="max-width:100%;">`)
        : full;
    }
  );
  // Safe inline HTML <img> tags embedded in Markdown
  out = out.replace(/&lt;img\b([\s\S]*?)&gt;/gi, (full, attrs) => {
    const srcMatch = attrs.match(/\bsrc\s*=\s*(?:&quot;([^&]+)&quot;|&#39;([^&]+)&#39;|([^\s]+))/i);
    if (!srcMatch) {
      return full;
    }
    const rawSrc = srcMatch[1] || srcMatch[2] || srcMatch[3] || '';
    const resolved = resolvePtaImageUrl(rawSrc);
    if (!resolved) {
      return full;
    }
    const altMatch = attrs.match(/\balt\s*=\s*(?:&quot;([^&]*)&quot;|&#39;([^&]*)&#39;)/i);
    const alt = altMatch ? altMatch[1] ?? altMatch[2] ?? '' : '';
    return stash(`<img src="${resolved}" alt="${alt}" referrerpolicy="no-referrer" style="max-width:100%;">`);
  });
  // Links
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  // Bold & italic (CommonMark-like flanking so pointer *s1, *s2 isn't mangled into <em>)
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(?<!\w)\*(?!\s)([^*\s](?:[^*]*[^*\s])?)\*(?!\w)/g, '<em>$1</em>');
  // Restore stashed inline code and math spans
  out = out.replace(/\x00PTA_TOK_(\d+)\x00/g, (_, idx) => tokens[Number(idx)]);
  return out;
}

function formatMemoryLimit(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) {
    return `${escapeHtml(val)}`;
  }
  if (num >= 1024) {
    const mb = num / 1024;
    return `${Number.isInteger(mb) ? mb : mb.toFixed(1)} MB`;
  }
  return `${num} MB`;
}

function splitTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

const SAMPLE_LANGS = new Set(['in', 'out', 'input', 'output', 'text', 'txt', 'plain']);
const CODE_LANGS = new Set(['c', 'cpp', 'c++', 'cc', 'cxx', 'h', 'hpp', 'java', 'python', 'py', 'rust', 'rs', 'js', 'ts']);

function shouldHighlightCode(code, lang) {
  const normalizedLang = String(lang || '').trim().toLowerCase();
  if (normalizedLang && SAMPLE_LANGS.has(normalizedLang)) {
    return false;
  }
  if (normalizedLang && CODE_LANGS.has(normalizedLang)) {
    return true;
  }
  return /#include\b|#define\b|\b(?:int|void|char|double|float|long|struct|class|def|return|printf|scanf|std::)\b|\/\*|\/\//.test(
    String(code || '')
  );
}

function decodeBasicEntities(str) {
  return String(str || '')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function highlightCode(rawCode, lang = '') {
  const code = String(rawCode || '');
  if (!shouldHighlightCode(code, lang)) {
    return escapeHtml(code);
  }

  const isPy = /^(?:py|python)$/i.test(String(lang || '').trim());
  const ctrlKeywords = new Set([
    'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default',
    'break', 'continue', 'goto', 'try', 'catch', 'throw', 'using', 'namespace',
    'import', 'from', 'def', 'elif', 'pass', 'with', 'as', 'yield'
  ]);
  const typeKeywords = new Set([
    'int', 'void', 'char', 'short', 'long', 'float', 'double', 'bool',
    'signed', 'unsigned', 'const', 'static', 'extern', 'struct', 'union',
    'enum', 'typedef', 'sizeof', 'auto', 'class', 'public', 'private',
    'protected', 'virtual', 'template', 'typename', 'true', 'false',
    'nullptr', 'NULL', 'size_t', 'string', 'vector'
  ]);

  const tokenRegex = isPy
    ? /(#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b0[xX][0-9a-fA-F]+\b|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Z][A-Z0-9_]+\b|\b[A-Za-z_]\w*\b)/g
    : /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[ \t]*(?:include|define|ifdef|ifndef|endif|pragma|if|else|elif|undef)\b|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|<[A-Za-z0-9_./-]+\.h>|\b0[xX][0-9a-fA-F]+\b|\b\d+(?:\.\d+)?[uUlLfF]*\b|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Z][A-Z0-9_]+\b|\b[A-Za-z_]\w*\b)/g;

  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(code)) !== null) {
    result += escapeHtml(code.slice(lastIndex, match.index));
    const tok = match[0];
    const escaped = escapeHtml(tok);

    if (tok.startsWith('/*') || tok.startsWith('//') || (isPy && tok.startsWith('#'))) {
      result += `<span class="tok-com">${escaped}</span>`;
    } else if (tok.startsWith('#')) {
      result += `<span class="tok-pre">${escaped}</span>`;
    } else if (tok.startsWith('"') || tok.startsWith("'") || (tok.startsWith('<') && tok.endsWith('>'))) {
      result += `<span class="tok-str">${escaped}</span>`;
    } else if (/^\d/.test(tok)) {
      result += `<span class="tok-num">${escaped}</span>`;
    } else if (ctrlKeywords.has(tok)) {
      result += `<span class="tok-ctrl">${escaped}</span>`;
    } else if (typeKeywords.has(tok)) {
      result += `<span class="tok-type">${escaped}</span>`;
    } else if (/^[A-Za-z_]\w*$/.test(tok) && /^\s*\(/.test(code.slice(tokenRegex.lastIndex))) {
      result += `<span class="tok-fn">${escaped}</span>`;
    } else if (/^[A-Z][A-Z0-9_]+$/.test(tok)) {
      result += `<span class="tok-macro">${escaped}</span>`;
    } else {
      result += escaped;
    }

    lastIndex = tokenRegex.lastIndex;
  }

  result += escapeHtml(code.slice(lastIndex));
  return result;
}

function isStandalonePrototypeLine(line) {
  const trimmed = String(line || '').trim();
  if (!trimmed || /[\u4e00-\u9fff]/.test(trimmed)) {
    return false;
  }
  const unescaped = trimmed.replace(/\\([*_])/g, '$1');
  const firstWord = unescaped.split(/\s+/)[0].replace(/\*+$/, '');
  if (/^(?:return|if|for|while|switch|typedef|sizeof|else|do|case)$/.test(firstWord)) {
    return false;
  }
  return /^(?:(?:const|unsigned|signed|long|short|struct|enum|union|static|extern|inline)\s+)*[A-Za-z_]\w*(?:\s*\*+|\s+[A-Za-z_]\w*)*\s*\*?\s*[A-Za-z_]\w*\s*\([^;{}]*\)\s*;$/.test(
    unescaped
  );
}

function renderMarkdown(markdown) {
  const src = String(markdown || '').replace(/\r\n/g, '\n');
  if (!src.trim()) {
    return '<p><em>暂无题面内容。</em></p>';
  }

  const lines = src.split('\n');
  const html = [];
  let inCode = false;
  let codeLang = '';
  let codeBuf = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      if (!inCode) {
        closeList();
        inCode = true;
        codeLang = fence[1].trim();
        codeBuf = [];
      } else {
        const langClass = codeLang ? ` class="language-${escapeHtml(codeLang)}"` : '';
        html.push(`<pre><code${langClass}>${highlightCode(codeBuf.join('\n'), codeLang)}</code></pre>`);
        inCode = false;
        codeLang = '';
        codeBuf = [];
      }
      continue;
    }

    if (inCode) {
      codeBuf.push(line);
      continue;
    }

    // Markdown table: header row containing '|' followed by separator row
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])
    ) {
      closeList();
      const headers = splitTableRow(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      i -= 1;
      html.push(
        `<table><thead><tr>${headers
          .map((h) => `<th>${renderInlineMarkdown(h)}</th>`)
          .join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMarkdown(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`
      );
      continue;
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }

    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (bullet) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${renderInlineMarkdown(bullet[1])}</li>`);
      continue;
    }

    if (/^\s*---+\s*$/.test(line)) {
      closeList();
      html.push('<hr>');
      continue;
    }

    // Standalone display formula line (only a single $$...$$ on the whole line)
    const displayMath = line.trim().match(/^\$\$((?:(?!\$\$).)+)\$\$$/);
    if (displayMath) {
      closeList();
      html.push(`<div class="math-display">\\[${escapeHtml(displayMath[1].trim())}\\]</div>`);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }

    if (isStandalonePrototypeLine(line)) {
      closeList();
      const proto = line.trim().replace(/\\([*_])/g, '$1');
      html.push(`<pre><code class="language-c">${highlightCode(proto, 'c')}</code></pre>`);
      continue;
    }

    closeList();
    html.push(`<p>${renderInlineMarkdown(line)}</p>`);
  }

  closeList();
  if (inCode) {
    html.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
  }

  return html.join('\n');
}

function sanitizeHtml(html) {
  let out = String(html || '')
    .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\b(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"')
    .replace(/\bsrc\s*=\s*(["'])~\/([^"']*)\1/gi, (_m, q, rest) => `src=${q}${PTA_IMAGE_BASE_URL}/${rest.replace(/^\/+/, '')}${q}`)
    .replace(/\bsrc\s*=\s*(["'])\/\//gi, 'src=$1https://')
    .replace(/\bsrc\s*=\s*(["'])\/(?!\/)/gi, `src=$1${BASE_URL}/`);

  // Apply VS Code syntax highlighting to legacy HTML <pre><code> blocks when they look like source code
  out = out.replace(/<pre[^>]*>(?:\s*<code[^>]*>)?([\s\S]*?)(?:<\/code>\s*)?<\/pre>/gi, (full, inner) => {
    const plain = decodeBasicEntities(String(inner || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
    if (!shouldHighlightCode(plain, '')) {
      return full;
    }
    return `<pre><code>${highlightCode(plain, '')}</code></pre>`;
  });
  return out;
}

function normalizeProblemData(detail, fallbackMeta) {
  const problemSetId = String(fallbackMeta.problemSetId);
  const problemSetProblemId = String(detail?.id || fallbackMeta.problemSetProblemId);
  const problemId = String(detail?.problemId || fallbackMeta.problemId || '0');
  const problemType = detail?.type || fallbackMeta.problemType || 'PROGRAMMING';
  const label = detail?.label || fallbackMeta.label || '';
  const title = detail?.title || fallbackMeta.title || `题目 ${problemSetProblemId}`;
  const score = detail?.score ?? '';
  const content = selectProblemBody(detail);
  const isHtml = isHtmlContent(content);

  const progConfig =
    detail?.problemConfig?.programmingProblemConfig ||
    detail?.problemConfig?.codeCompletionProblemConfig ||
    {};

  const timeLimit = progConfig.timeLimit ?? detail?.timeLimit ?? null;
  const memoryLimit = progConfig.memoryLimit ?? detail?.memoryLimit ?? null;
  const codeSizeLimit = progConfig.codeSizeLimit ?? null;
  const apiJudgeProgram =
    progConfig.judgeProgram ||
    detail?.problemConfig?.codeCompletionProblemConfig?.judgeProgram ||
    '';
  const judgeProgramFromApi = Boolean(apiJudgeProgram);
  const judgeProgram = apiJudgeProgram || extractJudgeProgramFromMarkdown(content);
  const apiSkeleton =
    progConfig.skeleton ||
    detail?.problemConfig?.codeCompletionProblemConfig?.skeleton ||
    detail?.problemConfig?.codeCompletionProblemConfig?.defaultCode ||
    '';
  const skeleton =
    apiSkeleton ||
    (problemType === 'CODE_COMPLETION' ? extractFunctionSkeleton(content, judgeProgram) : '');

  const samples = extractSamples(content);
  const url = `${BASE_URL}/problem-sets/${problemSetId}/exam/problems/${problemSetProblemId}`;

  return {
    problemSetId,
    problemSetProblemId,
    problemId,
    problemType,
    label,
    title,
    score,
    content,
    isHtml,
    timeLimit,
    memoryLimit,
    codeSizeLimit,
    judgeProgram,
    judgeProgramFromApi,
    skeleton,
    samples,
    url
  };
}

class ProblemWebview {
  constructor(handlers) {
    this._handlers = handlers || {};
    this._panel = null;
    this._currentProblem = null;
  }

  get currentProblem() {
    return this._currentProblem;
  }

  show(detail, fallbackMeta) {
    const problem = normalizeProblemData(detail, fallbackMeta);
    this._currentProblem = problem;
    const panelTitle = [problem.label, problem.title].filter(Boolean).join(' ') || `PTA ${problem.problemSetProblemId}`;

    if (!this._panel) {
      this._panel = vscode.window.createWebviewPanel(
        'pta.problemPanel',
        panelTitle,
        getViewColumn(),
        { enableScripts: true, retainContextWhenHidden: true }
      );
      this._panel.onDidDispose(() => {
        this._panel = null;
      });
      this._panel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || !this._currentProblem) {
          return;
        }
        if (msg.type === 'copyText') {
          await vscode.env.clipboard.writeText(String(msg.text || ''));
          vscode.window.showInformationMessage('已复制到剪贴板。');
        } else if (msg.type === 'openExternal') {
          await vscode.env.openExternal(vscode.Uri.parse(this._currentProblem.url));
        } else if (msg.type === 'createCode' && this._handlers.onCreateCode) {
          await this._handlers.onCreateCode(this._currentProblem);
        } else if (msg.type === 'localTest' && this._handlers.onLocalTest) {
          await this._handlers.onLocalTest(this._currentProblem);
        } else if (msg.type === 'submitCode' && this._handlers.onSubmitCode) {
          await this._handlers.onSubmitCode(this._currentProblem);
        } else if (msg.type === 'switchProblem' && this._handlers.onSwitchProblem) {
          await this._handlers.onSwitchProblem(this._currentProblem);
        }
      });
    } else {
      this._panel.title = panelTitle;
      this._panel.reveal(this._panel.viewColumn, true);
    }

    this._panel.webview.html = this._buildHtml(problem);
    return problem;
  }

  _buildHtml(p) {
    const badgeText = p.problemType === 'CODE_COMPLETION' ? '函数题' : '编程题';
    const metaChips = [
      p.score !== '' ? `分值: ${escapeHtml(p.score)}` : '',
      p.timeLimit !== null ? `时间限制: ${escapeHtml(p.timeLimit)} ms` : '',
      p.memoryLimit !== null ? `内存限制: ${formatMemoryLimit(p.memoryLimit)}` : '',
      p.codeSizeLimit !== null ? `代码长度: ${escapeHtml(p.codeSizeLimit)} KB` : ''
    ]
      .filter(Boolean)
      .map((item) => `<span class="chip">${item}</span>`)
      .join('');

    const samplesHtml = p.samples.length
      ? `<section class="samples">
          <h2>样例快捷复制</h2>
          ${p.samples
            .map(
              (s, idx) => `
            <div class="sample-card">
              <div class="sample-col">
                <div class="sample-head">
                  <span>输入样例 ${idx + 1}</span>
                  <button class="copy-btn" data-copy-id="in-${idx}">复制</button>
                </div>
                <pre id="in-${idx}">${escapeHtml(s.input)}</pre>
              </div>
              <div class="sample-col">
                <div class="sample-head">
                  <span>输出样例 ${idx + 1}</span>
                  <button class="copy-btn" data-copy-id="out-${idx}">复制</button>
                </div>
                <pre id="out-${idx}">${escapeHtml(s.output)}</pre>
              </div>
            </div>`
            )
            .join('')}
        </section>`
      : '';

    const judgeHtml =
      p.problemType === 'CODE_COMPLETION' && p.judgeProgramFromApi && p.judgeProgram
        ? `<section class="extra">
            <h2>裁判测试程序样例</h2>
            <pre><code>${highlightCode(p.judgeProgram, 'c')}</code></pre>
          </section>`
        : '';

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="referrer" content="no-referrer">
  <title>${escapeHtml(p.title)}</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" onerror="this.remove()">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js" onerror="this.remove()"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"
    onload="try{renderMathInElement(document.body,{delimiters:[{left:'\\\\[',right:'\\\\]',display:true},{left:'$$',right:'$$',display:false},{left:'$',right:'$',display:false},{left:'\\\\(',right:'\\\\)',display:false}],throwOnError:false});}catch(e){}"></script>
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 16px 20px 40px;
      line-height: 1.6;
    }
    .header {
      border-bottom: 1px solid var(--vscode-panel-border);
      padding-bottom: 12px;
      margin-bottom: 14px;
    }
    .title-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    h1 {
      font-size: 1.45em;
      margin: 0;
    }
    .badge {
      font-size: 0.78em;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--vscode-badge-background);
      color: var(--vscode-badge-foreground);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 8px;
    }
    .chip {
      font-size: 0.82em;
      padding: 2px 8px;
      border-radius: 4px;
      background: var(--vscode-textCodeBlock-background);
      color: var(--vscode-descriptionForeground);
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 12px 0 18px;
    }
    button {
      cursor: pointer;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 4px;
      padding: 5px 12px;
      font-size: 0.88em;
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }
    button.primary {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }
    button:hover {
      opacity: 0.9;
    }
    pre {
      background: var(--vscode-textCodeBlock-background);
      border: 1px solid var(--vscode-panel-border);
      padding: 12px 14px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size, 13px);
      line-height: 1.5;
      tab-size: 4;
    }
    .math-display {
      text-align: center;
      margin: 12px 0;
      overflow-x: auto;
    }
    /* VS Code Dark+ syntax highlighting tokens */
    .tok-com { color: #6A9955; font-style: italic; }
    .tok-pre { color: #C586C0; }
    .tok-str { color: #CE9178; }
    .tok-num { color: #B5CEA8; }
    .tok-ctrl { color: #C586C0; }
    .tok-type { color: #569CD6; }
    .tok-fn { color: #DCDCAA; }
    .tok-macro { color: #4FC1FF; }
    /* VS Code Light+ overrides */
    body.vscode-light .tok-com { color: #008000; }
    body.vscode-light .tok-pre { color: #AF00DB; }
    body.vscode-light .tok-str { color: #A31515; }
    body.vscode-light .tok-num { color: #098658; }
    body.vscode-light .tok-ctrl { color: #AF00DB; }
    body.vscode-light .tok-type { color: #0000FF; }
    body.vscode-light .tok-fn { color: #795E26; }
    body.vscode-light .tok-macro { color: #0070C1; }
    code {
      font-family: var(--vscode-editor-font-family);
      background: var(--vscode-textCodeBlock-background);
      padding: 1px 4px;
      border-radius: 3px;
    }
    pre code {
      padding: 0;
      background: transparent;
    }
    .sample-card {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 12px;
    }
    @media (max-width: 680px) {
      .sample-card { grid-template-columns: 1fr; }
    }
    .sample-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 4px;
      font-size: 0.86em;
      color: var(--vscode-descriptionForeground);
    }
    .copy-btn {
      padding: 2px 8px;
      font-size: 0.8em;
    }
    h2 {
      font-size: 1.12em;
      margin-top: 20px;
      border-left: 3px solid var(--vscode-textLink-foreground);
      padding-left: 8px;
    }
    a {
      color: var(--vscode-textLink-foreground);
    }
    table {
      border-collapse: collapse;
      margin: 12px 0;
      width: auto;
      max-width: 100%;
    }
    th, td {
      border: 1px solid var(--vscode-panel-border);
      padding: 6px 10px;
      text-align: left;
    }
    th {
      background: var(--vscode-textCodeBlock-background);
    }
    img {
      max-width: 100%;
      height: auto;
      background: #fff;
      border-radius: 6px;
      padding: 4px;
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="title-row">
      <h1>${escapeHtml([p.label, p.title].filter(Boolean).join(' '))}</h1>
      <span class="badge">${badgeText}</span>
    </div>
    ${metaChips ? `<div class="chips">${metaChips}</div>` : ''}
  </div>

  <div class="toolbar">
    <button class="primary" data-action="createCode">开始做题</button>
    <button data-action="localTest">本地测试样例</button>
    <button class="primary" data-action="submitCode">提交代码</button>
    <button data-action="switchProblem">切换题目</button>
    <button data-action="openExternal">网页打开</button>
  </div>

  <article class="content">
    ${p.isHtml ? sanitizeHtml(p.content) : renderMarkdown(p.content)}
  </article>

  ${judgeHtml}
  ${samplesHtml}

  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ type: btn.getAttribute('data-action') });
      });
    });
    document.querySelectorAll('[data-copy-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const el = document.getElementById(btn.getAttribute('data-copy-id'));
        if (el) {
          vscode.postMessage({ type: 'copyText', text: el.textContent || '' });
        }
      });
    });
  </script>
</body>
</html>`;
  }
}

module.exports = {
  ProblemWebview,
  normalizeProblemData,
  formatMemoryLimit,
  sanitizeHtml,
  highlightCode,
  renderMarkdown,
  resolvePtaImageUrl
};
