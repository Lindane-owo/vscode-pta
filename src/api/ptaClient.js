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

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&amp;/gi, '&');
}

function isHtmlContent(text) {
  const s = String(text || '');
  if (!s) {
    return false;
  }
  if (/(?:^|\n)\s*```/.test(s) || /(?:^|\n)#{1,6}\s+/.test(s)) {
    return false;
  }
  return /<(?:p|div|pre|table|h[1-6]|ul|ol)\b[^>]*>/i.test(s);
}

function htmlToPseudoMarkdown(html) {
  let text = String(html || '').replace(/\r\n/g, '\n');
  const codeBlocks = [];
  // Extract <pre> code blocks into placeholders before stripping remaining HTML tags
  text = text.replace(/<pre[^>]*>(?:<code[^>]*>)?([\s\S]*?)(?:<\/code>)?<\/pre>/gi, (_m, inner) => {
    const cleaned = decodeHtmlEntities(
      String(inner || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, '')
    );
    const token = `__PTA_CODE_BLOCK_${codeBlocks.length}__`;
    codeBlocks.push(`\n\`\`\`\n${cleaned}\n\`\`\`\n`);
    return token;
  });
  // Convert block tags and line breaks to newlines
  text = text.replace(/<br\s*\/?>/gi, '\n');
  text = text.replace(/<\/(?:p|div|h[1-6]|li|tr)>/gi, '\n');
  text = text.replace(/<[^>]+>/g, '');
  text = decodeHtmlEntities(text);
  return text.replace(/__PTA_CODE_BLOCK_(\d+)__/g, (_m, idx) => codeBlocks[Number(idx)] || '');
}

function isPlaceholderTemplate(text) {
  return /这是一个(?:函数题|编程题|题目)模板|在这里描述函数接口/.test(String(text || ''));
}

function selectProblemBody(detail) {
  const rawDesc = String(detail?.description || detail?.problem?.description || '');
  const rawContent = String(
    detail?.content || detail?.problemConfig?.content || detail?.problem?.content || ''
  );

  if (
    rawDesc.trim() &&
    (!rawContent.trim() ||
      isPlaceholderTemplate(rawContent) ||
      (isHtmlContent(rawDesc) && rawDesc.length > rawContent.length * 1.5))
  ) {
    return rawDesc;
  }
  return rawContent || rawDesc;
}

function extractSamples(markdown) {
  const raw = String(markdown || '');
  if (!raw) {
    return [];
  }
  const text = isHtmlContent(raw) ? htmlToPseudoMarkdown(raw) : raw;

  const headerRegex =
    /(?:^|\n)\s*(?:#+\s*)?(?:\*\*)?\s*(输入样例|输出样例|Sample Input|Sample Output)\s*(\d*)\s*(?:[:：]|\*\*)?\s*(?:\n|$)/gi;
  const rawHeaders = [];
  let match;

  while ((match = headerRegex.exec(text)) !== null) {
    const rawKind = match[1].toLowerCase();
    rawHeaders.push({
      isInput: rawKind.includes('输入') || rawKind.includes('input'),
      index: match[2] || '',
      start: match.index,
      bodyStart: match.index + match[0].length
    });
  }

  const matches = [];
  for (let i = 0; i < rawHeaders.length; i += 1) {
    const h = rawHeaders[i];
    const nextHeaderStart = i + 1 < rawHeaders.length ? rawHeaders[i + 1].start : text.length;
    let section = text.slice(h.bodyStart, nextHeaderStart);
    const nextMdHeading = section.match(/\n\s*#+\s+/);
    if (nextMdHeading) {
      section = section.slice(0, nextMdHeading.index);
    }
    const codeMatch = section.match(/```[^\n]*\r?\n([\s\S]*?)```/);
    if (codeMatch) {
      matches.push({
        kind: h.isInput ? 'input' : 'output',
        index: h.index,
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

function extractPrototypesFromCode(code) {
  const cleaned = String(code || '')
    .replace(/\r\n/g, '\n')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');

  const protoRegex =
    /^\s*((?:const\s+|unsigned\s+|signed\s+|long\s+|short\s+|struct\s+|enum\s+|union\s+|static\s+|extern\s+)*[A-Za-z_]\w*(?:\s*\*+|\s+[A-Za-z_]\w*)*\s*\*?\s*[A-Za-z_]\w*\s*\([^;{}]*\))\s*;/gm;

  const ignoreFirstToken = new Set([
    'return',
    'if',
    'for',
    'while',
    'switch',
    'typedef',
    'sizeof',
    'else',
    'do',
    'case',
    'printf',
    'scanf'
  ]);

  const seen = new Set();
  const skeletons = [];
  let match;

  while ((match = protoRegex.exec(cleaned)) !== null) {
    const rawSig = match[1].replace(/\s+/g, ' ').trim();
    if (!rawSig || /[\u4e00-\u9fff]/.test(rawSig)) {
      continue;
    }
    const firstWord = rawSig.split(/\s+/)[0].replace(/\*+$/, '');
    if (ignoreFirstToken.has(firstWord)) {
      continue;
    }
    const nameMatch = rawSig.match(/([A-Za-z_]\w*)\s*\(/);
    if (!nameMatch || nameMatch[1] === 'main') {
      continue;
    }
    if (!seen.has(rawSig)) {
      seen.add(rawSig);
      skeletons.push(`${rawSig}\n{\n    \n}`);
    }
  }

  return skeletons.join('\n\n');
}

function extractFunctionSkeleton(markdownOrHtml, judgeProgram) {
  const raw = String(markdownOrHtml || '');
  const text = isHtmlContent(raw) ? htmlToPseudoMarkdown(raw) : raw;

  if (text) {
    const headerRegex =
      /(?:^|\n)\s*(?:#+\s*)?(?:\*\*)?\s*函数(?:接口定义|原型)\s*(?:[:：]|\*\*)?\s*(?:\n|$)/i;
    const match = headerRegex.exec(text);
    if (match) {
      let section = text.slice(match.index + match[0].length);
      const nextMdHeading = section.match(/\n\s*#+\s+/);
      if (nextMdHeading) {
        section = section.slice(0, nextMdHeading.index);
      }
      const chunks = [];
      for (const m of section.matchAll(/```[^\n]*\r?\n([\s\S]*?)```/g)) {
        chunks.push(m[1]);
      }
      const outsideFences = section
        .replace(/```[^\n]*\r?\n[\s\S]*?```/g, '\n')
        .replace(/\\([*_])/g, '$1');
      chunks.push(outsideFences);
      const skeleton = extractPrototypesFromCode(chunks.join('\n'));
      if (skeleton) {
        return skeleton;
      }
    }
  }

  if (judgeProgram) {
    const beforeMain = String(judgeProgram).split(/\bmain\s*\(/)[0] || '';
    const fromJudge = extractPrototypesFromCode(beforeMain);
    if (fromJudge) {
      return fromJudge;
    }
  }

  if (text) {
    const beforeJudge = text
      .split(/(?:^|\n)\s*(?:#+\s*)?(?:\*\*)?\s*裁判测试程序/i)[0]
      .replace(/```[^\n]*\r?\n([\s\S]*?)```/g, '\n$1\n')
      .replace(/\\([*_])/g, '$1');
    const fromBody = extractPrototypesFromCode(beforeJudge);
    if (fromBody) {
      return fromBody;
    }
  }

  return '';
}

function extractJudgeProgramFromMarkdown(markdown) {
  const raw = String(markdown || '');
  if (!raw) {
    return '';
  }
  const text = isHtmlContent(raw) ? htmlToPseudoMarkdown(raw) : raw;
  const headerRegex =
    /(?:^|\n)\s*(?:#+\s*)?(?:\*\*)?\s*裁判测试程序(?:样例)?\s*(?:[:：]|\*\*)?\s*(?:\n|$)/i;
  const match = headerRegex.exec(text);
  if (!match) {
    return '';
  }
  let section = text.slice(match.index + match[0].length);
  const nextMdHeading = section.match(/\n\s*#+\s+/);
  if (nextMdHeading) {
    section = section.slice(0, nextMdHeading.index);
  }
  const codeMatch = section.match(/```[^\n]*\r?\n([\s\S]*?)```/);
  return codeMatch ? codeMatch[1].replace(/\r\n/g, '\n') : '';
}

function isTerminalSubmission(submission) {
  const status = String(
    submission?.status ||
      submission?.submission?.status ||
      submission?.submission?.submissionDetails?.[0]?.status ||
      ''
  ).toUpperCase();
  if (!status) {
    return false;
  }
  if (PENDING_STATUSES.has(status)) {
    return false;
  }
  return TERMINAL_STATUSES.has(status) || !PENDING_STATUSES.has(status);
}

function extractUserFromProfile(data) {
  if (!data || typeof data !== 'object') {
    return null;
  }
  const hasProfile =
    Boolean(data.user) ||
    Boolean(data.userAccount) ||
    Boolean(Array.isArray(data.studentUsers) && data.studentUsers.length > 0) ||
    Boolean(data.bindings && typeof data.bindings === 'object' && Object.keys(data.bindings).length > 0);
  if (!hasProfile) {
    return null;
  }

  const userObj = data.user || {};
  const student = Array.isArray(data.studentUsers) ? data.studentUsers[0] || {} : {};
  const account = data.userAccount?.account || {};
  const bindingValues =
    data.bindings && typeof data.bindings === 'object' ? Object.values(data.bindings) : [];
  const firstBinding = bindingValues.find((b) => b && (b.nickname || b.userId)) || bindingValues[0] || {};

  const id = userObj.id || student.userId || account.userId || firstBinding.userId || '';
  const nickname =
    userObj.nickname ||
    userObj.name ||
    student.name ||
    account.nickname ||
    firstBinding.nickname ||
    account.email ||
    '已登录';

  return { id: String(id), nickname: String(nickname), raw: data };
}

function extractProblemListFromResponse(data, problemSetId, defaultType) {
  const list = Array.isArray(data?.problemSetProblems)
    ? data.problemSetProblems
    : Array.isArray(data?.problems)
      ? data.problems
      : Array.isArray(data?.summaries)
        ? data.summaries
        : Array.isArray(data)
          ? data
          : [];

  return list
    .filter((item) => item && (item.id || item.problemSetProblemId))
    .map((item) => ({
      ...item,
      id: String(item.id || item.problemSetProblemId),
      problemId: String(item.problemId || '0'),
      problemSetId: String(problemSetId),
      label: item.label || '',
      title: item.title || '',
      score: item.score,
      problemType: item.type || defaultType
    }));
}

class PtaClient {
  constructor(getCookieFn) {
    this._getCookie = typeof getCookieFn === 'function' ? getCookieFn : async () => '';
    this._examIdCache = new Map();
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

    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 20000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetch(url, {
        method: options.method || 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('网络请求超时，请检查网络连接或代理设置。');
      }
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`网络请求失败: ${message}`);
    } finally {
      clearTimeout(timer);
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
    const data = await this.requestJson('/api/users/profile');
    const user = extractUserFromProfile(data);
    if (!user) {
      throw new Error('无法解析 PTA 用户信息，请确认登录态有效。');
    }
    return user;
  }

  async getProblemSets({ limit = 50, page = 0 } = {}) {
    const filter = encodeURIComponent('{}');
    const data = await this.requestJson(`/api/problem-sets?filter=${filter}&limit=${limit}&page=${page}`);
    if (data?.examIdByProblemSetId && typeof data.examIdByProblemSetId === 'object') {
      for (const [psId, examId] of Object.entries(data.examIdByProblemSetId)) {
        if (examId) {
          this._examIdCache.set(String(psId), String(examId));
        }
      }
    }
    if (Array.isArray(data?.problemSets)) {
      return data.problemSets;
    }
    if (Array.isArray(data)) {
      return data;
    }
    return [];
  }

  async tryGetExam(problemSetId) {
    const psId = String(problemSetId);
    const cached = this._examIdCache.get(psId);
    if (cached) {
      return { id: cached };
    }
    try {
      const data = await this.requestJson(`/api/problem-sets/${encodeURIComponent(psId)}/exams`);
      const exam = data?.exam || (Array.isArray(data?.exams) ? data.exams[0] : data);
      if (!exam?.id) {
        return null;
      }
      this._examIdCache.set(psId, String(exam.id));
      return exam;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP 404/.test(msg)) {
        return null;
      }
      throw err;
    }
  }

  async getExam(problemSetId) {
    const exam = await this.tryGetExam(problemSetId);
    if (!exam?.id) {
      throw new Error('无法获取该题目集的 examId，请确认你有权限访问该题目集。');
    }
    return exam;
  }

  async startExam(problemSetId) {
    const psId = String(problemSetId);
    try {
      const data = await this.requestJson(`/api/problem-sets/${encodeURIComponent(psId)}/exams`, {
        method: 'POST',
        body: {}
      });
      const examId = data?.exam?.id || data?.examId || data?.id || '';
      if (examId) {
        this._examIdCache.set(psId, String(examId));
        return { id: String(examId), raw: data };
      }
      const fetched = await this.tryGetExam(psId);
      if (fetched?.id) {
        return fetched;
      }
      throw new Error('开启题目集成功但未返回 examId，请尝试在网页端打开一次。');
    } catch (err) {
      const existing = await this.tryGetExam(psId).catch(() => null);
      if (existing?.id) {
        return existing;
      }
      throw err;
    }
  }

  async getProblemSummaries(problemSetId, { examId } = {}) {
    const psId = String(problemSetId);
    let resolvedExamId = examId;
    if (resolvedExamId === undefined) {
      try {
        resolvedExamId = (await this.tryGetExam(psId))?.id || null;
      } catch {
        resolvedExamId = null;
      }
    }

    // Match PTA web ordering: 函数题 (CODE_COMPLETION) then 编程题 (PROGRAMMING)
    const types = ['CODE_COMPLETION', 'PROGRAMMING'];
    const merged = [];
    const seen = new Set();

    for (const problemType of types) {
      const candidates = [];
      if (resolvedExamId) {
        candidates.push(
          `/api/problem-sets/${encodeURIComponent(psId)}/exam-problem-list?exam_id=${encodeURIComponent(resolvedExamId)}&problem_type=${problemType}&page=0&limit=200`,
          `/api/problem-sets/${encodeURIComponent(psId)}/exam-problems?exam_id=${encodeURIComponent(resolvedExamId)}&problem_type=${problemType}&page=0&limit=200`
        );
      }
      candidates.push(
        `/api/problem-sets/${encodeURIComponent(psId)}/exam-problem-list?problem_type=${problemType}&page=0&limit=200`
      );

      for (const endpoint of candidates) {
        try {
          const data = await this.requestJson(endpoint);
          const list = extractProblemListFromResponse(data, psId, problemType);
          if (list.length > 0) {
            for (const item of list) {
              if (!seen.has(item.id)) {
                seen.add(item.id);
                merged.push(item);
              }
            }
            break;
          }
        } catch {
          // Try next candidate endpoint
        }
      }
    }

    return merged;
  }

  async getProblemSummariesWithStatus(problemSetId) {
    const psId = String(problemSetId);
    const exam = await this.tryGetExam(psId);
    const examId = exam?.id ? String(exam.id) : null;
    const summaries = await this.getProblemSummaries(psId, { examId });
    return {
      summaries,
      examId,
      needsStart: !examId && summaries.length === 0
    };
  }

  async getProblemDetail(problemSetId, problemSetProblemId, examId) {
    const psId = encodeURIComponent(problemSetId);
    const pid = encodeURIComponent(problemSetProblemId);
    const candidates = [];
    if (examId) {
      const eid = encodeURIComponent(examId);
      candidates.push(
        `/api/problem-sets/${psId}/exam-problems/${pid}?exam_id=${eid}`,
        `/api/problem-sets/${psId}/problems/${pid}?exam_id=${eid}`
      );
    }
    candidates.push(`/api/problem-sets/${psId}/problems/${pid}`);

    let lastErr = null;
    for (const endpoint of candidates) {
      try {
        const data = await this.requestJson(endpoint);
        return data?.problemSetProblem || data;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/HTTP (404|406)/.test(msg)) {
          throw err;
        }
      }
    }
    throw lastErr || new Error('无法获取题目详情。');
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

  async pollSubmission(submissionId, onUpdate, { intervalMs = 1500, maxAttempts = 40 } = {}) {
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
  extractJudgeProgramFromMarkdown,
  isTerminalSubmission,
  extractUserFromProfile,
  extractProblemListFromResponse,
  isHtmlContent,
  htmlToPseudoMarkdown,
  selectProblemBody,
  extractFunctionSkeleton
};
