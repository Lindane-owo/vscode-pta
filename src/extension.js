'use strict';

const vscode = require('vscode');
const { BASE_URL, PtaClient, parseProblemUrl, isTerminalSubmission } = require('./api/ptaClient');
const { AuthManager } = require('./auth/authManager');
const {
  parsePtaHeader,
  stripPtaContext,
  createOrOpenSolutionFile,
  editStarterTemplate
} = require('./workspace/codeHelper');
const { runLocalTests } = require('./runner/localTester');
const { ProblemSetsTreeProvider, HistoryTreeProvider } = require('./views/ptaTreeProvider');
const { ProblemWebview } = require('./views/problemWebview');
const { SubmissionWebview } = require('./views/submissionWebview');
const { checkForUpdates, scheduleStartupUpdateCheck } = require('./updater/updateChecker');

const COMPILER_OPTIONS = [
  { label: 'GCC (C)', description: '默认推荐，适合 C 语言课程作业', value: 'GCC' },
  { label: 'GXX (C++)', description: '适合 C++ 算法题与 PAT/GPLT', value: 'GXX' },
  { label: 'CLANGXX (Clang++)', description: 'Clang C++ 编译器', value: 'CLANGXX' },
  { label: 'PYTHON3 (Python 3)', description: 'Python 3 解释器', value: 'PYTHON3' },
  { label: 'JAVAC (Java)', description: 'Java 编译器', value: 'JAVAC' },
  { label: 'RUSTC (Rust)', description: 'Rust 编译器', value: 'RUSTC' }
];

function getDefaultCompiler() {
  return vscode.workspace.getConfiguration('pta').get('defaultCompiler', 'GCC');
}

function inferCompilerFromDocument(doc) {
  if (!doc) {
    return getDefaultCompiler();
  }
  const lang = doc.languageId;
  if (lang === 'c') {
    return 'GCC';
  }
  if (lang === 'cpp') {
    const def = getDefaultCompiler();
    return def === 'CLANGXX' ? 'CLANGXX' : 'GXX';
  }
  if (lang === 'python') {
    return 'PYTHON3';
  }
  if (lang === 'java') {
    return 'JAVAC';
  }
  if (lang === 'rust') {
    return 'RUSTC';
  }
  return getDefaultCompiler();
}

function activate(context) {
  let authManager;
  const client = new PtaClient(async () => (authManager ? authManager.getCookie() : ''));
  authManager = new AuthManager(context, client);

  const outputChannel = vscode.window.createOutputChannel('PTA Local Test');
  context.subscriptions.push(outputChannel);

  const problemSetsProvider = new ProblemSetsTreeProvider(client, authManager);
  const historyProvider = new HistoryTreeProvider(context);

  const problemSetsView = vscode.window.createTreeView('pta.problemSets', {
    treeDataProvider: problemSetsProvider,
    showCollapseAll: true
  });
  const historyView = vscode.window.createTreeView('pta.history', {
    treeDataProvider: historyProvider
  });
  context.subscriptions.push(problemSetsView, historyView);

  const problemListCache = new Map();

  authManager.onDidChange(() => {
    problemListCache.clear();
    problemSetsProvider.refresh();
  });

  let lastActiveEditor =
    vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.scheme === 'file'
      ? vscode.window.activeTextEditor
      : null;
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor && editor.document.uri.scheme === 'file') {
        lastActiveEditor = editor;
      }
    })
  );

  const resolveCodeEditor = () => {
    const active = vscode.window.activeTextEditor;
    if (active && active.document.uri.scheme === 'file') {
      return active;
    }
    if (lastActiveEditor && !lastActiveEditor.document.isClosed) {
      return lastActiveEditor;
    }
    const visibleFile = vscode.window.visibleTextEditors.find((e) => e.document.uri.scheme === 'file');
    return visibleFile || active || null;
  };

  let lastSubmissionId = null;
  let lastSubmissionContext = null;

  const submissionWebview = new SubmissionWebview({
    onRefresh: () => lastSubmission()
  });

  const handleLocalTest = async (problem) => {
    const editor = resolveCodeEditor();
    if (!editor) {
      vscode.window.showWarningMessage('请先打开要测试的代码文件。');
      return;
    }
    await editor.document.save();
    const targetProblem = problem || problemWebview.currentProblem;
    if (!targetProblem) {
      vscode.window.showWarningMessage('请先打开一道 PTA 题目以提取样例。');
      return;
    }
    await runLocalTests({
      vscode,
      outputChannel,
      filePath: editor.document.fileName,
      samples: targetProblem.samples,
      title: [targetProblem.label, targetProblem.title].filter(Boolean).join(' '),
      problemType: targetProblem.problemType,
      judgeProgram: targetProblem.judgeProgram
    });
  };

  const handleSubmit = async (problemArg) => {
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return;
      }
    }

    const editor = resolveCodeEditor();
    if (!editor) {
      vscode.window.showWarningMessage('请先打开要提交的代码文件。');
      return;
    }

    await editor.document.save();
    const code = editor.document.getText();
    const headerMeta = parsePtaHeader(code);
    const activeProblem = problemArg || problemWebview.currentProblem;

    const target = headerMeta
      ? {
          problemSetId: headerMeta.problemSetId,
          problemSetProblemId: headerMeta.problemSetProblemId,
          problemId: headerMeta.problemId,
          problemType: headerMeta.problemType,
          title:
            activeProblem &&
            activeProblem.problemSetProblemId === headerMeta.problemSetProblemId
              ? [activeProblem.label, activeProblem.title].filter(Boolean).join(' ')
              : `题目 ${headerMeta.problemSetProblemId}`
        }
      : activeProblem
        ? {
            problemSetId: activeProblem.problemSetId,
            problemSetProblemId: activeProblem.problemSetProblemId,
            problemId: activeProblem.problemId,
            problemType: activeProblem.problemType,
            title: [activeProblem.label, activeProblem.title].filter(Boolean).join(' ')
          }
        : null;

    if (!target) {
      vscode.window.showWarningMessage('未能识别当前文件对应的 PTA 题目，请先打开题目或添加 @pta 文件头注释。');
      return;
    }

    const compiler = inferCompilerFromDocument(editor.document);

    try {
      const { submissionId } = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `正在提交 ${target.title} (${compiler})...` },
        async () => {
          const exam = await client.getExam(target.problemSetId);
          return client.submitCode({
            examId: exam.id,
            problemId: target.problemId,
            problemSetProblemId: target.problemSetProblemId,
            problemType: target.problemType,
            compiler,
            program: stripPtaContext(code)
          });
        }
      );

      lastSubmissionId = submissionId;
      lastSubmissionContext = {
        submissionId,
        problemSetId: target.problemSetId,
        title: target.title,
        compiler,
        status: 'JUDGING'
      };
      submissionWebview.show({ status: 'JUDGING', compiler }, { ...lastSubmissionContext, timedOut: false });

      const finalResult = await client.pollSubmission(submissionId, (latest) => {
        submissionWebview.show(latest, { ...lastSubmissionContext, timedOut: false });
      });
      if (!isTerminalSubmission(finalResult)) {
        submissionWebview.show(finalResult || { status: 'JUDGING', compiler }, {
          ...lastSubmissionContext,
          timedOut: true
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`PTA 提交失败：${message}`);
    }
  };

  const problemWebview = new ProblemWebview({
    onCreateCode: async (problem) => {
      try {
        await createOrOpenSolutionFile(problem, getDefaultCompiler(), vscode, context);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`创建代码文件失败：${message}`);
      }
    },
    onLocalTest: handleLocalTest,
    onSubmitCode: handleSubmit,
    onSwitchProblem: () => switchProblemInSet()
  });

  const toProblemMeta = (psId, p) => ({
    problemSetId: String(psId),
    problemSetProblemId: String(p.id),
    problemType: p.problemType || 'PROGRAMMING',
    label: p.label || '',
    title: p.title || ''
  });

  const resolveCurrentProblemContext = () => {
    if (problemWebview.currentProblem) {
      return problemWebview.currentProblem;
    }
    const editor = resolveCodeEditor();
    if (editor) {
      const header = parsePtaHeader(editor.document.getText());
      if (header) {
        return header;
      }
    }
    vscode.window.showWarningMessage('请先打开一道 PTA 题目或带 @pta 文件头的代码文件。');
    return null;
  };

  const getProblemListForSet = async (problemSetId) => {
    const psId = String(problemSetId);
    if (problemListCache.has(psId)) {
      return problemListCache.get(psId);
    }
    const list = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: '正在加载当前题目集列表...' },
      () => client.getProblemSummaries(psId)
    );
    if (list.length > 0) {
      problemListCache.set(psId, list);
    }
    return list;
  };

  const switchProblemInSet = async () => {
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return;
      }
    }
    const ctx = resolveCurrentProblemContext();
    if (!ctx) {
      return;
    }
    try {
      const psId = String(ctx.problemSetId);
      const summaries = await getProblemListForSet(psId);
      if (!summaries.length) {
        vscode.window.showInformationMessage('当前题目集下暂无可切换的题目。');
        return;
      }
      const picked = await vscode.window.showQuickPick(
        summaries.map((p) => {
          const isCurrent = String(p.id) === String(ctx.problemSetProblemId);
          const typeLabel = p.problemType === 'CODE_COMPLETION' ? '函数题' : '编程题';
          return {
            label: [p.label, p.title || p.id].filter(Boolean).join(' '),
            description: `${isCurrent ? '（当前）' : ''}${typeLabel}`,
            meta: toProblemMeta(psId, p)
          };
        }),
        { title: '切换当前题目集题目（仅切换右侧题面）', placeHolder: '使用方向键或输入题号/标题搜索' }
      );
      if (!picked) {
        return;
      }
      await openProblem(picked.meta);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`加载题目列表失败：${message}`);
    }
  };

  const stepProblemInSet = async (delta) => {
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return;
      }
    }
    const ctx = resolveCurrentProblemContext();
    if (!ctx) {
      return;
    }
    try {
      const psId = String(ctx.problemSetId);
      const summaries = await getProblemListForSet(psId);
      if (!summaries.length) {
        vscode.window.showInformationMessage('当前题目集下暂无可切换的题目。');
        return;
      }
      const idx = summaries.findIndex((p) => String(p.id) === String(ctx.problemSetProblemId));
      if (idx === -1) {
        await switchProblemInSet();
        return;
      }
      const nextIdx = idx + delta;
      if (nextIdx < 0) {
        vscode.window.showInformationMessage('已经是当前题目集的第一题了。');
        return;
      }
      if (nextIdx >= summaries.length) {
        vscode.window.showInformationMessage('已经是当前题目集的最后一题了。');
        return;
      }
      await openProblem(toProblemMeta(psId, summaries[nextIdx]));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`切换题目失败：${message}`);
    }
  };

  const createCurrentCode = async () => {
    const problem = problemWebview.currentProblem;
    if (!problem) {
      vscode.window.showWarningMessage('请先打开一道 PTA 题目。');
      return;
    }
    try {
      await createOrOpenSolutionFile(problem, getDefaultCompiler(), vscode, context);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`创建代码文件失败：${message}`);
    }
  };

  const openCurrentInWeb = async () => {
    const ctx = resolveCurrentProblemContext();
    if (!ctx) {
      return;
    }
    const url =
      ctx.url || `${BASE_URL}/problem-sets/${ctx.problemSetId}/exam/problems/${ctx.problemSetProblemId}`;
    await vscode.env.openExternal(vscode.Uri.parse(url));
  };

  const openProblem = async (meta) => {
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return;
      }
    }
    try {
      const detail = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '正在加载 PTA 题目...' },
        async () => {
          let examId = null;
          try {
            const exam = await client.getExam(meta.problemSetId);
            examId = exam.id;
          } catch {
            // Optional exam_id
          }
          return client.getProblemDetail(meta.problemSetId, meta.problemSetProblemId, examId);
        }
      );
      const shown = problemWebview.show(detail, meta);
      await historyProvider.addEntry(shown);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`加载题目失败：${message}`);
    }
  };

  const openByUrl = async () => {
    const input = await vscode.window.showInputBox({
      title: '通过链接打开 PTA 题目',
      prompt: '粘贴 pintia.cn 题目 URL，或输入 problemSetId/problemSetProblemId',
      placeHolder: '例如：https://pintia.cn/problem-sets/123456/exam/problems/789012 或 123456/789012',
      ignoreFocusOut: true
    });
    if (!input) {
      return;
    }
    const parsed = parseProblemUrl(input);
    if (!parsed) {
      vscode.window.showErrorMessage('无法识别该 PTA 链接格式，请检查后重试。');
      return;
    }
    await openProblem(parsed);
  };

  const startProblemSet = async (problemSet) => {
    if (!problemSet || !problemSet.id) {
      return false;
    }
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return false;
      }
    }
    const psId = String(problemSet.id);
    const psName = problemSet.name || problemSet.title || `题目集 ${psId}`;
    const webUrl = `${BASE_URL}/problem-sets/${psId}`;

    const choice = await vscode.window.showWarningMessage(
      `「${psName}」尚未开启答题，是否现在开启并加载题目？（若为限时考试，开启后可能会开始计时）`,
      { modal: true },
      '开启并加载',
      '在网页打开'
    );
    if (choice === '在网页打开') {
      await vscode.env.openExternal(vscode.Uri.parse(webUrl));
      return false;
    }
    if (choice !== '开启并加载') {
      return false;
    }

    try {
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `正在开启「${psName}」...` },
        () => client.startExam(psId)
      );
      problemSetsProvider.refresh();
      vscode.window.showInformationMessage(`已开启「${psName}」并刷新题目列表。`);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const fallback = await vscode.window.showErrorMessage(
        `开启题目集失败：${message}`,
        '在网页打开'
      );
      if (fallback === '在网页打开') {
        await vscode.env.openExternal(vscode.Uri.parse(webUrl));
      }
      return false;
    }
  };

  const browseProblemSets = async () => {
    if (!authManager.isLoggedIn) {
      const ok = await authManager.signIn();
      if (!ok) {
        return;
      }
    }
    try {
      const sets = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '正在获取 PTA 题目集...' },
        () => client.getProblemSets()
      );
      if (!sets.length) {
        vscode.window.showInformationMessage('当前账号下暂无题目集。');
        return;
      }
      const pickedSet = await vscode.window.showQuickPick(
        sets.map((s) => ({
          label: s.name || s.title || `题目集 ${s.id}`,
          description: `#${s.id}`,
          problemSet: s
        })),
        { title: '选择 PTA 题目集' }
      );
      if (!pickedSet) {
        return;
      }

      let { summaries, needsStart } = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '正在加载题目列表...' },
        () => client.getProblemSummariesWithStatus(pickedSet.problemSet.id)
      );
      if (needsStart) {
        const started = await startProblemSet(pickedSet.problemSet);
        if (!started) {
          return;
        }
        summaries = await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: '正在加载题目列表...' },
          () => client.getProblemSummaries(pickedSet.problemSet.id)
        );
      }
      if (!summaries.length) {
        vscode.window.showInformationMessage('该题目集下暂无编程题或函数题。');
        return;
      }
      problemListCache.set(String(pickedSet.problemSet.id), summaries);
      const pickedProb = await vscode.window.showQuickPick(
        summaries.map((p) => ({
          label: [p.label, p.title || p.id].filter(Boolean).join(' '),
          description: p.problemType === 'CODE_COMPLETION' ? '函数题' : '编程题',
          meta: {
            problemSetId: String(pickedSet.problemSet.id),
            problemSetProblemId: String(p.id),
            problemType: p.problemType || 'PROGRAMMING',
            label: p.label || '',
            title: p.title || ''
          }
        })),
        { title: pickedSet.label }
      );
      if (!pickedProb) {
        return;
      }
      await openProblem(pickedProb.meta);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`浏览题目集失败：${message}`);
    }
  };

  const selectCompiler = async () => {
    const current = getDefaultCompiler();
    const picked = await vscode.window.showQuickPick(
      COMPILER_OPTIONS.map((opt) => ({
        ...opt,
        description: opt.value === current ? `（当前）${opt.description}` : opt.description
      })),
      { title: '选择默认 PTA 编译器' }
    );
    if (!picked) {
      return;
    }
    await vscode.workspace
      .getConfiguration('pta')
      .update('defaultCompiler', picked.value, vscode.ConfigurationTarget.Global);
    vscode.window.showInformationMessage(`已将 PTA 默认编译器切换为 ${picked.label}`);
  };

  const openInBrowser = async () => {
    const commands = new Set(await vscode.commands.getCommands(true));
    if (commands.has('workbench.action.browser.open')) {
      await vscode.commands.executeCommand('workbench.action.browser.open', BASE_URL);
    } else {
      await vscode.commands.executeCommand('simpleBrowser.show', BASE_URL);
    }
  };

  const lastSubmission = async () => {
    if (!lastSubmissionId) {
      vscode.window.showInformationMessage('暂无最近提交记录。');
      return;
    }
    try {
      const data = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '正在刷新 PTA 评测结果...' },
        () => client.getSubmission(lastSubmissionId)
      );
      submissionWebview.show(data, {
        ...(lastSubmissionContext || { submissionId: lastSubmissionId }),
        timedOut: false
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`获取评测结果失败：${message}`);
    }
  };

  const quickMenu = async () => {
    const currentCompiler = getDefaultCompiler();
    const items = [
      { label: '$(library) 浏览我的题目集', detail: '选择题目集并打开编程题 / 函数题（Alt+P B）', cmd: 'pta.browseProblemSets' },
      { label: '$(arrow-swap) 切换当前题目集题目', detail: '在当前题目集内快速切换题目（Alt+P S）', cmd: 'pta.switchProblemInSet' },
      { label: '$(file-add) 开始做题（创建/打开当前题代码）', detail: '按当前语言模板生成或打开题解文件（Alt+P C）', cmd: 'pta.createCode' },
      { label: '$(link) 通过链接打开题目', detail: '粘贴 pintia.cn 题目 URL 或 psId/pId 简写', cmd: 'pta.openByUrl' },
      { label: '$(cloud-upload) 提交当前代码', detail: '自动识别 @pta 文件头或当前题面并轮询评测结果（Alt+P Enter）', cmd: 'pta.submitCode' },
      { label: '$(beaker) 本地测试样例', detail: '自动提取题面样例并在本地编译/运行（Alt+P T）', cmd: 'pta.localTest' },
      { label: '$(history) 查看最近一次评测', detail: '重新打开最近提交的评测结果面板（Alt+P R）', cmd: 'pta.lastSubmission' },
      { label: `$(settings-gear) 切换默认编译器（当前: ${currentCompiler}）`, detail: '一键切换 C / C++ / Clang++ / Python 3 / Java / Rust', cmd: 'pta.selectCompiler' },
      { label: '$(file-code) 编辑自定义缺省源', detail: '自定义 C / C++ / Python / Java / Rust 编程题初始代码模板', cmd: 'pta.editTemplate' },
      { label: '$(globe) 内置浏览器打开 PTA', detail: '在 VS Code 内置浏览器打开 https://pintia.cn', cmd: 'pta.openInBrowser' },
      { label: '$(cloud-download) 检查插件更新', detail: '检查 GitHub 最新 Release 并支持一键覆盖更新', cmd: 'pta.checkUpdate' },
      authManager.isLoggedIn
        ? { label: '$(sign-out) 退出 PTA 登录', detail: '清除本地保存的 PTASession Cookie', cmd: 'pta.signout' }
        : { label: '$(sign-in) 登录 PTA 账号', detail: '拉起浏览器登录，完成后自动保存登录态', cmd: 'pta.signin' }
    ];

    const picked = await vscode.window.showQuickPick(items, {
      title: 'PTA (拼题A) 快捷菜单',
      placeHolder: '选择要执行的操作'
    });
    if (picked) {
      await vscode.commands.executeCommand(picked.cmd);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('pta.quickMenu', quickMenu),
    vscode.commands.registerCommand('pta.signin', () => authManager.signIn()),
    vscode.commands.registerCommand('pta.signout', () => authManager.signOut()),
    vscode.commands.registerCommand('pta.openProblem', openProblem),
    vscode.commands.registerCommand('pta.openByUrl', openByUrl),
    vscode.commands.registerCommand('pta.browseProblemSets', browseProblemSets),
    vscode.commands.registerCommand('pta.switchProblemInSet', switchProblemInSet),
    vscode.commands.registerCommand('pta.prevProblem', () => stepProblemInSet(-1)),
    vscode.commands.registerCommand('pta.nextProblem', () => stepProblemInSet(1)),
    vscode.commands.registerCommand('pta.createCode', createCurrentCode),
    vscode.commands.registerCommand('pta.openCurrentInWeb', openCurrentInWeb),
    vscode.commands.registerCommand('pta.startProblemSet', startProblemSet),
    vscode.commands.registerCommand('pta.submitCode', () => handleSubmit(null)),
    vscode.commands.registerCommand('pta.localTest', () => handleLocalTest(null)),
    vscode.commands.registerCommand('pta.lastSubmission', lastSubmission),
    vscode.commands.registerCommand('pta.selectCompiler', selectCompiler),
    vscode.commands.registerCommand('pta.editTemplate', () => editStarterTemplate(vscode, context)),
    vscode.commands.registerCommand('pta.openInBrowser', openInBrowser),
    vscode.commands.registerCommand('pta.checkUpdate', () => checkForUpdates(context, vscode, { silent: false })),
    vscode.commands.registerCommand('pta.refreshProblemSets', () => {
      problemListCache.clear();
      problemSetsProvider.refresh();
    }),
    vscode.commands.registerCommand('pta.clearHistory', () => historyProvider.clear())
  );

  authManager.initialize();
  scheduleStartupUpdateCheck(context, vscode);
}

function deactivate() {}

module.exports = { activate, deactivate };
