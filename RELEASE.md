# Folion（案界）v1.0.0-beta.4 · 庭审分人、录音与拟答

## 庭审辅助

- **录音**　选中场次，点“录音”即开始转写。切换案件、程序或场次时，应用会停止上一场采音。新场次需要重新点“录音”。
- **区分发言人**　在“设置 → 庭审与语音”下载 Whisper 和 CAM++。应用在本机按音色分组，结合相对音量辅助判断。云端转写也可使用带时间戳的结果匹配本机音频。点“说话人”确认整组身份，点人名可只改一句。
- **轻声和短句**　本机识别时会适度放大轻声片段，未识别出文字时显示提示。切换至本机的操作移到了录音栏的齿轮菜单。
- **拟答**　可点任一句旁的“立即拟答”。每场默认关闭自动拟答，点“开启自动拟答”后，法官提问或明确向我方发出的庭审指令均可触发建议。

## 使用提醒

切回本机转写会停止发送新音频，**已开启的联网拟答仍可能发送发言文字和相关案卷片段**。仅在模拟庭审或已获授权时使用。实时转写不另存完整录音。多人抢话、远距离发言或时间戳缺失可能导致漏字或身份误判，请及时核对笔录和拟答。

## 安装与校验

适用于 macOS 13 及以上的 Apple Silicon Mac。下载 `Folion_1.0.0-beta.4_aarch64.dmg` 和 `SHA256SUMS.txt`，在下载目录运行 `shasum -a 256 -c SHA256SUMS.txt`。确认结果为 `OK` 后退出旧公测版，打开磁盘映像，仅替换“应用程序”中的 `Folion Beta.app`。

本版采用临时签名，未经 Apple 公证，macOS 可能阻止启动。

DMG SHA-256 为 `57cb4fd830b1983e0ca4faadf5aace9b0e90d3aa8ce4e1db455b374638001fa7`。

[使用说明](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.4/README.md) · [隐私与安全](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.4/SECURITY.md) · [问题反馈](https://github.com/lawflow-boop/Folion/issues)
