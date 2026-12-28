<p align="center"><img src="public/folion-egret.png" width="80" alt="Folion 白鹭标志"></p>

<h1 align="center">Folion（案界）</h1>
<p align="center">面向诉讼与仲裁律师的本地案件工作台<br>macOS · Apple Silicon · 1.0.0-beta.3</p>
<p align="center"><a href="README_EN.md">English</a> · <a href="RELEASE.md">公测说明</a> · <a href="https://github.com/lawflow-boop/Folion/releases">下载公测版</a> · <a href="SECURITY.md">隐私与安全</a></p>

案界让你在已有的案件文件夹里阅卷、标注、对照证据和准备庭审。比如核对一笔货款时，可以把采购合同与起诉状并排打开，检索“验收合格”，回到相关条款核实付款期限，再把摘录连同出处复制到工作稿。

![并排核对采购协议与起诉状，右侧显示本地检索结果](docs/assets/screenshot-reading.png)

*本页截图来自公测版前端的离线演示环境。案件、文件和发言均为虚构示例。*

## 首次安装

1. 使用搭载 Apple Silicon 的 Mac，系统最低版本为 macOS 13。从 [GitHub Releases](https://github.com/lawflow-boop/Folion/releases) 选择已发布的 **Pre-release** 版本，下载 DMG 和 SHA-256 校验文件。
2. 在下载目录执行 `shasum -a 256 -c SHA256SUMS.txt`，确认文件名匹配且结果为 `OK`。打开 DMG，将 `Folion Beta.app` 拖入“应用程序”。
3. 该预发布构建使用本地临时签名，未经 Apple 公证。macOS 可能阻止启动。若来源或校验值有疑问，请停止安装。也可按下文从源码构建。
4. 首次启动点击“添加文件夹”，选择一个本地案件文件夹，确认后直接打开。也可点击“跳过”，稍后用“新建案件”添加。建议先用材料副本试用，保留原件的独立备份。

公测版与开发版可并存。公测版的配置、索引和批注位于 `~/Library/Application Support/Folion Beta/`，不会自动迁移开发版数据。新用户的暂存收件也保存在本机应用数据区。**如果两个版本选中同一案件目录，操作的仍是同一批文件。** 重命名、移动、移入废纸篓和手动保存修订会直接影响选中的文件。

## 案件处理

<img src="docs/assets/screenshot-new-case.png" alt="新建案件时选择本地文件夹" width="440" />

- **建案与收件**　点击“新建案件 → 添加文件夹”，在本机选择或新建一个文件夹，确认后直接打开。文件夹名即案件名，已有目录结构保持不变。把材料拖进窗口，可新建案件、归入已有案件或暂存。支持同案多程序。
- **阅卷与检索**　并排对照两份材料，或在独立窗口阅卷。可高亮、框选、记录批注、带出处复制，在单案或跨案检索后回看原件。扫描件须先完成识别才有可检索正文。
- **文书修订**　在“设置 → 文档模板与渲染”设置修订署名，默认“律师”。AI 生成的修订稿另存为新文件。手动保存可写回所选 Word 文件，请确认目标版本。
- **办案助手**　不配置模型也可阅卷和检索。选择“纯离线模式”可使用本地关键词检索。需要生成内容时，可配置本地 Ollama、兼容 API 或 Pi。案件基本信息支持手动提炼，也可在“Markdown 与 OCR”中开启自动提炼，默认关闭。

常用快捷键有 `⌘K` 切换案件或查找文件、`⌘F` 文内查找、`⌘⇧F` 全卷检索、`⌘1` 和 `⌘3` 收展两侧面板。

## 办案工具箱

工具箱提供 10 项工具，涵盖利息与费用测算、金额转换、期限与日历、证据汇编、PDF 脱敏、案卷查重、文本比对、质证辅助及加密备份。可按证据分组汇编 PDF、连续编页并生成四列 Word 证据清单。提交前请核对证明目的、页码和成品原页。

![工具箱中的费用测算、证据汇编与文件处理](docs/assets/screenshot-toolkit.png)

## 庭审辅助

首次点击“开启实时转写”或录入声纹时，按 macOS 提示允许 Folion Beta 访问麦克风。如果曾拒绝，可在“系统设置 → 隐私与安全性 → 麦克风”中允许，再重新打开应用。若音量条一直为零，请在“系统设置 → 声音 → 输入”中检查当前设备和输入电平。使用蓝牙麦克风时，还要检查发射器的静音状态。

可按场次记录发言、标识说话人、调取证据和核对庭后笔录。可手动记录，也可在“设置 → 庭审与语音”下载本机识别模型。实时转写默认使用本机引擎，导入录音需要离线模型。仅在模拟庭审或已获相应授权的场景使用录音和转写。

使用云端转写时，点击庭审底栏的“本场切到本机”即可在同一场次接续转写。这个按钮只影响本次录音。要更改下次的默认引擎，请到语音设置选择本机。选择云端服务要到下次启动转写时才生效。

建议提前下载离线模型。云端断线时，若本机引擎和模型可用，案界会切到本机并关闭自动拟答。若本机无法接续，案界会停止采音并提示。请核对切换前后的笔录，尤其是断线时尚未返回的发言。切换前已发送的音频无法撤回。

![模拟庭审中的发言记录和调证目录](docs/assets/screenshot-hearing.png)

## 按需配置

| 要使用的功能 | 需要准备 |
| --- | --- |
| Word 导出与真实修订、部分文档处理 | 可执行的 Python 3。建议先运行 `python3 --version` 确认 |
| Office 转 PDF 预览 | 推荐 LibreOffice。缺少可用转换引擎时，部分格式无法按原页预览或导出批注 |
| PDF 文字层逐页提取 | Poppler 的 `pdftotext`。缺失时可能影响索引和页面定位 |
| PDF 合并编页、脱敏、批注副本 | 安装 PyMuPDF，确保应用能调用可导入 `fitz` 的 Python 环境 |
| 扫描件和图片 OCR | 本机 PaddleOCR 与模型，默认检测 `~/.local/paddleocr-venv` |
| 复杂表格精修 | 本机 MinerU，使用 `PATH` 或 `FOLION_MINERU_BIN` 指定可执行文件 |
| 模型问答与语音 | 按需准备本地模型或服务商凭据。外部服务费用由服务商收取 |

## 数据与使用边界

本版不含“自动成果”和“表格审查”。证据汇编与四列 Word 清单保留在工具箱。自动索引与文字识别不会启动全案成果生成。

Markdown 底稿默认在应用数据区，可选择写入案件目录下的 `.clearfolio-md/`。启用同步盘时，该目录可能随案件一起同步。案界的加密备份不能代替案卷原件备份。

使用云模型时，提问、相关材料和上下文可能发送给所选服务商。启用案件信息自动提炼或庭审自动拟答时，相关请求可在后台触发。云端实时转写会发送音频。处理敏感材料前请查看 [数据流向与反馈方式](SECURITY.md)。

识别、模型回答和计算结果仅供辅助。请核对事实、引用、利率、节假日、期限及适用规则。脱敏后应重新打开副本检查可见内容与可提取文字。

## 从源码构建

使用 Apple Silicon Mac，准备 Node.js 24、Rust、Xcode Command Line Tools 和 Python 3。进入源码根目录执行以下命令。

```bash
npm ci
npm run tauri:dev
```

退出开发模式后，运行 `npm run tauri:build` 生成应用和磁盘映像，产物位于 `src-tauri/target/release/bundle/`。运行 `npm run test:all` 和 `npm run test:workflow` 可执行自动化验证。部分用例另需 Chrome、LibreOffice、Poppler 和 PyMuPDF。

## 许可与反馈

Copyright © 2026 Folion Contributors. 项目采用 [MIT](LICENSE-MIT) 或 [Apache-2.0](LICENSE-APACHE) 双许可，可任选其一。详见 [许可总览](LICENSE) 和 [第三方组件声明](THIRD_PARTY_NOTICES.md)。软件按现状提供。

请在 [GitHub Issues](https://github.com/lawflow-boop/Folion/issues) 提交建议或可复现的问题。仅使用虚构示例，请勿上传真实案卷、当事人信息、录音或密钥。
