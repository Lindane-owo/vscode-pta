# VSCode PTA (拼题A)

一个轻量、零运行时依赖的 VS Code 拼题A（PTA / `pintia.cn`）刷题扩展，参考 `vscode-luogu` 与编辑器右上角快捷图标交互设计。默认语言为 **C (`GCC`)**，同时支持一键切换 **C++ (`GXX` / `CLANGXX`)、Python 3、Java**，开箱即用。

## 功能特性

- **编辑器右上角快捷菜单**：常驻 `PTA` 图标按钮（`editor/title`），一键唤出快捷操作菜单。
- **安全的 Cookie 登录**：通过 VS Code `SecretStorage` 安全保存 `PTASession` Cookie，底部状态栏实时显示登录状态。
- **我的题目集与最近浏览**：左侧活动栏提供 TreeView 浏览已加入的题目集（支持编程题 `PROGRAMMING` 与函数题 `CODE_COMPLETION`）与历史记录。
- **右侧分屏题面预览**：支持从题目集或粘贴链接打开题面，渲染 Markdown、KaTeX 公式、时间/内存限制、函数题裁判程序与带一键复制的样例卡片。
- **自动生成代码文件与一键提交**：自动在文件顶部写入 `@pta` 元信息注释；一键提交并轮询实时判题结果、编译错误日志与测试点明细。
- **本地样例测试（支持 C / C++ / Python）**：自动提取题面样例，调用本地编译器（C/C++ 优先读取 `pta.cppCompilerPath` / `C_Cpp.default.compilerPath`）或 Python 解释器逐样例比对输出。
- **内置浏览器兜底**：遇到客观题或网页端操作时，可一键在 VS Code 内置浏览器打开 PTA。

## 快速上手

### 1. 安装插件

**方式一：从 GitHub Releases 下载安装包（推荐）**
1. 前往 [Releases](https://github.com/Lindane-owo/vscode-pta/releases) 下载最新的 `vscode-pta-0.1.0.vsix`。
2. 在终端运行：
   ```bash
   code --install-extension vscode-pta-0.1.0.vsix
   ```
   或在扩展面板（`Ctrl+Shift+X`）右上角菜单选择 **从 VSIX 安装...**。

**方式二：从源码克隆并本地打包安装**
```bash
git clone https://github.com/Lindane-owo/vscode-pta.git
cd vscode-pta
npm run package
code --install-extension vscode-pta-0.1.0.vsix
```

### 2. 登录（获取 `PTASession` Cookie）
1. 在浏览器中登录 [https://pintia.cn](https://pintia.cn)。
2. 按 `F12` 打开开发者工具，切换到 **Network（网络）** 面板并刷新页面。
3. 点击任意 `pintia.cn` 请求，在 **Request Headers** 中找到 `Cookie`，复制其中的 `PTASession=xxxxxx`（直接粘贴 `xxxxxx` 或整段 `Cookie` 字符串均可）。
4. 在 VS Code 中点击右上角 **PTA 图标**（或按 `Ctrl+Shift+P`）执行 **`PTA: 登录 (设置 PTASession Cookie)`**，粘贴即可。

### 3. 开始刷题
1. 点击右上角 **PTA 图标**，选择 **浏览我的题目集** 或 **通过链接打开题目**（支持直接粘贴 PTA 题目 URL 或 `problemSetId/problemSetProblemId`）。
2. 在右侧题面页点击 **开始做题**，自动生成带 `@pta` 元信息注释的代码文件（默认为 `.c`，可通过 **切换默认编译器** 一键切换至 C++ / Python 3 / Java）。
3. 写完代码后点击 **本地测试样例** 验证输出，再点击 **提交代码** 查看实时评测结果与测试点详情。

## 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `PTA: 快捷菜单` | 打开右上角快捷操作菜单 |
| `PTA: 登录 (设置 PTASession Cookie)` | 设置并校验登录态 |
| `PTA: 退出登录` | 清除本地保存的 Cookie |
| `PTA: 切换默认编译器` | 一键切换 `GCC` (C) / `GXX` (C++) / `CLANGXX` / `PYTHON3` / `JAVAC` |
| `PTA: 通过链接打开题目` | 粘贴 PTA 题目 URL 或 `problemSetId/problemSetProblemId` 简写 |
| `PTA: 浏览我的题目集` | 快速选择题目集与题目 |
| `PTA: 提交当前代码` | 提交当前活动编辑器代码并轮询评测结果 |
| `PTA: 本地测试样例` | 在本地编译/运行当前题目样例（支持 C / C++ / Python） |
| `PTA: 查看最近一次评测` | 重新打开最近一次评测结果面板 |
| `PTA: 在内置浏览器中打开 PTA` | 在 VS Code 内置浏览器中打开 `https://pintia.cn` |

## 配置项

- `pta.defaultCompiler`：默认提交编译器（`GCC`、`GXX`、`CLANGXX`、`PYTHON3`、`JAVAC`，默认 `GCC`）。
- `pta.workspaceFolder`：保存题解代码的目录（留空则使用当前工作区或 `~/pta-solutions`）。
- `pta.cppCompilerPath`：本地测试样例的 C/C++ 编译器路径（留空则自动继承 `C_Cpp.default.compilerPath` 或系统 PATH 中的 `gcc`/`g++`）。
- `pta.webviewViewColumn`：题面与评测面板的打开位置（默认 `Beside`）。

## 开发与打包

```bash
# 运行单元测试（使用 Node 内置 test runner）
npm test

# 打包为 .vsix
npm run package
```

## License

本项目采用 **MIT Non-Commercial License (MITNC)** 开源协议，**仅限非商业用途**（学习、教学与开源协作）。详情请见 [LICENSE](./LICENSE)。

---

*A lightweight, zero-dependency VS Code extension for Pintia (PTA / `pintia.cn`), defaulting to C (`GCC`) with one-click switching to C++, Python 3, and Java. Licensed under MITNC (non-commercial use only).*
