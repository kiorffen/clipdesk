#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreImage/CoreImage.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <ImageIO/ImageIO.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

typedef void (*PreviewFrameCallback)(const uint8_t *data, size_t len, void *ctx);
typedef void (*RecordEventCallback)(const char *json_utf8, void *ctx);

static char *dupNSString(NSString *str) {
    if (!str) return NULL;
    const char *utf8 = [str UTF8String];
    if (!utf8) return NULL;
    return strdup(utf8);
}

static char *dupJSON(NSDictionary *dict) {
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:&err];
    if (!data || err) return strdup("{}");
    NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return dupNSString(s);
}

static NSString *authStatusString(AVAuthorizationStatus status) {
    switch (status) {
        case AVAuthorizationStatusAuthorized: return @"authorized";
        case AVAuthorizationStatusDenied: return @"denied";
        case AVAuthorizationStatusRestricted: return @"restricted";
        case AVAuthorizationStatusNotDetermined: return @"not_determined";
        default: return @"unknown";
    }
}

/// 获取指定显示器的真实物理像素尺寸（兼容 4K / Retina 2x HiDPI 缩放）
static void getDisplayPixelDimensions(SCDisplay *disp, NSInteger *outW, NSInteger *outH) {
    NSInteger w = MAX(640, (NSInteger)disp.width);
    NSInteger h = MAX(360, (NSInteger)disp.height);
    CGDisplayModeRef mode = CGDisplayCopyDisplayMode(disp.displayID);
    if (mode) {
        size_t pw = CGDisplayModeGetPixelWidth(mode);
        size_t ph = CGDisplayModeGetPixelHeight(mode);
        if (pw >= (size_t)w && ph >= (size_t)h) {
            w = (NSInteger)pw;
            h = (NSInteger)ph;
        }
        CGDisplayModeRelease(mode);
    }
    if (outW) *outW = w;
    if (outH) *outH = h;
}

/// 检测独立全屏 Space 窗口顶部隐藏的菜单栏/标题栏占位高度（例如 frame=(0,-44,1920,44)）
/// macOS ScreenCaptureKit 捕获独立全屏窗口时会把这截自动隐藏顶栏打包进帧顶部，
/// 若不偏移 sourceRect.y 跳过它，会导致顶部与右侧出现两块白边/黑边。
static CGFloat detectFullScreenTopInset(SCWindow *targetWin, SCShareableContent *content) {
    if (!targetWin || !content) return 0.0;
    BOOL matchesDisplay = NO;
    for (SCDisplay *d in content.displays) {
        if (fabs(targetWin.frame.size.width - (CGFloat)d.width) <= 4.0 &&
            fabs(targetWin.frame.size.height - (CGFloat)d.height) <= 40.0) {
            matchesDisplay = YES;
            break;
        }
    }
    if (!matchesDisplay) return 0.0;

    pid_t pid = targetWin.owningApplication ? targetWin.owningApplication.processID : 0;
    if (pid <= 0) return 0.0;

    CGFloat bestInset = 0.0;
    for (SCWindow *w in content.windows) {
        if (w.windowID == targetWin.windowID) continue;
        if (!w.owningApplication || w.owningApplication.processID != pid) continue;
        CGRect f = w.frame;
        if (f.origin.y < -1.0 &&
            f.size.height >= 16.0 && f.size.height <= 96.0 &&
            f.size.width >= targetWin.frame.size.width * 0.85 &&
            fabs((f.origin.y + f.size.height) - targetWin.frame.origin.y) <= 4.0) {
            if (f.size.height > bestInset) {
                bestInset = f.size.height;
            }
        }
    }
    return bestInset;
}

// ============================================================
// 1. 实时取景预览器（进程内 ScreenCaptureKit -> 回调 JPEG）
// ============================================================
@interface InProcPreviewStreamer : NSObject <SCStreamOutput, SCStreamDelegate>
@property (nonatomic, copy) NSString *sourceType;
@property (nonatomic, assign) uint32_t sourceId;
@property (nonatomic, assign) NSInteger fps;
@property (nonatomic, assign) NSInteger maxWidth;
@property (nonatomic, assign) PreviewFrameCallback callback;
@property (nonatomic, assign) void *callbackCtx;
@property (nonatomic, strong, nullable) SCStream *scStream;
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, strong) CIContext *ciContext;
@property (nonatomic, assign) BOOL isStopping;
@end

@implementation InProcPreviewStreamer

- (instancetype)initWithSourceType:(NSString *)sourceType
                          sourceId:(uint32_t)sourceId
                               fps:(NSInteger)fps
                          maxWidth:(NSInteger)maxWidth
                          callback:(PreviewFrameCallback)cb
                               ctx:(void *)ctx {
    if (self = [super init]) {
        _sourceType = [sourceType copy];
        _sourceId = sourceId;
        _fps = MAX(4, MIN(24, fps));
        _maxWidth = MAX(640, MIN(2560, maxWidth));
        _callback = cb;
        _callbackCtx = ctx;
        _queue = dispatch_queue_create("com.clipdesk.inproc.preview", DISPATCH_QUEUE_SERIAL);
        _ciContext = [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @(NO)}];
    }
    return self;
}

- (BOOL)startSync:(NSError **)outError {
    __block SCShareableContent *content = nil;
    __block NSError *fetchErr = nil;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                               onScreenWindowsOnly:NO
                                                 completionHandler:^(SCShareableContent * _Nullable sc, NSError * _Nullable err) {
        content = sc;
        fetchErr = err;
        dispatch_semaphore_signal(sem);
    }];
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

    if (fetchErr || !content) {
        if (outError) *outError = fetchErr;
        return NO;
    }

    SCContentFilter *filter = nil;
    NSInteger width = self.maxWidth;
    NSInteger height = (NSInteger)((double)self.maxWidth * 9.0 / 16.0);
    BOOL hasExplicitSourceRect = NO;
    CGRect explicitSourceRect = CGRectZero;

    if ([self.sourceType isEqualToString:@"window"]) {
        SCWindow *targetWin = nil;
        for (SCWindow *w in content.windows) {
            if (w.windowID == self.sourceId) {
                targetWin = w;
                break;
            }
        }
        if (!targetWin) {
            if (outError) {
                *outError = [NSError errorWithDomain:@"ClipDesk" code:2 userInfo:@{NSLocalizedDescriptionKey: @"目标窗口已关闭或不可见"}];
            }
            return NO;
        }
        filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:targetWin];
        CGFloat topInset = detectFullScreenTopInset(targetWin, content);
        CGFloat scale = filter.pointPixelScale > 0 ? (CGFloat)filter.pointPixelScale : 2.0;
        double w = MAX(320.0, targetWin.frame.size.width * scale);
        double h = MAX(200.0, targetWin.frame.size.height * scale);
        if (w > self.maxWidth) {
            double r = (double)self.maxWidth / w;
            w = self.maxWidth;
            h = h * r;
        }
        width = (NSInteger)round(w);
        height = (NSInteger)round(h);
        // 显式指定窗口逻辑内容矩形并跳过全屏自动隐藏顶栏占位，彻底消除顶部与右侧白边
        hasExplicitSourceRect = YES;
        explicitSourceRect = CGRectMake(0.0, topInset, targetWin.frame.size.width, targetWin.frame.size.height);
    } else {
        SCDisplay *targetDisp = content.displays.firstObject;
        for (SCDisplay *d in content.displays) {
            if (d.displayID == self.sourceId) {
                targetDisp = d;
                break;
            }
        }
        if (!targetDisp) {
            if (outError) {
                *outError = [NSError errorWithDomain:@"ClipDesk" code:1 userInfo:@{NSLocalizedDescriptionKey: @"未找到可用显示器"}];
            }
            return NO;
        }
        pid_t myPid = getpid();
        NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
        for (SCWindow *w in content.windows) {
            if (w.owningApplication.processID == myPid) {
                [excluded addObject:w];
            }
        }
        filter = [[SCContentFilter alloc] initWithDisplay:targetDisp excludingWindows:excluded];
        NSInteger pw = 0, ph = 0;
        getDisplayPixelDimensions(targetDisp, &pw, &ph);
        double w = (double)pw;
        double h = (double)ph;
        if (w > self.maxWidth) {
            double scale = (double)self.maxWidth / w;
            w = self.maxWidth;
            h = h * scale;
        }
        width = (NSInteger)w;
        height = (NSInteger)h;
    }

    width = MAX(320, width - (width % 2));
    height = MAX(200, height - (height % 2));

    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = width;
    cfg.height = height;
    cfg.minimumFrameInterval = CMTimeMake(1, (int32_t)self.fps);
    cfg.pixelFormat = kCVPixelFormatType_32BGRA;
    cfg.showsCursor = YES;
    cfg.scalesToFit = YES;
    cfg.preservesAspectRatio = YES;
    cfg.captureResolution = SCCaptureResolutionBest;
    cfg.ignoreShadowsSingleWindow = YES;
    cfg.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    if (hasExplicitSourceRect) {
        cfg.sourceRect = explicitSourceRect;
    }
    cfg.queueDepth = 3;

    self.scStream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:self];
    if (![self.scStream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:self.queue error:outError]) {
        return NO;
    }

    __block NSError *startErr = nil;
    dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
    [self.scStream startCaptureWithCompletionHandler:^(NSError * _Nullable err) {
        startErr = err;
        dispatch_semaphore_signal(startSem);
    }];
    dispatch_semaphore_wait(startSem, DISPATCH_TIME_FOREVER);
    if (startErr) {
        if (outError) *outError = startErr;
        return NO;
    }
    return YES;
}

- (void)stopSync {
    if (self.isStopping) return;
    self.isStopping = YES;
    if (self.scStream) {
        dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
        [self.scStream stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
            dispatch_semaphore_signal(stopSem);
        }];
        dispatch_semaphore_wait(stopSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)));
        self.scStream = nil;
    }
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
    if (self.isStopping || type != SCStreamOutputTypeScreen || !CMSampleBufferDataIsReady(sampleBuffer)) return;
    CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
    if (!attachments || CFArrayGetCount(attachments) == 0) return;
    NSDictionary *att = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
    NSNumber *statusNum = att[SCStreamFrameInfoStatus];
    if (!statusNum || statusNum.integerValue != SCFrameStatusComplete) return;

    CVImageBufferRef pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer);
    if (!pixelBuffer) return;

    @autoreleasepool {
        CIImage *ciImage = [CIImage imageWithCVPixelBuffer:pixelBuffer];
        // 在 GPU 上以纯黑底合成，彻底杜绝透明像素/窗口圆角/缩放过渡在 JPEG 编码时变成刺眼白边
        CIImage *blackBg = [[CIImage imageWithColor:[CIColor blackColor]] imageByCroppingToRect:ciImage.extent];
        CIImage *opaqueImg = [ciImage imageByCompositingOverImage:blackBg];
        CGImageRef cgImg = [self.ciContext createCGImage:opaqueImg fromRect:ciImage.extent];
        if (!cgImg) return;

        NSMutableData *jpegData = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData(
            (__bridge CFMutableDataRef)jpegData,
            (__bridge CFStringRef)UTTypeJPEG.identifier,
            1,
            NULL
        );
        if (dest) {
            NSDictionary *opts = @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality: @(0.90)};
            CGImageDestinationAddImage(dest, cgImg, (__bridge CFDictionaryRef)opts);
            BOOL ok = CGImageDestinationFinalize(dest);
            CFRelease(dest);
            if (ok && jpegData.length > 0 && self.callback && !self.isStopping) {
                self.callback((const uint8_t *)jpegData.bytes, jpegData.length, self.callbackCtx);
            }
        }
        CGImageRelease(cgImg);
    }
}

@end

// ============================================================
// 1.5 原生防录入高亮录制红框窗口（NSWindowSharingNone：肉眼可见、绝不录进视频、完全鼠标穿透）
// ============================================================
@interface RecBorderOverlayView : NSView
@property (nonatomic, copy) NSString *labelText;
@end

@implementation RecBorderOverlayView
- (void)drawRect:(NSRect)dirtyRect {
    [[NSColor clearColor] setFill];
    NSRectFill(self.bounds);

    CGFloat labelH = 22.0;
    NSRect frameRect = NSMakeRect(2.0, 2.0, self.bounds.size.width - 4.0, self.bounds.size.height - labelH - 4.0);
    if (frameRect.size.width <= 10 || frameRect.size.height <= 10) return;

    NSBezierPath *border = [NSBezierPath bezierPathWithRoundedRect:frameRect xRadius:6.0 yRadius:6.0];
    [[NSColor colorWithCalibratedRed:0.96 green:0.25 blue:0.37 alpha:0.92] setStroke];
    border.lineWidth = 3.0;
    [border stroke];

    // 顶部角标：告知当前正在录制哪个窗口
    NSString *title = self.labelText.length > 0 ? self.labelText : @"正在录制区域";
    NSDictionary *attrs = @{
        NSFontAttributeName: [NSFont systemFontOfSize:11.0 weight:NSFontWeightSemibold],
        NSForegroundColorAttributeName: [NSColor whiteColor]
    };
    NSSize ts = [title sizeWithAttributes:attrs];
    CGFloat pillW = MIN(self.bounds.size.width - 12.0, ts.width + 24.0);
    NSRect pillRect = NSMakeRect(2.0, frameRect.origin.y + frameRect.size.height - 1.0, pillW, labelH);
    NSBezierPath *pill = [NSBezierPath bezierPathWithRoundedRect:pillRect xRadius:5.0 yRadius:5.0];
    [[NSColor colorWithCalibratedRed:0.94 green:0.24 blue:0.35 alpha:0.94] setFill];
    [pill fill];

    // 小白点 + 文本
    NSBezierPath *dot = [NSBezierPath bezierPathWithOvalInRect:NSMakeRect(pillRect.origin.x + 7.0, pillRect.origin.y + 7.5, 7.0, 7.0)];
    [[NSColor whiteColor] setFill];
    [dot fill];

    [title drawInRect:NSMakeRect(pillRect.origin.x + 18.0, pillRect.origin.y + 4.0, pillW - 22.0, 15.0) withAttributes:attrs];
}
@end

static NSWindow *gBorderWindow = nil;

static void hideRecBorderWindow(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (gBorderWindow) {
            [gBorderWindow orderOut:nil];
            gBorderWindow = nil;
        }
    });
}

/// 将 CoreGraphics 左上角坐标矩形转换为 AppKit 左下角坐标并展示防录入高亮红框
static void showRecBorderWindow(CGRect cgRect, NSString *labelText) {
    if (cgRect.size.width < 40 || cgRect.size.height < 40) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (gBorderWindow) {
            [gBorderWindow orderOut:nil];
            gBorderWindow = nil;
        }
        // 主显示器高度用于 CG -> AppKit 坐标翻转
        CGFloat primaryH = CGDisplayPixelsHigh(CGMainDisplayID());
        CGDisplayModeRef mode = CGDisplayCopyDisplayMode(CGMainDisplayID());
        if (mode) {
            primaryH = (CGFloat)CGDisplayModeGetHeight(mode);
            CGDisplayModeRelease(mode);
        } else if (NSScreen.screens.firstObject) {
            primaryH = NSScreen.screens.firstObject.frame.size.height;
        }

        CGFloat pad = 4.0;
        CGFloat labelH = 22.0;
        CGFloat nsX = cgRect.origin.x - pad;
        CGFloat nsY = primaryH - (cgRect.origin.y + cgRect.size.height) - pad;
        CGFloat winW = cgRect.size.width + pad * 2.0;
        CGFloat winH = cgRect.size.height + pad * 2.0 + labelH;

        NSWindow *win = [[NSWindow alloc]
            initWithContentRect:NSMakeRect(nsX, nsY, winW, winH)
                      styleMask:NSWindowStyleMaskBorderless
                        backing:NSBackingStoreBuffered
                          defer:NO];
        win.opaque = NO;
        win.backgroundColor = [NSColor clearColor];
        win.hasShadow = NO;
        win.ignoresMouseEvents = YES;
        win.level = NSStatusWindowLevel;
        win.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
        // 关键：禁止 ScreenCaptureKit 捕获该边框窗口，人眼可见但视频中 100% 隐形！
        win.sharingType = NSWindowSharingNone;

        RecBorderOverlayView *view = [[RecBorderOverlayView alloc] initWithFrame:NSMakeRect(0, 0, winW, winH)];
        view.labelText = labelText;
        win.contentView = view;
        [win orderFrontRegardless];
        gBorderWindow = win;
    });
}

// ============================================================
// 2. 进程内分轨录屏器（Screen + Camera + Mic + System Audio）
// ============================================================
@interface InProcRecorder : NSObject <SCStreamOutput, SCStreamDelegate, AVCaptureVideoDataOutputSampleBufferDelegate, AVCaptureAudioDataOutputSampleBufferDelegate>
@property (nonatomic, strong) NSURL *outputDir;
@property (nonatomic, copy) NSString *sourceType;
@property (nonatomic, assign) uint32_t sourceId;
@property (nonatomic, assign) NSInteger fps;
@property (nonatomic, assign) BOOL recordSysAudio;
@property (nonatomic, copy, nullable) NSString *micId;
@property (nonatomic, copy, nullable) NSString *camId;
@property (nonatomic, assign) double cropX;
@property (nonatomic, assign) double cropY;
@property (nonatomic, assign) double cropW;
@property (nonatomic, assign) double cropH;
@property (nonatomic, assign) BOOL showBorder;
@property (nonatomic, copy, nullable) NSString *borderLabel;
@property (nonatomic, assign) RecordEventCallback eventCallback;
@property (nonatomic, assign) void *eventCtx;

@property (nonatomic, strong, nullable) SCStream *scStream;
@property (nonatomic, strong, nullable) SCStream *sysAudioStream;
@property (nonatomic, strong, nullable) AVCaptureSession *captureSession;

@property (nonatomic, strong, nullable) AVAssetWriter *screenWriter;
@property (nonatomic, strong, nullable) AVAssetWriterInput *screenVideoInput;
@property (nonatomic, assign) BOOL screenStarted;

@property (nonatomic, strong, nullable) AVAssetWriter *sysAudioWriter;
@property (nonatomic, strong, nullable) AVAssetWriterInput *sysAudioInput;
@property (nonatomic, assign) BOOL sysAudioStarted;

@property (nonatomic, strong, nullable) AVAssetWriter *camWriter;
@property (nonatomic, strong, nullable) AVAssetWriterInput *camVideoInput;
@property (nonatomic, assign) BOOL camStarted;

@property (nonatomic, strong, nullable) AVAssetWriter *micWriter;
@property (nonatomic, strong, nullable) AVAssetWriterInput *micAudioInput;
@property (nonatomic, assign) BOOL micStarted;

@property (nonatomic, strong) dispatch_queue_t screenQueue;
@property (nonatomic, strong) dispatch_queue_t sysAudioQueue;
@property (nonatomic, strong) dispatch_queue_t avQueue;

@property (nonatomic, assign) BOOL isPaused;
@property (nonatomic, assign) BOOL isStopping;
@property (nonatomic, strong) NSDate *recordStartDate;
@property (nonatomic, strong) NSDate *lastLevelEmit;
@end

@implementation InProcRecorder

- (instancetype)initWithDir:(NSURL *)dir
                 sourceType:(NSString *)sourceType
                   sourceId:(uint32_t)sourceId
                        fps:(NSInteger)fps
                   sysAudio:(BOOL)sysAudio
                      micId:(nullable NSString *)micId
                      camId:(nullable NSString *)camId
                      cropX:(double)cropX
                      cropY:(double)cropY
                      cropW:(double)cropW
                      cropH:(double)cropH
                 showBorder:(BOOL)showBorder
                borderLabel:(nullable NSString *)borderLabel
                   callback:(RecordEventCallback)cb
                        ctx:(void *)ctx {
    if (self = [super init]) {
        _outputDir = dir;
        _sourceType = [sourceType copy];
        _sourceId = sourceId;
        _fps = MAX(15, MIN(60, fps));
        _recordSysAudio = sysAudio;
        _micId = [micId copy];
        _camId = [camId copy];
        _cropX = MAX(0.0, MIN(0.85, cropX));
        _cropY = MAX(0.0, MIN(0.85, cropY));
        _cropW = MAX(0.15, MIN(1.0 - _cropX, cropW));
        _cropH = MAX(0.15, MIN(1.0 - _cropY, cropH));
        _showBorder = showBorder;
        _borderLabel = [borderLabel copy];
        _eventCallback = cb;
        _eventCtx = ctx;
        _screenQueue = dispatch_queue_create("com.clipdesk.inproc.screen", DISPATCH_QUEUE_SERIAL);
        _sysAudioQueue = dispatch_queue_create("com.clipdesk.inproc.sysaudio", DISPATCH_QUEUE_SERIAL);
        _avQueue = dispatch_queue_create("com.clipdesk.inproc.av", DISPATCH_QUEUE_SERIAL);
        _lastLevelEmit = [NSDate distantPast];
    }
    return self;
}

- (NSURL *)screenFileURL { return [self.outputDir URLByAppendingPathComponent:@"screen.mp4"]; }
- (NSURL *)sysAudioFileURL { return [self.outputDir URLByAppendingPathComponent:@"system.m4a"]; }
- (NSURL *)camFileURL { return [self.outputDir URLByAppendingPathComponent:@"camera.mp4"]; }
- (NSURL *)micFileURL { return [self.outputDir URLByAppendingPathComponent:@"mic.m4a"]; }

- (void)emitEvent:(NSDictionary *)dict {
    if (!self.eventCallback || self.isStopping) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:0 error:nil];
    if (!data) return;
    NSString *s = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (s) self.eventCallback([s UTF8String], self.eventCtx);
}

- (BOOL)startSync:(NSError **)outError {
    if (![[NSFileManager defaultManager] createDirectoryAtURL:self.outputDir
                                  withIntermediateDirectories:YES
                                                   attributes:nil
                                                        error:outError]) {
        return NO;
    }

    __block SCShareableContent *content = nil;
    __block NSError *fetchErr = nil;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                               onScreenWindowsOnly:NO
                                                 completionHandler:^(SCShareableContent * _Nullable sc, NSError * _Nullable err) {
        content = sc;
        fetchErr = err;
        dispatch_semaphore_signal(sem);
    }];
    dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

    if (fetchErr || !content) {
        if (outError) *outError = fetchErr;
        return NO;
    }

    SCContentFilter *filter = nil;
    NSInteger fullPixelW = 1920;
    NSInteger fullPixelH = 1080;
    CGRect logicalSourceBounds = CGRectMake(0, 0, 1920, 1080);
    CGFloat sourceTopInset = 0.0;
    CGRect screenCGFrame = CGRectZero;
    BOOL canDrawBorder = NO;

    if ([self.sourceType isEqualToString:@"window"]) {
        SCWindow *targetWin = nil;
        for (SCWindow *w in content.windows) {
            if (w.windowID == self.sourceId) {
                targetWin = w;
                break;
            }
        }
        if (targetWin) {
            filter = [[SCContentFilter alloc] initWithDesktopIndependentWindow:targetWin];
            sourceTopInset = detectFullScreenTopInset(targetWin, content);
            CGFloat scale = filter.pointPixelScale > 0 ? (CGFloat)filter.pointPixelScale : 2.0;
            logicalSourceBounds = CGRectMake(0, 0, targetWin.frame.size.width, targetWin.frame.size.height);
            fullPixelW = MAX(320, (NSInteger)round(targetWin.frame.size.width * scale));
            fullPixelH = MAX(240, (NSInteger)round(targetWin.frame.size.height * scale));
            screenCGFrame = targetWin.frame;
            canDrawBorder = targetWin.isOnScreen;
        }
    }

    if (!filter) {
        SCDisplay *targetDisp = content.displays.firstObject;
        for (SCDisplay *d in content.displays) {
            if (d.displayID == self.sourceId) {
                targetDisp = d;
                break;
            }
        }
        if (!targetDisp) {
            if (outError) {
                *outError = [NSError errorWithDomain:@"ClipDesk" code:1 userInfo:@{NSLocalizedDescriptionKey: @"未找到可用的显示器或窗口"}];
            }
            return NO;
        }
        pid_t myPid = getpid();
        NSMutableArray<SCWindow *> *excluded = [NSMutableArray array];
        for (SCWindow *w in content.windows) {
            if (w.owningApplication.processID == myPid) {
                [excluded addObject:w];
            }
        }
        filter = [[SCContentFilter alloc] initWithDisplay:targetDisp excludingWindows:excluded];
        logicalSourceBounds = CGRectMake(0, 0, (CGFloat)targetDisp.width, (CGFloat)targetDisp.height);
        getDisplayPixelDimensions(targetDisp, &fullPixelW, &fullPixelH);
        screenCGFrame = targetDisp.frame;
        canDrawBorder = YES;
    }

    BOOL hasCrop = (self.cropX > 0.002 || self.cropY > 0.002 || self.cropW < 0.998 || self.cropH < 0.998);
    NSInteger width = MAX(320, (NSInteger)round((double)fullPixelW * self.cropW));
    NSInteger height = MAX(200, (NSInteger)round((double)fullPixelH * self.cropH));

    // 支持最高 4K (3840) Retina 原生像素采集，让终端和代码文字刀锋锐利
    if (width > 3840) {
        double ratio = 3840.0 / (double)width;
        width = 3840;
        height = (NSInteger)((double)height * ratio);
    }
    width -= (width % 2);
    height -= (height % 2);

    self.screenWriter = [[AVAssetWriter alloc] initWithURL:[self screenFileURL] fileType:AVFileTypeMPEG4 error:outError];
    if (!self.screenWriter) return NO;
    NSInteger targetBitrate = width >= 3000 ? 24000000 : (width >= 2000 ? 16000000 : 10000000);
    NSDictionary *vSettings = @{
        AVVideoCodecKey: AVVideoCodecTypeH264,
        AVVideoWidthKey: @(width),
        AVVideoHeightKey: @(height),
        AVVideoCompressionPropertiesKey: @{
            AVVideoAverageBitRateKey: @(targetBitrate),
            AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
            AVVideoExpectedSourceFrameRateKey: @(self.fps)
        }
    };
    self.screenVideoInput = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:vSettings];
    self.screenVideoInput.expectsMediaDataInRealTime = YES;
    if ([self.screenWriter canAddInput:self.screenVideoInput]) [self.screenWriter addInput:self.screenVideoInput];
    [self.screenWriter startWriting];

    if (self.recordSysAudio) {
        self.sysAudioWriter = [[AVAssetWriter alloc] initWithURL:[self sysAudioFileURL] fileType:AVFileTypeAppleM4A error:outError];
        if (self.sysAudioWriter) {
            AudioChannelLayout acl;
            memset(&acl, 0, sizeof(acl));
            acl.mChannelLayoutTag = kAudioChannelLayoutTag_Stereo;
            NSDictionary *aSettings = @{
                AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                AVSampleRateKey: @(48000),
                AVNumberOfChannelsKey: @(2),
                AVChannelLayoutKey: [NSData dataWithBytes:&acl length:sizeof(acl)],
                AVEncoderBitRateKey: @(192000)
            };
            self.sysAudioInput = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio outputSettings:aSettings];
            self.sysAudioInput.expectsMediaDataInRealTime = YES;
            if ([self.sysAudioWriter canAddInput:self.sysAudioInput]) [self.sysAudioWriter addInput:self.sysAudioInput];
            [self.sysAudioWriter startWriting];
        }
    }

    BOOL isWindowCapture = [self.sourceType isEqualToString:@"window"];
    SCStreamConfiguration *cfg = [[SCStreamConfiguration alloc] init];
    cfg.width = width;
    cfg.height = height;
    cfg.minimumFrameInterval = CMTimeMake(1, (int32_t)self.fps);
    cfg.pixelFormat = kCVPixelFormatType_32BGRA;
    cfg.showsCursor = YES;
    cfg.scalesToFit = YES;
    cfg.preservesAspectRatio = YES;
    cfg.captureResolution = SCCaptureResolutionBest;
    cfg.ignoreShadowsSingleWindow = YES;
    cfg.backgroundColor = CGColorGetConstantColor(kCGColorBlack);
    if (hasCrop || isWindowCapture) {
        cfg.sourceRect = CGRectMake(
            self.cropX * logicalSourceBounds.size.width,
            sourceTopInset + self.cropY * logicalSourceBounds.size.height,
            self.cropW * logicalSourceBounds.size.width,
            self.cropH * logicalSourceBounds.size.height
        );
    }
    // 全屏录制直接由主 SCStream 采集系统音频；单窗口录制则由独立全系统音频流采集，避免单窗口滤镜漏掉电脑播放的音频
    cfg.capturesAudio = (self.recordSysAudio && !isWindowCapture);
    cfg.sampleRate = 48000;
    cfg.channelCount = 2;

    if (self.showBorder && canDrawBorder && screenCGFrame.size.width > 40) {
        CGRect croppedCG = CGRectMake(
            screenCGFrame.origin.x + self.cropX * screenCGFrame.size.width,
            screenCGFrame.origin.y + self.cropY * screenCGFrame.size.height,
            self.cropW * screenCGFrame.size.width,
            self.cropH * screenCGFrame.size.height
        );
        showRecBorderWindow(croppedCG, self.borderLabel ?: @"正在录制区域");
    }

    self.scStream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:self];
    if (![self.scStream addStreamOutput:self type:SCStreamOutputTypeScreen sampleHandlerQueue:self.screenQueue error:outError]) {
        return NO;
    }
    if (self.recordSysAudio && !isWindowCapture) {
        [self.scStream addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:self.sysAudioQueue error:nil];
    }

    // 单窗口录制 + 开启系统音时，启动一条纯音频全局系统音采集流（仅收音频不收视频）
    if (self.recordSysAudio && isWindowCapture && content.displays.firstObject) {
        SCContentFilter *audioFilter = [[SCContentFilter alloc] initWithDisplay:content.displays.firstObject excludingWindows:@[]];
        SCStreamConfiguration *audioCfg = [[SCStreamConfiguration alloc] init];
        audioCfg.width = 2;
        audioCfg.height = 2;
        audioCfg.minimumFrameInterval = CMTimeMake(1, 1);
        audioCfg.capturesAudio = YES;
        audioCfg.sampleRate = 48000;
        audioCfg.channelCount = 2;
        SCStream *aStream = [[SCStream alloc] initWithFilter:audioFilter configuration:audioCfg delegate:self];
        if ([aStream addStreamOutput:self type:SCStreamOutputTypeAudio sampleHandlerQueue:self.sysAudioQueue error:nil]) {
            self.sysAudioStream = aStream;
        }
    }

    [self setupAVCapture];

    // 先启动摄像头/麦克风采集（若开启了麦克风但尚未授权则自动触发授权）
    if (self.captureSession) {
        [self.captureSession startRunning];
    }

    self.recordStartDate = [NSDate date];
    __block NSError *startErr = nil;
    dispatch_semaphore_t startSem = dispatch_semaphore_create(0);
    [self.scStream startCaptureWithCompletionHandler:^(NSError * _Nullable err) {
        startErr = err;
        dispatch_semaphore_signal(startSem);
    }];
    dispatch_semaphore_wait(startSem, DISPATCH_TIME_FOREVER);

    if (startErr) {
        [self.captureSession stopRunning];
        if (outError) *outError = startErr;
        return NO;
    }

    if (self.sysAudioStream) {
        dispatch_semaphore_t aSem = dispatch_semaphore_create(0);
        [self.sysAudioStream startCaptureWithCompletionHandler:^(NSError * _Nullable err) {
            dispatch_semaphore_signal(aSem);
        }];
        dispatch_semaphore_wait(aSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2 * NSEC_PER_SEC)));
    }

    return YES;
}

- (void)setupAVCapture {
    BOOL hasCam = (self.camId.length > 0);
    BOOL hasMic = (self.micId.length > 0);
    if (!hasCam && !hasMic) return;

    // 录制前若麦克风/摄像头处于未决定状态，自动弹窗向系统申请授权
    if (hasMic && [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] == AVAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t s = dispatch_semaphore_create(0);
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
            dispatch_semaphore_signal(s);
        }];
        dispatch_semaphore_wait(s, DISPATCH_TIME_FOREVER);
    }
    if (hasCam && [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo] == AVAuthorizationStatusNotDetermined) {
        dispatch_semaphore_t s = dispatch_semaphore_create(0);
        [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo completionHandler:^(BOOL granted) {
            dispatch_semaphore_signal(s);
        }];
        dispatch_semaphore_wait(s, DISPATCH_TIME_FOREVER);
    }

    AVCaptureSession *session = [[AVCaptureSession alloc] init];
    [session beginConfiguration];
    // 仅在包含摄像头视频输入时设置视频预设，纯麦克风采集不设视频 preset
    if (hasCam && [session canSetSessionPreset:AVCaptureSessionPreset1280x720]) {
        session.sessionPreset = AVCaptureSessionPreset1280x720;
    }

    if (hasCam) {
        AVCaptureDevice *camDev = [AVCaptureDevice deviceWithUniqueID:self.camId]
            ?: [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeVideo];
        AVCaptureDeviceInput *camIn = camDev ? [AVCaptureDeviceInput deviceInputWithDevice:camDev error:nil] : nil;
        if (camIn && [session canAddInput:camIn]) {
            [session addInput:camIn];
            AVCaptureVideoDataOutput *vOut = [[AVCaptureVideoDataOutput alloc] init];
            vOut.alwaysDiscardsLateVideoFrames = YES;
            [vOut setSampleBufferDelegate:self queue:self.avQueue];
            if ([session canAddOutput:vOut]) {
                [session addOutput:vOut];
                self.camWriter = [[AVAssetWriter alloc] initWithURL:[self camFileURL] fileType:AVFileTypeMPEG4 error:nil];
                if (self.camWriter) {
                    NSDictionary *cSettings = @{
                        AVVideoCodecKey: AVVideoCodecTypeH264,
                        AVVideoWidthKey: @(1280),
                        AVVideoHeightKey: @(720),
                        AVVideoCompressionPropertiesKey: @{AVVideoAverageBitRateKey: @(4000000)}
                    };
                    self.camVideoInput = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeVideo outputSettings:cSettings];
                    self.camVideoInput.expectsMediaDataInRealTime = YES;
                    if ([self.camWriter canAddInput:self.camVideoInput]) [self.camWriter addInput:self.camVideoInput];
                    [self.camWriter startWriting];
                }
            }
        }
    }

    if (hasMic) {
        AVCaptureDevice *micDev = [AVCaptureDevice deviceWithUniqueID:self.micId]
            ?: [AVCaptureDevice defaultDeviceWithMediaType:AVMediaTypeAudio];
        AVCaptureDeviceInput *micIn = micDev ? [AVCaptureDeviceInput deviceInputWithDevice:micDev error:nil] : nil;
        if (micIn && [session canAddInput:micIn]) {
            [session addInput:micIn];
            AVCaptureAudioDataOutput *aOut = [[AVCaptureAudioDataOutput alloc] init];
            // 显式统一为标准 48kHz 单声道 Float32 交错 PCM，兼容 3.5mm 耳机麦/蓝牙耳机/USB 麦克风
            aOut.audioSettings = @{
                AVFormatIDKey: @(kAudioFormatLinearPCM),
                AVSampleRateKey: @(48000),
                AVNumberOfChannelsKey: @(1),
                AVLinearPCMBitDepthKey: @(32),
                AVLinearPCMIsFloatKey: @(YES),
                AVLinearPCMIsBigEndianKey: @(NO),
                AVLinearPCMIsNonInterleaved: @(NO)
            };
            [aOut setSampleBufferDelegate:self queue:self.avQueue];
            if ([session canAddOutput:aOut]) {
                [session addOutput:aOut];
                self.micWriter = [[AVAssetWriter alloc] initWithURL:[self micFileURL] fileType:AVFileTypeAppleM4A error:nil];
                if (self.micWriter) {
                    AudioChannelLayout acl;
                    memset(&acl, 0, sizeof(acl));
                    acl.mChannelLayoutTag = kAudioChannelLayoutTag_Mono;
                    NSDictionary *mSettings = @{
                        AVFormatIDKey: @(kAudioFormatMPEG4AAC),
                        AVSampleRateKey: @(48000),
                        AVNumberOfChannelsKey: @(1),
                        AVChannelLayoutKey: [NSData dataWithBytes:&acl length:sizeof(acl)],
                        AVEncoderBitRateKey: @(128000)
                    };
                    self.micAudioInput = [AVAssetWriterInput assetWriterInputWithMediaType:AVMediaTypeAudio outputSettings:mSettings];
                    self.micAudioInput.expectsMediaDataInRealTime = YES;
                    if ([self.micWriter canAddInput:self.micAudioInput]) [self.micWriter addInput:self.micAudioInput];
                    [self.micWriter startWriting];
                }
            }
        }
    }

    [session commitConfiguration];
    self.captureSession = session;
}

- (NSDictionary *)stopSync {
    if (self.isStopping) return @{@"ok": @(NO), @"error": @"已在停止中"};
    self.isStopping = YES;
    hideRecBorderWindow();

    [self.captureSession stopRunning];
    if (self.sysAudioStream) {
        dispatch_semaphore_t aStop = dispatch_semaphore_create(0);
        [self.sysAudioStream stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
            dispatch_semaphore_signal(aStop);
        }];
        dispatch_semaphore_wait(aStop, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC)));
        self.sysAudioStream = nil;
    }
    if (self.scStream) {
        dispatch_semaphore_t stopSem = dispatch_semaphore_create(0);
        [self.scStream stopCaptureWithCompletionHandler:^(NSError * _Nullable err) {
            dispatch_semaphore_signal(stopSem);
        }];
        dispatch_semaphore_wait(stopSem, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(5 * NSEC_PER_SEC)));
        self.scStream = nil;
    }

    dispatch_group_t grp = dispatch_group_create();
    void (^finishWriter)(AVAssetWriter *, AVAssetWriterInput *, BOOL) = ^(AVAssetWriter *w, AVAssetWriterInput *inp, BOOL started) {
        if (!w) return;
        if (!started || w.status != AVAssetWriterStatusWriting) {
            [w cancelWriting];
            return;
        }
        [inp markAsFinished];
        dispatch_group_enter(grp);
        [w finishWritingWithCompletionHandler:^{
            dispatch_group_leave(grp);
        }];
    };

    dispatch_sync(self.screenQueue, ^{
        finishWriter(self.screenWriter, self.screenVideoInput, self.screenStarted);
    });
    dispatch_sync(self.sysAudioQueue, ^{
        finishWriter(self.sysAudioWriter, self.sysAudioInput, self.sysAudioStarted);
    });
    dispatch_sync(self.avQueue, ^{
        finishWriter(self.camWriter, self.camVideoInput, self.camStarted);
        finishWriter(self.micWriter, self.micAudioInput, self.micStarted);
    });

    dispatch_group_wait(grp, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)));

    NSFileManager *fm = [NSFileManager defaultManager];
    double dur = [[NSDate date] timeIntervalSinceDate:self.recordStartDate];
    NSDictionary *files = @{
        @"screen": [fm fileExistsAtPath:[self screenFileURL].path] ? [self screenFileURL].path : @"",
        @"camera": (self.camStarted && [fm fileExistsAtPath:[self camFileURL].path]) ? [self camFileURL].path : @"",
        @"mic": (self.micStarted && [fm fileExistsAtPath:[self micFileURL].path]) ? [self micFileURL].path : @"",
        @"sysAudio": (self.sysAudioStarted && [fm fileExistsAtPath:[self sysAudioFileURL].path]) ? [self sysAudioFileURL].path : @""
    };

    return @{
        @"ok": @(YES),
        @"duration": @(round(dur * 100.0) / 100.0),
        @"files": files
    };
}

- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer ofType:(SCStreamOutputType)type {
    if (self.isPaused || self.isStopping || !CMSampleBufferDataIsReady(sampleBuffer)) return;
    CMTime pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer);

    if (type == SCStreamOutputTypeScreen) {
        CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
        if (!attachments || CFArrayGetCount(attachments) == 0) return;
        NSDictionary *att = (__bridge NSDictionary *)CFArrayGetValueAtIndex(attachments, 0);
        NSNumber *statusNum = att[SCStreamFrameInfoStatus];
        if (!statusNum || statusNum.integerValue != SCFrameStatusComplete) return;

        if (!self.screenWriter || !self.screenVideoInput) return;
        if (!self.screenStarted) {
            [self.screenWriter startSessionAtSourceTime:pts];
            self.screenStarted = YES;
        }
        if (self.screenVideoInput.isReadyForMoreMediaData) {
            [self.screenVideoInput appendSampleBuffer:sampleBuffer];
        }
        if (self.micId.length == 0) {
            NSDate *now = [NSDate date];
            if ([now timeIntervalSinceDate:self.lastLevelEmit] >= 0.25) {
                self.lastLevelEmit = now;
                [self emitEvent:@{@"event": @"level", @"mic": @(0.0)}];
            }
        }
    } else if (type == SCStreamOutputTypeAudio) {
        if (!self.sysAudioWriter || !self.sysAudioInput) return;
        if (!self.sysAudioStarted) {
            [self.sysAudioWriter startSessionAtSourceTime:pts];
            self.sysAudioStarted = YES;
        }
        if (self.sysAudioInput.isReadyForMoreMediaData) {
            [self.sysAudioInput appendSampleBuffer:sampleBuffer];
        }
    }
}

- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)sampleBuffer fromConnection:(AVCaptureConnection *)connection {
    if (self.isPaused || self.isStopping || !CMSampleBufferDataIsReady(sampleBuffer)) return;
    CMTime pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer);

    if ([output isKindOfClass:[AVCaptureVideoDataOutput class]]) {
        if (!self.camWriter || !self.camVideoInput) return;
        if (!self.camStarted) {
            [self.camWriter startSessionAtSourceTime:pts];
            self.camStarted = YES;
        }
        if (self.camVideoInput.isReadyForMoreMediaData) {
            [self.camVideoInput appendSampleBuffer:sampleBuffer];
        }
    } else if ([output isKindOfClass:[AVCaptureAudioDataOutput class]]) {
        if (self.micWriter && self.micAudioInput) {
            if (!self.micStarted) {
                [self.micWriter startSessionAtSourceTime:pts];
                self.micStarted = YES;
            }
            if (self.micAudioInput.isReadyForMoreMediaData) {
                [self.micAudioInput appendSampleBuffer:sampleBuffer];
            }
        }
        NSDate *now = [NSDate date];
        if ([now timeIntervalSinceDate:self.lastLevelEmit] >= 0.14) {
            self.lastLevelEmit = now;
            double level = [self computeAudioLevel:sampleBuffer];
            [self emitEvent:@{@"event": @"level", @"mic": @(level)}];
        }
    }
}

- (double)computeAudioLevel:(CMSampleBufferRef)sampleBuffer {
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sampleBuffer);
    if (!block) return 0.0;
    size_t length = 0;
    char *ptr = NULL;
    if (CMBlockBufferGetDataPointer(block, 0, NULL, &length, &ptr) != kCMBlockBufferNoErr || !ptr || length < 4) {
        return 0.0;
    }
    const AudioStreamBasicDescription *asbd = CMAudioFormatDescriptionGetStreamBasicDescription(
        CMSampleBufferGetFormatDescription(sampleBuffer));
    BOOL isFloat = (asbd && (asbd->mFormatFlags & kAudioFormatFlagIsFloat));
    double sumSq = 0.0;
    size_t count = 0;

    if (isFloat) {
        size_t n = MIN(length / sizeof(float), 512);
        const float *f = (const float *)ptr;
        for (size_t i = 0; i < n; i++) {
            if (isfinite(f[i])) {
                sumSq += (double)f[i] * (double)f[i];
                count++;
            }
        }
    } else {
        size_t n = MIN(length / sizeof(int16_t), 512);
        const int16_t *s = (const int16_t *)ptr;
        for (size_t i = 0; i < n; i++) {
            double v = (double)s[i] / 32768.0;
            sumSq += v * v;
            count++;
        }
    }
    if (count == 0) return 0.0;
    double rms = sqrt(sumSq / (double)count);
    return MIN(1.0, MAX(0.0, rms * 4.5));
}

@end

// 全局单实例保护
static InProcPreviewStreamer *gPreview = nil;
static InProcRecorder *gRecorder = nil;

// ============================================================
// 3. C FFI 导出函数（供 Rust 主进程直接调用，权限 100% 归属 ClipDesk.app）
// ============================================================

char *clipdesk_check_permissions(bool request) {
    @autoreleasepool {
        BOOL screenOk = CGPreflightScreenCaptureAccess();
        if (!screenOk && request) {
            screenOk = CGRequestScreenCaptureAccess();
        }
        if (request) {
            if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo] == AVAuthorizationStatusNotDetermined) {
                dispatch_semaphore_t s = dispatch_semaphore_create(0);
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeVideo completionHandler:^(BOOL granted) {
                    dispatch_semaphore_signal(s);
                }];
                dispatch_semaphore_wait(s, DISPATCH_TIME_FOREVER);
            }
            if ([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio] == AVAuthorizationStatusNotDetermined) {
                dispatch_semaphore_t s = dispatch_semaphore_create(0);
                [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                    dispatch_semaphore_signal(s);
                }];
                dispatch_semaphore_wait(s, DISPATCH_TIME_FOREVER);
            }
        }
        return dupJSON(@{
            @"screenRecording": @(screenOk),
            @"camera": authStatusString([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeVideo]),
            @"microphone": authStatusString([AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio])
        });
    }
}

char *clipdesk_list_sources(void) {
    @autoreleasepool {
        __block SCShareableContent *content = nil;
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO
                                                   onScreenWindowsOnly:NO
                                                     completionHandler:^(SCShareableContent * _Nullable sc, NSError * _Nullable err) {
            content = sc;
            dispatch_semaphore_signal(sem);
        }];
        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);

        NSMutableArray *displays = [NSMutableArray array];
        NSMutableArray *fullScreenWins = [NSMutableArray array];
        NSMutableArray *onScreenWins = [NSMutableArray array];
        NSMutableArray *otherSpaceWins = [NSMutableArray array];
        pid_t myPid = getpid();

        if (content) {
            [content.displays enumerateObjectsUsingBlock:^(SCDisplay *d, NSUInteger idx, BOOL *stop) {
                NSInteger pw = 0, ph = 0;
                getDisplayPixelDimensions(d, &pw, &ph);
                NSString *name = (idx == 0)
                    ? [NSString stringWithFormat:@"主显示器 (%ld×%ld)", (long)pw, (long)ph]
                    : [NSString stringWithFormat:@"外接显示器 %lu (%ld×%ld)", (unsigned long)(idx + 1), (long)pw, (long)ph];
                [displays addObject:@{
                    @"id": @(d.displayID),
                    @"name": name,
                    @"width": @(pw),
                    @"height": @(ph)
                }];
            }];

            for (SCWindow *w in content.windows) {
                if (w.owningApplication.processID == myPid) continue;
                // 只保留普通应用主窗口层 (windowLayer == 0)
                if (w.windowLayer != 0) continue;
                NSString *appName = w.owningApplication.applicationName ?: @"";
                if (appName.length == 0 || w.frame.size.width < 240 || w.frame.size.height < 160) continue;
                if ([appName isEqualToString:@"Window Server"] ||
                    [appName isEqualToString:@"Control Center"] ||
                    [appName isEqualToString:@"Dock"] ||
                    [appName isEqualToString:@"程序坞"] ||
                    [appName isEqualToString:@"墙纸"] ||
                    [appName isEqualToString:@"Wallpaper"] ||
                    [appName isEqualToString:@"NotificationCenter"] ||
                    [appName isEqualToString:@"loginwindow"] ||
                    [appName isEqualToString:@"universalAccessAuthWarn"] ||
                    [appName containsString:@"LocalAuthentication"]) continue;

                NSString *rawTitle = [w.title stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]] ?: @"";

                BOOL isFullScreen = NO;
                for (SCDisplay *d in content.displays) {
                    CGRect df = d.frame;
                    BOOL matchFull = fabs(w.frame.size.width - df.size.width) <= 8.0 &&
                                     fabs(w.frame.size.height - df.size.height) <= 8.0;
                    // 兼容 Chrome / Edge / Safari 等“全屏显示工具栏”时内容窗顶部偏移（如 y=81, h=999 -> 81+999=1080）
                    BOOL matchFullWithToolbar = fabs(w.frame.origin.x - df.origin.x) <= 8.0 &&
                                                fabs(w.frame.size.width - df.size.width) <= 8.0 &&
                                                w.frame.origin.y >= df.origin.y &&
                                                w.frame.origin.y <= df.origin.y + 120.0 &&
                                                fabs((w.frame.origin.y + w.frame.size.height) - (df.origin.y + df.size.height)) <= 8.0;
                    if (matchFull || matchFullWithToolbar) {
                        isFullScreen = YES;
                        break;
                    }
                }

                // 过滤掉非全屏且非当前屏且无标题的 500×500 幽灵占位窗
                if (!w.isOnScreen && !isFullScreen && rawTitle.length == 0 &&
                    fabs(w.frame.size.width - 500.0) <= 2.0 &&
                    fabs(w.frame.size.height - 500.0) <= 2.0) continue;
                NSString *title = rawTitle.length > 0 ? rawTitle : appName;

                NSDictionary *item = @{
                    @"id": @(w.windowID),
                    @"title": title,
                    @"appName": appName,
                    @"width": @((NSInteger)w.frame.size.width),
                    @"height": @((NSInteger)w.frame.size.height),
                    @"isFullScreen": @(isFullScreen),
                    @"_pid": @(w.owningApplication.processID)
                };

                if (isFullScreen) {
                    [fullScreenWins addObject:item];
                } else if (w.isOnScreen) {
                    [onScreenWins addObject:item];
                } else {
                    [otherSpaceWins addObject:item];
                }
            }
        }

        // 严格过滤已关闭但被 App 滞留在 WindowServer 的离屏幽灵窗口（例如播放器关闭后仅隐藏的历史子窗）：
        // 1) 当 ClipDesk 处于普通桌面时（onScreenWins 非空），只展示「独立全屏 Space 窗口」+「当前桌面真实可见窗口」，彻底杜绝隐藏历史窗刷屏；
        // 2) 当 ClipDesk 自身处于独立全屏 Space 时（onScreenWins 为空），才从 otherSpaceWins 按进程去重兜底，每个 App 仅保留面积最大的 1 个主窗。
        NSMutableArray *windows = [NSMutableArray array];
        NSMutableSet<NSNumber *> *seenPids = [NSMutableSet set];
        for (NSDictionary *it in fullScreenWins) {
            [seenPids addObject:it[@"_pid"]];
            NSMutableDictionary *clean = [it mutableCopy];
            [clean removeObjectForKey:@"_pid"];
            [windows addObject:clean];
        }
        for (NSDictionary *it in onScreenWins) {
            [seenPids addObject:it[@"_pid"]];
            NSMutableDictionary *clean = [it mutableCopy];
            [clean removeObjectForKey:@"_pid"];
            [windows addObject:clean];
        }
        if (onScreenWins.count == 0 && otherSpaceWins.count > 0) {
            [otherSpaceWins sortUsingComparator:^NSComparisonResult(NSDictionary *a, NSDictionary *b) {
                NSInteger areaA = [a[@"width"] integerValue] * [a[@"height"] integerValue];
                NSInteger areaB = [b[@"width"] integerValue] * [b[@"height"] integerValue];
                if (areaA > areaB) return NSOrderedAscending;
                if (areaA < areaB) return NSOrderedDescending;
                // 同面积时优先保留更早创建的应用主窗口（避免选中关闭后滞留的历史子窗口）
                uint32_t idA = [a[@"id"] unsignedIntValue];
                uint32_t idB = [b[@"id"] unsignedIntValue];
                if (idA < idB) return NSOrderedAscending;
                if (idA > idB) return NSOrderedDescending;
                return NSOrderedSame;
            }];
            NSUInteger addedOther = 0;
            for (NSDictionary *it in otherSpaceWins) {
                NSNumber *pidNum = it[@"_pid"];
                if ([seenPids containsObject:pidNum]) continue;
                [seenPids addObject:pidNum];
                NSMutableDictionary *clean = [it mutableCopy];
                [clean removeObjectForKey:@"_pid"];
                [windows addObject:clean];
                if (++addedOther >= 15) break;
            }
        }

        AVCaptureDeviceDiscoverySession *camSess = [AVCaptureDeviceDiscoverySession
            discoverySessionWithDeviceTypes:@[AVCaptureDeviceTypeBuiltInWideAngleCamera, AVCaptureDeviceTypeExternal]
                                  mediaType:AVMediaTypeVideo
                                   position:AVCaptureDevicePositionUnspecified];
        NSMutableArray *cameras = [NSMutableArray array];
        for (AVCaptureDevice *dev in camSess.devices) {
            [cameras addObject:@{@"id": dev.uniqueID, @"name": dev.localizedName}];
        }

        AVCaptureDeviceDiscoverySession *micSess = [AVCaptureDeviceDiscoverySession
            discoverySessionWithDeviceTypes:@[AVCaptureDeviceTypeMicrophone, AVCaptureDeviceTypeExternal]
                                  mediaType:AVMediaTypeAudio
                                   position:AVCaptureDevicePositionUnspecified];
        NSMutableArray *mics = [NSMutableArray array];
        for (AVCaptureDevice *dev in micSess.devices) {
            [mics addObject:@{@"id": dev.uniqueID, @"name": dev.localizedName}];
        }

        return dupJSON(@{
            @"displays": displays,
            @"windows": windows,
            @"cameras": cameras,
            @"microphones": mics
        });
    }
}

void clipdesk_stop_preview(void) {
    @autoreleasepool {
        if (gPreview) {
            [gPreview stopSync];
            gPreview = nil;
        }
    }
}

char *clipdesk_start_preview(
    const char *source_type,
    uint32_t source_id,
    int32_t fps,
    int32_t max_width,
    PreviewFrameCallback cb,
    void *ctx
) {
    @autoreleasepool {
        clipdesk_stop_preview();
        NSString *sType = source_type ? [NSString stringWithUTF8String:source_type] : @"display";
        InProcPreviewStreamer *streamer = [[InProcPreviewStreamer alloc] initWithSourceType:sType
                                                                                   sourceId:source_id
                                                                                        fps:fps
                                                                                   maxWidth:max_width
                                                                                   callback:cb
                                                                                        ctx:ctx];
        NSError *err = nil;
        if (![streamer startSync:&err]) {
            return dupNSString(err.localizedDescription ?: @"启动预览失败");
        }
        gPreview = streamer;
        return NULL;
    }
}

char *clipdesk_start_recording(
    const char *output_dir,
    const char *source_type,
    uint32_t source_id,
    int32_t fps,
    bool sys_audio,
    const char *mic_id,
    const char *cam_id,
    double crop_x,
    double crop_y,
    double crop_w,
    double crop_h,
    bool show_border,
    const char *border_label,
    RecordEventCallback cb,
    void *ctx
) {
    @autoreleasepool {
        if (gRecorder) {
            return strdup("已有正在进行的录制任务");
        }
        clipdesk_stop_preview();
        NSString *dir = output_dir ? [NSString stringWithUTF8String:output_dir] : @"/tmp/clipdesk";
        NSString *sType = source_type ? [NSString stringWithUTF8String:source_type] : @"display";
        NSString *mic = (mic_id && strlen(mic_id) > 0) ? [NSString stringWithUTF8String:mic_id] : nil;
        NSString *cam = (cam_id && strlen(cam_id) > 0) ? [NSString stringWithUTF8String:cam_id] : nil;
        NSString *bLabel = (border_label && strlen(border_label) > 0) ? [NSString stringWithUTF8String:border_label] : nil;

        InProcRecorder *rec = [[InProcRecorder alloc] initWithDir:[NSURL fileURLWithPath:dir]
                                                       sourceType:sType
                                                         sourceId:source_id
                                                              fps:fps
                                                         sysAudio:sys_audio
                                                            micId:mic
                                                            camId:cam
                                                            cropX:crop_x
                                                            cropY:crop_y
                                                            cropW:crop_w
                                                            cropH:crop_h
                                                       showBorder:show_border
                                                      borderLabel:bLabel
                                                         callback:cb
                                                              ctx:ctx];
        NSError *err = nil;
        if (![rec startSync:&err]) {
            hideRecBorderWindow();
            return dupNSString(err.localizedDescription ?: @"启动录制失败，请检查屏幕录制权限");
        }
        gRecorder = rec;
        return NULL;
    }
}

/// 将指定文件或文件夹安全移入 macOS 废纸篓（支持恢复，防误删）
char *clipdesk_trash_item(const char *path_utf8) {
    @autoreleasepool {
        if (!path_utf8 || strlen(path_utf8) == 0) {
            return strdup("路径为空");
        }
        NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path_utf8]];
        NSError *err = nil;
        BOOL ok = [[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:nil error:&err];
        if (!ok) {
            return dupNSString(err.localizedDescription ?: @"移入废纸篓失败");
        }
        return NULL;
    }
}

void clipdesk_set_recording_paused(bool paused) {
    if (gRecorder) {
        gRecorder.isPaused = paused;
    }
}

char *clipdesk_stop_recording(void) {
    @autoreleasepool {
        if (!gRecorder) {
            return dupJSON(@{@"ok": @(NO), @"error": @"当前没有正在进行的录制"});
        }
        InProcRecorder *rec = gRecorder;
        gRecorder = nil;
        NSDictionary *result = [rec stopSync];
        return dupJSON(result);
    }
}

void clipdesk_free_string(char *ptr) {
    if (ptr) free(ptr);
}

// ============================================================
// 4. macOS 原生 CoreGraphics / AppKit 高清透明字幕 PNG 渲染器
//    支持 9 套风格预设 + 字号大小 + 底部高度微调，与前端 1:1 像素级对齐
// ============================================================
bool clipdesk_render_subtitle_png(
    const char *text_utf8,
    const char *style_key,
    const char *font_size_key,
    const char *bottom_pos_key,
    int32_t canvas_width,
    int32_t canvas_height,
    const char *output_png_path
) {
    if (!text_utf8 || !output_png_path || canvas_width <= 0 || canvas_height <= 0) {
        return false;
    }
    @autoreleasepool {
        NSString *text = [[NSString stringWithUTF8String:text_utf8]
            stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (text.length == 0) return false;

        NSString *style = style_key ? [NSString stringWithUTF8String:style_key] : @"matte";
        NSString *sizeKey = font_size_key ? [NSString stringWithUTF8String:font_size_key] : @"md";
        NSString *posKey = bottom_pos_key ? [NSString stringWithUTF8String:bottom_pos_key] : @"md";
        NSString *outPath = [NSString stringWithUTF8String:output_png_path];

        double scale = (double)canvas_height / 1080.0;
        double sizeMul = [sizeKey isEqualToString:@"sm"] ? 0.82 : ([sizeKey isEqualToString:@"lg"] ? 1.22 : 1.0);
        NSInteger stripW = canvas_width;
        NSInteger stripH = MAX(180, (NSInteger)round(360.0 * scale));

        NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
            initWithBitmapDataPlanes:NULL
                          pixelsWide:stripW
                          pixelsHigh:stripH
                       bitsPerSample:8
                     samplesPerPixel:4
                            hasAlpha:YES
                            isPlanar:NO
                      colorSpaceName:NSDeviceRGBColorSpace
                         bytesPerRow:0
                        bitsPerPixel:0];
        if (!rep) return false;
        rep.size = NSMakeSize((CGFloat)stripW, (CGFloat)stripH);

        NSGraphicsContext *gctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
        if (!gctx) return false;

        [NSGraphicsContext saveGraphicsState];
        [NSGraphicsContext setCurrentContext:gctx];

        [[NSColor clearColor] setFill];
        NSRectFill(NSMakeRect(0, 0, (CGFloat)stripW, (CGFloat)stripH));

        NSMutableParagraphStyle *para = [[NSMutableParagraphStyle alloc] init];
        para.alignment = NSTextAlignmentCenter;
        para.lineBreakMode = NSLineBreakByWordWrapping;
        para.lineSpacing = (CGFloat)(6.0 * scale);

        CGFloat baseFont = 44.0;
        NSFontWeight weight = NSFontWeightMedium;
        NSString *preferredFont = @"PingFangSC-Semibold";
        NSColor *textColor = [NSColor colorWithCalibratedRed:0.95 green:0.97 blue:0.99 alpha:1.0];
        NSShadow *shadow = [[NSShadow alloc] init];
        BOOL useShadow = NO;
        BOOL useBg = NO;
        BOOL fullWidthBar = NO;
        NSColor *bgColor = nil;
        NSColor *bgBorderColor = nil;
        CGFloat bgRadius = 12.0;
        BOOL useStroke = NO;
        NSColor *strokeColor = [NSColor blackColor];
        CGFloat strokeWidth = 7.0;
        CGFloat kern = 0.0;

        if ([style isEqualToString:@"douyin"]) {
            baseFont = 52.0;
            weight = NSFontWeightHeavy;
            textColor = [NSColor colorWithCalibratedRed:0.99 green:0.83 blue:0.30 alpha:1.0]; // #FCD34D
            useStroke = YES;
            strokeColor = [NSColor blackColor];
            strokeWidth = 7.5;
            useShadow = YES;
            shadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.92];
            shadow.shadowOffset = NSMakeSize(0, (CGFloat)(-3.0 * scale));
            shadow.shadowBlurRadius = (CGFloat)(6.0 * scale);
        } else if ([style isEqualToString:@"cinema"]) {
            baseFont = 46.0;
            weight = NSFontWeightSemibold;
            textColor = [NSColor whiteColor];
            kern = (CGFloat)(2.2 * scale);
            useShadow = YES;
            shadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.95];
            shadow.shadowOffset = NSMakeSize(0, (CGFloat)(-2.5 * scale));
            shadow.shadowBlurRadius = (CGFloat)(6.0 * scale);
        } else if ([style isEqualToString:@"variety"]) {
            baseFont = 50.0;
            weight = NSFontWeightHeavy;
            textColor = [NSColor whiteColor];
            useStroke = YES;
            strokeColor = [NSColor colorWithCalibratedRed:0.01 green:0.52 blue:0.78 alpha:1.0]; // #0284C7
            strokeWidth = 8.0;
            useShadow = YES;
            shadow.shadowColor = [NSColor colorWithCalibratedRed:0.06 green:0.09 blue:0.16 alpha:0.95];
            shadow.shadowOffset = NSMakeSize(0, (CGFloat)(-3.0 * scale));
            shadow.shadowBlurRadius = (CGFloat)(5.0 * scale);
        } else if ([style isEqualToString:@"yellowpill"]) {
            baseFont = 44.0;
            weight = NSFontWeightHeavy;
            textColor = [NSColor colorWithCalibratedRed:0.06 green:0.09 blue:0.16 alpha:1.0]; // #0F172A
            useBg = YES;
            bgColor = [NSColor colorWithCalibratedRed:0.98 green:0.80 blue:0.08 alpha:0.98]; // #FACC15
            bgRadius = 12.0;
        } else if ([style isEqualToString:@"cyber"]) {
            baseFont = 44.0;
            weight = NSFontWeightSemibold;
            textColor = [NSColor colorWithCalibratedRed:0.88 green:0.95 blue:1.0 alpha:1.0]; // #E0F2FE
            useBg = YES;
            bgColor = [NSColor colorWithCalibratedRed:0.05 green:0.45 blue:0.56 alpha:0.42];
            bgBorderColor = [NSColor colorWithCalibratedRed:0.22 green:0.74 blue:0.97 alpha:0.65];
            bgRadius = 14.0;
        } else if ([style isEqualToString:@"warm"]) {
            baseFont = 48.0;
            weight = NSFontWeightBold;
            textColor = [NSColor colorWithCalibratedRed:1.0 green:0.98 blue:0.92 alpha:1.0]; // #FFFBEB
            useStroke = YES;
            strokeColor = [NSColor colorWithCalibratedRed:0.71 green:0.33 blue:0.04 alpha:1.0]; // #B45309
            strokeWidth = 7.5;
            useShadow = YES;
            shadow.shadowColor = [NSColor colorWithCalibratedRed:0.27 green:0.10 blue:0.01 alpha:0.9];
            shadow.shadowOffset = NSMakeSize(0, (CGFloat)(-2.5 * scale));
            shadow.shadowBlurRadius = (CGFloat)(5.0 * scale);
        } else if ([style isEqualToString:@"clean"]) {
            baseFont = 42.0;
            weight = NSFontWeightRegular;
            preferredFont = @"PingFangSC-Regular";
            textColor = [NSColor colorWithCalibratedRed:0.97 green:0.98 blue:0.99 alpha:1.0];
            useShadow = YES;
            shadow.shadowColor = [NSColor colorWithCalibratedWhite:0.0 alpha:0.88];
            shadow.shadowOffset = NSMakeSize(0, (CGFloat)(-1.5 * scale));
            shadow.shadowBlurRadius = (CGFloat)(4.0 * scale);
        } else if ([style isEqualToString:@"letterbox"]) {
            baseFont = 42.0;
            weight = NSFontWeightMedium;
            preferredFont = @"PingFangSC-Medium";
            textColor = [NSColor colorWithCalibratedRed:0.97 green:0.98 blue:0.99 alpha:1.0];
            useBg = YES;
            fullWidthBar = YES;
            bgColor = [NSColor colorWithCalibratedRed:0.02 green:0.03 blue:0.05 alpha:0.84];
            bgBorderColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.10];
            bgRadius = 8.0;
        } else {
            // matte 极简磨砂（默认）
            baseFont = 42.0;
            weight = NSFontWeightMedium;
            preferredFont = @"PingFangSC-Medium";
            textColor = [NSColor colorWithCalibratedRed:0.95 green:0.97 blue:0.99 alpha:1.0];
            useBg = YES;
            bgColor = [NSColor colorWithCalibratedRed:0.05 green:0.06 blue:0.09 alpha:0.84];
            bgBorderColor = [NSColor colorWithCalibratedWhite:1.0 alpha:0.14];
            bgRadius = 12.0;
        }

        CGFloat fontSize = (CGFloat)(baseFont * sizeMul * scale);
        NSFont *font = [NSFont fontWithName:preferredFont size:fontSize]
            ?: [NSFont systemFontOfSize:fontSize weight:weight];

        CGFloat maxTextW = (CGFloat)stripW * 0.86;
        NSMutableDictionary *attrs = [@{
            NSFontAttributeName: font,
            NSForegroundColorAttributeName: textColor,
            NSParagraphStyleAttributeName: para
        } mutableCopy];
        if (useShadow) attrs[NSShadowAttributeName] = shadow;
        if (kern > 0.0) attrs[NSKernAttributeName] = @(kern);

        NSRect bounds = [text boundingRectWithSize:NSMakeSize(maxTextW, (CGFloat)stripH - 24.0)
                                           options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                                        attributes:attrs];
        CGFloat textW = ceil(bounds.size.width);
        CGFloat textH = ceil(bounds.size.height);
        CGFloat bottomMarginBase = [posKey isEqualToString:@"low"] ? 30.0 : ([posKey isEqualToString:@"high"] ? 132.0 : 72.0);
        CGFloat drawX = ((CGFloat)stripW - textW) / 2.0;
        CGFloat drawY = (CGFloat)(bottomMarginBase * scale);
        NSRect textRect = NSMakeRect(drawX, drawY, textW, textH);

        if (useBg && bgColor) {
            CGFloat padX = (CGFloat)(26.0 * scale);
            CGFloat padY = (CGFloat)(12.0 * scale);
            NSRect bgRect = fullWidthBar
                ? NSMakeRect((CGFloat)stripW * 0.05, textRect.origin.y - padY, (CGFloat)stripW * 0.90, textRect.size.height + padY * 2.0)
                : NSMakeRect(textRect.origin.x - padX, textRect.origin.y - padY, textRect.size.width + padX * 2.0, textRect.size.height + padY * 2.0);
            NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:bgRect
                                                                 xRadius:(CGFloat)(bgRadius * scale)
                                                                 yRadius:(CGFloat)(bgRadius * scale)];
            [bgColor setFill];
            [path fill];
            if (bgBorderColor) {
                [bgBorderColor setStroke];
                path.lineWidth = (CGFloat)(1.5 * scale);
                [path stroke];
            }
        }

        if (useStroke) {
            NSMutableDictionary *strokeAttrs = [attrs mutableCopy];
            strokeAttrs[NSStrokeColorAttributeName] = strokeColor;
            strokeAttrs[NSStrokeWidthAttributeName] = @(strokeWidth);
            [text drawWithRect:textRect
                       options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                    attributes:strokeAttrs];
        }

        [text drawWithRect:textRect
                   options:NSStringDrawingUsesLineFragmentOrigin | NSStringDrawingUsesFontLeading
                attributes:attrs];

        [NSGraphicsContext restoreGraphicsState];

        NSData *pngData = [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
        if (!pngData) return false;
        return [pngData writeToFile:outPath atomically:YES];
    }
}
