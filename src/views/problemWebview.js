'use strict';

const vscode = require('vscode');
const { BASE_URL, extractSamples, extractJudgeProgramFromMarkdown } = require('../api/ptaClient');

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
  // Inline code
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  // Images
  out = out.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<img src="$2" alt="$1" style="max-width:100%;">');
  // Links
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
  // Bold & italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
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
    const fence = line.match(/^```(.*)$/);
    if (fence) {
      if (!inCode) {
        closeList();
        inCode = true;
        codeLang = fence[1].trim();
        codeBuf = [];
      } else {
        const langClass = codeLang ? ` class="language-${escapeHtml(codeLang)}"` : '';
        html.push(`<pre><code${langClass}>${escapeHtml(codeBuf.join('\n'))}</code></pre>`);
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

    if (!line.trim()) {
      closeList();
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

function normalizeProblemData(detail, fallbackMeta) {
  const problemSetId = String(fallbackMeta.problemSetId);
  const problemSetProblemId = String(detail?.id || fallbackMeta.problemSetProblemId);
  const problemId = String(detail?.problemId || fallbackMeta.problemId || '0');
  const problemType = detail?.type || fallbackMeta.problemType || 'PROGRAMMING';
  const label = detail?.label || fallbackMeta.label || '';
  const title = detail?.title || fallbackMeta.title || `题目 ${problemSetProblemId}`;
  const score = detail?.score ?? '';
  const content = detail?.content || detail?.problemConfig?.content || '';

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
  const skeleton =
    progConfig.skeleton ||
    detail?.problemConfig?.codeCompletionProblemConfig?.skeleton ||
    detail?.problemConfig?.codeCompletionProblemConfig?.defaultCode ||
    '';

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
        }
      });
    } else {
      this._panel.title = panelTitle;
      this._panel.reveal(getViewColumn(), false);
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
            <pre><code>${escapeHtml(p.judgeProgram)}</code></pre>
          </section>`
        : '';

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(p.title)}</title>
  <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" onerror="this.remove()">
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js" onerror="this.remove()"></script>
  <script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js"
    onload="try{renderMathInElement(document.body,{delimiters:[{left:'$$',right:'$$',display:true},{left:'$',right:'$',display:false}],throwOnError:false});}catch(e){}"></script>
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
      padding: 10px 12px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: var(--vscode-editor-font-family);
      font-size: 0.92em;
    }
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
    <button data-action="openExternal">网页打开</button>
  </div>

  <article class="content">
    ${renderMarkdown(p.content)}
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
  renderMarkdown
};
