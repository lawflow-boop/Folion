#import <Foundation/Foundation.h>
#import <Security/Security.h>

// A random reference, not a person's name, identifies each local enrollment.
static NSDictionary *voiceQuery(const char *reference) {
    NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
    if (!bundle.length) return nil;
    return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
             (__bridge id)kSecAttrService: [bundle stringByAppendingString:@".voiceprint"],
             (__bridge id)kSecAttrAccount: [NSString stringWithUTF8String:reference]};
}

int folion_voice_save(const char *ref, const unsigned char *bytes, size_t length) {
    @autoreleasepool {
        NSMutableDictionary *q = [voiceQuery(ref) mutableCopy];
        if (!q) return errSecParam;
        q[(__bridge id)kSecValueData] = [NSData dataWithBytes:bytes length:length];
        return SecItemAdd((__bridge CFDictionaryRef)q, NULL);
    }
}

int folion_voice_read(const char *ref, unsigned char *bytes, size_t capacity) {
    @autoreleasepool {
        NSMutableDictionary *q = [voiceQuery(ref) mutableCopy];
        if (!q) return errSecParam;
        q[(__bridge id)kSecReturnData] = @YES;
        CFTypeRef result = NULL;
        OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)q, &result);
        if (status != errSecSuccess) return status;
        NSData *value = CFBridgingRelease(result);
        if (![value isKindOfClass:NSData.class] || value.length > capacity) return errSecDecode;
        [value getBytes:bytes length:value.length];
        return (int)value.length;
    }
}

int folion_voice_delete(const char *ref) {
    @autoreleasepool {
        NSDictionary *q = voiceQuery(ref);
        if (!q) return errSecParam;
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)q);
        return status == errSecItemNotFound ? 0 : status;
    }
}
