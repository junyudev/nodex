// Loaded into a test app whose windows nobody sees. Clicks pass through such a window, yet macOS goes
// on telling it where the pointer of the person at this computer is: a menu would lose its hover, and
// a drag that the test is making would end half way, since that pointer holds no button. The pointer
// that a test moves never comes through AppKit.
#import <AppKit/AppKit.h>

// The one symbol Node looks for in a module. This module offers JavaScript nothing.
extern "C" __attribute__((visibility("default"))) void *napi_register_module_v1(void *,
                                                                               void *exports) {
  const NSEventMask pointer = NSEventMaskMouseMoved | NSEventMaskMouseEntered |
                              NSEventMaskMouseExited | NSEventMaskCursorUpdate;
  [NSEvent addLocalMonitorForEventsMatchingMask:pointer
                                        handler:^NSEvent *(NSEvent *) {
                                          return nil;
                                        }];
  return exports;
}
