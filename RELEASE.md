# Folion（案界）v1.0.0-beta.2 · 庭审麦克风修复

本次更新修复了部分 Mac 上开启庭审辅助后，界面显示正在转写、麦克风却收不到声音的问题。建议使用实时转写或声纹录入的用户升级。

## 主要变化

- 补齐 macOS 应用签名中的音频输入授权项。实时转写和声纹录入会先检查麦克风权限。
- 系统拒绝授权时显示处理提示，不会启动云端转写。收到首帧音频数据后才显示转写中。
- 没有声音时音量条归零。设备启动后没有返回数据时，应用会提示检查输入设备。

## 安装与首次使用

1. 使用 Apple Silicon Mac，系统版本为 macOS 13 或更高。退出旧版 Folion Beta。
2. 下载 `Folion_1.0.0-beta.2_aarch64.dmg` 和 `SHA256SUMS.txt`，在下载目录执行 `shasum -a 256 -c SHA256SUMS.txt` 校验。
3. 打开磁盘映像，将 `Folion Beta.app` 拖到“应用程序”，替换旧公测版。应用仍使用临时签名，未经 Apple 公证，macOS 可能阻止启动。
4. 首次使用麦克风时点击“允许”。如曾拒绝，请在“系统设置 → 隐私与安全性 → 麦克风”中允许 Folion Beta 并重新打开应用。
5. 若音量条仍为零，请检查“系统设置 → 声音 → 输入”中的设备与电平，以及外接麦克风是否静音。

DMG SHA-256 为 `de7598966f71af171dbd3d10313f779ba15163764c971c6a17a7e938b0f02cfb`。

[使用说明](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.2/README.md) · [隐私与安全](https://github.com/lawflow-boop/Folion/blob/v1.0.0-beta.2/SECURITY.md) · [问题反馈](https://github.com/lawflow-boop/Folion/issues)
