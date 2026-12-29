// One model per local recording. No network, device access or audio files.
// stdin/stdout share a private socket. Lengths and mono PCM16 are little endian.
#include "whisper_abi.h"
#include <limits.h>
#include <math.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void ggml_backend_load_all_from_path(const char *);
size_t ggml_backend_dev_count(void);

enum { MAX_SAMPLES = 16000 * 30, MAX_TEXT = 65536, GREEDY = 0 };

static int run(struct whisper_context *ctx) {
    static float audio[MAX_SAMPLES];
    static int16_t pcm[MAX_SAMPLES];
    static char prompt[MAX_TEXT + 1], result[MAX_TEXT];
    if (fwrite("FW02", 1, 4, stdout) != 4 || fflush(stdout)) return 3;
    for (;;) {
        uint32_t header[2];
        size_t got = fread(header, 1, sizeof(header), stdin);
        if (!got && feof(stdin)) return 0;
        if (got != sizeof(header)) return 4;
        uint32_t n = header[0], size = header[1];
        if (!n || n > MAX_SAMPLES || size > MAX_TEXT ||
            fread(prompt, 1, size, stdin) != size || memchr(prompt, 0, size) ||
            fread(pcm, sizeof(*pcm), n, stdin) != n) return 4;
        prompt[size] = 0;
        for (uint32_t i = 0; i < n; i++) audio[i] = pcm[i] / 32768.f;

        struct whisper_full_params p = whisper_full_default_params(GREEDY);
        p.language = "zh";
        p.n_threads = 6;
        p.no_context = true;
        p.no_timestamps = true;
        p.print_progress = p.print_special = p.print_realtime = p.print_timestamps = false;
        p.initial_prompt = size ? prompt : NULL;
        p.best_of = p.beam_size = 1;
        if (whisper_full(ctx, p, audio, (int)n)) return 5;
        int count = whisper_full_n_segments(ctx);
        uint32_t len = 0;
        // Internal ranking signal only. This is not a calibrated accuracy rate.
        double sum = 0.;
        int valid_tokens = 0;
        const int eot = whisper_token_eot(ctx);
        for (int i = 0; i < count; i++) {
            int tokens = whisper_full_n_tokens(ctx, i);
            for (int j=0; j<tokens; ++j) {
                int token = whisper_full_get_token_id(ctx, i, j);
                if (token < 0 || token >= eot) continue;
                float probability = whisper_full_get_token_p(ctx, i, j);
                if (!isfinite(probability) || probability<0 || probability>1) continue;
                sum += probability;
                ++valid_tokens;
            }
            const char *s = whisper_full_get_segment_text(ctx, i);
            if (!s) return 5;
            size_t bytes = strlen(s);
            if (len + bytes + (i != 0) > MAX_TEXT) return 5;
            if (i) result[len++] = '\n';
            memcpy(result + len, s, bytes);
            len += (uint32_t)bytes;
        }
        float mean = valid_tokens >= 4 ? (float)(sum/valid_tokens) : -1.f;
        if (fwrite(&len, sizeof(len), 1, stdout) != 1 ||
            fwrite(&mean, sizeof(mean), 1, stdout) != 1 ||
            fwrite(result, 1, len, stdout) != len || fflush(stdout)) return 6;
    }
}

int main(int argc, char **argv) {
    if (argc != 2 || strcmp(whisper_version(), "1.9.5")) return 2;
    char dir[PATH_MAX];
    uint32_t size = sizeof(dir);
    if (_NSGetExecutablePath(dir, &size)) return 2;
    char *end = strrchr(dir, '/');
    if (!end) return 2;
    *end = 0;
    ggml_backend_load_all_from_path(dir);
    if (!ggml_backend_dev_count()) return 3;
    struct whisper_context_params p = whisper_context_default_params();
    p.use_gpu = p.flash_attn = true;
    struct whisper_context *ctx = whisper_init_from_file_with_params(argv[1], p);
    if (!ctx) return 3;
    int status = run(ctx);
    whisper_free(ctx);
    return status;
}
