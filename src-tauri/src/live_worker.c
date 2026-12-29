// Local ASR, VAD and diarization. No microphone, audio files or networking.
// The socket is shared by stdin/stdout. Native little-endian, 16 kHz mono.
// Request: [u32 operation, u32 sample count, f32 samples].
// Response: [u32 operation, u32 byte count, payload]. See hearing/sherpa.rs.
#include "live_sherpa.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(sizeof(SherpaOnnxOnlineRecognizerConfig) == 272, "ASR ABI");
_Static_assert(sizeof(SherpaOnnxOnlineRecognizerResult) == 48, "result ABI");
_Static_assert(sizeof(SherpaOnnxVadModelConfig) == 88, "VAD ABI");
_Static_assert(sizeof(SherpaOnnxOfflineSpeakerDiarizationConfig) == 80, "diarization ABI");
_Static_assert(sizeof(SherpaOnnxOfflineSpeakerDiarizationSegment) == 16, "segment ABI");

enum { SPEECH = 1, RESET, DECODE, FINISH, TURNS, RATE = 16000, MAX_REPLY = 65536 };

typedef struct {
    const SherpaOnnxOnlineRecognizer *asr;
    const SherpaOnnxOnlineStream *stream;
    const SherpaOnnxVoiceActivityDetector *vad;
    const SherpaOnnxOfflineSpeakerDiarization *sd;
} Engine;

static int reply(uint32_t op, const void *data, size_t len) {
    if (len > MAX_REPLY) return 0;
    uint32_t header[] = {op, (uint32_t)len};
    return fwrite(header, sizeof(header), 1, stdout) == 1 &&
           (len == 0 || fwrite(data, 1, len, stdout) == len) && fflush(stdout) == 0;
}

static int decode(Engine *e, uint32_t op, const float *pcm, int32_t n) {
    if (!e->stream) e->stream = SherpaOnnxCreateOnlineStream(e->asr);
    if (!e->stream) return 0;
    if (n) SherpaOnnxOnlineStreamAcceptWaveform(e->stream, RATE, pcm, n);
    if (op == FINISH) {
        static const float silence[RATE / 2] = {0};
        SherpaOnnxOnlineStreamAcceptWaveform(e->stream, RATE, silence, RATE / 2);
        SherpaOnnxOnlineStreamInputFinished(e->stream);
    }
    while (SherpaOnnxIsOnlineStreamReady(e->asr, e->stream) == 1)
        SherpaOnnxDecodeOnlineStream(e->asr, e->stream);
    const SherpaOnnxOnlineRecognizerResult *r = SherpaOnnxGetOnlineStreamResult(e->asr, e->stream);
    if (!r) return 0;
    int ok = reply(op, r->text, r->text ? strlen(r->text) : 0);
    SherpaOnnxDestroyOnlineRecognizerResult(r);
    if (op == FINISH) {
        SherpaOnnxDestroyOnlineStream(e->stream);
        e->stream = NULL;
    }
    return ok;
}

static int process(Engine *e, uint32_t op, const float *pcm, int32_t n) {
    switch (op) {
    case SPEECH: {
        if (!n) return 0;
        SherpaOnnxVoiceActivityDetectorAcceptWaveform(e->vad, pcm, n);
        while (!SherpaOnnxVoiceActivityDetectorEmpty(e->vad))
            SherpaOnnxVoiceActivityDetectorPop(e->vad);
        uint8_t speech = SherpaOnnxVoiceActivityDetectorDetected(e->vad) != 0;
        return reply(op, &speech, 1);
    }
    case RESET:
        if (n) return 0;
        SherpaOnnxVoiceActivityDetectorReset(e->vad);
        return reply(op, NULL, 0);
    case DECODE:
    case FINISH:
        return decode(e, op, pcm, n);
    case TURNS: {
        if (!e->sd || n < RATE) return 0;
        const SherpaOnnxOfflineSpeakerDiarizationResult *r =
            SherpaOnnxOfflineSpeakerDiarizationProcess(e->sd, pcm, n);
        if (!r) return reply(op, NULL, 0);
        int32_t count = SherpaOnnxOfflineSpeakerDiarizationResultGetNumSegments(r);
        const SherpaOnnxOfflineSpeakerDiarizationSegment *turns =
            count > 0 ? SherpaOnnxOfflineSpeakerDiarizationResultSortByStartTime(r) : NULL;
        int ok = count == 0 ? reply(op, NULL, 0) :
            (turns && reply(op, turns, (size_t)count * sizeof(*turns)));
        if (turns) SherpaOnnxOfflineSpeakerDiarizationDestroySegment(turns);
        SherpaOnnxOfflineSpeakerDiarizationDestroyResult(r);
        return ok;
    }
    default:
        return 0;
    }
}

static int serve(Engine *e) {
    uint32_t header[2];
    while (fread(header, sizeof(header), 1, stdin) == 1) {
        uint32_t n = header[1];
        if (n > 30 * RATE) return 5;
        float *pcm = n ? malloc(n * sizeof(float)) : NULL;
        int ok = (!n || (pcm && fread(pcm, sizeof(float), n, stdin) == n)) &&
            process(e, header[0], pcm, (int32_t)n);
        free(pcm);
        if (!ok) return 6;
    }
    return feof(stdin) ? 0 : 7;
}

int main(int argc, char **argv) {
    if (argc != 6 && argc != 8) return 2;
    // Reject an incompatible library before passing any native config.
    const char *version = SherpaOnnxGetVersionStr();
    if (!version || strcmp(version, "1.13.8") != 0) return 3;
    SherpaOnnxOnlineRecognizerConfig asr = {
        .feat_config = {RATE, 80},
        .model_config = {
            .transducer = {argv[1], argv[2], argv[3]},
            .tokens = argv[4], .num_threads = 1, .provider = "cpu",
        },
        .decoding_method = "greedy_search",
    };
    SherpaOnnxVadModelConfig vad = {
        .silero_vad = {
            .model = argv[5], .threshold = 0.35f, .window_size = 512,
            .min_silence_duration = 0.15f, .min_speech_duration = 0.10f,
            .max_speech_duration = 9.0f,
        },
        .sample_rate = RATE, .num_threads = 1, .provider = "cpu",
    };
    Engine e = {0};
    e.asr = SherpaOnnxCreateOnlineRecognizer(&asr);
    e.vad = SherpaOnnxCreateVoiceActivityDetector(&vad, 15.0f);
    if (argc == 8) {
        SherpaOnnxOfflineSpeakerDiarizationConfig sd = {
            .segmentation = {.pyannote.model = argv[6], .num_threads = 1, .provider = "cpu"},
            .embedding = {.model = argv[7], .num_threads = 1, .provider = "cpu"},
            .clustering = {.num_clusters = -1, .threshold = 0.5f},
            .min_duration_on = 0.1f, .min_duration_off = 0.1f,
        };
        e.sd = SherpaOnnxCreateOfflineSpeakerDiarization(&sd);
        if (e.sd && SherpaOnnxOfflineSpeakerDiarizationGetSampleRate(e.sd) != RATE) {
            SherpaOnnxDestroyOfflineSpeakerDiarization(e.sd);
            e.sd = NULL;
        }
    }
    // Protocol version followed by a capability bit for the optional diarizer.
    unsigned char hello[] = {'F', 'L', 'V', '1', e.sd != NULL};
    int status = 4;
    if (e.asr && e.vad && fwrite(hello, sizeof(hello), 1, stdout) == 1 && !fflush(stdout))
        status = serve(&e);
    if (e.stream) SherpaOnnxDestroyOnlineStream(e.stream);
    if (e.asr) SherpaOnnxDestroyOnlineRecognizer(e.asr);
    if (e.vad) SherpaOnnxDestroyVoiceActivityDetector(e.vad);
    if (e.sd) SherpaOnnxDestroyOfflineSpeakerDiarization(e.sd);
    return status;
}
