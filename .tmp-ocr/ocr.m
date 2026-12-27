#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <AppKit/AppKit.h>

int main(int argc, const char * argv[]) {
  @autoreleasepool {
    NSString *path = [NSString stringWithUTF8String:argv[1]];
    NSImage *img = [[NSImage alloc] initWithContentsOfFile:path];
    CGImageRef cg = [img CGImageForProposedRect:NULL context:nil hints:nil];
    if (!cg) { NSLog(@"cannot load"); return 1; }
    VNRecognizeTextRequest *req = [[VNRecognizeTextRequest alloc] initWithCompletionHandler:^(VNRequest *r, NSError *e) {
      for (VNRecognizedTextObservation *o in r.results) {
        VNRecognizedText *t = [o topCandidates:1].firstObject;
        CGRect b = o.boundingBox;
        printf("[%.3f,%.3f,%.3f,%.3f] %s\n", b.origin.x, b.origin.y, b.size.width, b.size.height, t.string.UTF8String);
      }
    }];
    req.recognitionLanguages = @[@"zh-Hans", @"en-US"];
    req.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
    VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:cg options:@{}];
    [handler performRequests:@[req] error:nil];
    printf("size %zu %zu\n", CGImageGetWidth(cg), CGImageGetHeight(cg));
  }
  return 0;
}
