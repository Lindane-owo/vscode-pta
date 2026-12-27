'use strict';

const vscode = require('vscode');
const { normalizeCookie, extractUserFromProfile } = require('../api/ptaClient');
const { loginWithBrowser } = require('./browserLogin');

const SECRET_KEY = 'pta.cookie';
const LOGIN_URL = 'https://pintia.cn/auth/login';

class AuthManager {
  constructor(context, client) {
    this._context = context;
    this._client = client;
    this._user = null;
    this._onDidChange = new vscode.EventEmitter();
    this.onDidChange = this._onDidChange.event;

    this._statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
    this._statusBar.command = 'pta.quickMenu';
    this._updateStatusBar();
    this._statusBar.show();
    context.subscriptions.push(this._statusBar, this._onDidChange);
  }

  get user() {
    return this._user;
  }

  get isLoggedIn() {
    return Boolean(this._user);
  }

  async getCookie() {
    return (await this._context.secrets.get(SECRET_KEY)) || '';
  }

  async initialize() {
    const cookie = await this.getCookie();
    if (!cookie) {
      this._user = null;
      this._updateStatusBar();
      return;
    }
    try {
      this._user = await this._client.getCurrentUser();
    } catch {
      this._user = null;
    }
    this._updateStatusBar();
    this._onDidChange.fire(this._user);
  }

  async signIn() {
    return this._signInWithBrowser();
  }

  async _signInWithBrowser() {
    try {
      const result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: '请在弹出的浏览器中登录 PTA，登录成功后将自动完成...',
          cancellable: true
        },
        async (_progress, token) =>
          loginWithBrowser({
            loginUrl: LOGIN_URL,
            cancellationToken: token,
            validateCookie: async (cookieStr) => {
              const res = await fetch('https://pintia.cn/api/users/profile', {
                headers: {
                  Accept: 'application/json;charset=UTF-8',
                  Referer: 'https://pintia.cn/',
                  Cookie: cookieStr
                }
              });
              if (!res.ok) {
                return null;
              }
              const data = await res.json();
              return extractUserFromProfile(data);
            }
          })
      );

      if (!result) {
        return false;
      }

      await this._context.secrets.store(SECRET_KEY, result.cookie);
      this._user = result.user || { nickname: '已登录' };
      this._updateStatusBar();
      this._onDidChange.fire(this._user);
      vscode.window.showInformationMessage(`PTA 登录成功：${this._getDisplayName()}`);
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const choice = await vscode.window.showErrorMessage(
        `PTA 自动登录失败：${message}`,
        '改用手动粘贴 Cookie'
      );
      if (choice === '改用手动粘贴 Cookie') {
        return this._promptAndValidateCookie();
      }
      return false;
    }
  }

  async _promptAndValidateCookie() {
    const input = await vscode.window.showInputBox({
      title: '粘贴 PTASession 登录 PTA',
      prompt: '请输入浏览器中的 PTASession 值或完整 Cookie 字符串（将安全保存于 VS Code SecretStorage）',
      placeHolder: '例如：PTASession=xxxxxx 或直接粘贴 xxxxxx',
      password: true,
      ignoreFocusOut: true
    });

    if (!input) {
      return false;
    }

    const normalized = normalizeCookie(input);
    if (!normalized) {
      vscode.window.showErrorMessage('Cookie 不能为空。');
      return false;
    }

    const previousCookie = await this.getCookie();
    await this._context.secrets.store(SECRET_KEY, normalized);

    try {
      const user = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: '正在验证 PTA 登录态...' },
        async () => this._client.getCurrentUser()
      );
      this._user = user || { nickname: '已登录' };
      this._updateStatusBar();
      this._onDidChange.fire(this._user);
      vscode.window.showInformationMessage(`PTA 登录成功：${this._getDisplayName()}`);
      return true;
    } catch (err) {
      if (previousCookie) {
        await this._context.secrets.store(SECRET_KEY, previousCookie);
      } else {
        await this._context.secrets.delete(SECRET_KEY);
      }
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`PTA 登录失败：${message}`);
      return false;
    }
  }

  async signOut() {
    await this._context.secrets.delete(SECRET_KEY);
    this._user = null;
    this._updateStatusBar();
    this._onDidChange.fire(null);
    vscode.window.showInformationMessage('已退出 PTA 登录。');
  }

  _getDisplayName() {
    if (!this._user) {
      return '未登录';
    }
    return this._user.nickname || this._user.name || this._user.email || '已登录';
  }

  _updateStatusBar() {
    if (this._user) {
      this._statusBar.text = `$(mortar-board) PTA: ${this._getDisplayName()}`;
      this._statusBar.tooltip = '点击打开 PTA 快捷菜单';
    } else {
      this._statusBar.text = '$(sign-in) PTA: 未登录';
      this._statusBar.tooltip = '点击打开 PTA 快捷菜单或登录';
    }
  }
}

module.exports = { AuthManager };
