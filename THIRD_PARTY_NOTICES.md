# Third-Party Open-Source Notices / 第三方开源组件版权与许可声明

Folion（案界） incorporates or distributes the following open-source software components. Each component remains subject to its respective copyright notice and license terms.

---

## 1. Bundled Native Runtime Binaries (`src-tauri/resources/asr/`)

These prebuilt libraries are bundled inside the macOS (Apple Silicon) application package for local offline speech recognition and speaker diarization:

### whisper.cpp & ggml
- **Files**: `whisper-cli`, `libwhisper.1.dylib`, `libggml.1.dylib`, `libggml-base.1.dylib`, `libggml-blas.so`, `libggml-metal.so`, `libggml-cpu-apple_m1.so`, `libggml-cpu-apple_m2_m3.so`, `libggml-cpu-apple_m4.so`
- **Source**: https://github.com/ggml-org/whisper.cpp
- **Copyright**: Copyright (c) 2023–2026 The ggml authors / Georgi Gerganov
- **License**: MIT License

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

### sherpa-onnx
- **Files**: `libsherpa-onnx-c-api.dylib`
- **Source**: https://github.com/k2-fsa/sherpa-onnx
- **Copyright**: Copyright (c) Next-gen Kaldi / k2-fsa Contributors
- **License**: Apache License, Version 2.0 (see `LICENSE-APACHE` in this repository or http://www.apache.org/licenses/LICENSE-2.0)

### ONNX Runtime
- **Files**: `libonnxruntime.dylib`
- **Source**: https://github.com/microsoft/onnxruntime
- **Copyright**: Copyright (c) Microsoft Corporation
- **License**: MIT License

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

## 2. Frontend Dependencies (`package.json` & `public/pdfjs/`)

| Component | License | Upstream |
|---|---|---|
| **React / React DOM** (`react`, `react-dom`) | MIT | https://github.com/facebook/react |
| **Tauri JS API & Dialog Plugin** (`@tauri-apps/api`, `@tauri-apps/plugin-dialog`) | MIT OR Apache-2.0 | https://github.com/tauri-apps/tauri |
| **PDF.js** (`pdfjs-dist`, including bundled offline CMap & WASM assets) | Apache-2.0 | https://github.com/mozilla/pdf.js |
| **docx-preview** (`docx-preview`) | MIT | https://github.com/VolodymyrBaydalka/docxjs |
| **Lucide React** (`lucide-react`) | ISC | https://github.com/lucide-icons/lucide |
| **Tailwind CSS** (`tailwindcss`, `@tailwindcss/vite`) | MIT | https://github.com/tailwindlabs/tailwindcss |
| **Vite** (`vite`, `@vitejs/plugin-react`) | MIT | https://github.com/vitejs/vite |

---

## 3. Rust Backend Crates (`src-tauri/Cargo.toml`)

| Crate | License | Upstream |
|---|---|---|
| `tauri`, `tauri-build`, `tauri-plugin-dialog` | MIT OR Apache-2.0 | https://github.com/tauri-apps/tauri |
| `serde`, `serde_json` | MIT OR Apache-2.0 | https://github.com/serde-rs/serde |
| `regex` | MIT OR Apache-2.0 | https://github.com/rust-lang/regex |
| `uuid` | Apache-2.0 OR MIT | https://github.com/uuid-rs/uuid |
| `chrono` | MIT OR Apache-2.0 | https://github.com/chronotope/chrono |
| `cpal` | Apache-2.0 | https://github.com/RustAudio/cpal |
| `libloading` | ISC | https://github.com/nagisa/rust_libloading |

Transitive Cargo and npm dependencies retain their own licenses as recorded in `src-tauri/Cargo.lock` and `package-lock.json`.

---

## 4. Optional User-Installed External Tools (Not Bundled)

Folion can invoke the following tools via local subprocesses **only if the user independently installs them on their own machine**. None of these tools are bundled, statically linked, or redistributed with Folion:

| Optional Tool | Purpose in Folion | Upstream License |
|---|---|---|
| **Poppler (`pdftotext`)** | Fast per-page PDF text-layer extraction | GPL-2.0 / GPL-3.0 |
| **PyMuPDF (`fitz`)** | PDF merge with Bates numbering, irreversible PDF redaction, exporting PDF with native annotations | AGPL-3.0 (or commercial license from Artifex) |
| **PaddleOCR** | Local offline OCR for scanned PDFs and images | Apache-2.0 |
| **MinerU** | Local offline layout refinement for multi-column / complex-table PDFs | AGPL-3.0 |
| **Ollama** | 100% offline local LLM inference | MIT |
| **LibreOffice (`soffice`)** | Legacy Office document conversion fallback | MPL-2.0 |
| **Whisper GGML / Sherpa-ONNX Models** | Optional downloaded offline speech/diarization model weights | Subject to each model's upstream license |

Users installing and operating optional external tools are responsible for complying with the respective licenses of those tools.
