// One resident Mandarin recognizer, one new utterance stream per request.
// FS01 handshake. Native little-endian u32 sample count + mono f32 @ 16 kHz.
// Response is a u32 byte count followed by UTF-8, with no reference text input.
#include "sense_abi.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

enum { RATE = 16000, MAX_SAMPLES = RATE * 30, MAX_BYTES = 65536 };

static int reply(const char *text) {
    if (!text) return 0;
    size_t len = strlen(text);
    if (len > MAX_BYTES) return 0;
    uint32_t size = (uint32_t)len;
    return fwrite(&size, sizeof(size), 1, stdout) == 1 &&
           fwrite(text, 1, len, stdout) == len && fflush(stdout) == 0;
}

static int run(const SherpaOnnxOfflineRecognizer *recognizer) {
    static float pcm[MAX_SAMPLES];
    if (fwrite("FS01", 1, 4, stdout) != 4 || fflush(stdout)) return 3;
    for (;;) {
        uint32_t n;
        size_t got = fread(&n, 1, sizeof(n), stdin);
        if (!got && feof(stdin)) return 0;
        if (got != sizeof(n) || !n || n > MAX_SAMPLES || fread(pcm, sizeof(*pcm), n, stdin) != n)
            return 4;
        int signal = 0;
        for (uint32_t i = 0; i < n; i++) {
            if (!isfinite(pcm[i])) return 4;
            signal |= pcm[i] != 0.0f;
        }
        if (!signal) {
            if (!reply("")) return 5;
            continue;
        }
        const SherpaOnnxOfflineStream *stream = SherpaOnnxCreateOfflineStream(recognizer);
        if (!stream) return 5;
        SherpaOnnxAcceptWaveformOffline(stream, RATE, pcm, (int32_t)n);
        SherpaOnnxDecodeOfflineStream(recognizer, stream);
        const SherpaOnnxOfflineRecognizerResult *out = SherpaOnnxGetOfflineStreamResult(stream);
        int ok = out && reply(out->text);
        if (out) SherpaOnnxDestroyOfflineRecognizerResult(out);
        SherpaOnnxDestroyOfflineStream(stream);
        if (!ok) return 5;
    }
}

int main(int argc, char **argv) {
    if (argc != 3 || strcmp(SherpaOnnxGetVersionStr(), "1.13.8")) return 2;
    SherpaOnnxOfflineRecognizerConfig c = {0};
    c.sample_rate = RATE;
    c.feature_dim = 80;
    c.sense_model = argv[1];
    c.tokens = argv[2];
    c.sense_language = "zh";
    c.sense_itn = 1;
    c.num_threads = 1;
    c.provider = "cpu";
    c.decoding_method = "greedy_search";
    const SherpaOnnxOfflineRecognizer *r = SherpaOnnxCreateOfflineRecognizer(&c);
    if (!r) return 3;
    int status = run(r);
    SherpaOnnxDestroyOfflineRecognizer(r);
    return status;
}
