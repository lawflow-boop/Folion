// sherpa-onnx 1.13.8 C API, macOS arm64. Offsets checked against c-api.h.
// Only the SenseVoice configuration is populated; other fields remain zero.
#include <stddef.h>
#include <stdint.h>

typedef struct {
    int32_t sample_rate, feature_dim;
    unsigned char unused_models[96];
    const char *tokens;
    int32_t num_threads, debug;
    const char *provider;
    unsigned char unused_language_models[32];
    const char *sense_model, *sense_language;
    int32_t sense_itn;
    unsigned char unused_offline_models[348];
    const char *decoding_method;
    unsigned char unused_rules[72];
} SherpaOnnxOfflineRecognizerConfig;

_Static_assert(sizeof(SherpaOnnxOfflineRecognizerConfig) == 608, "recognizer ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, tokens) == 104, "tokens ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, num_threads) == 112, "threads ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, provider) == 120, "provider ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, sense_model) == 160, "model ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, sense_itn) == 176, "ITN ABI");
_Static_assert(offsetof(SherpaOnnxOfflineRecognizerConfig, decoding_method) == 528, "decoder ABI");

typedef struct SherpaOnnxOfflineRecognizer SherpaOnnxOfflineRecognizer;
typedef struct SherpaOnnxOfflineStream SherpaOnnxOfflineStream;
typedef struct { const char *text; } SherpaOnnxOfflineRecognizerResult; // prefix only
const char *SherpaOnnxGetVersionStr(void);
const SherpaOnnxOfflineRecognizer *SherpaOnnxCreateOfflineRecognizer(const SherpaOnnxOfflineRecognizerConfig *);
void SherpaOnnxDestroyOfflineRecognizer(const SherpaOnnxOfflineRecognizer *);
const SherpaOnnxOfflineStream *SherpaOnnxCreateOfflineStream(const SherpaOnnxOfflineRecognizer *);
void SherpaOnnxDestroyOfflineStream(const SherpaOnnxOfflineStream *);
void SherpaOnnxAcceptWaveformOffline(const SherpaOnnxOfflineStream *, int32_t, const float *, int32_t);
void SherpaOnnxDecodeOfflineStream(const SherpaOnnxOfflineRecognizer *, const SherpaOnnxOfflineStream *);
const SherpaOnnxOfflineRecognizerResult *SherpaOnnxGetOfflineStreamResult(const SherpaOnnxOfflineStream *);
void SherpaOnnxDestroyOfflineRecognizerResult(const SherpaOnnxOfflineRecognizerResult *);
