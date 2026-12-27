'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  normalizeCookie,
  parseProblemUrl,
  buildSubmissionPayload,
  extractSamples,
  extractJudgeProgramFromMarkdown,
  isTerminalSubmission,
  extractUserFromProfile,
  extractProblemListFromResponse
} = require('../src/api/ptaClient');
const { parsePtaHeader, buildStarterCode } = require('../src/workspace/codeHelper');
const { normalizeOutput, spliceJudgeProgram } = require('../src/runner/localTester');
const { extractPtaCookieFromCdpCookies } = require('../src/auth/browserLogin');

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
