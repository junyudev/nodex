import ApplicationServices
import AppKit
import CoreGraphics
import Foundation

private let maximumAccessibilityCharacters = 24_000
private let maximumAccessibilityDepth = 8
private let maximumAccessibilityNodes = 400
private let maximumTraversalSeconds: TimeInterval = 8
private let identityMessagingSeconds: Float = 0.5
private let contentMessagingSeconds: Float = 4

private struct WindowBounds: Codable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

private struct WindowIdentity: Codable {
    let name: String
    let bundleIdentifier: String
    let processIdentifier: Int32
    let windowId: UInt32
    let windowTitle: String?
    let bounds: WindowBounds
}

private struct WindowContent: Codable {
    let axTree: String
}

private struct ScreenWindow {
    let id: UInt32
    let processIdentifier: Int32
    let title: String?
    let bounds: WindowBounds

    init?(_ info: [String: Any]) {
        guard readInt(info, key: kCGWindowLayer) == 0,
              readDouble(info, key: kCGWindowAlpha) > 0,
              let id = readUInt32(info, key: kCGWindowNumber),
              let bounds = readBounds(info)
        else {
            return nil
        }
        self.id = id
        self.processIdentifier = readInt32(info, key: kCGWindowOwnerPID)
        self.title = normalizedOptionalString(readString(info, key: kCGWindowName))
        self.bounds = bounds
    }
}

private struct AccessibilityWindow {
    let element: AXUIElement
    let title: String?
    let bounds: WindowBounds?

    init(_ element: AXUIElement) {
        self.element = element
        title = copyAccessibilityString(element, attribute: kAXTitleAttribute as CFString)
        let position = copyAccessibilityPoint(element, attribute: kAXPositionAttribute as CFString)
        let size = copyAccessibilitySize(element, attribute: kAXSizeAttribute as CFString)
        bounds = position.flatMap { position in
            size.map { size in
                WindowBounds(
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height
                )
            }
        }
    }

    func hasTitle(of window: ScreenWindow) -> Bool {
        title != nil && title == window.title
    }

    func hasBounds(of window: ScreenWindow) -> Bool {
        guard let bounds else {
            return false
        }
        return abs(bounds.x - window.bounds.x) <= 2
            && abs(bounds.y - window.bounds.y) <= 2
            && abs(bounds.width - window.bounds.width) <= 2
            && abs(bounds.height - window.bounds.height) <= 2
    }
}

private enum HelperFailure: LocalizedError {
    case invalidArguments
    case windowUnavailable

    var errorDescription: String? {
        switch self {
        case .invalidArguments:
            return "usage: nodex-appshot-helper window-behind <pid> | window-content <pid> <window-id>"
        case .windowUnavailable:
            return "The window is no longer available"
        }
    }
}

/// Each invocation answers one question and exits, so Appshot costs nothing between requests.
@main
private enum NodexAppshotHelper {
    static func main() {
        do {
            let arguments = Array(CommandLine.arguments.dropFirst())
            switch arguments.first {
            case "window-behind" where arguments.count == 2:
                guard let processIdentifier = Int32(arguments[1]) else {
                    throw HelperFailure.invalidArguments
                }
                // Naming the window has the window list to fall back on, so it never waits long.
                limitAccessibilityMessaging(identityMessagingSeconds)
                emit(findWindowBehind(processIdentifier: processIdentifier))
            case "window-content" where arguments.count == 3:
                guard let processIdentifier = Int32(arguments[1]),
                      let windowId = UInt32(arguments[2])
                else {
                    throw HelperFailure.invalidArguments
                }
                // An app in the background can take over a second to answer its first request.
                limitAccessibilityMessaging(contentMessagingSeconds)
                emit(
                    try readWindowContent(
                        processIdentifier: processIdentifier,
                        windowId: windowId
                    )
                )
            default:
                throw HelperFailure.invalidArguments
            }
        } catch {
            FileHandle.standardError.write(
                Data("\(error.localizedDescription)\n".utf8)
            )
            exit(EXIT_FAILURE)
        }
    }
}

private func limitAccessibilityMessaging(_ seconds: Float) {
    AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), seconds)
}

/// macOS lists on-screen windows front to back, so the window the person just left is the first
/// app window that does not belong to the given process.
private func findWindowBehind(processIdentifier: Int32) -> WindowIdentity? {
    let windows = (CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements],
        kCGNullWindowID
    ) as? [[String: Any]] ?? [])
        .compactMap(ScreenWindow.init)
        .filter { $0.processIdentifier != processIdentifier }

    var visitedProcesses = Set<Int32>()
    for topmost in windows where visitedProcesses.insert(topmost.processIdentifier).inserted {
        guard let application = NSRunningApplication(
            processIdentifier: topmost.processIdentifier
        ), !application.isHidden, application.activationPolicy != .prohibited
        else {
            continue
        }
        let accessibilityApplication = AXUIElementCreateApplication(topmost.processIdentifier)
        let ownWindows = windows.filter { $0.processIdentifier == topmost.processIdentifier }
        // Menu bar apps also keep invisible overlays here, so only a window they present counts.
        // Other apps can show a panel above the focused window it belongs to.
        let isAccessory = application.activationPolicy == .accessory
        let presented = isAccessory
            ? accessibilityWindows(accessibilityApplication).filter(isUserWindow)
            : [focusedAccessibilityWindow(accessibilityApplication)].compactMap { $0 }
        for candidate in presented.lazy.map(AccessibilityWindow.init) {
            if let window = ownWindows.first(where: candidate.hasTitle(of:))
                ?? ownWindows.first(where: candidate.hasBounds(of:))
            {
                return identity(of: window, title: candidate.title, application: application)
            }
        }
        if !isAccessory {
            return identity(of: topmost, title: nil, application: application)
        }
    }
    return nil
}

private func identity(
    of window: ScreenWindow,
    title: String?,
    application: NSRunningApplication
) -> WindowIdentity {
    WindowIdentity(
        name: normalizedOptionalString(application.localizedName) ?? "App",
        bundleIdentifier: normalizedOptionalString(application.bundleIdentifier)
            ?? "pid.\(window.processIdentifier)",
        processIdentifier: window.processIdentifier,
        windowId: window.id,
        windowTitle: title ?? window.title,
        bounds: window.bounds
    )
}

private func readWindowContent(
    processIdentifier: Int32,
    windowId: UInt32
) throws -> WindowContent {
    let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowId)
        as? [[String: Any]] ?? []
    guard let window = info.lazy.compactMap(ScreenWindow.init).first(where: {
        $0.id == windowId && $0.processIdentifier == processIdentifier
    }) else {
        throw HelperFailure.windowUnavailable
    }
    let accessibilityWindow = findAccessibilityWindow(for: window)
    return WindowContent(
        axTree: buildAccessibilityTree(
            root: accessibilityWindow?.element,
            appName: normalizedOptionalString(
                NSRunningApplication(processIdentifier: processIdentifier)?.localizedName
            ) ?? "App",
            windowTitle: accessibilityWindow?.title ?? window.title
        )
    )
}

/// The Accessibility API does not expose window numbers, so the window is matched by title and
/// position. The focused window comes first to settle a tie between identical windows.
private func findAccessibilityWindow(for window: ScreenWindow) -> AccessibilityWindow? {
    let application = AXUIElementCreateApplication(window.processIdentifier)
    let candidates = (
        [focusedAccessibilityWindow(application)].compactMap { $0 }
            + accessibilityWindows(application)
    ).map(AccessibilityWindow.init)
    return candidates.first { $0.hasTitle(of: window) && $0.hasBounds(of: window) }
        ?? candidates.first { $0.hasBounds(of: window) }
        ?? candidates.first { $0.hasTitle(of: window) }
}

private func focusedAccessibilityWindow(_ application: AXUIElement) -> AXUIElement? {
    copyAccessibilityElement(application, attribute: kAXFocusedWindowAttribute as CFString)
        ?? copyAccessibilityElement(application, attribute: kAXMainWindowAttribute as CFString)
}

private func accessibilityWindows(_ application: AXUIElement) -> [AXUIElement] {
    copyAccessibilityElements(application, attribute: kAXWindowsAttribute as CFString) ?? []
}

private func isUserWindow(_ element: AXUIElement) -> Bool {
    let subrole = copyAccessibilityString(element, attribute: kAXSubroleAttribute as CFString)
    return subrole == kAXStandardWindowSubrole as String || subrole == kAXDialogSubrole as String
}

private func buildAccessibilityTree(
    root: AXUIElement?,
    appName: String,
    windowTitle: String?
) -> String {
    let safeAppName = normalizedInlineText(appName, limit: 300)
    let safeWindowTitle = normalizedInlineText(windowTitle ?? "", limit: 500)
    var lines = [
        "Window: \"\(safeWindowTitle)\", App: \(safeAppName)",
    ]
    guard let root else {
        return lines.joined(separator: "\n")
    }

    var state = AccessibilityTraversalState(characterCount: lines[0].count)
    appendAccessibilityElement(root, depth: 0, lines: &lines, state: &state)
    let joined = lines.joined(separator: "\n")
    return String(joined.prefix(maximumAccessibilityCharacters))
}

private struct AccessibilityTraversalState {
    let deadline = Date(timeIntervalSinceNow: maximumTraversalSeconds)
    var nodeCount = 0
    var characterCount: Int
}

private func appendAccessibilityElement(
    _ element: AXUIElement,
    depth: Int,
    lines: inout [String],
    state: inout AccessibilityTraversalState
) {
    guard depth <= maximumAccessibilityDepth,
          state.nodeCount < maximumAccessibilityNodes,
          Date() < state.deadline
    else {
        return
    }
    state.nodeCount += 1

    let values = copyAccessibilityValues(
        element,
        attributes: [
            kAXRoleAttribute,
            kAXSubroleAttribute,
            kAXTitleAttribute,
            kAXDescriptionAttribute,
            kAXValueAttribute,
            kAXChildrenAttribute,
        ]
    )
    let role = accessibilityString(values[kAXRoleAttribute]) ?? "AXElement"
    let subrole = accessibilityString(values[kAXSubroleAttribute])
    let title = accessibilityString(values[kAXTitleAttribute])
    let description = accessibilityString(values[kAXDescriptionAttribute])
    let value = subrole == (kAXSecureTextFieldSubrole as String)
        ? nil
        : accessibilityScalarDescription(values[kAXValueAttribute])

    let attributes = [
        subrole.map { "subrole=\(normalizedInlineText($0, limit: 160))" },
        title.map { "title=\(normalizedInlineText($0, limit: 500))" },
        description.map {
            "description=\(normalizedInlineText($0, limit: 500))"
        },
        value.map { "value=\(normalizedInlineText($0, limit: 800))" },
    ].compactMap { $0 }
    let suffix = attributes.isEmpty ? "" : " \(attributes.joined(separator: " "))"
    let line = "\(String(repeating: "  ", count: depth))\(role)\(suffix)"
    lines.append(line)
    state.characterCount += line.count + 1

    guard let children = accessibilityElements(values[kAXChildrenAttribute]) else {
        return
    }
    for child in children {
        guard state.characterCount < maximumAccessibilityCharacters else {
            return
        }
        appendAccessibilityElement(
            child,
            depth: depth + 1,
            lines: &lines,
            state: &state
        )
    }
}

private func copyAccessibilityValue(
    _ element: AXUIElement,
    attribute: CFString
) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute, &value) == .success else {
        return nil
    }
    return value
}

/// Reads several attributes in one request to the other app.
private func copyAccessibilityValues(
    _ element: AXUIElement,
    attributes: [String]
) -> [String: CFTypeRef] {
    var values: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(
        element,
        attributes as CFArray,
        [],
        &values
    ) == .success, let values = values as? [CFTypeRef], values.count == attributes.count
    else {
        return [:]
    }
    return Dictionary(uniqueKeysWithValues: zip(attributes, values))
}

private func copyAccessibilityElement(
    _ element: AXUIElement,
    attribute: CFString
) -> AXUIElement? {
    guard let value = copyAccessibilityValue(element, attribute: attribute),
          CFGetTypeID(value) == AXUIElementGetTypeID()
    else {
        return nil
    }
    return unsafeBitCast(value, to: AXUIElement.self)
}

private func copyAccessibilityElements(
    _ element: AXUIElement,
    attribute: CFString
) -> [AXUIElement]? {
    accessibilityElements(copyAccessibilityValue(element, attribute: attribute))
}

private func copyAccessibilityString(
    _ element: AXUIElement,
    attribute: CFString
) -> String? {
    accessibilityString(copyAccessibilityValue(element, attribute: attribute))
}

private func accessibilityElements(_ value: CFTypeRef?) -> [AXUIElement]? {
    guard let value, CFGetTypeID(value) == CFArrayGetTypeID() else {
        return nil
    }
    return value as? [AXUIElement]
}

private func accessibilityString(_ value: CFTypeRef?) -> String? {
    guard let value, CFGetTypeID(value) == CFStringGetTypeID() else {
        return nil
    }
    return normalizedOptionalString(value as? String)
}

private func accessibilityScalarDescription(_ value: CFTypeRef?) -> String? {
    guard let value else {
        return nil
    }
    if CFGetTypeID(value) == CFStringGetTypeID() {
        return normalizedOptionalString(value as? String)
    }
    if CFGetTypeID(value) == CFBooleanGetTypeID()
        || CFGetTypeID(value) == CFNumberGetTypeID()
    {
        return normalizedOptionalString(String(describing: value))
    }
    return nil
}

private func copyAccessibilityPoint(
    _ element: AXUIElement,
    attribute: CFString
) -> CGPoint? {
    guard let value = copyAccessibilityValue(element, attribute: attribute),
          CFGetTypeID(value) == AXValueGetTypeID()
    else {
        return nil
    }
    let axValue = unsafeBitCast(value, to: AXValue.self)
    guard AXValueGetType(axValue) == .cgPoint else {
        return nil
    }
    var point = CGPoint.zero
    guard AXValueGetValue(axValue, .cgPoint, &point) else {
        return nil
    }
    return point
}

private func copyAccessibilitySize(
    _ element: AXUIElement,
    attribute: CFString
) -> CGSize? {
    guard let value = copyAccessibilityValue(element, attribute: attribute),
          CFGetTypeID(value) == AXValueGetTypeID()
    else {
        return nil
    }
    let axValue = unsafeBitCast(value, to: AXValue.self)
    guard AXValueGetType(axValue) == .cgSize else {
        return nil
    }
    var size = CGSize.zero
    guard AXValueGetValue(axValue, .cgSize, &size) else {
        return nil
    }
    return size
}

private func readBounds(_ window: [String: Any]) -> WindowBounds? {
    guard let rawBounds = window[kCGWindowBounds as String] as? NSDictionary,
          let rect = CGRect(
              dictionaryRepresentation: rawBounds as CFDictionary
          ),
          rect.width >= 40,
          rect.height >= 40
    else {
        return nil
    }
    return WindowBounds(
        x: rect.origin.x,
        y: rect.origin.y,
        width: rect.width,
        height: rect.height
    )
}

private func readString(
    _ value: [String: Any],
    key: CFString
) -> String? {
    value[key as String] as? String
}

private func readInt(
    _ value: [String: Any],
    key: CFString
) -> Int {
    (value[key as String] as? NSNumber)?.intValue ?? Int.min
}

private func readInt32(
    _ value: [String: Any],
    key: CFString
) -> Int32 {
    (value[key as String] as? NSNumber)?.int32Value ?? Int32.min
}

private func readUInt32(
    _ value: [String: Any],
    key: CFString
) -> UInt32? {
    (value[key as String] as? NSNumber)?.uint32Value
}

private func readDouble(
    _ value: [String: Any],
    key: CFString
) -> Double {
    (value[key as String] as? NSNumber)?.doubleValue ?? 0
}

private func normalizedOptionalString(_ value: String?) -> String? {
    let normalized = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return normalized.isEmpty ? nil : normalized
}

private func normalizedInlineText(_ value: String, limit: Int) -> String {
    let normalized = value
        .replacingOccurrences(of: "\r", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
        .split(whereSeparator: \.isWhitespace)
        .joined(separator: " ")
    return String(normalized.prefix(limit))
}

private func emit<T: Encodable>(_ value: T?) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    let data = try! encoder.encode(value)
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}
