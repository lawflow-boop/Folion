# Folion（案界）安全与隐私说明

适用于 `1.0.0-beta.5` 公开测试版，安装包采用 ad-hoc 临时签名，未经 Apple 公证。校验和用于检查文件是否一致，无法代替开发者身份验证。

## 文件和设置

- 公测版在 `~/Library/Application Support/Folion Beta/` 保存设置、索引及批注。部分界面状态由本机 WebView 保存。请保护本机账户、配置文件和备份，配置可能包含服务凭据。
- 首次使用由你逐个添加本地案件文件夹。新用户的收件暂存区设在应用数据目录内，已有用户沿用原来的暂存位置。如果选择其他版本使用的案卷目录，改名、移动、修订及导出也会影响该目录。显式选择案件内 Markdown 存储时，底稿可能随同步盘传输。
- 新生成的 AI 工作稿与修订稿另存。手动保存修订可以写回目标文件。删除操作请仔细核对目标和提示。加密备份用于恢复应用数据，案卷原件应另外备份。
- 新录入的声纹保存在本机 macOS 钥匙串中。旧版本保存的明文声纹不会自动迁移，语音设置中有提示时请重新录入。新建备份排除声纹文件和临时转写音频，已有备份不变。

## 何时会联网

- 本机阅卷、索引、关键词检索、计算及本机 OCR 可在本地运行。首次下载模型需要网络。
- 配置云端 AI 后，请求可包含用户输入、案件概况、选取或检索到的材料片段。案件信息自动提炼默认关闭。庭审自动拟答默认关闭，按场次手动开启，使用云模型时可能随发言触发请求。处理敏感材料前请确认模型、自动拟答和转写设置。
- “主动提醒”默认关闭，按场次开启。下载可选模型时仅访问模型仓库，校验通过后启用。推理在本机独立进程运行，通过本机私有 Unix 套接字传入发言和相关索引节选。关闭提醒或切换场次会结束本机模型进程。该功能不向云端模型发出请求，不改变单独配置的“自动拟答”或语音服务。
- 本机常驻 Whisper 按录音任务启动，逐段识别时重置解码上下文。远场增强不改动回听原声。
- 试音只在本机检查输入电平。本机实时转写通过内存传递音频。录音时可在原窗口回听本场最近 30 秒内的待核片段，停录后清空回听缓存，排队中的末段仍会继续识别。文字候选会随笔录在本机保存，确认前不用于庭审拟答。建议戴耳机回听，避免重复收音。
- 试音、实时转写和声纹录入会先检查 macOS 麦克风权限。没有获得授权时，不会启动实时云端转写任务。语音转写默认使用本机引擎。选择云端实时识别后，音频将发送至所选服务商。录音或转写前请确认授权。
- 云端转写时可在同一场次切回本机。确认切换后停止向原服务商发送新音频，已发送的片段仍可能返回结果。切换语音引擎不会关闭已开启的自动拟答。需要停止联网拟答时请单独关闭，已发出的请求无法撤回。
- 云端转写时，本机在内存中滚动保留最多 60 秒的已送转写音频，用于匹配发言时间和声纹。该缓冲不写入案卷。声纹分组和身份推断均可能出错，须人工核对。
- 点击“测试听悟项目”会请求创建和结束一个真实的听悟实时任务，不发送麦克风音频，可能产生费用。若未确认任务结束，请到服务商控制台核对。
- 外部工具、模型服务、Pi 和 MCP 服务有各自的数据访问与联网行为。仅配置可信的服务与工具。

## 反馈问题

普通问题可通过 [Issues](https://github.com/lawflow-boop/Folion/issues) 提交。安全问题请优先通过仓库的私密漏洞报告入口提交。若该入口未开放，请仅在公开区请求私下联系渠道。

请提供应用版本、macOS 版本、复现步骤、预期与实际结果。请用虚构文件复现，不要附上真实案卷、未脱敏截图、录音、完整日志、备份或凭据。

## Security reports

This pre-release stores application data separately from development builds. Selected case folders can still be shared. Cloud AI, automatic hearing suggestions, cloud transcription and external integrations may transmit case text or audio. Review these settings before use.

Report security issues privately through GitHub if the repository offers private reporting. Otherwise, request a private channel without posting details. Use fictional examples and omit client data, recordings, credentials, backups and raw logs.
