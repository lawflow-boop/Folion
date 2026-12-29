// Minimal arm64 layout for the bundled whisper.cpp 1.9.5 (MIT, see THIRD_PARTY_NOTICES).
// The library initializes both structures. Never replace its defaults with zeros.
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

struct whisper_context;
struct whisper_context_params {
    bool use_gpu, flash_attn;
    int gpu_device;
    bool dtw_token_timestamps;
    int preset, n_top;
    size_t n_heads;
    const void *heads;
    size_t dtw_mem_size;
};
struct whisper_full_params {
    int strategy, n_threads, n_max_text_ctx, offset_ms, duration_ms;
    bool translate, no_context, no_timestamps, single_segment;
    bool print_special, print_progress, print_realtime, print_timestamps;
    bool token_timestamps;
    float thold_pt, thold_ptsum;
    int max_len;
    bool split_on_word;
    int max_tokens;
    bool debug_mode;
    int audio_ctx;
    bool tdrz_enable;
    const char *suppress_regex, *initial_prompt;
    bool carry_initial_prompt;
    const int32_t *prompt_tokens;
    int prompt_n_tokens;
    const char *language;
    bool detect_language, suppress_blank, suppress_nst;
    float temperature, max_initial_ts, length_penalty, temperature_inc;
    float entropy_thold, logprob_thold, no_speech_thold;
    int best_of, beam_size;
    float patience;
    // Callbacks, grammar and optional VAD parameters are passed through unmodified.
    unsigned char unused[144];
};

_Static_assert(sizeof(struct whisper_context_params) == 48, "context ABI");
_Static_assert(sizeof(struct whisper_full_params) == 304, "decode ABI");
_Static_assert(offsetof(struct whisper_full_params, no_timestamps) == 22, "timestamps ABI");
_Static_assert(offsetof(struct whisper_full_params, initial_prompt) == 72, "prompt ABI");
_Static_assert(offsetof(struct whisper_full_params, language) == 104, "language ABI");
_Static_assert(offsetof(struct whisper_full_params, best_of) == 144, "greedy ABI");
_Static_assert(offsetof(struct whisper_full_params, beam_size) == 148, "beam ABI");

const char *whisper_version(void);
struct whisper_context_params whisper_context_default_params(void);
struct whisper_context *whisper_init_from_file_with_params(const char *, struct whisper_context_params);
struct whisper_full_params whisper_full_default_params(int);
int whisper_full(struct whisper_context *, struct whisper_full_params, const float *, int);
int whisper_full_n_segments(struct whisper_context *);
const char *whisper_full_get_segment_text(struct whisper_context *, int);
int whisper_full_n_tokens(struct whisper_context *, int);
int whisper_full_get_token_id(struct whisper_context *, int, int);
float whisper_full_get_token_p(struct whisper_context *, int, int);
int whisper_token_eot(struct whisper_context *);
void whisper_free(struct whisper_context *);
