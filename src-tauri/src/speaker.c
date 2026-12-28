// Local CAM++ worker. No mic access, file output or network. Binary stdin:
// [rate, count, float samples]; stdout: [dimension, float embedding]. LE.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct {
    const char *model;
    int32_t threads, debug;
    const char *provider;
} Config;
extern const void *SherpaOnnxCreateSpeakerEmbeddingExtractor(const Config *);
extern void SherpaOnnxDestroySpeakerEmbeddingExtractor(const void *);
extern int32_t SherpaOnnxSpeakerEmbeddingExtractorDim(const void *);
extern const void *SherpaOnnxSpeakerEmbeddingExtractorCreateStream(const void *);
extern void SherpaOnnxOnlineStreamAcceptWaveform(const void *, int32_t, const float *, int32_t);
extern void SherpaOnnxOnlineStreamInputFinished(const void *);
extern int32_t SherpaOnnxSpeakerEmbeddingExtractorIsReady(const void *, const void *);
extern const float *SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(const void *, const void *);
extern void SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(const float *);
extern void SherpaOnnxDestroyOnlineStream(const void *);

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    Config config = {argv[1], 4, 0, "cpu"};
    const void *encoder = SherpaOnnxCreateSpeakerEmbeddingExtractor(&config);
    if (!encoder) return 3;
    int32_t dim = SherpaOnnxSpeakerEmbeddingExtractorDim(encoder);
    if (dim < 128 || dim > 4096) return 4;
    int32_t header[2];
    while (fread(header, sizeof(header), 1, stdin) == 1) {
        int32_t rate = header[0], n = header[1];
        if (rate < 8000 || rate > 192000 || n < 1 || n > 60 * rate) return 5;
        float *samples = calloc((size_t)n, sizeof(float));
        if (!samples || fread(samples, sizeof(float), n, stdin) != (size_t)n) return 6;
        const void *stream = SherpaOnnxSpeakerEmbeddingExtractorCreateStream(encoder);
        if (!stream) return 7;
        SherpaOnnxOnlineStreamAcceptWaveform(stream, rate, samples, n);
        SherpaOnnxOnlineStreamInputFinished(stream);
        const float *vector = SherpaOnnxSpeakerEmbeddingExtractorIsReady(encoder, stream)
            ? SherpaOnnxSpeakerEmbeddingExtractorComputeEmbedding(encoder, stream) : NULL;
        int32_t count = vector ? dim : 0;
        if (fwrite(&count, sizeof(count), 1, stdout) != 1 ||
            (vector && fwrite(vector, sizeof(float), dim, stdout) != (size_t)dim) ||
            fflush(stdout) != 0) return 8;
        if (vector) SherpaOnnxSpeakerEmbeddingExtractorDestroyEmbedding(vector);
        SherpaOnnxDestroyOnlineStream(stream);
        free(samples);
    }
    SherpaOnnxDestroySpeakerEmbeddingExtractor(encoder);
    return 0;
}
