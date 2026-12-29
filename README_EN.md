<p align="center"><img src="public/folion-egret.png" width="80" alt="Folion egret"></p>

<h1 align="center">Folion（案界）</h1>
<p align="center">A local case workspace for litigation and arbitration lawyers<br>macOS · Apple Silicon · 1.0.0-beta.5 public beta</p>
<p align="center"><a href="README.md">简体中文</a> · <a href="RELEASE.md">Release notes</a> · <a href="https://github.com/lawflow-boop/Folion/releases/tag/v1.0.0-beta.5">Download</a> · <a href="SECURITY.md">Security</a></p>

Folion works with case folders on your Mac. Open a contract and a pleading side by side, search for a payment condition, follow a hit back to the source, and copy the relevant passage with its citation.

![Contract and pleading side by side with local search results](docs/assets/screenshot-reading.png)

*The screenshots show the beta interface in an offline browser demo. All documents, names and statements are fictional. The application interface is in Chinese.*

## Install the public beta

1. Use an Apple Silicon Mac running macOS 13 or later. Download the DMG and checksum file for the `v1.0.0-beta.5` pre-release from [Releases](https://github.com/lawflow-boop/Folion/releases).
2. Run `shasum -a 256 -c SHA256SUMS.txt` in the download folder. Check that the filename matches and the result is `OK`. Open the image and drag `Folion Beta.app` to Applications.
3. This build has an ad hoc signature and has not been notarized by Apple. macOS may block it. Stop if the source or checksum is uncertain. Source build instructions are below.
4. Start with copies of your documents. On first launch, choose 添加文件夹 to open one local case folder, or choose 跳过 to add one later. Staged files stay in application storage for new installations. Keep independent backups of your originals.

The beta and development applications can coexist. The beta stores its configuration, indexes and annotations in `~/Library/Application Support/Folion Beta/`. It does not automatically import development data. **Selecting the same case folder in both apps gives both access to the same files.** Renames, moves, Trash actions and manual Word saves affect those files directly.

## Review and drafting

<img src="docs/assets/screenshot-new-case.png" alt="Select a local case folder" width="440" />

- Choose 新建案件 → 添加文件夹 and select or create a local folder. The folder itself becomes the case, with its name and contents preserved. Organize multiple proceedings, sort incoming materials, and keep files in a temporary inbox until assigned.
- Compare documents, open a separate reader, highlight passages, add area notes, and search within or across cases. Scans need text recognition before their contents become searchable.
- Select a revision author in Settings under 文档模板与渲染. The default is 律师. AI revisions are saved as new Word files. Manual edits can update the selected file.
- Use local keyword search without a model. To generate text, configure a local model, a compatible API, or Pi. Automatic case profile extraction is off by default.

Use `⌘K` for quick navigation, `⌘F` to find text, `⌘⇧F` to search case files, and `⌘1` or `⌘3` to toggle the side panels.

## Practice tools

The toolbox includes ten tools for calculations, deadlines, evidence preparation, PDF redaction, duplicate detection, text comparison, hearing preparation and encrypted backup. Compile PDFs with continuous page numbers and create a four-column Word evidence list. Check the page ranges and content before filing.

![Practice toolbox](docs/assets/screenshot-toolkit.png)

## Hearing assistance

Allow microphone access when you first start live transcription or voice enrollment. If you previously denied access, enable Folion Beta under System Settings → Privacy & Security → Microphone and reopen the app. If the meter stays at zero, check the selected device and input level under Sound → Input.

Record notes by session, label speakers, consult evidence and compare transcripts. You can type notes without a speech model. Download a Whisper model under 庭审与语音 for local recognition. Live transcription does not save a complete recording. Check names, numbers and negations as you go. Audio file import requires an offline model. Use recording and transcription only for simulations or where authorized.

The experimental local speech pack adds Mandarin captions and speaker segmentation. Install it alongside Whisper and CAM++. Use the gear menu to select a microphone and test its input level. Stay quiet for one second, then speak for four seconds.

Click 录音 to start. Creating or selecting another session stops the previous recording. During cloud transcription, use the gear menu and select 本场切到本机 to continue locally in the same session. This shortcut applies to the current recording only. Selecting local recognition in settings also changes the default. A new cloud provider takes effect on the next recording.

Download the offline model in advance. If the cloud connection fails, Folion switches to local recognition and keeps your choice of reply suggestions. If the local engine or model is unavailable, capture stops with a warning. Check the transcript around the switch. Pending cloud results may be incomplete, and previously sent audio cannot be recalled.

For speaker separation, install CAM++. With cloud recognition, Folion matches timestamped results against a short local audio buffer. Check speaker labels when voices overlap or timing data is missing. Use the speaker panel to confirm a group or correct a single line.

Click a speaker name or 身份待核 in the transcript to correct a label. The menu and the speaker sidebar offer counsel for either side and suggestions for the current proceeding. Change 身份建议类型 to override the suggestions for this session while the app is open. Existing notes and case details stay unchanged. Confirming identity leaves text discrepancies flagged for review.

For a single speaker, open the audio menu before local capture and enable 单人连续发言. The chosen label applies to this recording only. It does not verify identity. Overlaps and missing speech stay separate. The next recording defaults to automatic speaker detection.

Automatic detection checks enrolled voices from the first utterance. A later match can resolve up to four preceding uncertain turns within 36 seconds of the same recording. Manual speaker edits are preserved. Consecutive speech with a consistent voice and role appears under one speaker heading. Uncertain boundaries are checked against multiple parts of the audio and the preceding speaker’s voice. Unresolved identities and overlaps remain separate. Short replies still need text review even when their speaker matches. The optional local SenseVoice model checks short replies and differing transcripts. You can review individual clips and choose between alternatives. Verify names, amounts and negations against the audio.

Temporary captions are separate from the transcript. Check short answers, overlapping speakers and conflicting transcriptions before using them in suggestions. During capture, you can use headphones to replay flagged local clips from the last 30 seconds. Stopping capture clears replay access. Wait for remaining segments to finish before closing the window.

The editor shows the origin of alternative transcripts. Choose 重新识别 to run an independent local pass on a flagged clip during its 30-second lifetime. It updates the transcript only after you select and save the draft. The optional on-device Conv-TasNet helper can separate two simultaneous voices on demand. Open a flagged overlap and choose 分离两人 during the 30-second replay period. Listen to each stream and check the text before choosing 分别记入笔录. The two entries share a timestamp, retain the original mixed text for reference and require separate identity confirmation. The order of the streams does not imply identity. Similar pitches, background noise and a very quiet second speaker can make separation unreliable. Alerts can link back to an earlier statement, including one in the same paragraph. Matching dates and amounts are search clues, not proof of a transaction.

For quiet distant voices, enable 远场收音 before capture. Only the local decoder receives the enhanced copy. For on-device reminders, turn on 主动提醒 in the session menu. Rules and local index search work independently of the optional 6.72 GB Gemma 4 12B model. Inference requires a compatible local `llama-server` with Unix socket support. Switching sessions clears reminders. Pending transcriptions are excluded. Check all suggestions and citations against the original records.

Before recording, choose 试读转写 for an eight-second microphone test. The local recognizer checks the sample phrase and shows model setup and batch processing times. The sample is not added to the record. Open 待核清单 to filter or search flagged lines and jump to the speaker or text editor.

Without a general AI service, the desktop app uses on-device suggestions. If one is configured, choose 内置本机拟答 under 本场拟答 to keep both direct questions and individual reply suggestions local. No external provider takes over if the model fails. Manual requests do not enable automatic monitoring. Close the local panel or switch sessions to clear these temporary results.

Automatic reply suggestions are separate and off by default. Select 开启自动拟答 for the current session, or use 立即拟答 beside a reviewed line. Switching to local transcription does not turn off cloud AI. A configured model may receive speech text and case excerpts. Review suggestions before relying on them.

![Fictional hearing notes and evidence navigation](docs/assets/screenshot-hearing.png)

## Dependencies and data

| Task | Requirement |
| --- | --- |
| Word export and tracked changes | A working Python 3 installation |
| Office to PDF preview | LibreOffice recommended. Page layout and annotation export depend on the available renderer |
| Page text extraction from PDFs | Poppler with `pdftotext` |
| PDF compilation, redaction and annotated copies | Python with PyMuPDF (`fitz`) |
| Scans and complex layouts | Local PaddleOCR in `~/.local/paddleocr-venv`. Optional local MinerU via `PATH` or `FOLION_MINERU_BIN` |
| Model and speech services | Local model files or provider credentials as appropriate. Providers may charge for usage |

Automatic deliverables and tabular review are outside this beta. Evidence compilation and the Word evidence list remain available. Markdown drafts default to application storage. An optional `.clearfolio-md/` folder inside a case may be synchronized by your storage provider.

Cloud models may receive questions, source text and other context. Automatic profile extraction and hearing suggestions can trigger requests in the background. Cloud transcription sends audio to the selected provider. Read [Security](SECURITY.md) before working with sensitive material.

Review all extracted text, citations, rates, deadlines, calculations and redacted files. Encrypted application backups do not replace case file backups.

## Build and contribute

On Apple Silicon, prepare Node.js 24, Rust, Xcode Command Line Tools and Python 3. Run `npm ci`, then `npm run tauri:dev`. After exiting development mode, run `npm run tauri:build`. Output is under `src-tauri/target/release/bundle/`.

Run `npm run test:all` and `npm run test:workflow` for verification. Some checks require Chrome, LibreOffice, Poppler and PyMuPDF. Please use only fictional examples in [issues](https://github.com/lawflow-boop/Folion/issues).

Copyright © 2026 Folion Contributors. Available under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE), at your option. See [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md). Provided as is.
