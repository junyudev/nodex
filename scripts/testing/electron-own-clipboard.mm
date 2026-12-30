// Loaded into a test app's Main process before the app itself. From then on, what AppKit calls the
// general pasteboard is the app's own: Electron, Chromium and Nodex's native module copy and paste
// as they always do, and what the person at this computer has copied stays.
#import <AppKit/AppKit.h>
#import <objc/runtime.h>

// The one symbol Node looks for in a module. This module offers JavaScript nothing.
extern "C" __attribute__((visibility("default"))) void *napi_register_module_v1(void *,
                                                                               void *exports) {
  static NSPasteboard *own =
      [NSPasteboard pasteboardWithName:[NSString stringWithFormat:@"nodex-test-%d", getpid()]];
  [own clearContents];
  method_setImplementation(class_getClassMethod(NSPasteboard.class, @selector(generalPasteboard)),
                           imp_implementationWithBlock(^NSPasteboard *(id) {
                             return own;
                           }));
  atexit_b(^{
    [own releaseGlobally];
  });
  return exports;
}
