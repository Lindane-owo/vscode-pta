'use strict';

const BASE_URL = 'https://pintia.cn';
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const TERMINAL_STATUSES = new Set([
  'ACCEPTED',
  'WRONG_ANSWER',
  'PRESENTATION_ERROR',
  'TIME_LIMIT_EXCEEDED',
  'MEMORY_LIMIT_EXCEEDED',
  'RUNTIME_ERROR',
  'COMPILE_ERROR',
  'NON_ZERO_EXIT_CODE',
  'SEGMENTATION_FAULT',
  'FLOAT_POINT_EXCEPTION',
  'INTERNAL_ERROR',
  'OUTPUT_LIMIT_EXCEEDED',
  'MULTIPLE_ERROR',
  'PARTIAL_ACCEPTED',
  'CANCELLED'
]);

const PENDING_STATUSES = new Set(['WAITING', 'JUDGING', 'COMPILING', 'SUBMITTED', 'QUEUED', 'RUNNING']);

function normalizeCookie(raw) {
  const trimmed = String(raw || '').trim().replace(/^Cookie:\s*/i, '');
  if (!trimmed) {
    return '';
  }
  if (/PTASession\s*=/.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.includes('=')) {
    return trimmed;
  }
  return `PTASession=${trimmed}`;
}

function parseProblemUrl(input) {
  const text = String(input || '').trim();
  if (!text) {
    return null;
  }

  // Shorthand: {problemSetId}/{problemSetProblemId}
  const shorthand = text.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (shorthand) {
    return {
      problemSetId: shorthand[1],
      problemSetProblemId: shorthand[2]
    };
  }

  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }

  if (!/pintia\.cn$/i.test(url.hostname) && !/\.pintia\.cn$/i.test(url.hostname)) {
    return null;
  }

  const pathname = url.pathname;
  const queryPid = url.searchParams.get('problemSetProblemId');

  // Format: /problem-sets/{psId}/exam/problems/type/{type}?problemSetProblemId={pId}
  const typeMatch = pathname.match(/^\/problem-sets\/(\d+)\/exam\/problems\/type\/\w+\/?$/);
  if (typeMatch && queryPid && /^\d+$/.test(queryPid)) {
    return {
      problemSetId: typeMatch[1],
      problemSetProblemId: queryPid
    };
  }

  // Format: /problem-sets/{psId}/exam/problems/{pId}
  const examMatch = pathname.match(/^\/problem-sets\/(\d+)\/exam\/problems\/(\d+)\/?$/);
  if (examMatch) {
    return {
      problemSetId: examMatch[1],
      problemSetProblemId: examMatch[2]
    };
  }

  // Format: /problem-sets/{psId}/problems/{pId}
  const directMatch = pathname.match(/^\/problem-sets\/(\d+)\/problems\/(\d+)\/?$/);
  if (directMatch) {
    return {
      problemSetId: directMatch[1],
      problemSetProblemId: directMatch[2]
    };
  }

  // Fallback: /problem-sets/{psId}/... with problemSetProblemId query param
  const psMatch = pathname.match(/^\/problem-sets\/(\d+)\//);
  if (psMatch && queryPid && /^\d+$/.test(queryPid)) {
    return {
      problemSetId: psMatch[1],
      problemSetProblemId: queryPid
    };
  }

  return null;
}

function buildSubmissionPayload({ problemId, problemSetProblemId, problemType, compiler, program }) {
  const type = problemType === 'CODE_COMPLETION' ? 'CODE_COMPLETION' : 'PROGRAMMING';
  const detailKey =
    type === 'CODE_COMPLETION' ? 'codeCompletionSubmissionDetail' : 'programmingSubmissionDetail';

  return {
    problemType: type,
    details: [
      {
        problemId: String(problemId || '0'),
        problemSetProblemId: String(problemSetProblemId),
        [detailKey]: {
          compiler: String(compiler || 'GXX'),
          program: String(program || '')
        }
      }
    ]
  };
}

function extractSamples(markdown) {
  const text = String(markdown || '');
  if (!text) {
    return [];
  }

  const headerRegex =
    /(?:^|\n)\s*(?:#+\s*)?(?:\*\*)?\s*(输入样例|输出样例|Sample Input|Sample Output)\s*(\d*)\s*(?:[:：]|\*\*)?\s*(?:\n|$)/gi;
  const matches = [];
  let match;

  while ((match = headerRegex.exec(text)) !== null) {
    const rawKind = match[1].toLowerCase();
    const isInput = rawKind.includes('输入') || rawKind.includes('input');
    const indexLabel = match[2] || '';
    const afterHeader = text.slice(match.index + match[0].length);
    const codeMatch = afterHeader.match(/^\s*```[^\n]*\r?\n([\s\S]*?)```/);
    if (codeMatch) {
      matches.push({
        kind: isInput ? 'input' : 'output',
        index: indexLabel,
        content: codeMatch[1].replace(/\r\n/g, '\n').replace(/\n$/, '')
      });
    }
  }

  const samples = [];
  const byIndex = new Map();

  for (const item of matches) {
    if (item.index) {
      let pair = byIndex.get(item.index);
      if (!pair) {
        pair = { input: '', output: '' };
        byIndex.set(item.index, pair);
        samples.push(pair);
      }
      pair[item.kind] = item.content;
    } else if (item.kind === 'input') {
      samples.push({ input: item.content, output: '' });
    } else {
      const target = [...samples].reverse().find((s) => s.output === '');
      if (target) {
        target.output = item.content;
      } else {
        samples.push({ input: '', output: item.content });
      }
    }
  }

  return samples.filter((s) => s.input !== '' || s.output !== '');
}

function isTerminalSubmission(submission) {
  const status = String(
    submission?.status || submission?.submission?.status || ''
  ).toUpperCase();
  if (!status) {
    return false;
  }
  if (PENDING_STATUSES.has(status)) {
    return false;
  }
  return TERMINAL_STATUSES.has(status) || !PENDING_STATUSES.has(status);
}

class PtaClient {
  constructor(getCookieFn) {
    this._getCookie = typeof getCookieFn === 'function' ? getCookieFn : async () => '';
  }

  async requestJson(apiPath, options = {}) {
    const cookie = normalizeCookie(await this._getCookie());
    const url = apiPath.startsWith('http') ? apiPath : `${BASE_URL}${apiPath}`;
    const headers = {
      Accept: 'application/json;charset=UTF-8',
      'Content-Type': 'application/json;charset=UTF-8',
      Referer: `${BASE_URL}/`,
      'User-Agent': DEFAULT_UA,
      ...(options.headers || {})
    };
    if (cookie) {
      headers.Cookie = cookie;
    }

    let response;
    try {
      response = await fetch(url, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`网络请求失败: ${message}`);
    }

    const rawText = await response.text();
    let data = null;
    if (rawText) {
      try {
        data = JSON.parse(rawText);
      } catch {
        data = rawText;
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('登录已失效或未登录（HTTP 401），请重新设置 PTASession Cookie。');
      }
      if (response.status === 403) {
        throw new Error('无权访问该资源（HTTP 403），可能是 Cookie 过期、题目集未开始或需要班级权限。');
      }
      if (response.status === 429) {
        throw new Error('请求过于频繁（HTTP 429），请稍后再试。');
      }
      const serverMsg =
        data && typeof data === 'object' ? data.error?.message || data.message || JSON.stringify(data) : '';
      throw new Error(`PTA API 请求失败（HTTP ${response.status}）${serverMsg ? ': ' + serverMsg : ''}`);
    }

    return data;
  }

  async getCurrentUser() {
    const data = await this.requestJson('/api/u/current');
    return data?.user || data;
  }

  async getProblemSets({ limit = 50, page = 0 } = {}) {
    const filter = encodeURIComponent('{}');
    const data = await this.requestJson(`/api/problem-sets?filter=${filter}&limit=${limit}&page=${page}`);
    if (Array.isArray(data?.problemSets)) {
      return data.problemSets;
    }
    if (Array.isArray(data)) {
      return data;
    }
    return [];
  }

  async getExam(problemSetId) {
    const data = await this.requestJson(`/api/problem-sets/${encodeURIComponent(problemSetId)}/exams`);
    const exam = data?.exam || (Array.isArray(data?.exams) ? data.exams[0] : data);
    if (!exam?.id) {
      throw new Error('无法获取该题目集的 examId，请确认你有权限访问该题目集。');
    }
    return exam;
  }

  async getProblemSummaries(problemSetId) {
    const types = ['PROGRAMMING', 'CODE_COMPLETION'];
    const merged = [];

    for (const problemType of types) {
      try {
        const data = await this.requestJson(
          `/api/problem-sets/${encodeURIComponent(problemSetId)}/problem-summaries?problem_type=${problemType}`
        );
        const summaries = Array.isArray(data?.summaries)
          ? data.summaries
          : Array.isArray(data?.problemSetProblems)
            ? data.problemSetProblems
            : [];
        for (const item of summaries) {
          merged.push({
            ...item,
            problemSetId: String(problemSetId),
            problemType: item.type || problemType
          });
        }
      } catch {
        // Ignore missing type if the problem set doesn't contain it
      }
    }

    return merged;
  }

  async getProblemDetail(problemSetId, problemSetProblemId, examId) {
    const query = examId ? `?exam_id=${encodeURIComponent(examId)}` : '';
    const data = await this.requestJson(
      `/api/problem-sets/${encodeURIComponent(problemSetId)}/problems/${encodeURIComponent(problemSetProblemId)}${query}`
    );
    return data?.problemSetProblem || data;
  }

  async submitCode({ examId, problemId, problemSetProblemId, problemType, compiler, program }) {
    const payload = buildSubmissionPayload({
      problemId,
      problemSetProblemId,
      problemType,
      compiler,
      program
    });
    const data = await this.requestJson(`/api/exams/${encodeURIComponent(examId)}/submissions`, {
      method: 'POST',
      body: payload
    });
    const submissionId = data?.submissionId || data?.id;
    if (!submissionId) {
      throw new Error('提交成功但未返回 submissionId。');
    }
    return { submissionId: String(submissionId), raw: data };
  }

  async getSubmission(submissionId) {
    const data = await this.requestJson(`/api/submissions/${encodeURIComponent(submissionId)}`);
    return data;
  }

  async pollSubmission(submissionId, onUpdate, { intervalMs = 1200, maxAttempts = 30 } = {}) {
    let latest = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      latest = await this.getSubmission(submissionId);
      if (typeof onUpdate === 'function') {
        onUpdate(latest, attempt + 1);
      }
      if (isTerminalSubmission(latest)) {
        return latest;
      }
      if (attempt < maxAttempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }
    return latest;
  }
}

module.exports = {
  BASE_URL,
  PtaClient,
  normalizeCookie,
  parseProblemUrl,
  buildSubmissionPayload,
  extractSamples,
  isTerminalSubmission
};
