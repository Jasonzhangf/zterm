#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#include <stdint.h>

@interface CGVirtualDisplayMode : NSObject
@property(readonly, nonatomic) CGFloat refreshRate;
@property(readonly, nonatomic) NSUInteger width;
@property(readonly, nonatomic) NSUInteger height;
- (instancetype)initWithWidth:(NSUInteger)width
                       height:(NSUInteger)height
                  refreshRate:(CGFloat)refreshRate;
@end

@interface CGVirtualDisplaySettings : NSObject
@property(nonatomic) unsigned int hiDPI;
@property(strong, nonatomic) NSArray<CGVirtualDisplayMode *> *modes;
@end

@interface CGVirtualDisplayDescriptor : NSObject
@property(strong, nonatomic) dispatch_queue_t queue;
@property(strong, nonatomic) NSString *name;
@property(nonatomic) unsigned int maxPixelsWide;
@property(nonatomic) unsigned int maxPixelsHigh;
@property(nonatomic) CGSize sizeInMillimeters;
@property(nonatomic) unsigned int productID;
@property(nonatomic) unsigned int vendorID;
@property(nonatomic) unsigned int serialNum;
@property(copy, nonatomic) void (^terminationHandler)(id, id);
@end

@interface CGVirtualDisplay : NSObject
@property(readonly, nonatomic) CGDirectDisplayID displayID;
- (instancetype)initWithDescriptor:(CGVirtualDisplayDescriptor *)descriptor;
- (BOOL)applySettings:(CGVirtualDisplaySettings *)settings;
@end

void *zterm_vdisp_create(
    uint32_t width_px,
    uint32_t height_px,
    double ppi,
    int hi_dpi,
    uint32_t refresh_hz
) {
    @autoreleasepool {
        if (width_px < 320 || height_px < 240) {
            return NULL;
        }
        Class descCls = NSClassFromString(@"CGVirtualDisplayDescriptor");
        Class dispCls = NSClassFromString(@"CGVirtualDisplay");
        Class modeCls = NSClassFromString(@"CGVirtualDisplayMode");
        Class settCls = NSClassFromString(@"CGVirtualDisplaySettings");
        if (!descCls || !dispCls || !modeCls || !settCls) {
            return NULL;
        }

        double effectivePpi = ppi > 40.0 ? ppi : (hi_dpi ? 220.0 : 110.0);
        uint32_t scale = hi_dpi ? 2 : 1;
        uint32_t logicalW = (width_px / scale) & ~1u;
        uint32_t logicalH = (height_px / scale) & ~1u;
        if (logicalW < 320) logicalW = 320;
        if (logicalH < 240) logicalH = 240;
        uint32_t hz = refresh_hz >= 24 ? refresh_hz : 60;

        CGVirtualDisplayDescriptor *desc = [[descCls alloc] init];
        desc.queue = dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0);
        desc.name = @"ZTerm Virtual Stage";
        desc.maxPixelsWide = width_px;
        desc.maxPixelsHigh = height_px;
        desc.sizeInMillimeters = CGSizeMake(
            ((double)width_px / effectivePpi) * 25.4,
            ((double)height_px / effectivePpi) * 25.4
        );
        desc.vendorID = 0x5A54;  // "ZT"
        desc.productID = 0x0001;
        // WindowServer can retain a previous mode for a reused display identity.
        desc.serialNum = arc4random_uniform(UINT32_MAX - 1) + 1;

        CGDirectDisplayID prevMain = CGMainDisplayID();
        CGRect prevMainBounds = prevMain != 0 ? CGDisplayBounds(prevMain) : CGRectZero;

        CGVirtualDisplay *display = [[dispCls alloc] initWithDescriptor:desc];
        if (!display || display.displayID == 0) {
            return NULL;
        }

        CGVirtualDisplaySettings *settings = [[settCls alloc] init];
        settings.hiDPI = hi_dpi ? 1 : 0;
        CGVirtualDisplayMode *mode = [[modeCls alloc] initWithWidth:logicalW
                                                             height:logicalH
                                                        refreshRate:(CGFloat)hz];
        settings.modes = @[ mode ];
        if (![display applySettings:settings]) {
            return NULL;
        }

        // A descriptor can report the requested bounds before WindowServer has
        // attached the display. Un-mirror and place off main display so it never stays
        // in a mirror set or displaces prevMain.
        CGDirectDisplayID did = display.displayID;
        int configAttempts = 0;
        NSTimeInterval lastConfigAt = 0;
        const NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 4.0;
        do {
            if (CGDisplayIsOnline(did) == 1) {
                NSTimeInterval now = NSProcessInfo.processInfo.systemUptime;
                BOOL needsConfig = (CGDisplayIsInMirrorSet(did) != 0)
                    || (prevMain != 0 && prevMain != did && CGMainDisplayID() == did)
                    || (prevMain != 0 && prevMain != did && CGRectIntersectsRect(CGDisplayBounds(did), CGDisplayBounds(prevMain)));
                if (needsConfig && configAttempts < 3 && (configAttempts == 0 || (now - lastConfigAt) >= 0.4)) {
                    CGDisplayConfigRef cfg = NULL;
                    if (CGBeginDisplayConfiguration(&cfg) == kCGErrorSuccess && cfg != NULL) {
                        CGConfigureDisplayMirrorOfDisplay(cfg, did, kCGNullDirectDisplay);
                        CGDirectDisplayID online[16];
                        uint32_t onlineCount = 0;
                        double maxRightX = prevMain != 0 ? CGRectGetMaxX(prevMainBounds) : 0.0;
                        if (CGGetOnlineDisplayList(16, online, &onlineCount) == kCGErrorSuccess) {
                            for (uint32_t i = 0; i < onlineCount; i++) {
                                if (online[i] != did) {
                                    if (CGDisplayIsInMirrorSet(online[i]) != 0
                                        && (online[i] == prevMain || CGDisplayMirrorsDisplay(online[i]) == did)) {
                                        CGConfigureDisplayMirrorOfDisplay(cfg, online[i], kCGNullDirectDisplay);
                                    }
                                    double rightX = CGRectGetMaxX(CGDisplayBounds(online[i]));
                                    if (rightX > maxRightX) {
                                        maxRightX = rightX;
                                    }
                                }
                            }
                        }
                        if (prevMain != 0 && prevMain != did) {
                            CGConfigureDisplayOrigin(cfg, prevMain, 0, 0);
                        }
                        CGConfigureDisplayOrigin(cfg, did, (int32_t)ceil(maxRightX), 0);
                        CGCompleteDisplayConfiguration(cfg, kCGConfigureForSession);
                        configAttempts++;
                        lastConfigAt = now;
                    }
                }
                CGDirectDisplayID main = CGMainDisplayID();
                CGRect frame = CGDisplayBounds(did);
                if ((prevMain == 0 || did != main)
                    && CGDisplayIsOnline(did) == 1
                    && CGDisplayIsActive(did) == 1
                    && CGDisplayIsInMirrorSet(did) == 0
                    && fabs(frame.size.width - (double)logicalW) <= 2.0
                    && fabs(frame.size.height - (double)logicalH) <= 2.0
                    && (prevMain == 0 || !CGRectIntersectsRect(frame, CGDisplayBounds(main)))) {
                    return (void *)CFBridgingRetain(display);
                }
            }
            [NSThread sleepForTimeInterval:0.04];
        } while (NSProcessInfo.processInfo.systemUptime < deadline);
        CGRect lastFrame = CGDisplayBounds(did);
        NSLog(@"[zterm-vdisp] timeout did=%u main=%u prevMain=%u attempts=%d online=%d active=%d mirror=%d frame=(%.1f,%.1f,%.1f,%.1f) logical=%ux%u",
              did, CGMainDisplayID(), prevMain, configAttempts, CGDisplayIsOnline(did), CGDisplayIsActive(did), CGDisplayIsInMirrorSet(did),
              lastFrame.origin.x, lastFrame.origin.y, lastFrame.size.width, lastFrame.size.height, logicalW, logicalH);
        return NULL;
    }
}

uint32_t zterm_vdisp_display_id(void *handle) {
    if (!handle) return 0;
    @autoreleasepool {
        CGVirtualDisplay *display = (__bridge CGVirtualDisplay *)handle;
        return (uint32_t)display.displayID;
    }
}

int zterm_vdisp_bounds(void *handle, double *out_x, double *out_y, double *out_w, double *out_h) {
    if (!handle) return 0;
    @autoreleasepool {
        CGVirtualDisplay *display = (__bridge CGVirtualDisplay *)handle;
        CGDirectDisplayID did = display.displayID;
        if (did == 0) return 0;
        CGRect bounds = CGDisplayBounds(did);
        if (bounds.size.width < 100.0 || bounds.size.height < 100.0) {
            return 0;
        }
        if (out_x) *out_x = bounds.origin.x;
        if (out_y) *out_y = bounds.origin.y;
        if (out_w) *out_w = bounds.size.width;
        if (out_h) *out_h = bounds.size.height;
        return 1;
    }
}

void zterm_vdisp_destroy(void *handle) {
    if (!handle) return;
    @autoreleasepool {
        id obj = CFBridgingRelease(handle);
        (void)obj;
    }
}
