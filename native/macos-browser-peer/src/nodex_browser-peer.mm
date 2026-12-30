#include <node_api.h>
#include <bsm/libbsm.h>
#include <libproc.h>
#include <sys/socket.h>
#include <sys/un.h>
#import <AppKit/AppKit.h>
#import <Security/Security.h>
#import <Security/SecTask.h>

namespace {

bool ProcessInfo(pid_t pid, proc_bsdinfo &info) {
  return pid > 1 && proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info)) == sizeof(info);
}

// macOS gives the id of a process that ended to a new one. Together with the time it started,
// an id names one process only.
double StartedAt(const proc_bsdinfo &info) {
  return static_cast<double>(info.pbi_start_tvsec) * 1e6 +
         static_cast<double>(info.pbi_start_tvusec);
}

bool SameProcess(const proc_bsdinfo &first, const proc_bsdinfo &second) {
  return first.pbi_pid == second.pbi_pid && first.pbi_ppid == second.pbi_ppid &&
         StartedAt(first) == StartedAt(second);
}

NSString *ExecutablePath(pid_t pid) {
  char name[PROC_PIDPATHINFO_MAXSIZE];
  if (proc_pidpath(pid, name, sizeof(name)) <= 0) return nil;
  return [[NSFileManager defaultManager] stringWithFileSystemRepresentation:name length:strlen(name)];
}

NSDictionary *CopySigningInfo(SecCodeRef code) {
  CFDictionaryRef info = nullptr;
  if (SecCodeCopySigningInformation(code, kSecCSSigningInformation, &info) != errSecSuccess ||
      !info) {
    return nil;
  }
  NSDictionary *signature = CFBridgingRelease(info);
  NSString *signingIdentifier = signature[(__bridge NSString *)kSecCodeInfoIdentifier];
  NSString *teamId = signature[(__bridge NSString *)kSecCodeInfoTeamIdentifier];
  if (![signingIdentifier isKindOfClass:NSString.class] || !signingIdentifier.length ||
      ![teamId isKindOfClass:NSString.class] || !teamId.length) {
    return nil;
  }
  return @{@"teamId": teamId, @"signingIdentifier": signingIdentifier};
}

NSDictionary *CopyAppleGenericSigningInfo(SecCodeRef code) {
  if (!code) return nil;
  SecRequirementRef appleSigned = nullptr;
  if (SecRequirementCreateWithString(CFSTR("anchor apple generic"), kSecCSDefaultFlags,
                                     &appleSigned) != errSecSuccess) {
    return nil;
  }
  const OSStatus status = SecCodeCheckValidity(code, kSecCSDefaultFlags, appleSigned);
  CFRelease(appleSigned);
  if (status != errSecSuccess) return nil;

  return CopySigningInfo(code);
}

NSDictionary *CopyPidSigningInfo(pid_t pid) {
  SecCodeRef code = nullptr;
  if (SecCodeCopyGuestWithAttributes(nullptr, (__bridge CFDictionaryRef)@{
        (__bridge NSString *)kSecGuestAttributePid: @(pid)
      }, kSecCSDefaultFlags, &code) != errSecSuccess) {
    return nil;
  }
  NSDictionary *signing = CopyAppleGenericSigningInfo(code);
  CFRelease(code);
  return signing;
}

NSDictionary *BrowserAncestorIdentity(pid_t peerPid, const proc_bsdinfo &connection) {
  pid_t ancestorPid = static_cast<pid_t>(connection.pbi_ppid);
  NSString *application = nil;
  proc_bsdinfo chain[4]{};

  // Chromium can launch through a helper inside its app. Follow only that app's process chain.
  for (int depth = 0; depth < 4; ++depth) {
    proc_bsdinfo ancestor{};
    if (!ProcessInfo(ancestorPid, ancestor) || ancestor.pbi_uid != connection.pbi_uid) return nil;
    chain[depth] = ancestor;
    NSString *executable = ExecutablePath(ancestorPid);
    if (!executable) return nil;
    NSRange boundary = [executable rangeOfString:@".app/Contents/"];
    if (boundary.location == NSNotFound) return nil;
    NSString *bundlePath = [executable substringToIndex:boundary.location + 4];
    if (application && ![application isEqualToString:bundlePath]) return nil;
    application = bundlePath;
    NSBundle *bundle = [NSBundle bundleWithPath:bundlePath];
    if (![bundle.executablePath isEqualToString:executable]) {
      ancestorPid = static_cast<pid_t>(ancestor.pbi_ppid);
      continue;
    }

    NSDictionary *signing = CopyPidSigningInfo(ancestorPid);
    if (!signing) return nil;
    NSString *bundleId = signing[@"signingIdentifier"];
    NSString *teamId = signing[@"teamId"];
    proc_bsdinfo currentPeer{};
    if (![bundleId isEqualToString:bundle.bundleIdentifier] ||
        !ProcessInfo(peerPid, currentPeer) || !SameProcess(connection, currentPeer)) {
      return nil;
    }
    for (int index = 0; index <= depth; ++index) {
      proc_bsdinfo current{};
      if (!ProcessInfo(chain[index].pbi_pid, current) || !SameProcess(chain[index], current)) {
        return nil;
      }
    }

    NSString *iconName = [bundle objectForInfoDictionaryKey:@"CFBundleIconFile"];
    NSString *iconPath = [iconName isKindOfClass:NSString.class]
        ? [bundle pathForResource:iconName.stringByDeletingPathExtension ofType:@"icns"] : nil;
    return @{@"bundleId": bundleId, @"teamId": teamId, @"iconPath": iconPath ?: @""};
  }
  return nil;
}

bool ReadPeerAuditToken(int fd, audit_token_t &token) {
  socklen_t size = sizeof(token);
  return getsockopt(fd, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0 && size == sizeof(token);
}

SecCodeRef CopyAuditTokenCode(const audit_token_t &token) {
  NSData *audit = [NSData dataWithBytes:&token length:sizeof(token)];
  SecCodeRef peer = nullptr;
  if (SecCodeCopyGuestWithAttributes(nullptr, (__bridge CFDictionaryRef)@{
        (__bridge NSString *)kSecGuestAttributeAudit: audit
      }, kSecCSDefaultFlags, &peer) != errSecSuccess) return nullptr;
  return peer;
}

NSDictionary *PeerIdentity(int fd) {
  audit_token_t token{};
  if (!ReadPeerAuditToken(fd, token)) return nil;
  SecCodeRef peer = CopyAuditTokenCode(token);
  if (!peer) return nil;
  NSDictionary *signing = CopyAppleGenericSigningInfo(peer);
  CFRelease(peer);
  return signing;
}

NSDictionary *BrowserIdentity(int fd) {
  audit_token_t token{};
  if (!ReadPeerAuditToken(fd, token)) return nil;

  SecCodeRef peer = CopyAuditTokenCode(token);
  if (!peer) return nil;
  CFRelease(peer);

  const pid_t peerPid = audit_token_to_pid(token);
  proc_bsdinfo connection{};
  if (!ProcessInfo(peerPid, connection)) return nil;

  NSDictionary *browser = BrowserAncestorIdentity(peerPid, connection);
  if (!browser) return nil;

  SecCodeRef currentCode = CopyAuditTokenCode(token);
  if (!currentCode) return nil;
  CFRelease(currentCode);
  return browser;
}

napi_value CreateStringDictionary(napi_env env, NSDictionary *dictionary) {
  napi_value object;
  if (napi_create_object(env, &object) != napi_ok) return nullptr;
  for (NSString *key in dictionary) {
    napi_value value;
    if (napi_create_string_utf8(env, [dictionary[key] UTF8String], NAPI_AUTO_LENGTH, &value) !=
            napi_ok ||
        napi_set_named_property(env, object, key.UTF8String, value) != napi_ok) return nullptr;
  }
  return object;
}

template <NSDictionary *(*ReadIdentity)(int)>
napi_value ReadSocketIdentity(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    napi_value result;
    napi_get_null(env, &result);
    size_t argc = 1;
    napi_value argv[1];
    int32_t fd;
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc != 1 ||
        napi_get_value_int32(env, argv[0], &fd) != napi_ok || fd < 0) return result;
    NSDictionary *identity = ReadIdentity(fd);
    return identity ? CreateStringDictionary(env, identity) : result;
  }
}

NSString *ReadIdentifier(napi_env env, napi_value value, size_t maxLength = 1024) {
  char buffer[1025];
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok ||
      length == 0 || length > maxLength || length >= sizeof(buffer) ||
      napi_get_value_string_utf8(env, value, buffer, sizeof(buffer), &length) != napi_ok ||
      strlen(buffer) != length) return nil;
  return [NSString stringWithUTF8String:buffer];
}

napi_value CreateProcess(napi_env env, const proc_bsdinfo &info) {
  napi_value process, pid, startedAt;
  if (napi_create_object(env, &process) != napi_ok ||
      napi_create_uint32(env, info.pbi_pid, &pid) != napi_ok ||
      napi_create_double(env, StartedAt(info), &startedAt) != napi_ok ||
      napi_set_named_property(env, process, "pid", pid) != napi_ok ||
      napi_set_named_property(env, process, "startedAt", startedAt) != napi_ok) return nullptr;
  return process;
}

// The peer's process if it carries the expected signature, false for any other program and null
// for one that cannot be read.
napi_value VerifyPeerProcess(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 3;
    napi_value argv[3], result;
    napi_get_null(env, &result);
    int32_t fd;
    audit_token_t token{};
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc != 3 ||
        napi_get_value_int32(env, argv[0], &fd) != napi_ok || fd < 0 ||
        !ReadPeerAuditToken(fd, token)) return result;
    NSString *identifier = ReadIdentifier(env, argv[1]);
    NSString *teamId = ReadIdentifier(env, argv[2]);
    if (!identifier || !teamId) return result;

    // The kernel can rule out unrelated apps without opening their bundles.
    SecTaskRef task = SecTaskCreateWithAuditToken(nullptr, token);
    if (!task) return result;
    NSString *claimedId = CFBridgingRelease(SecTaskCopySigningIdentifier(task, nullptr));
    CFRelease(task);
    if (!claimedId) return result;
    if (![claimedId isEqualToString:identifier]) {
      napi_get_boolean(env, false, &result);
      return result;
    }

    // Unvalidated metadata can only exclude a peer. Re-read both fields after validation.
    SecCodeRef peer = CopyAuditTokenCode(token);
    if (!peer) return result;
    NSDictionary *expected = @{@"signingIdentifier": identifier, @"teamId": teamId};
    NSDictionary *claims = CopySigningInfo(peer);
    if ([claims isEqualToDictionary:expected]) {
      NSDictionary *validated = CopyAppleGenericSigningInfo(peer);
      proc_bsdinfo process{};
      if (validated && ![validated isEqualToDictionary:expected]) {
        napi_get_boolean(env, false, &result);
      } else if (validated && ProcessInfo(audit_token_to_pid(token), process)) {
        result = CreateProcess(env, process);
      }
    } else if (claims) {
      napi_get_boolean(env, false, &result);
    }
    CFRelease(peer);
    return result;
  }
}

napi_value IsProcessRunning(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], result;
  int32_t pid;
  double startedAt;
  proc_bsdinfo process{};
  const bool running = napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) == napi_ok &&
      argc == 2 && napi_get_value_int32(env, argv[0], &pid) == napi_ok &&
      napi_get_value_double(env, argv[1], &startedAt) == napi_ok &&
      ProcessInfo(pid, process) && StartedAt(process) == startedAt;
  napi_get_boolean(env, running, &result);
  return result;
}

napi_value IsBrowserRunning(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 1;
    napi_value argv[1], result;
    if (napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr) != napi_ok || argc != 1) {
      napi_get_null(env, &result);
      return result;
    }
    NSString *identifier = ReadIdentifier(env, argv[0], 255);
    if (!identifier) {
      napi_get_null(env, &result);
      return result;
    }
    NSArray<NSRunningApplication *> *apps =
        [NSRunningApplication runningApplicationsWithBundleIdentifier:identifier];
    napi_get_boolean(env, apps.count != 0, &result);
    return result;
  }
}

napi_value Init(napi_env env, napi_value exports) {
  const napi_property_descriptor methods[] = {
    {"readBrowserIdentity", nullptr, ReadSocketIdentity<BrowserIdentity>, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"readPeerIdentity", nullptr, ReadSocketIdentity<PeerIdentity>, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"verifyPeerProcess", nullptr, VerifyPeerProcess, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"isProcessRunning", nullptr, IsProcessRunning, nullptr, nullptr, nullptr, napi_default, nullptr},
    {"isBrowserRunning", nullptr, IsBrowserRunning, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  return napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods) == napi_ok ? exports : nullptr;
}
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
