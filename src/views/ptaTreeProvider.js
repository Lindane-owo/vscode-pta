'use strict';

const vscode = require('vscode');

const HISTORY_KEY = 'pta.history';
const MAX_HISTORY = 50;

class ProblemSetItem extends vscode.TreeItem {
  constructor(problemSet) {
    const label = problemSet.name || problemSet.title || `题目集 ${problemSet.id}`;
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = `ps-${problemSet.id}`;
    this.problemSet = problemSet;
    this.contextValue = 'pta.problemSet';
    this.description = problemSet.id ? `#${problemSet.id}` : '';
    this.iconPath = new vscode.ThemeIcon('library');
  }
}

class ProblemItem extends vscode.TreeItem {
  constructor(summary, problemSetId) {
    const prefix = summary.label ? `${summary.label} ` : '';
    const title = summary.title || `题目 ${summary.id}`;
    super(`${prefix}${title}`, vscode.TreeItemCollapsibleState.None);
    this.id = `prob-${problemSetId}-${summary.id}`;
    this.summary = summary;
    this.problemSetId = String(problemSetId);
    this.problemSetProblemId = String(summary.id);
    this.contextValue = 'pta.problem';
    this.description = summary.problemType === 'CODE_COMPLETION' ? '函数题' : '编程题';
    this.iconPath = new vscode.ThemeIcon(
      summary.problemType === 'CODE_COMPLETION' ? 'symbol-function' : 'code'
    );
    this.command = {
      command: 'pta.openProblem',
      title: '打开题目',
      arguments: [
        {
          problemSetId: String(problemSetId),
          problemSetProblemId: String(summary.id),
          problemType: summary.problemType || 'PROGRAMMING',
          label: summary.label || '',
          title: summary.title || ''
        }
      ]
    };
  }
}

class InfoItem extends vscode.TreeItem {
  constructor(label, description, command, iconId = 'info') {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description || '';
    this.iconPath = new vscode.ThemeIcon(iconId);
    if (command) {
      this.command = command;
    }
  }
}

class ProblemSetsTreeProvider {
  constructor(client, authManager) {
    this._client = client;
    this._auth = authManager;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    this._cache = new Map();
  }

  refresh() {
    this._cache.clear();
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  async getChildren(element) {
    if (!this._auth.isLoggedIn) {
      return [
        new InfoItem(
          '点击登录 PTA 账号',
          '点击拉起浏览器自动登录',
          { command: 'pta.signin', title: '登录' },
          'sign-in'
        )
      ];
    }

    if (!element) {
      try {
        const sets = await this._client.getProblemSets();
        if (!sets.length) {
          return [new InfoItem('暂无可用题目集', '也可通过右上角菜单粘贴链接打开', null, 'inbox')];
        }
        return sets.map((ps) => new ProblemSetItem(ps));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return [new InfoItem('加载题目集失败', msg, { command: 'pta.refreshProblemSets', title: '重试' }, 'error')];
      }
    }

    if (element instanceof ProblemSetItem) {
      const psId = String(element.problemSet.id);
      if (this._cache.has(psId)) {
        return this._cache.get(psId);
      }
      try {
        const { summaries, needsStart } = await this._client.getProblemSummariesWithStatus(psId);
        if (needsStart) {
          return [
            new InfoItem(
              '尚未开启答题（点击开启并加载）',
              '限时考试请确认后再开启',
              {
                command: 'pta.startProblemSet',
                title: '开启并加载题目',
                arguments: [element.problemSet]
              },
              'play-circle'
            )
          ];
        }
        const items = summaries.length
          ? summaries.map((s) => new ProblemItem(s, psId))
          : [new InfoItem('无编程题或函数题', '', null, 'circle-slash')];
        this._cache.set(psId, items);
        return items;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return [new InfoItem('加载题目失败', msg, null, 'error')];
      }
    }

    return [];
  }
}

class HistoryTreeProvider {
  constructor(context) {
    this._context = context;
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
  }

  getEntries() {
    return this._context.globalState.get(HISTORY_KEY, []);
  }

  async addEntry(entry) {
    const key = `${entry.problemSetId}/${entry.problemSetProblemId}`;
    const list = this.getEntries().filter((item) => `${item.problemSetId}/${item.problemSetProblemId}` !== key);
    list.unshift({
      problemSetId: String(entry.problemSetId),
      problemSetProblemId: String(entry.problemSetProblemId),
      problemId: String(entry.problemId || '0'),
      problemType: entry.problemType || 'PROGRAMMING',
      label: entry.label || '',
      title: entry.title || '',
      visitedAt: Date.now()
    });
    await this._context.globalState.update(HISTORY_KEY, list.slice(0, MAX_HISTORY));
    this._onDidChangeTreeData.fire();
  }

  async clear() {
    await this._context.globalState.update(HISTORY_KEY, []);
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element) {
    return element;
  }

  getChildren() {
    const list = this.getEntries();
    if (!list.length) {
      return [new InfoItem('暂无浏览记录', '', null, 'history')];
    }
    return list.map(
      (item) =>
        new ProblemItem(
          {
            id: item.problemSetProblemId,
            label: item.label,
            title: item.title,
            problemType: item.problemType
          },
          item.problemSetId
        )
    );
  }
}

module.exports = {
  ProblemSetsTreeProvider,
  HistoryTreeProvider
};
