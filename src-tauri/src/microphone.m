#import <AVFoundation/AVFoundation.h>
#import <dispatch/dispatch.h>

// Called on a blocking worker, never the WebView's main thread. The system
// prompt is shown only for a user-initiated recording with no prior decision.
int folion_microphone_authorization(void) {
    @autoreleasepool {
        AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (status == AVAuthorizationStatusNotDetermined) {
            __block BOOL allowed = NO;
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                allowed = granted;
                dispatch_semaphore_signal(done);
            }];
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 90 * NSEC_PER_SEC))) {
                return -1;
            }
            if (!allowed) return AVAuthorizationStatusDenied;
            status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        }
        return (int)status;
    }
}
