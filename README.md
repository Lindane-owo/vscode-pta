# VSCode PTA (拼题A)

一个轻量、零运行时依赖的 VS Code 拼题A（PTA / `pintia.cn`）刷题扩展，参考 `vscode-luogu` 与编辑器右上角快捷图标交互设计。默认语言为 **C (`GCC`)**，同时支持一键切换 **C++ (`GXX` / `CLANGXX`)、Python 3、Java、Rust**，开箱即用。

## 功能特性

- **编辑器右上角快捷菜单**：常驻 `PTA` 图标按钮（`editor/title`），一键唤出快捷操作菜单。
- **安全的 Cookie 登录**：通过 VS Code `SecretStorage` 安全保存 `PTASession` Cookie，底部状态栏实时显示登录状态。
- **我的题目集与最近浏览**：左侧活动栏提供 TreeView 浏览已加入的题目集（支持编程题 `PROGRAMMING` 与函数题 `CODE_COMPLETION`）与历史记录；遇到尚未开启答题的新题目集时会先安全弹窗确认（避免误触限时考试计时），再一键开启并加载题目。
- **右侧分屏题面预览**：支持从题目集或粘贴链接打开题面，渲染 Markdown、KaTeX 公式、时间/内存限制、函数题裁判程序与带一键复制的样例卡片。
- **自动生成代码文件与一键提交**：自动在文件顶部写入 `@pta` 元信息注释；支持自定义编程题缺省源（模板文件 + 常用占位符 + `$0` 光标定位）；一键提交并轮询实时判题结果、编译错误日志与测试点明细。
- **本地样例测试（支持 C / C++ / Python / Java / Rust）**：自动提取题面样例，调用本地编译器或解释器逐样例比对输出。C/C++ 优先读取 `pta.cppCompilerPath` / `C_Cpp.default.compilerPath`，Java 使用 `javac`/`java`（可通过 `pta.javaCompilerPath`、`pta.javaRuntimePath` 指定），Rust 使用 `rustc`（可通过 `pta.rustCompilerPath` 指定）；函数题支持自动拼接裁判测试程序。
- **内置浏览器兜底**：遇到客观题或网页端操作时，可一键在 VS Code 内置浏览器打开 PTA。
- **自动检查与一键更新**：每次启动 VS Code 静默检测 GitHub 最新 Release，支持弹窗一键下载校验 `.vsix` 并覆盖安装；也可在快捷菜单手动触发「检查插件更新」。

## 快速上手

### 1. 安装插件

**方式一：从 GitHub Releases 下载安装包（推荐）**
1. 前往 [Releases](https://github.com/Lindane-owo/vscode-pta/releases) 下载最新的 `vscode-pta-0.1.9.vsix`。
2. 在终端运行：
   ```bash
   code --install-extension vscode-pta-0.1.9.vsix
   ```
   或在扩展面板（`Ctrl+Shift+X`）右上角菜单选择 **从 VSIX 安装...**。

**方式二：从源码克隆并本地打包安装**
```bash
git clone https://github.com/Lindane-owo/vscode-pta.git
cd vscode-pta
npm run package
code --install-extension vscode-pta-0.1.9.vsix
```

### 2. 登录（点击直接拉起浏览器）
1. 点击右上角 **PTA 图标** → **登录 PTA 账号**（或点击左侧活动栏的「点击登录 PTA 账号」）。
2. 插件会直接弹出一个**独立隔离的临时 Chrome/Edge 窗口**打开 `https://pintia.cn/auth/login`（不会读取你日常浏览器的其他账号或 Cookie）。
3. 在弹出窗口中完成登录（支持账密、验证码、微信扫码等），插件会自动校验并保存 `PTASession` 至 VS Code `SecretStorage`，随后自动关闭临时窗口。

> 若未安装 Chrome/Edge，自动登录失败提示中会提供「改用手动粘贴 Cookie」兜底入口。

### 3. 开始刷题
1. 点击右上角 **PTA 图标**，选择 **浏览我的题目集** 或 **通过链接打开题目**（支持直接粘贴 PTA 题目 URL 或 `problemSetId/problemSetProblemId`）。
2. 在右侧题面页点击 **开始做题**，自动生成带 `@pta` 元信息注释的代码文件（默认为 `.c`，可通过 **切换默认编译器** 一键切换至 C++ / Python 3 / Java / Rust）。
3. 写完代码后点击 **本地测试样例** 验证输出，再点击 **提交代码** 查看实时评测结果与测试点详情。

## 常用命令

| 命令 | 说明 |
| :--- | :--- |
| `PTA: 快捷菜单` | 打开右上角快捷操作菜单 |
| `PTA: 登录` | 直接拉起浏览器自动登录 |
| `PTA: 退出登录` | 清除本地保存的 Cookie |
| `PTA: 切换默认编译器` | 一键切换 `GCC` (C) / `GXX` (C++) / `CLANGXX` / `PYTHON3` / `JAVAC` / `RUSTC` |
| `PTA: 编辑自定义缺省源` | 打开或重置 C / C++ / Python / Java / Rust 编程题缺省源模板文件 |
| `PTA: 通过链接打开题目` | 粘贴 PTA 题目 URL 或 `problemSetId/problemSetProblemId` 简写 |
| `PTA: 浏览我的题目集` | 快速选择题目集与题目 |
| `PTA: 切换当前题目集题目` | 在当前题目集内快速切换题目（仅切换右侧题面） |
| `PTA: 上一题` / `PTA: 下一题` | 在当前题目集内前后翻题 |
| `PTA: 开始做题（创建/打开当前题代码）` | 根据模板创建或打开当前题目代码文件 |
| `PTA: 在网页中打开当前题目` | 在系统默认浏览器打开当前题目页面 |
| `PTA: 提交当前代码` | 提交当前活动编辑器代码并轮询评测结果 |
| `PTA: 本地测试样例` | 在本地编译/运行当前题目样例（支持 C / C++ / Python / Java / Rust） |
| `PTA: 查看最近一次评测` | 重新打开最近一次评测结果面板 |
| `PTA: 在内置浏览器中打开 PTA` | 在 VS Code 内置浏览器中打开 `https://pintia.cn` |
| `PTA: 检查更新` | 手动检查 GitHub 最新 Release 并支持一键覆盖更新 |

## 全键盘快捷键（`Alt+P` 和弦前缀）

| 快捷键 | 功能 |
| :--- | :--- |
| `Alt+P P` | 打开 PTA 快捷菜单 |
| `Alt+P B` | 浏览我的题目集 |
| `Alt+P S` | 切换当前题目集题目（支持方向键/搜索/回车） |
| `Alt+P [` / `Alt+P ]` | 上一题 / 下一题 |
| `Alt+P C` | 开始做题（创建/打开代码并定位 `$0`） |
| `Alt+P T` | 本地测试样例 |
| `Alt+P Enter` | 提交当前代码 |
| `Alt+P R` | 查看/刷新最近一次评测 |
| `Alt+P W` | 在网页中打开当前题目 |

## 配置项

- `pta.defaultCompiler`：默认提交编译器（`GCC`、`GXX`、`CLANGXX`、`PYTHON3`、`JAVAC`、`RUSTC`，默认 `GCC`）。
- `pta.workspaceFolder`：保存题解代码的目录（留空则自动保存在当前工作区的 `PTA` 文件夹内，不存在时自动创建；无工作区时保存至 `~/PTA`）。
- `pta.fileNameStyle`：新建题解文件的命名方式（默认 `ascii` 纯英文题号，如 `7-1.c`，撞名时自动追加后 6 位 ID 以避开 Windows MinGW/GDB 中文文件名乱码；可选 `title`、`byProblemSet`、`id`）。
- `pta.cppCompilerPath`：本地测试样例的 C/C++ 编译器路径（留空则自动继承 `C_Cpp.default.compilerPath` 或系统 PATH 中的 `gcc`/`g++`）。
- `pta.javaCompilerPath`：本地测试样例的 Java 编译器（`javac`）路径（留空则使用系统 PATH 中的 `javac`）。
- `pta.javaRuntimePath`：本地运行 Java 程序的 `java` 路径（留空则使用 `javac` 同目录下的 `java`，否则使用系统 PATH 中的 `java`）。
- `pta.rustCompilerPath`：本地测试样例的 Rust 编译器（`rustc`）路径（留空则使用系统 PATH 中的 `rustc`）。
- `pta.webviewViewColumn`：题面与评测面板的打开位置（默认 `Beside`）。
- `pta.checkUpdates`：是否在每次启动 VS Code 时自动静默检查 GitHub 新版本（默认 `true`）。
- `pta.templateFiles`：按语言（`c` / `cpp` / `python` / `java` / `rust`）指定外部自定义缺省源模板文件路径（仅对编程题生效；留空则优先使用「编辑自定义缺省源」保存的模板，否则使用内置默认）。

> 自定义缺省源支持可选占位符 `${title}`、`${label}`、`${fullTitle}`、`${url}`、`${date}`、`${datetime}`、`${compiler}` 以及光标定位标记 `$0`（不写则原样生成）。

## 开发与打包

```bash
# 运行单元测试（使用 Node 内置 test runner）
npm test

# 打包为 .vsix
npm run package
```

## License

本项目采用 **MIT No Claude License (MITNC)** 开源协议，禁止 Anthropic Claude 相关模型、Claude Code 及相关产品/服务在未经授权的情况下使用、复制、修改、训练或分发本软件。详情请见 [LICENSE](./LICENSE)。

---

*A lightweight, zero-dependency VS Code extension for Pintia (PTA / `pintia.cn`), defaulting to C (`GCC`) with one-click switching to C++, Python 3, Java, and Rust. Licensed under MIT No Claude (MITNC).*
