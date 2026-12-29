'use strict';

const vscode = require('vscode');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function getStatusColor(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'ACCEPTED') {
    return '#2da44e';
  }
  if (s === 'PARTIAL_ACCEPTED') {
    return '#bf8700';
  }
  if (s === 'WAITING' || s === 'JUDGING' || s === 'COMPILING' || s === 'SUBMITTED' || s === 'RUNNING') {
    return '#0969da';
  }
  return '#cf222e';
}

function extractCompileMessage(submission) {
  const detail = submission?.submission || submission || {};
  const details = Array.isArray(detail?.submissionDetails) ? detail.submissionDetails : [];
  for (const d of details) {
    const prog = d?.programmingSubmissionDetail || d?.codeCompletionSubmissionDetail || {};
    const msg = prog.judgeResponseContents?.[0]?.compilationResult?.error;
    if (msg) {
      return msg;
    }
  }
  return detail?.judgeResponseContents?.[0]?.compilationResult?.error || detail?.compileMessage || '';
}

function formatTestcaseMemory(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return '-';
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    return String(raw);
  }
  if (num > 102400) {
    return `${Math.round(num / 1024)} KB`;
  }
  return `${num} KB`;
}

function extractTestcases(submission) {
  const detail = submission?.submission || submission || {};
  const details = Array.isArray(detail?.submissionDetails) ? detail.submissionDetails : [];
  const rootResponses = Array.isArray(detail?.judgeResponseContents) ? detail.judgeResponseContents : [];

  const responses = [...rootResponses];
  for (const d of details) {
    const prog = d?.programmingSubmissionDetail || d?.codeCompletionSubmissionDetail || {};
    if (Array.isArray(prog.judgeResponseContents)) {
      responses.push(...prog.judgeResponseContents);
    }
  }

  for (const r of responses) {
    const map = r?.testcaseJudgeResults;
    if (map && typeof map === 'object' && Object.keys(map).length > 0) {
      return Object.entries(map).map(([id, item]) => ({
        id,
        status: item.result || item.status || '-',
        score: item.score ?? '-',
        time: item.time !== undefined ? `${item.time} ms` : '-',
        memory: formatTestcaseMemory(item.memory)
      }));
    }
  }
  return [];
}

const PENDING_STATUSES = new Set(['WAITING', 'JUDGING', 'COMPILING', 'SUBMITTED', 'QUEUED', 'RUNNING']);

class SubmissionWebview {
  constructor(handlers = {}) {
    this._handlers = handlers || {};
    this._panel = null;
    this._lastContext = null;
  }

  show(submissionData, contextInfo = {}) {
    const submissionId = contextInfo.submissionId || submissionData?.submission?.id || submissionData?.id || '';
    const title = submissionId ? `PTA 评测 #${submissionId}` : 'PTA 评测结果';
    this._lastContext = { ...contextInfo, submissionId };

    if (!this._panel) {
      this._panel = vscode.window.createWebviewPanel(
        'pta.submissionPanel',
        title,
        getViewColumn(),
        { enableScripts: true, retainContextWhenHidden: true }
      );
      this._panel.onDidDispose(() => {
        this._panel = null;
      });
      this._panel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg) {
          return;
        }
        if (msg.type === 'refresh' && typeof this._handlers.onRefresh === 'function') {
          await this._handlers.onRefresh(this._lastContext);
        } else if (msg.type === 'openExternal') {
          const ctx = this._lastContext || {};
          const url =
            ctx.problemSetId && ctx.submissionId
              ? `https://pintia.cn/problem-sets/${ctx.problemSetId}/exam/submissions/${ctx.submissionId}`
              : ctx.submissionId
                ? `https://pintia.cn/submissions/${ctx.submissionId}`
                : 'https://pintia.cn';
          await vscode.env.openExternal(vscode.Uri.parse(url));
        }
      });
    } else {
      this._panel.title = title;
      this._panel.reveal(this._panel.viewColumn, true);
    }

    this._panel.webview.html = this._buildHtml(submissionData, this._lastContext);
  }

  _buildHtml(data, contextInfo = {}) {
    const sub = data?.submission || data || {};
    const status = String(
      sub.status || sub.submissionDetails?.[0]?.status || contextInfo.status || 'SUBMITTED'
    ).toUpperCase();
    const score =
      sub.score !== undefined && sub.score !== null && sub.score !== '' ? sub.score : '-';
    const compiler = sub.compiler || contextInfo.compiler || '-';
    const color = getStatusColor(status);
    const compileError = extractCompileMessage(data);
    const cases = extractTestcases(data);
    const isPending = PENDING_STATUSES.has(status);
    const noticeHtml =
      contextInfo.timedOut && isPending
        ? '<div class="notice">PTA 评测排队较久，已暂停自动轮询，请点击「刷新结果」获取最新状态。</div>'
        : '';

    const compileHtml = compileError
      ? `<section>
          <h2>编译错误</h2>
          <pre>${escapeHtml(compileError)}</pre>
        </section>`
      : '';

    const tableHtml = cases.length
      ? `<section>
          <h2>测试点详情</h2>
          <table>
            <thead>
              <tr><th>编号</th><th>结果</th><th>得分</th><th>耗时</th><th>内存</th></tr>
            </thead>
            <tbody>
              ${cases
                .map(
                  (c) => `<tr>
                    <td>${escapeHtml(c.id)}</td>
                    <td style="color:${getStatusColor(c.status)};font-weight:600;">${escapeHtml(c.status)}</td>
                    <td>${escapeHtml(c.score)}</td>
                    <td>${escapeHtml(c.time)}</td>
                    <td>${escapeHtml(c.memory)}</td>
                  </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </section>`
      : '';

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>PTA 评测结果</title>
  <style>
    body {
      font-family: var(--vscode-font-family);
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      padding: 16px 20px;
      line-height: 1.6;
    }
    .status-badge {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 999px;
      color: #fff;
      font-weight: 700;
      background: ${color};
    }
    .meta {
      margin-top: 10px;
      color: var(--vscode-descriptionForeground);
      font-size: 0.92em;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin: 12px 0;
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
    .notice {
      margin-top: 10px;
      padding: 8px 12px;
      border-radius: 6px;
      border-left: 3px solid #bf8700;
      background: var(--vscode-textCodeBlock-background);
      color: var(--vscode-foreground);
      font-size: 0.9em;
    }
    pre {
      background: var(--vscode-textCodeBlock-background);
      padding: 10px 12px;
      border-radius: 6px;
      overflow-x: auto;
      font-family: var(--vscode-editor-font-family);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 8px;
    }
    th, td {
      text-align: left;
      padding: 6px 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    h2 {
      font-size: 1.1em;
      margin-top: 18px;
    }
  </style>
</head>
<body>
  <h1>${escapeHtml(contextInfo.title || '评测结果')}</h1>
  <div><span class="status-badge">${escapeHtml(status)}</span></div>
  <div class="toolbar">
    <button class="primary" data-action="refresh">刷新结果</button>
    <button data-action="openExternal">网页查看</button>
  </div>
  ${noticeHtml}
  <div class="meta">
    得分: <strong>${escapeHtml(score)}</strong> &nbsp;|&nbsp;
    编译器: <strong>${escapeHtml(compiler)}</strong> &nbsp;|&nbsp;
    提交 ID: <strong>${escapeHtml(contextInfo.submissionId || sub.id || '-')}</strong>
  </div>
  ${compileHtml}
  ${tableHtml}
  <script>
    const vscode = acquireVsCodeApi();
    document.querySelectorAll('[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        vscode.postMessage({ type: btn.getAttribute('data-action') });
      });
    });
  </script>
</body>
</html>`;
  }
}

module.exports = { SubmissionWebview };
