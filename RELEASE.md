# Folion（案界）v1.0.0-beta.5 · 实时字幕、待核清单与本机拟答

## 庭审辅助

- **庭前试音**　点底栏齿轮选择麦克风，可检查音量、试读转写或开启远场收音。试读结果不写入笔录。
- **实时字幕**　在“设置 → 庭审与语音”中安装 Whisper、CAM++ 和“实时字幕与多人分段”。临时字幕只供预览。可选装 SenseVoice 复核短答和文字分歧。
- **待核清单**　按身份、短句、多人重叠或文字分歧定位发言。本机录音期间可以回听最近 30 秒内的待核片段并重新识别，另装分离模型后可尝试分离两人同时说话的片段。
- **本机拟答**　右侧“本场拟答”可选择“内置本机拟答”。本机模型生成建议需要另行下载约 6.72 GB 的 Gemma 模型，并安装兼容的 `llama-server`。主动提醒需单独开启，规则提示和索引检索无需额外语言模型。

## 使用提醒

仅在模拟庭审或已获授权时使用。实时转写不另存完整录音，停录后回听缓存清空。短答、否定词、金额和说话人身份可能识别有误，请及时核对。切换到本机转写不会关闭已开启的联网拟答。

## 安装与校验

适用于 macOS 13 及以上的 Apple Silicon Mac。下载 `Folion_1.0.0-beta.5_aarch64.dmg` 和 `SHA256SUMS.txt`，在下载目录运行 `shasum -a 256 -c SHA256SUMS.txt`。确认结果为 `OK` 后退出旧公测版，打开磁盘映像，仅替换“应用程序”中的 `Folion Beta.app`（注：从源码本地执行 `npm run tauri:build` 时默认生成文件名为 `Folion Beta_<version>_aarch64.dmg`，发布页资产统一命名为 `Folion_<version>_aarch64.dmg`）。

本版采用临时签名，未经 Apple 公证，macOS 可能阻止启动。安装包不含模型权重。

DMG SHA-256 为 `e3df586617f588f0db70756e99782f1eccd2f06d5858581a7cb4fd705bd2b731`。

[使用说明](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.5/README.md) · [隐私与安全](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.5/SECURITY.md) · [问题反馈](https://github.com/lawflow-boop/Folion/issues)
