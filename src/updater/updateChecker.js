'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const RELEASES_API_URL = 'https://api.github.com/repos/Lindane-owo/vscode-pta/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/Lindane-owo/vscode-pta/releases/latest';
const IGNORED_VERSION_KEY = 'pta.updater.ignoredVersion';
const CHECK_TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 60000;
const STARTUP_DELAY_MS = 4000;

let isChecking = false;

function normalizeVersion(version) {
  return String(version || '')
    .trim()
    .replace(/^[vV]/, '');
}

function parseSemver(version) {
  const cleaned = normalizeVersion(version);
  const match = cleaned.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] || ''
  };
}

function compareVersions(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    const na = normalizeVersion(a);
    const nb = normalizeVersion(b);
    if (na === nb) {
      return 0;
    }
    return na > nb ? 1 : -1;
  }

  for (const field of ['major', 'minor', 'patch']) {
    if (pa[field] !== pb[field]) {
      return pa[field] > pb[field] ? 1 : -1;
    }
  }

  if (pa.prerelease === pb.prerelease) {
    return 0;
  }
  if (!pa.prerelease) {
    return 1;
  }
  if (!pb.prerelease) {
    return -1;
  }
  return pa.prerelease > pb.prerelease ? 1 : -1;
}

function parseReleasePayload(payload) {
  if (!payload || typeof payload !== 'object') {
    return null;
  }
  const tagName = typeof payload.tag_name === 'string' ? payload.tag_name.trim() : '';
  const version = normalizeVersion(tagName);
  if (!version) {
    return null;
  }

  const assets = Array.isArray(payload.assets) ? payload.assets : [];
  const vsixAsset = assets.find(
    (asset) =>
      asset &&
      typeof asset.name === 'string' &&
      asset.name.toLowerCase().endsWith('.vsix') &&
      typeof asset.browser_download_url === 'string' &&
      asset.browser_download_url.startsWith('https://')
  );

  const htmlUrl =
    typeof payload.html_url === 'string' && payload.html_url.startsWith('https://')
      ? payload.html_url
      : RELEASES_PAGE_URL;

  return {
    tagName,
    version,
    assetName: vsixAsset ? vsixAsset.name : '',
    downloadUrl: vsixAsset ? vsixAsset.browser_download_url : '',
    htmlUrl,
    body: typeof payload.body === 'string' ? payload.body : ''
  };
}

function isValidZipBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    buf[2] === 0x03 &&
    buf[3] === 0x04
  );
}

async function fetchLatestRelease({ timeoutMs = CHECK_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持 fetch 请求。');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(RELEASES_API_URL, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'vscode-pta-extension'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`GitHub API 请求失败 (HTTP ${res.status})`);
    }
    const data = await res.json();
    const release = parseReleasePayload(data);
    if (!release) {
      throw new Error('未解析到有效的 GitHub Release 版本信息。');
    }
    return release;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('检查更新超时，请检查网络连接。');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadVsixToTemp(
  downloadUrl,
  assetName,
  { timeoutMs = DOWNLOAD_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}
) {
  if (typeof downloadUrl !== 'string' || !downloadUrl.startsWith('https://')) {
    throw new Error('无效的 .vsix 下载链接。');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前环境不支持 fetch 请求。');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let buf;
  try {
    const res = await fetchImpl(downloadUrl, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'vscode-pta-extension',
        Accept: 'application/octet-stream'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`下载安装包失败 (HTTP ${res.status})`);
    }
    const arrayBuf = await res.arrayBuffer();
    buf = Buffer.from(arrayBuf);
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('下载安装包超时，请检查网络或手动下载。');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!isValidZipBuffer(buf)) {
    throw new Error('下载内容不是有效的 VSIX 安装包（ZIP 文件头校验失败）。');
  }

  const safeName = path.basename(assetName || 'vscode-pta-update.vsix').replace(/[^a-zA-Z0-9._-]/g, '_') || 'vscode-pta-update.vsix';
  const tmpPath = path.join(os.tmpdir(), `vscode-pta-update-${Date.now()}-${safeName}`);
  await fs.promises.writeFile(tmpPath, buf);
  return tmpPath;
}

function getCurrentVersion(context) {
  if (context && context.extension && context.extension.packageJSON && context.extension.packageJSON.version) {
    return String(context.extension.packageJSON.version);
  }
  try {
    // Fallback for local/dev loading
    const pkg = require('../../package.json');
    return String(pkg.version || '0.0.0');
  } catch {
    return '0.0.0';
  }
}

async function installUpdate(vscode, release) {
  const fallbackUrl = (release && release.htmlUrl) || RELEASES_PAGE_URL;
  if (!release || !release.downloadUrl) {
    const choice = await vscode.window.showErrorMessage(
      '该版本未附带可自动下载的 .vsix 安装包。',
      '打开 Release 页面手动下载'
    );
    if (choice === '打开 Release 页面手动下载') {
      await vscode.env.openExternal(vscode.Uri.parse(fallbackUrl));
    }
    return;
  }

  let tmpPath = null;
  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `正在更新 VSCode PTA 至 v${release.version}...`,
        cancellable: false
      },
      async (progress) => {
        progress.report({ message: '正在下载安装包...' });
        tmpPath = await downloadVsixToTemp(release.downloadUrl, release.assetName);
        progress.report({ message: '正在覆盖安装扩展...' });
        await vscode.commands.executeCommand('workbench.extensions.installExtension', vscode.Uri.file(tmpPath));
      }
    );

    const action = await vscode.window.showInformationMessage(
      `VSCode PTA 已更新至 v${release.version}，重载窗口后生效。`,
      '立即重载窗口'
    );
    if (action === '立即重载窗口') {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const choice = await vscode.window.showErrorMessage(
      `自动更新失败：${message}`,
      '打开 Release 页面手动下载'
    );
    if (choice === '打开 Release 页面手动下载') {
      await vscode.env.openExternal(vscode.Uri.parse(fallbackUrl));
    }
  } finally {
    if (tmpPath) {
      try {
        await fs.promises.unlink(tmpPath);
      } catch {
        // Ignore cleanup failures
      }
    }
  }
}

async function checkForUpdates(context, vscode, { silent = true } = {}) {
  if (isChecking) {
    if (!silent) {
      return;
    }
    return;
  }

  if (silent) {
    const enabled = vscode.workspace.getConfiguration('pta').get('checkUpdates', true);
    if (!enabled) {
      return;
    }
  }

  isChecking = true;
  try {
    const currentVersion = getCurrentVersion(context);
    let latest;
    try {
      latest = silent
        ? await fetchLatestRelease()
        : await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: '正在检查 VSCode PTA 更新...'
            },
            () => fetchLatestRelease()
          );
    } catch (err) {
      if (!silent) {
        const message = err instanceof Error ? err.message : String(err);
        const choice = await vscode.window.showErrorMessage(
          `检查更新失败：${message}`,
          '打开 Release 页面'
        );
        if (choice === '打开 Release 页面') {
          await vscode.env.openExternal(vscode.Uri.parse(RELEASES_PAGE_URL));
        }
      }
      return;
    }

    if (compareVersions(latest.version, currentVersion) <= 0) {
      if (!silent) {
        vscode.window.showInformationMessage(`当前已是最新版本 (v${currentVersion})。`);
      }
      return;
    }

    if (silent) {
      const ignored = normalizeVersion(context.globalState.get(IGNORED_VERSION_KEY, ''));
      if (ignored && ignored === latest.version) {
        return;
      }
    }

    const choice = await vscode.window.showInformationMessage(
      `发现 VSCode PTA 新版本 v${latest.version}（当前 v${currentVersion}）`,
      '立即更新',
      '查看更新日志',
      '忽略此版本'
    );

    if (choice === '立即更新') {
      await installUpdate(vscode, latest);
    } else if (choice === '查看更新日志') {
      await vscode.env.openExternal(vscode.Uri.parse(latest.htmlUrl || RELEASES_PAGE_URL));
    } else if (choice === '忽略此版本') {
      await context.globalState.update(IGNORED_VERSION_KEY, latest.version);
    }
  } finally {
    isChecking = false;
  }
}

function scheduleStartupUpdateCheck(context, vscode, delayMs = STARTUP_DELAY_MS) {
  const timer = setTimeout(() => {
    checkForUpdates(context, vscode, { silent: true }).catch(() => {});
  }, delayMs);

  if (context && Array.isArray(context.subscriptions)) {
    context.subscriptions.push({ dispose: () => clearTimeout(timer) });
  }
  return timer;
}

module.exports = {
  RELEASES_API_URL,
  RELEASES_PAGE_URL,
  IGNORED_VERSION_KEY,
  CHECK_TIMEOUT_MS,
  DOWNLOAD_TIMEOUT_MS,
  STARTUP_DELAY_MS,
  normalizeVersion,
  compareVersions,
  parseReleasePayload,
  isValidZipBuffer,
  fetchLatestRelease,
  downloadVsixToTemp,
  getCurrentVersion,
  installUpdate,
  checkForUpdates,
  scheduleStartupUpdateCheck
};
