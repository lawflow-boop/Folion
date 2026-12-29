// Single-use offline Conv-TasNet worker. One private 16 kHz mono f32 frame
// [u32 n, n samples] in, [u32 n, n samples A, n samples B] out. Raw network
// outputs have arbitrary amplitude and polarity; the parent MUST validate them.
#include "separate_abi.h"
#include <CommonCrypto/CommonDigest.h>
#include <fcntl.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

enum { MAX_SAMPLES = 13 * 16000, MODEL_BYTES = 20154131, FLOAT32 = 1 };

// Verify the very bytes handed to ORT. Loading from memory also avoids
// resolving model-relative external files. Pin the graph, not just its shape.
static int load_model(const char *path, unsigned char *bytes) {
    static const unsigned char expected[] = {
        0x22,0x18,0x5d,0x8e,0x13,0xbf,0x52,0x51,0xc0,0xee,0xab,0x09,0xe5,0x20,0x99,0xac,
        0x76,0xc0,0x63,0xcd,0x9a,0x5e,0x5d,0xf1,0xf5,0xc2,0x42,0xf5,0x35,0xf6,0xf1,0x51
    };
    int fd = open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    struct stat st;
    if (fd < 0) return 0;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size != MODEL_BYTES) {
        close(fd);
        return 0;
    }
    size_t offset = 0;
    while (offset < MODEL_BYTES) {
        ssize_t count = read(fd, bytes + offset, MODEL_BYTES - offset);
        if (count <= 0) break;
        offset += (size_t)count;
    }
    close(fd);
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    return offset == MODEL_BYTES && CC_SHA256(bytes, MODEL_BYTES, hash)
        && !memcmp(hash, expected, sizeof(hash));
}

#define CHECK(call) do { status = api->call; if (status) goto cleanup; } while (0)
static int separate(const unsigned char *model, float *pcm, uint32_t n) {
    const OrtApi *api = OrtGetApiBase()->GetApi(28);
    if (!api) return 3;
    OrtEnv *env = NULL;
    OrtSession *session = NULL;
    OrtSessionOptions *opts = NULL;
    OrtMemoryInfo *mem = NULL;
    OrtValue *input = NULL, *output = NULL;
    OrtTensorTypeAndShapeInfo *shape = NULL;
    OrtStatus *status = NULL;
    int result = 4;
    const uint32_t padded = (n + 31u) & ~31u;
    const int64_t input_size[] = {1, padded};
    const char *inputs[] = {"mixture"}, *outputs[] = {"sources"};
    CHECK(CreateEnv(3, "folion", &env));
    CHECK(CreateSessionOptions(&opts));
    CHECK(SetIntraOpNumThreads(opts, 1));
    CHECK(SetInterOpNumThreads(opts, 1));
    CHECK(CreateSessionFromArray(env, model, MODEL_BYTES, opts, &session));
    CHECK(CreateCpuMemoryInfo(1, 0, &mem));
    CHECK(CreateTensorWithDataAsOrtValue(mem, pcm, padded * sizeof(float), input_size, 2, FLOAT32, &input));
    const OrtValue *values[] = {input};
    CHECK(Run(session, NULL, inputs, values, 1, outputs, 1, &output));
    CHECK(GetTensorTypeAndShape(output, &shape));
    int type;
    size_t rank;
    int64_t dims[3];
    CHECK(GetTensorElementType(shape, &type));
    CHECK(GetDimensionsCount(shape, &rank));
    if (rank != 3 || type != FLOAT32) goto cleanup;
    CHECK(GetDimensions(shape, dims, 3));
    if (dims[0] != 1 || dims[1] != 2 || dims[2] != padded) goto cleanup;
    void *data = NULL;
    CHECK(GetTensorMutableData(output, &data));
    const float *out = data;
    if (!out) goto cleanup;
    if (fwrite(&n, sizeof(n), 1, stdout) == 1 && fwrite(out, sizeof(float), n, stdout) == n &&
        fwrite(out + padded, sizeof(float), n, stdout) == n && fflush(stdout) == 0) result = 0;
cleanup:
    if (status) api->ReleaseStatus(status);
    if (shape) api->ReleaseTensorTypeAndShapeInfo(shape);
    if (output) api->ReleaseValue(output);
    if (input) api->ReleaseValue(input);
    if (mem) api->ReleaseMemoryInfo(mem);
    if (session) api->ReleaseSession(session);
    if (opts) api->ReleaseSessionOptions(opts);
    if (env) api->ReleaseEnv(env);
    return result;
}

int main(int argc, char **argv) {
    static float pcm[MAX_SAMPLES];
    uint32_t n;
    if (argc != 2 || fread(&n, sizeof(n), 1, stdin) != 1 || n < 6400 || n > MAX_SAMPLES ||
        fread(pcm, sizeof(float), n, stdin) != n) return 2;
    for (uint32_t i = 0; i < n; i++) {
        if (!isfinite(pcm[i]) || fabsf(pcm[i]) > 1.0f) return 2;
    }
    unsigned char *model = malloc(MODEL_BYTES);
    if (!model) return 3;
    int rc = load_model(argv[1], model) ? separate(model, pcm, n) : 3;
    free(model);
    return rc;
}
