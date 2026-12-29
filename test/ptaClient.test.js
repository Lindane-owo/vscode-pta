'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  PtaClient,
  normalizeCookie,
  parseProblemUrl,
  buildSubmissionPayload,
  extractSamples,
  extractJudgeProgramFromMarkdown,
  extractFunctionSkeleton,
  isTerminalSubmission,
  extractUserFromProfile,
  extractProblemListFromResponse,
  isHtmlContent,
  selectProblemBody
} = require('../src/api/ptaClient');
const {
  parsePtaHeader,
  buildStarterCode,
  buildStarterCodeWithCursor,
  renderTemplateContent,
  extractCursorPosition,
  resolveCustomTemplate,
  extractJudgePreamble,
  stripPtaContext,
  resolveTargetDirectory,
  resolveSolutionFilePath
} = require('../src/workspace/codeHelper');
const { normalizeOutput, spliceJudgeProgram, resolveCppCompiler } = require('../src/runner/localTester');
const { extractPtaCookieFromCdpCookies } = require('../src/auth/browserLogin');
const {
  normalizeVersion,
  compareVersions,
  parseReleasePayload,
  isValidZipBuffer,
  downloadVsixToTemp
} = require('../src/updater/updateChecker');

test('normalizeCookie wraps bare session value and preserves header format', () => {
  assert.equal(normalizeCookie('abc123'), 'PTASession=abc123');
  assert.equal(normalizeCookie('PTASession=xyz789'), 'PTASession=xyz789');
  assert.equal(normalizeCookie('Cookie: PTASession=xyz789; foo=bar'), 'PTASession=xyz789; foo=bar');
  assert.equal(normalizeCookie('   '), '');
});

test('parseProblemUrl parses all supported URL and shorthand formats', () => {
  assert.deepEqual(
    parseProblemUrl('https://pintia.cn/problem-sets/12345/exam/problems/67890'),
    { problemSetId: '12345', problemSetProblemId: '67890' }
  );
  assert.deepEqual(
    parseProblemUrl('https://pintia.cn/problem-sets/12345/exam/problems/type/7?problemSetProblemId=67890'),
    { problemSetId: '12345', problemSetProblemId: '67890' }
  );
  assert.deepEqual(
    parseProblemUrl('https://pintia.cn/problem-sets/12345/problems/67890'),
    { problemSetId: '12345', problemSetProblemId: '67890' }
  );
  assert.deepEqual(
    parseProblemUrl('12345/67890'),
    { problemSetId: '12345', problemSetProblemId: '67890' }
  );
  assert.equal(parseProblemUrl('https://example.com/problem-sets/1/problems/2'), null);
  assert.equal(parseProblemUrl('not-a-url'), null);
});

test('buildSubmissionPayload handles PROGRAMMING and CODE_COMPLETION', () => {
  const prog = buildSubmissionPayload({
    problemId: '42',
    problemSetProblemId: '100',
    problemType: 'PROGRAMMING',
    compiler: 'GCC',
    program: 'int main(){return 0;}'
  });
  assert.equal(prog.problemType, 'PROGRAMMING');
  assert.equal(prog.details[0].problemId, '42');
  assert.equal(prog.details[0].problemSetProblemId, '100');
  assert.equal(prog.details[0].programmingSubmissionDetail.compiler, 'GCC');

  const comp = buildSubmissionPayload({
    problemId: '43',
    problemSetProblemId: '101',
    problemType: 'CODE_COMPLETION',
    compiler: 'GCC',
    program: 'int add(int a,int b){return a+b;}'
  });
  assert.equal(comp.problemType, 'CODE_COMPLETION');
  assert.equal(comp.details[0].codeCompletionSubmissionDetail.program, 'int add(int a,int b){return a+b;}');
});

test('extractSamples extracts Chinese and English sample pairs', () => {
  const md = `
### 输入样例1:
\`\`\`in
1 2
\`\`\`

### 输出样例1:
\`\`\`out
3
\`\`\`

Sample Input 2
\`\`\`
10 20
\`\`\`
Sample Output 2
\`\`\`
30
\`\`\`
`;
  const samples = extractSamples(md);
  assert.equal(samples.length, 2);
  assert.deepEqual(samples[0], { input: '1 2', output: '3' });
  assert.deepEqual(samples[1], { input: '10 20', output: '30' });
});

test('extractSamples extracts PTA template samples with prose before fenced code blocks', () => {
  const md = `
### 输入样例：

在这里给出一组输入。例如：

\`\`\`in
21 2
\`\`\`

### 输出样例：

在这里给出相应的输出。例如：

\`\`\`out
1
\`\`\`
`;
  assert.deepEqual(extractSamples(md), [{ input: '21 2', output: '1' }]);
});

test('selectProblemBody prefers legacy description over PTA default placeholder template', () => {
  const legacyDesc = '<p>杨辉三角是二项式系数...</p><pre>1\n1 1</pre>';
  const placeholderContent = '这是一个函数题模板，这里写题目要求。\n在这里描述函数接口。';
  assert.equal(selectProblemBody({ description: legacyDesc, content: placeholderContent }), legacyDesc);
  assert.equal(isHtmlContent(legacyDesc), true);

  const realMd = '### 题目描述\n求 A + B。';
  assert.equal(selectProblemBody({ description: '', content: realMd }), realMd);
  assert.equal(isHtmlContent(realMd), false);
});

test('extractSamples and extractJudgeProgramFromMarkdown support legacy HTML <pre> blocks', () => {
  const html = `
    <p>输入样例：</p>
    <pre><code>5</code></pre>
    <p>输出样例：</p>
    <pre><code>1 1</code></pre>
    <p>裁判测试程序样例：</p>
    <pre><code>#include &lt;stdio.h&gt;
/* 请在这里填写答案 */
int main() { return 0; }</code></pre>
  `;
  assert.deepEqual(extractSamples(html), [{ input: '5', output: '1 1' }]);
  const judge = extractJudgeProgramFromMarkdown(html);
  assert.ok(judge.includes('#include <stdio.h>'));
  assert.ok(judge.includes('请在这里填写答案'));
});

test('extractFunctionSkeleton extracts single/multiple prototypes and falls back to judgeProgram', () => {
  const singleMd = `
### 函数接口定义：
\`\`\`c
函数原型如下：
int getDigit(long long n);
\`\`\`
`;
  assert.equal(extractFunctionSkeleton(singleMd, ''), 'int getDigit(long long n)\n{\n    \n}');

  const multiMd = `
### 函数接口定义：
\`\`\`c
int is_opposite(char a, char b);
void simplify_path(char *s);
\`\`\`
`;
  const multi = extractFunctionSkeleton(multiMd, '');
  assert.ok(multi.includes('int is_opposite(char a, char b)\n{\n    \n}'));
  assert.ok(multi.includes('void simplify_path(char *s)\n{\n    \n}'));

  const judgeOnly = `
#include <stdio.h>
int triangle(int m , int n);
int main() { return 0; }
`;
  const fromJudge = extractFunctionSkeleton('没有函数接口定义标题', judgeOnly);
  assert.equal(fromJudge, 'int triangle(int m , int n)\n{\n    \n}');

  const starter = buildStarterCode({
    problemSetId: '1',
    problemSetProblemId: '2',
    problemId: '3',
    problemType: 'CODE_COMPLETION',
    label: '6-1',
    title: '杨辉三角递归实现',
    compiler: 'GCC',
    skeleton: fromJudge
  });
  assert.ok(starter.includes('int triangle(int m , int n)\n{\n    \n}'));
});

test('extractJudgeProgramFromMarkdown extracts judge program code block', () => {
  const md = `
### 裁判测试程序样例：

\`\`\`c
#include <stdio.h>
/* 请在这里填写答案 */
int main() { return 0; }
\`\`\`
`;
  const judge = extractJudgeProgramFromMarkdown(md);
  assert.ok(judge.includes('请在这里填写答案'));
});

test('isTerminalSubmission distinguishes pending vs final statuses', () => {
  assert.equal(isTerminalSubmission({ status: 'JUDGING' }), false);
  assert.equal(isTerminalSubmission({ status: 'WAITING' }), false);
  assert.equal(isTerminalSubmission({ status: 'ACCEPTED' }), true);
  assert.equal(isTerminalSubmission({ status: 'WRONG_ANSWER' }), true);
});

test('buildStarterCode and parsePtaHeader round-trip for GCC, GXX, and PYTHON3', () => {
  for (const compiler of ['GCC', 'GXX', 'PYTHON3']) {
    const code = buildStarterCode({
      problemSetId: '111',
      problemSetProblemId: '222',
      problemId: '333',
      problemType: 'PROGRAMMING',
      label: '7-1',
      title: 'A+B',
      compiler
    });
    const parsed = parsePtaHeader(code);
    assert.deepEqual(parsed, {
      problemSetId: '111',
      problemSetProblemId: '222',
      problemId: '333',
      problemType: 'PROGRAMMING'
    });
  }
});

test('normalizeOutput strips CR, trailing spaces, and trailing blank lines', () => {
  assert.equal(normalizeOutput('hello   \r\nworld\t\r\n\n'), 'hello\nworld');
});

test('extractProblemListFromResponse handles problemSetProblems array and ignores count objects', () => {
  const list = extractProblemListFromResponse(
    {
      problemSetProblems: [
        { id: '101', label: '6-1', title: '杨辉三角递归实现', type: 'CODE_COMPLETION', score: 100 }
      ]
    },
    '999',
    'CODE_COMPLETION'
  );
  assert.equal(list.length, 1);
  assert.equal(list[0].id, '101');
  assert.equal(list[0].problemSetId, '999');
  assert.equal(list[0].label, '6-1');
  assert.equal(list[0].problemType, 'CODE_COMPLETION');

  const empty = extractProblemListFromResponse(
    { summaries: { CODE_COMPLETION: { total: 2 } } },
    '999',
    'CODE_COMPLETION'
  );
  assert.deepEqual(empty, []);
});

test('extractUserFromProfile parses real /api/users/profile shape and rejects empty payloads', () => {
  assert.equal(extractUserFromProfile(null), null);
  assert.equal(extractUserFromProfile({}), null);
  const parsed = extractUserFromProfile({
    bindings: { WECHAT: { userId: '2102399', nickname: '' } },
    studentUsers: [{ name: 'LUMO', userId: '2102399' }],
    userAccount: { account: {} }
  });
  assert.equal(parsed.id, '2102399');
  assert.equal(parsed.nickname, 'LUMO');
});

test('spliceJudgeProgram embeds user code into judge placeholder and handles missing placeholder', () => {
  const judge = '#include <stdio.h>\n/* 你的代码将被嵌在这里 */\nint main(){return 0;}';
  const combined = spliceJudgeProgram('int add(int a,int b){return a+b;}', judge);
  assert.ok(combined.includes('int add(int a,int b){return a+b;}'));
  assert.ok(!combined.includes('你的代码将被嵌在这里'));
  assert.equal(spliceJudgeProgram('int f(){}', 'int main(){}'), null);

  const proseJudge = '函数被调用 的例子如下：\n#include <stdio.h>\n/* 请在这里填写答案 */\nint main(){return 0;}';
  const sanitized = spliceJudgeProgram('int getDigit(long long n){return 1;}', proseJudge);
  assert.ok(sanitized.startsWith('// 函数被调用 的例子如下：\n#include <stdio.h>'));
  assert.ok(sanitized.includes('int getDigit(long long n){return 1;}'));
});

test('resolveTargetDirectory reuses existing PTA folder or defaults to <workspace>/PTA', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');

  assert.equal(resolveTargetDirectory('/custom/dir', '/ws'), '/custom/dir');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pta-dir-'));
  try {
    // Workspace without PTA subfolder -> returns <ws>/PTA
    assert.equal(resolveTargetDirectory('', tmpRoot), path.join(tmpRoot, 'PTA'));

    // Workspace with existing lowercase 'pta' subfolder -> reuses it
    const lowerPta = path.join(tmpRoot, 'pta');
    fs.mkdirSync(lowerPta);
    assert.equal(resolveTargetDirectory('', tmpRoot), lowerPta);

    // Workspace itself named PTA -> returns workspace directly (no PTA/PTA)
    const upperPta = path.join(tmpRoot, 'sub', 'PTA');
    fs.mkdirSync(upperPta, { recursive: true });
    assert.equal(resolveTargetDirectory('', upperPta), upperPta);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('renderMarkdown keeps inline $$...$$ in <p> and centers standalone display math', () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let renderMarkdown;
  let highlightCode;
  let ProblemWebview;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ renderMarkdown, highlightCode, ProblemWebview } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  const inlineHtml = renderMarkdown('只有一行，为一个长度不超过 $$10^4$$ 的字符串 S。');
  assert.ok(inlineHtml.includes('<p>只有一行，为一个长度不超过 $$10^4$$ 的字符串 S。</p>'));
  assert.ok(!inlineHtml.includes('math-display'));

  const multiInlineHtml = renderMarkdown('$$a$$ 和 $$b$$');
  assert.equal(multiInlineHtml, '<p>$$a$$ 和 $$b$$</p>');
  assert.ok(!multiInlineHtml.includes('math-display'));

  const starMathHtml = renderMarkdown('计算 $a * b + c * d$ 和 **加粗**');
  assert.equal(starMathHtml, '<p>计算 $a * b + c * d$ 和 <strong>加粗</strong></p>');

  const displayHtml = renderMarkdown('$$a + b = c$$');
  assert.equal(displayHtml, '<div class="math-display">\\[a + b = c\\]</div>');

  const webviewHtml = new ProblemWebview()._buildHtml({
    label: '7-1',
    title: 'Test',
    problemType: 'PROGRAMMING',
    score: 100,
    timeLimit: 400,
    memoryLimit: 64,
    codeSizeLimit: 16,
    content: '($1 \\le n \\le 200000$)',
    isHtml: false,
    samples: [],
    judgeProgram: '',
    judgeProgramFromApi: false
  });
  assert.ok(webviewHtml.includes("left:'\\\\[',right:'\\\\]',display:true"));
  assert.ok(webviewHtml.includes("left:'\\\\(',right:'\\\\)',display:false"));

  const cHtml = highlightCode('#include <stdio.h>\n#define MAXLEN 10005\nvoid getPath(char s[]);\n/* 请在这里填写答案 */', 'c');
  assert.ok(cHtml.includes('class="tok-pre">#include</span>'));
  assert.ok(cHtml.includes('class="tok-str">&lt;stdio.h&gt;</span>'));
  assert.ok(cHtml.includes('class="tok-macro">MAXLEN</span>'));
  assert.ok(cHtml.includes('class="tok-num">10005</span>'));
  assert.ok(cHtml.includes('class="tok-type">void</span>'));
  assert.ok(cHtml.includes('class="tok-fn">getPath</span>'));
  assert.ok(cHtml.includes('class="tok-com">/* 请在这里填写答案 */</span>'));

  assert.equal(highlightCode('21 2', 'in'), '21 2');
});

test('extractPtaCookieFromCdpCookies extracts PTASession and optional JSESSIONID only from pintia.cn', () => {
  assert.equal(extractPtaCookieFromCdpCookies([]), '');
  assert.equal(
    extractPtaCookieFromCdpCookies([
      { name: 'PTASession', value: 'other', domain: '.example.com' }
    ]),
    ''
  );
  assert.equal(
    extractPtaCookieFromCdpCookies([
      { name: 'PTASession', value: 'sess123', domain: '.pintia.cn' },
      { name: 'OTHER', value: 'ignored', domain: '.pintia.cn' },
      { name: 'JSESSIONID', value: 'jsid456', domain: 'pintia.cn' },
      { name: 'PTASession', value: 'wrong', domain: 'notpintia.cn' }
    ]),
    'PTASession=sess123; JSESSIONID=jsid456'
  );
});

test('updateChecker normalizeVersion and compareVersions handle semver ordering', () => {
  assert.equal(normalizeVersion('v0.1.2'), '0.1.2');
  assert.equal(normalizeVersion(' V1.0.0 '), '1.0.0');
  assert.equal(compareVersions('0.1.2', '0.1.1'), 1);
  assert.equal(compareVersions('v0.1.1', '0.1.1'), 0);
  assert.equal(compareVersions('0.2.0', '0.1.9'), 1);
  assert.equal(compareVersions('0.1.2-beta', '0.1.2'), -1);
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1);
  assert.equal(compareVersions('0.1.1', '0.1.2'), -1);
});

test('updateChecker parseReleasePayload extracts .vsix asset and ignores invalid payloads', () => {
  const parsed = parseReleasePayload({
    tag_name: 'v0.1.2',
    html_url: 'https://github.com/Lindane-owo/vscode-pta/releases/tag/v0.1.2',
    body: 'Release notes',
    assets: [
      { name: 'notes.txt', browser_download_url: 'https://example.com/notes.txt' },
      { name: 'vscode-pta-0.1.2.vsix', browser_download_url: 'https://github.com/Lindane-owo/vscode-pta/releases/download/v0.1.2/vscode-pta-0.1.2.vsix' }
    ]
  });
  assert.equal(parsed.tagName, 'v0.1.2');
  assert.equal(parsed.version, '0.1.2');
  assert.equal(parsed.assetName, 'vscode-pta-0.1.2.vsix');
  assert.ok(parsed.downloadUrl.endsWith('vscode-pta-0.1.2.vsix'));

  const noVsix = parseReleasePayload({ tag_name: 'v0.2.0', assets: [] });
  assert.equal(noVsix.version, '0.2.0');
  assert.equal(noVsix.downloadUrl, '');

  assert.equal(parseReleasePayload(null), null);
  assert.equal(parseReleasePayload({}), null);
});

test('updateChecker isValidZipBuffer and downloadVsixToTemp validate ZIP header and HTTP status', async () => {
  const fs = require('fs');
  const zipBytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  assert.equal(isValidZipBuffer(zipBytes), true);
  assert.equal(isValidZipBuffer(Buffer.from('<html>error</html>')), false);
  assert.equal(isValidZipBuffer(Buffer.from([0x50, 0x4b])), false);

  // Valid ZIP download writes temp file
  const tmpPath = await downloadVsixToTemp(
    'https://github.com/example/vscode-pta-0.1.2.vsix',
    'vscode-pta-0.1.2.vsix',
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        arrayBuffer: async () => zipBytes.buffer.slice(zipBytes.byteOffset, zipBytes.byteOffset + zipBytes.byteLength)
      })
    }
  );
  try {
    assert.ok(fs.existsSync(tmpPath));
    assert.deepEqual(fs.readFileSync(tmpPath), zipBytes);
  } finally {
    fs.unlinkSync(tmpPath);
  }

  // Non-ZIP body rejects before writing file
  const htmlBytes = Buffer.from('<html>not a zip</html>');
  await assert.rejects(
    () =>
      downloadVsixToTemp('https://github.com/example/bad.vsix', 'bad.vsix', {
        fetchImpl: async () => ({
          ok: true,
          status: 200,
          arrayBuffer: async () => htmlBytes.buffer.slice(htmlBytes.byteOffset, htmlBytes.byteOffset + htmlBytes.byteLength)
        })
      }),
    /ZIP/
  );

  // HTTP 500 rejects
  await assert.rejects(
    () =>
      downloadVsixToTemp('https://github.com/example/err.vsix', 'err.vsix', {
        fetchImpl: async () => ({ ok: false, status: 500 })
      }),
    /HTTP 500/
  );
});

test('renderTemplateContent and extractCursorPosition handle placeholders and $0', () => {
  const rendered = renderTemplateContent('// ${fullTitle} | ${url} | ${date} | ${datetime} | ${compiler} | ${unknown}', {
    title: 'A+B',
    label: '7-1',
    fullTitle: '7-1 A+B',
    url: 'https://pintia.cn/problem-sets/1/exam/problems/2',
    date: '2026-12-28',
    datetime: '2026-12-28 09:30:00',
    compiler: 'GCC'
  });
  assert.equal(
    rendered,
    '// 7-1 A+B | https://pintia.cn/problem-sets/1/exam/problems/2 | 2026-12-28 | 2026-12-28 09:30:00 | GCC | ${unknown}'
  );

  const posRes = extractCursorPosition('int main() {\n    $0\n    return 0;\n}\n');
  assert.equal(posRes.content, 'int main() {\n    \n    return 0;\n}\n');
  assert.deepEqual(posRes.cursor, { line: 1, character: 4 });

  const noCursor = extractCursorPosition('int main() { return 0; }');
  assert.equal(noCursor.cursor, null);
});

test('buildStarterCodeWithCursor supports custom templates for PROGRAMMING and preserves CODE_COMPLETION', () => {
  const built = buildStarterCodeWithCursor({
    problemSetId: '10',
    problemSetProblemId: '20',
    problemId: '30',
    problemType: 'PROGRAMMING',
    label: '7-1',
    title: 'Test',
    compiler: 'GCC',
    customTemplate: '// ${fullTitle} (${date})\n#include <stdio.h>\nint main(void) {\n    $0\n    return 0;\n}',
    now: new Date(2026, 11, 28, 9, 30, 0)
  });
  assert.ok(built.content.startsWith('// @pta problemSetId=10 problemSetProblemId=20 problemId=30 problemType=PROGRAMMING'));
  assert.ok(built.content.includes('// 7-1 Test (2026-12-28)'));
  assert.ok(!built.content.includes('$0'));
  assert.deepEqual(built.cursor, { line: 5, character: 4 });

  // Should not duplicate @pta header if custom template already contains one
  const withHeader = buildStarterCode({
    problemSetId: '10',
    problemSetProblemId: '20',
    problemId: '30',
    problemType: 'PROGRAMMING',
    compiler: 'GCC',
    customTemplate: '// @pta problemSetId=10 problemSetProblemId=20 problemId=30 problemType=PROGRAMMING\nint main(void) { return 0; }'
  });
  assert.equal((withHeader.match(/@pta/g) || []).length, 1);

  // CODE_COMPLETION ignores customTemplate and keeps extracted skeleton
  const funcBuilt = buildStarterCodeWithCursor({
    problemSetId: '10',
    problemSetProblemId: '20',
    problemId: '30',
    problemType: 'CODE_COMPLETION',
    compiler: 'GCC',
    skeleton: 'int f(int x)\n{\n    \n}',
    customTemplate: 'int main() { return 0; }'
  });
  assert.ok(funcBuilt.content.includes('int f(int x)'));
  assert.ok(!funcBuilt.content.includes('int main()'));
  assert.deepEqual(funcBuilt.cursor, { line: 4, character: 4 });
});

test('resolveCustomTemplate prioritizes configuredFiles over managed template over null', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pta-tpl-'));
  try {
    const storageDir = path.join(tmpRoot, 'storage');
    const managedDir = path.join(storageDir, 'templates');
    fs.mkdirSync(managedDir, { recursive: true });
    const managedFile = path.join(managedDir, 'template.c');
    const extFile = path.join(tmpRoot, 'my_template.c');

    assert.equal(
      resolveCustomTemplate({ compiler: 'GCC', configuredFiles: {}, globalStorageDir: storageDir }),
      null
    );

    fs.writeFileSync(managedFile, '// managed', 'utf8');
    const fromManaged = resolveCustomTemplate({
      compiler: 'GCC',
      configuredFiles: {},
      globalStorageDir: storageDir
    });
    assert.equal(fromManaged.source, 'managed');
    assert.equal(fromManaged.content, '// managed');

    fs.writeFileSync(extFile, '// external', 'utf8');
    const fromExt = resolveCustomTemplate({
      compiler: 'GCC',
      configuredFiles: { c: extFile },
      globalStorageDir: storageDir
    });
    assert.equal(fromExt.source, 'configured');
    assert.equal(fromExt.content, '// external');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveSolutionFilePath supports ascii collision-safe, byProblemSet, title, and id modes', () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vscode-pta-name-'));
  try {
    const p1 = {
      problemSetId: '100',
      problemSetProblemId: '2137081547398279168',
      problemId: '1',
      label: '7-1',
      title: '杨辉三角递归实现'
    };
    const p2 = {
      problemSetId: '200',
      problemSetProblemId: '2137081547398999999',
      problemId: '2',
      label: '7-1',
      title: '游戏通关'
    };
    const noLabel = {
      problemSetId: '200',
      problemSetProblemId: '2137081547398123456',
      problemId: '3',
      label: '',
      title: '中文标题'
    };

    // First 7-1 gets clean 7-1.c
    const firstPath = resolveSolutionFilePath({
      targetDir: tmpRoot,
      problemMeta: p1,
      compiler: 'GCC',
      fileNameStyle: 'ascii'
    });
    assert.equal(firstPath, path.join(tmpRoot, '7-1.c'));

    // Write p1 with @pta header; reopening p1 reuses 7-1.c
    fs.writeFileSync(
      firstPath,
      '// @pta problemSetId=100 problemSetProblemId=2137081547398279168 problemId=1 problemType=PROGRAMMING\n',
      'utf8'
    );
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: p1, compiler: 'GCC', fileNameStyle: 'ascii' }),
      firstPath
    );

    // Different problem with same label 7-1 gets short ID suffix
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: p2, compiler: 'GCC', fileNameStyle: 'ascii' }),
      path.join(tmpRoot, '7-1_999999.c')
    );

    // Missing/non-ASCII label falls back to pta_<last6>.c
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: noLabel, compiler: 'GCC', fileNameStyle: 'ascii' }),
      path.join(tmpRoot, 'pta_123456.c')
    );

    // Other modes
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: p1, compiler: 'GCC', fileNameStyle: 'byProblemSet' }),
      path.join(tmpRoot, '100', '7-1.c')
    );
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: p1, compiler: 'GCC', fileNameStyle: 'title' }),
      path.join(tmpRoot, '7-1_杨辉三角递归实现.c')
    );
    assert.equal(
      resolveSolutionFilePath({ targetDir: tmpRoot, problemMeta: p1, compiler: 'GCC', fileNameStyle: 'id' }),
      path.join(tmpRoot, '2137081547398279168.c')
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('PtaClient tryGetExam, startExam, and getProblemSummariesWithStatus handle unopened problem sets', async () => {
  const origFetch = globalThis.fetch;
  const calls = [];
  let started = false;

  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET' });
    const u = String(url);
    if (u.endsWith('/api/problem-sets/900/exams') && (options.method || 'GET') === 'GET') {
      if (!started) {
        return { ok: false, status: 404, text: async () => '' };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ exam: { id: 'exam-777' } }) };
    }
    if (u.endsWith('/api/problem-sets/900/exams') && options.method === 'POST') {
      started = true;
      return { ok: true, status: 200, text: async () => JSON.stringify({ exam: { id: 'exam-777' } }) };
    }
    if (u.includes('/exam-problem-list') && u.includes('exam_id=exam-777') && u.includes('problem_type=CODE_COMPLETION')) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            problemSetProblems: [
              { id: '601', problemId: '1', label: '6-1', title: '动态内存分配函数_1', type: 'CODE_COMPLETION' }
            ]
          })
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ problemSetProblems: [] }) };
  };

  try {
    const client = new PtaClient(async () => 'PTASession=test');
    assert.equal(await client.tryGetExam('900'), null);

    const before = await client.getProblemSummariesWithStatus('900');
    assert.equal(before.examId, null);
    assert.equal(before.needsStart, true);
    assert.deepEqual(before.summaries, []);

    const exam = await client.startExam('900');
    assert.equal(exam.id, 'exam-777');
    assert.ok(calls.some((c) => c.method === 'POST' && c.url.endsWith('/api/problem-sets/900/exams')));

    const after = await client.getProblemSummariesWithStatus('900');
    assert.equal(after.examId, 'exam-777');
    assert.equal(after.needsStart, false);
    assert.equal(after.summaries.length, 1);
    assert.equal(after.summaries[0].label, '6-1');
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('regression: Markdown backslash escapes, indented fences, HTML detection, localTester, and API timeout', async () => {
  // 1. isHtmlContent should not treat Markdown containing <br> / <img> / <span> as legacy HTML
  assert.equal(isHtmlContent('### 标题\n第一行<br>第二行\n<img src="https://example.com/a.png">'), false);
  assert.equal(isHtmlContent('```c\nint x = 1;\n```\n<span>note</span>'), false);
  assert.equal(isHtmlContent('<p>旧版题目</p><pre><code>1 2</code></pre>'), true);

  // 2. renderMarkdown unescapes \* and handles indented fenced code blocks while keeping inline code literal
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let renderMarkdown;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ renderMarkdown } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  assert.equal(renderMarkdown('int \\* create(int n)'), '<p>int * create(int n)</p>');
  assert.equal(renderMarkdown('a \\* b \\* c'), '<p>a * b * c</p>');
  assert.equal(renderMarkdown('`int \\* create(int n)`'), '<p><code>int \\* create(int n)</code></p>');
  assert.equal(renderMarkdown('第一行<br/>第二行'), '<p>第一行<br>第二行</p>');

  const indentedCode = renderMarkdown('   ```c\nint x = 1;\n   ```');
  assert.ok(indentedCode.includes('<pre><code class="language-c">'));
  assert.ok(!indentedCode.includes('```'));

  // 3. extractFunctionSkeleton handles escaped \* in prose
  const proseProto = '### 函数接口定义：\nint \\* create(int n);\n### 裁判测试程序样例：\n';
  assert.equal(extractFunctionSkeleton(proseProto, ''), 'int * create(int n)\n{\n    \n}');

  // 4. spliceJudgeProgram does not expand $& / $' in userCode
  const judge = '#include <stdio.h>\n/* 请在这里填写答案 */\nint main(){return 0;}';
  const spliced = spliceJudgeProgram('void f(){ printf("$& $\'"); }', judge);
  assert.ok(spliced.includes('printf("$& $\'")'));
  assert.ok(!spliced.includes('请在这里填写答案'));

  // 5. resolveCppCompiler swaps only executable basename bidirectionally
  const path = require('path');
  const makeVscode = (cfgPath) => ({
    workspace: {
      getConfiguration: (section) => ({
        get: (key) => (section === 'pta' && key === 'cppCompilerPath' ? cfgPath : '')
      })
    }
  });
  assert.equal(
    resolveCppCompiler(makeVscode('C:\\my_g++_dir\\bin\\g++.exe'), 'a.c'),
    path.join('C:\\my_g++_dir\\bin', 'gcc.exe')
  );
  assert.equal(
    resolveCppCompiler(makeVscode('C:\\my_gcc_dir\\bin\\gcc.exe'), 'a.cpp'),
    path.join('C:\\my_gcc_dir\\bin', 'g++.exe')
  );

  // 6. PtaClient.requestJson aborts cleanly on timeout
  const origFetch = globalThis.fetch;
  globalThis.fetch = (_url, options = {}) =>
    new Promise((_resolve, reject) => {
      if (options.signal) {
        options.signal.addEventListener('abort', () => {
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }
    });
  try {
    const client = new PtaClient(async () => '');
    await assert.rejects(() => client.requestJson('/api/users/profile', { timeoutMs: 30 }), /超时/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('SubmissionWebview renders null score as -, keeps 0, shows timeout notice and action buttons', () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let SubmissionWebview;
  try {
    delete require.cache[require.resolve('../src/views/submissionWebview')];
    ({ SubmissionWebview } = require('../src/views/submissionWebview'));
  } finally {
    Module._load = origLoad;
  }

  const view = new SubmissionWebview();
  const pendingHtml = view._buildHtml(
    { submission: { id: '999', status: 'JUDGING', score: null, compiler: 'GCC' } },
    { submissionId: '999', title: 'Test', timedOut: true }
  );
  assert.ok(pendingHtml.includes('得分: <strong>-</strong>'));
  assert.ok(pendingHtml.includes('PTA 评测排队较久'));
  assert.ok(pendingHtml.includes('data-action="refresh"'));
  assert.ok(pendingHtml.includes('data-action="openExternal"'));

  const zeroScoreHtml = view._buildHtml(
    { submission: { id: '999', status: 'WRONG_ANSWER', score: 0, compiler: 'GCC' } },
    { submissionId: '999', title: 'Test', timedOut: true }
  );
  assert.ok(zeroScoreHtml.includes('得分: <strong>0</strong>'));
  assert.ok(!zeroScoreHtml.includes('PTA 评测排队较久'));
});

test('renderMarkdown highlights standalone C prototypes and preserves pointer asterisks', () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let renderMarkdown;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ renderMarkdown } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  const swapHtml = renderMarkdown('void Swap(STUDENT *s1,STUDENT *s2) ;');
  assert.ok(swapHtml.startsWith('<pre><code class="language-c">'));
  assert.ok(swapHtml.includes('tok-type'));
  assert.ok(swapHtml.includes('tok-fn'));
  assert.ok(swapHtml.includes('tok-macro'));
  assert.equal((swapHtml.match(/\*/g) || []).length, 2);
  assert.ok(!swapHtml.includes('<em>'));

  const sortHtml = renderMarkdown('void Sort(STUDENT a[],int size) ;');
  assert.ok(sortHtml.startsWith('<pre><code class="language-c">'));

  const proseHtml = renderMarkdown('参数 *s1 和 *s2 是指针，且 *斜体* 正常');
  assert.equal(proseHtml, '<p>参数 *s1 和 *s2 是指针，且 <em>斜体</em> 正常</p>');
});

test('ProblemWebview includes switchProblem action and package.json commands/keybindings are all registered', () => {
  const fs = require('fs');
  const path = require('path');
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let ProblemWebview;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ ProblemWebview } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  const html = new ProblemWebview()._buildHtml({
    label: '6-1',
    title: 'Test',
    problemType: 'CODE_COMPLETION',
    score: 100,
    timeLimit: 400,
    memoryLimit: 64,
    codeSizeLimit: 16,
    content: 'test',
    isHtml: false,
    samples: [],
    judgeProgram: '',
    judgeProgramFromApi: false
  });
  assert.ok(html.includes('data-action="switchProblem"'));

  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const extSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'extension.js'), 'utf8');
  for (const cmd of pkg.contributes.commands) {
    assert.ok(
      extSrc.includes(`registerCommand('${cmd.command}'`),
      `Command ${cmd.command} not registered in extension.js`
    );
  }
  for (const kb of pkg.contributes.keybindings) {
    assert.ok(
      extSrc.includes(`registerCommand('${kb.command}'`),
      `Keybinding command ${kb.command} not registered in extension.js`
    );
  }
});

test('extractFunctionSkeleton extracts all 3 functions across separate blocks or bare prose lines', () => {
  const multiBlock = `
### 函数接口定义：
\`\`\`c
void Swap(STUDENT * s1,STUDENT * s2) ;
\`\`\`
其中参数s1,s2为指向两个结构体的指针。
\`\`\`c
int Comp(STUDENT * s1,STUDENT * s2) ;
\`\`\`
其中参数s1,s2用于比较两个结构体。
\`\`\`c
void Sort(STUDENT a[],int size) ;
\`\`\`
### 裁判测试程序样例：
`;
  const skel1 = extractFunctionSkeleton(multiBlock, '');
  assert.ok(skel1.includes('void Swap(STUDENT * s1,STUDENT * s2)\n{\n    \n}'));
  assert.ok(skel1.includes('int Comp(STUDENT * s1,STUDENT * s2)\n{\n    \n}'));
  assert.ok(skel1.includes('void Sort(STUDENT a[],int size)\n{\n    \n}'));

  const bareLines = `
程序中用到3个函数，分别为：

void Swap(STUDENT * s1,STUDENT * s2) ;

其中参数s1,s2为指向两个结构体的指针。

int Comp(STUDENT * s1,STUDENT * s2) ;

void Sort(STUDENT a[],int size) ;
`;
  const skel2 = extractFunctionSkeleton(bareLines, '');
  assert.ok(skel2.includes('void Swap(STUDENT * s1,STUDENT * s2)\n{\n    \n}'));
  assert.ok(skel2.includes('int Comp(STUDENT * s1,STUDENT * s2)\n{\n    \n}'));
  assert.ok(skel2.includes('void Sort(STUDENT a[],int size)\n{\n    \n}'));
});

test('extractJudgePreamble, @pta-context generation, stripPtaContext, and spliceJudgeProgram avoid redefinition', () => {
  const judge = `函数被调用 的例子如下：
#include <stdio.h>

typedef struct
{
    char id[16];
    int total;
    int ce;
    int ws;
}STUDENT;

void Swap(STUDENT * s1,STUDENT * s2) ;

int main() {
    STUDENT a, b;
    Swap(&a, &b);
    return 0;
}

/* 请在这里填写答案 */`;

  const preamble = extractJudgePreamble(judge);
  assert.ok(preamble.startsWith('#include <stdio.h>'));
  assert.ok(preamble.includes('}STUDENT;'));
  assert.ok(preamble.includes('void Swap(STUDENT * s1,STUDENT * s2) ;'));
  assert.ok(!preamble.includes('函数被调用'));
  assert.ok(!preamble.includes('int main()'));
  assert.ok(!preamble.includes('请在这里填写答案'));

  // Placeholder before main()
  const judgeBeforeMain = `#include <stdio.h>\n#define N 10\n/* 你的代码将被嵌在这里 */\nint main(){return 0;}`;
  const pre2 = extractJudgePreamble(judgeBeforeMain);
  assert.equal(pre2, '#include <stdio.h>\n#define N 10');

  // buildStarterCodeWithCursor embeds foldable @pta-context and sets cursor inside function body
  const built = buildStarterCodeWithCursor({
    problemSetId: '1',
    problemSetProblemId: '2',
    problemId: '3',
    problemType: 'CODE_COMPLETION',
    label: '6-1',
    title: 'Swap',
    compiler: 'GCC',
    skeleton: 'void Swap(STUDENT * s1,STUDENT * s2)\n{\n    \n}',
    judgeProgram: judge
  });
  assert.ok(built.content.includes('// #region @pta-context'));
  assert.ok(built.content.includes('// #endregion @pta-context'));
  assert.ok(built.content.includes('}STUDENT;'));
  assert.equal(built.contextFoldLine, 2);
  assert.ok(built.cursor && built.cursor.line > built.contextFoldLine);
  assert.equal(built.cursor.character, 4);

  // stripPtaContext removes the context block cleanly and keeps @pta header + implementation
  const stripped = stripPtaContext(built.content);
  assert.ok(stripped.includes('@pta problemSetId=1'));
  assert.ok(!stripped.includes('@pta-context'));
  assert.ok(!stripped.includes('typedef struct'));
  assert.ok(stripped.includes('void Swap(STUDENT * s1,STUDENT * s2)'));

  // spliceJudgeProgram produces typedef struct exactly ONCE
  const combined = spliceJudgeProgram(built.content, judge);
  assert.equal((combined.match(/typedef struct/g) || []).length, 1);
  assert.ok(combined.includes('void Swap(STUDENT * s1,STUDENT * s2)'));
});

test('ProblemWebview.show refreshes existing panel in place without changing column or stealing focus', () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  let createCalls = 0;
  const revealCalls = [];
  const fakePanel = {
    viewColumn: 2,
    title: '',
    webview: { html: '', onDidReceiveMessage: () => {} },
    onDidDispose: () => {},
    reveal: (col, preserveFocus) => revealCalls.push({ col, preserveFocus })
  };

  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 },
        window: {
          createWebviewPanel: () => {
            createCalls += 1;
            return fakePanel;
          }
        }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let ProblemWebview;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ ProblemWebview } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  const view = new ProblemWebview();
  view.show({ id: '1', label: '6-1', title: 'First', content: 'A' }, { problemSetId: '10', problemSetProblemId: '1' });
  view.show({ id: '2', label: '6-2', title: 'Second', content: 'B' }, { problemSetId: '10', problemSetProblemId: '2' });

  assert.equal(createCalls, 1);
  assert.deepEqual(revealCalls, [{ col: 2, preserveFocus: true }]);
  assert.equal(fakePanel.title, '6-2 Second');
});

test('resolvePtaImageUrl, renderMarkdown, sanitizeHtml, and ProblemWebview handle PTA ~/ images with no-referrer', () => {
  const Module = require('node:module');
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'vscode') {
      return {
        workspace: { getConfiguration: () => ({ get: () => 'Beside' }) },
        ViewColumn: { Beside: -2, Active: -1, One: 1, Two: 2 }
      };
    }
    return origLoad.apply(this, arguments);
  };
  let resolvePtaImageUrl;
  let renderMarkdown;
  let sanitizeHtml;
  let ProblemWebview;
  try {
    delete require.cache[require.resolve('../src/views/problemWebview')];
    ({ resolvePtaImageUrl, renderMarkdown, sanitizeHtml, ProblemWebview } = require('../src/views/problemWebview'));
  } finally {
    Module._load = origLoad;
  }

  assert.equal(
    resolvePtaImageUrl('~/72db82b1-f40c-47d9-8442-788e32cc7ec0.jpg'),
    'https://images.ptausercontent.com/72db82b1-f40c-47d9-8442-788e32cc7ec0.jpg'
  );
  assert.equal(
    resolvePtaImageUrl('//images.ptausercontent.com/a.png'),
    'https://images.ptausercontent.com/a.png'
  );
  assert.equal(resolvePtaImageUrl('/images/a.png'), 'https://pintia.cn/images/a.png');
  assert.equal(resolvePtaImageUrl('javascript:alert(1)'), '');

  const mdImg = renderMarkdown('![1.jpg](~/72db82b1-f40c-47d9-8442-788e32cc7ec0.jpg)');
  assert.ok(
    mdImg.includes(
      '<img src="https://images.ptausercontent.com/72db82b1-f40c-47d9-8442-788e32cc7ec0.jpg" alt="1.jpg" referrerpolicy="no-referrer"'
    )
  );

  const inlineHtmlImg = renderMarkdown('<img src="~/abc.png" alt="demo">');
  assert.ok(
    inlineHtmlImg.includes('<img src="https://images.ptausercontent.com/abc.png" alt="demo" referrerpolicy="no-referrer"')
  );

  const legacyHtml = sanitizeHtml('<p><img src="~/legacy.png"></p>');
  assert.ok(legacyHtml.includes('src="https://images.ptausercontent.com/legacy.png"'));

  const pageHtml = new ProblemWebview()._buildHtml({
    label: '6-1',
    title: 'Whirl',
    problemType: 'CODE_COMPLETION',
    score: 100,
    timeLimit: 400,
    memoryLimit: 64,
    codeSizeLimit: 16,
    content: '![1.jpg](~/72db82b1-f40c-47d9-8442-788e32cc7ec0.jpg)',
    isHtml: false,
    samples: [],
    judgeProgram: '',
    judgeProgramFromApi: false
  });
  assert.ok(pageHtml.includes('<meta name="referrer" content="no-referrer">'));
});
