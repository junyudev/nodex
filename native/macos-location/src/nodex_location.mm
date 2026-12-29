#include <node_api.h>
#include <utility>
#include <vector>
#import <CoreLocation/CoreLocation.h>
#import <Foundation/Foundation.h>

/** What macOS says about this app and its person's location. */
@interface NodexLocationAuthority : NSObject <CLLocationManagerDelegate>
@property(nonatomic, readonly) CLAuthorizationStatus status;
/** Called whenever its person has answered, or changes the answer in System Settings. */
@property(nonatomic, copy) void (^answered)(void);
- (void)request;
@end

@implementation NodexLocationAuthority {
  CLLocationManager *_manager;
}

- (instancetype)init {
  if ((self = [super init])) {
    _manager = [[CLLocationManager alloc] init];
    // A read waits for the location daemon, about 10 ms, so the delegate keeps this current.
    _status = _manager.authorizationStatus;
    _manager.delegate = self;
  }
  return self;
}

- (void)request {
  [_manager requestWhenInUseAuthorization];
}

- (void)locationManagerDidChangeAuthorization:(CLLocationManager *)manager {
  _status = manager.authorizationStatus;
  if (_status != kCLAuthorizationStatusNotDetermined && self.answered) self.answered();
}
@end

namespace {
// Everything here runs on Electron's main thread: it made the manager, so it hears from it.
struct Location {
  NodexLocationAuthority *authority = [[NodexLocationAuthority alloc] init];
  napi_threadsafe_function settle = nullptr;
  std::vector<napi_deferred> waiting;
};

Location *Get(napi_env env) {
  void *data = nullptr;
  napi_get_instance_data(env, &data);
  return static_cast<Location *>(data);
}

const char *Name(CLAuthorizationStatus status) {
  switch (status) {
    case kCLAuthorizationStatusNotDetermined: return "not-determined";
    case kCLAuthorizationStatusRestricted: return "restricted";
    case kCLAuthorizationStatusDenied: return "denied";
    // The one authorization macOS gives, and the one Chromium takes for a yes there.
    case kCLAuthorizationStatusAuthorizedAlways: return "granted";
  }
  return "denied";
}

napi_value AuthorizationStatus(napi_env env, napi_callback_info) {
  napi_value status;
  if (napi_create_string_utf8(env, Name(Get(env)->authority.status), NAPI_AUTO_LENGTH, &status) != napi_ok) {
    napi_throw_error(env, nullptr, "Unable to read location authorization");
    return nullptr;
  }
  return status;
}

napi_value RequestAuthorization(napi_env env, napi_callback_info) {
  Location *location = Get(env);
  napi_deferred deferred;
  napi_value promise, undefined;
  if (napi_create_promise(env, &deferred, &promise) != napi_ok || napi_get_undefined(env, &undefined) != napi_ok) {
    napi_throw_error(env, nullptr, "Unable to request location authorization");
    return nullptr;
  }
  if (location->authority.status != kCLAuthorizationStatusNotDetermined) {
    napi_resolve_deferred(env, deferred, undefined);
    return promise;
  }
  // macOS ignores an app that does not say what it uses the location for, and never answers it.
  if ([NSBundle.mainBundle objectForInfoDictionaryKey:@"NSLocationUsageDescription"] == nil) {
    napi_value message, error;
    napi_create_string_utf8(env, "This app does not say what it uses the location for, so macOS cannot ask", NAPI_AUTO_LENGTH, &message);
    napi_create_error(env, nullptr, message, &error);
    napi_reject_deferred(env, deferred, error);
    return promise;
  }
  location->waiting.push_back(deferred);
  [location->authority request];
  return promise;
}

void Settle(napi_env env, napi_value, void *context, void *) {
  if (env == nullptr) return;
  napi_value undefined;
  if (napi_get_undefined(env, &undefined) != napi_ok) return;
  for (napi_deferred deferred : std::exchange(static_cast<Location *>(context)->waiting, {}))
    napi_resolve_deferred(env, deferred, undefined);
}

napi_value Init(napi_env env, napi_value exports) {
  auto *location = new Location();
  if (napi_set_instance_data(env, location, [](napi_env, void *data, void *) { delete static_cast<Location *>(data); }, nullptr) != napi_ok) {
    delete location;
    napi_throw_error(env, nullptr, "Unable to own location authorization");
    return nullptr;
  }
  napi_value name;
  napi_property_descriptor properties[] = {
    {"authorizationStatus", nullptr, AuthorizationStatus, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"requestAuthorization", nullptr, RequestAuthorization, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_create_string_utf8(env, "nodex-location-authorization", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_threadsafe_function(env, nullptr, nullptr, name, 0, 1, nullptr, nullptr, location, Settle, &location->settle) != napi_ok ||
      // A question that is still open must not keep Electron alive.
      napi_unref_threadsafe_function(env, location->settle) != napi_ok ||
      // Runs before Node closes that function, so an answer that comes during teardown reaches nobody.
      napi_add_env_cleanup_hook(env, [](void *data) { static_cast<Location *>(data)->authority.answered = nil; }, location) != napi_ok ||
      napi_define_properties(env, exports, 2, properties) != napi_ok) {
    napi_throw_error(env, nullptr, "Unable to initialize location authorization");
    return nullptr;
  }
  const napi_threadsafe_function settle = location->settle;
  location->authority.answered = ^{ napi_call_threadsafe_function(settle, nullptr, napi_tsfn_nonblocking); };
  return exports;
}
} // namespace

NAPI_MODULE(nodex_location, Init)
