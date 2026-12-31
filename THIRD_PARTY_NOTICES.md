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

### LLVM OpenMP Runtime (`libomp`)
- **Files**: `libomp.dylib`
- **Source**: https://github.com/llvm/llvm-project/tree/main/openmp
- **Copyright**: Copyright (c) The LLVM Project Contributors
- **License**: Apache License, Version 2.0 with LLVM Exceptions (`Apache-2.0 WITH LLVM-exception`, see `LICENSE-APACHE` in this repository and https://llvm.org/LICENSE.txt)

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

The bundled `folion-live`, `folion-speaker` and `folion-sense` helpers use sherpa-onnx. `src-tauri/src/live_sherpa.h` and `src-tauri/src/sense_abi.h` adapt declarations from the [sherpa-onnx 1.13.8 C API](https://github.com/k2-fsa/sherpa-onnx/blob/v1.13.8/sherpa-onnx/c-api/c-api.h) (Copyright 2023 Xiaomi Corporation, Apache-2.0). The optional `live-zh-v1` download uses [Silero VAD](https://github.com/snakers4/silero-vad), [Mandarin Streaming Zipformer INT8 (2025-06-30)](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-transducer/zipformer-transducer-models.html), and [pyannote Segmentation 3.0](https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html).

The optional `sensevoice-zh-v1` download uses the [sherpa-onnx INT8 export](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2) of [SenseVoice](https://github.com/FunAudioLLM/SenseVoice). Model weights are not included in the app bundle.

The `folion-separate` worker uses the bundled ONNX Runtime C API (Microsoft, MIT). The optional `overlap-2-v1` model is the unmodified [Conv-TasNet 16 kHz ONNX export by welcomyou](https://huggingface.co/welcomyou/convtasnet-libri2mix-16k-onnx/tree/da50e0fa7789356790994bc898290134fef5d42d), based on [JorisCos/ConvTasNet_Libri2Mix_sepclean_16k](https://huggingface.co/JorisCos/ConvTasNet_Libri2Mix_sepclean_16k). The model card lists [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The weights are downloaded separately and are not included in the application bundle.

`folion-whisper` links to the packaged whisper.cpp and ggml libraries. `src-tauri/src/whisper_abi.h` uses selected ABI declarations from [whisper.cpp 1.9.5](https://github.com/ggml-org/whisper.cpp) under the MIT license above.

The optional offline hearing suggestions use an existing [llama.cpp](https://github.com/ggml-org/llama.cpp) installation and the [Unsloth Gemma 4 12B IT QAT GGUF](https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF) quantization of [Google Gemma 4 12B IT](https://huggingface.co/google/gemma-4-12B-it). Neither the server nor these model weights are included in the application bundle.

Users installing and operating optional external tools are responsible for complying with the respective licenses of those tools.
