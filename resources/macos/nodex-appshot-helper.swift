import ApplicationServices
import AppKit
import CoreGraphics
import Foundation
import ScreenCaptureKit

private let maximumAccessibilityCharacters = 24_000
private let maximumAccessibilityDepth = 8
private let maximumAccessibilityNodes = 400
private let maximumTraversalSeconds: TimeInterval = 8
private let identityMessagingSeconds: Float = 0.5
private let contentMessagingSeconds: Float = 4
private let maximumPictureDimension = 4_096
private let maximumTextBytes = 40_000
private let maximumTextNodes = 6_000
private let maximumTextDepth = 80
private let maximumTextSeconds: TimeInterval = 3
private let buildingPauses: [TimeInterval] = [0.1, 0.2, 0.4]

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

/// One window as its picture and its readable text. Either can be missing without losing the other.
private struct WindowCapture: Codable {
    enum PictureOutcome: String, Codable {
        case saved, permission, failed
    }

    enum TextOutcome: String, Codable {
        case read, permission, unreadable
    }

    let picture: PictureOutcome
    let text: String
    let textOutcome: TextOutcome
    let textTruncated: Bool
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
            return "usage: nodex-appshot-helper window-behind <pid> | window-content <pid> <window-id> | window-capture <pid> <window-id> <picture-path>"
        case .windowUnavailable:
            return "The window is no longer available"
        }
    }
}

/// Each invocation answers one question and exits, so Appshot costs nothing between requests.
@main
private enum NodexAppshotHelper {
    static func main() async {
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
            case "window-capture" where arguments.count == 4:
                guard let processIdentifier = Int32(arguments[1]),
                      let windowId = UInt32(arguments[2])
                else {
                    throw HelperFailure.invalidArguments
                }
                limitAccessibilityMessaging(contentMessagingSeconds)
                emit(
                    try await captureWindow(
                        processIdentifier: processIdentifier,
                        windowId: windowId,
                        picturePath: arguments[3]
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

private func findScreenWindow(processIdentifier: Int32, windowId: UInt32) throws -> ScreenWindow {
    let info = CGWindowListCopyWindowInfo([.optionIncludingWindow], windowId)
        as? [[String: Any]] ?? []
    guard let window = info.lazy.compactMap(ScreenWindow.init).first(where: {
        $0.id == windowId && $0.processIdentifier == processIdentifier
    }) else {
        throw HelperFailure.windowUnavailable
    }
    return window
}

/// Takes the picture and reads the text at the same moment. Permission is only checked here:
/// asking for it belongs to the person's own choice in Nodex.
private func captureWindow(
    processIdentifier: Int32,
    windowId: UInt32,
    picturePath: String
) async throws -> WindowCapture {
    let window = try findScreenWindow(processIdentifier: processIdentifier, windowId: windowId)
    async let picture = capturePicture(windowId: windowId, path: picturePath)
    let reading = await Task.detached { readWindowText(window) }.value
    return WindowCapture(
        picture: await picture,
        text: reading.text,
        textOutcome: reading.outcome,
        textTruncated: reading.truncated
    )
}

/// Captures this one window, without the windows over it, as a PNG only the person can read.
private func capturePicture(windowId: UInt32, path: String) async -> WindowCapture.PictureOutcome {
    guard CGPreflightScreenCaptureAccess() else {
        return .permission
    }
    // ScreenCaptureKit needs the process connected to the window server.
    await MainActor.run { _ = NSApplication.shared }
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(
            true,
            onScreenWindowsOnly: true
        )
        guard let window = content.windows.first(where: { $0.windowID == windowId }) else {
            return .failed
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let scale = CGFloat(filter.pointPixelScale)
        let width = filter.contentRect.width * scale
        let height = filter.contentRect.height * scale
        let fit = min(1, CGFloat(maximumPictureDimension) / max(width, height, 1))
        let configuration = SCStreamConfiguration()
        configuration.width = max(1, Int((width * fit).rounded()))
        configuration.height = max(1, Int((height * fit).rounded()))
        configuration.showsCursor = false
        configuration.ignoreShadowsSingleWindow = true
        let image = try await SCScreenshotManager.captureImage(
            contentFilter: filter,
            configuration: configuration
        )
        guard let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]),
              FileManager.default.createFile(
                  atPath: path,
                  contents: data,
                  attributes: [.posixPermissions: 0o600]
              )
        else {
            return .failed
        }
        return .saved
    } catch {
        return (error as? SCStreamError)?.code == .userDeclined ? .permission : .failed
    }
}

private struct WindowReading {
    let outcome: WindowCapture.TextOutcome
    let text: String
    let truncated: Bool
}

private func readWindowText(_ window: ScreenWindow) -> WindowReading {
    guard AXIsProcessTrusted() else {
        return WindowReading(outcome: .permission, text: "", truncated: false)
    }
    guard let root = findAccessibilityWindow(for: window)?.element else {
        return WindowReading(outcome: .unreadable, text: "", truncated: false)
    }
    var reader = WindowTextReader(window: window)
    var text = reader.read(root)
    // A browser describes a page only after something first asks for it, a moment later.
    for pause in buildingPauses where reader.foundBlankArea {
        Thread.sleep(forTimeInterval: pause)
        reader = WindowTextReader(window: window)
        text = reader.read(root)
    }
    return WindowReading(
        outcome: text.isEmpty ? .unreadable : .read,
        text: text,
        truncated: reader.truncated
    )
}

/// The words a window shows, in reading order, without the roles and nesting that carry them.
/// What is in view is read first; what is scrolled out of view fills the remaining budget, so a
/// long document never pushes out the part the person was looking at.
private final class WindowTextReader {
    private final class Node {
        var label: String?
        /// A control's caption, shown when nothing inside it already says the same.
        var caption: String?
        var frame: CGRect?
        var children: [Node] = []
        var isTable = false
        var deferred: (element: AXUIElement, clip: CGRect, depth: Int)?
    }

    private let title: String?
    private let bounds: CGRect
    private let deadline = Date(timeIntervalSinceNow: maximumTextSeconds)
    private var nodes = 0
    private var bytes = 0
    private(set) var truncated = false
    /// A large part of the window names nothing inside it.
    private(set) var foundBlankArea = false

    init(window: ScreenWindow) {
        title = window.title
        bounds = CGRect(
            x: window.bounds.x,
            y: window.bounds.y,
            width: window.bounds.width,
            height: window.bounds.height
        )
    }

    func read(_ root: AXUIElement) -> String {
        let tree = Node()
        visit(root, into: tree, clip: bounds, depth: 0, showing: true)
        readDeferred(tree)
        var lines: [(text: String, frame: CGRect?)] = []
        collect(tree, into: &lines)
        let text = lines.map(\.text).joined(separator: "\n")
        // Captions and line breaks come on top of the labels the budget counted.
        guard text.utf8.count > maximumTextBytes else {
            return text
        }
        truncated = true
        return prefix(text, bytes: maximumTextBytes)
    }

    private var exhausted: Bool {
        nodes >= maximumTextNodes || bytes >= maximumTextBytes || Date() >= deadline
    }

    private func visit(
        _ element: AXUIElement,
        into node: Node,
        clip: CGRect,
        depth: Int,
        showing: Bool
    ) {
        guard depth <= maximumTextDepth, !exhausted else {
            truncated = true
            return
        }
        nodes += 1
        let values = copyAccessibilityValues(
            element,
            attributes: [
                kAXRoleAttribute,
                kAXSubroleAttribute,
                kAXTitleAttribute,
                kAXDescriptionAttribute,
                kAXValueAttribute,
                kAXPositionAttribute,
                kAXSizeAttribute,
                kAXChildrenAttribute,
            ]
        )
        let role = accessibilityString(values[kAXRoleAttribute]) ?? ""
        // A password field's value never leaves the other app, and neither does its length. A
        // table's columns repeat the cells its rows hold.
        guard accessibilityString(values[kAXSubroleAttribute]) != kAXSecureTextFieldSubrole,
              role != kAXScrollBarRole, role != kAXMenuBarRole, role != kAXColumnRole
        else {
            return
        }
        node.frame = accessibilityFrame(
            position: values[kAXPositionAttribute],
            size: values[kAXSizeAttribute]
        )
        if showing, depth > 0, let frame = node.frame, !isInView(frame, clip: clip) {
            node.deferred = (element, clip, depth)
            return
        }
        switch role {
        case kAXStaticTextRole:
            let value = accessibilityScalarDescription(values[kAXValueAttribute])
                ?? accessibilityString(values[kAXTitleAttribute])
                ?? accessibilityString(values[kAXDescriptionAttribute])
            // The title bar repeats the window's title.
            if depth > 1 || value != title {
                node.label = readableValue(element, value: value)
            }
        case kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole,
             kAXPopUpButtonRole:
            node.label = readableValue(element, value: accessibilityString(values[kAXValueAttribute]))
        default:
            guard depth > 0 else {
                break
            }
            // Icon buttons describe themselves for assistive apps; the window shows no such words.
            node.caption = accessibilityString(values[kAXTitleAttribute])
                ?? (role == kAXImageRole
                    ? accessibilityString(values[kAXDescriptionAttribute])
                    : nil)
        }
        bytes += (node.label ?? "").utf8.count
        node.isTable = role == kAXTableRole
        guard let children = accessibilityElements(values[kAXChildrenAttribute]), !children.isEmpty
        else {
            if node.label == nil, node.caption == nil, let frame = node.frame?.intersection(clip),
               frame.width * frame.height > bounds.width * bounds.height / 4
            {
                foundBlankArea = true
            }
            return
        }
        let inner = role == kAXScrollAreaRole
            ? node.frame.map(clip.intersection) ?? clip
            : clip
        for child in children {
            guard !exhausted else {
                truncated = true
                return
            }
            let next = Node()
            node.children.append(next)
            visit(child, into: next, clip: inner, depth: depth + 1, showing: showing)
        }
    }

    private func readDeferred(_ node: Node) {
        if let deferred = node.deferred {
            node.deferred = nil
            visit(
                deferred.element,
                into: node,
                clip: deferred.clip,
                depth: deferred.depth,
                showing: false
            )
            return
        }
        for child in node.children {
            readDeferred(child)
        }
    }

    private func isInView(_ frame: CGRect, clip: CGRect) -> Bool {
        // An element without a size holds others, and says nothing about where they are.
        frame.width < 1 || frame.height < 1 || frame.intersects(clip)
    }

    /// A text that passes the budget, such as a terminal's history, is read from the part in view.
    private func readableValue(_ element: AXUIElement, value: String?) -> String? {
        guard let value else {
            return nil
        }
        let budget = maximumTextBytes - bytes
        guard value.utf8.count > budget else {
            return value
        }
        truncated = true
        let text = value as NSString
        var start = 0
        if let range = copyAccessibilityValue(
            element,
            attribute: kAXVisibleCharacterRangeAttribute as CFString
        ), CFGetTypeID(range) == AXValueGetTypeID() {
            var visible = CFRange()
            if AXValueGetValue(unsafeBitCast(range, to: AXValue.self), .cfRange, &visible),
               visible.location >= 0, visible.location < text.length
            {
                start = visible.location
            }
        }
        let tail = text.substring(from: text.rangeOfComposedCharacterSequence(at: start).location)
        return prefix(tail, bytes: max(0, budget))
    }

    private func prefix(_ value: String, bytes: Int) -> String {
        var end = value.startIndex
        var length = 0
        for index in value.indices {
            length += value[index].utf8.count
            if length > bytes { break }
            end = value.index(after: index)
        }
        return String(value[..<end])
    }

    private func collect(_ node: Node, into lines: inout [(text: String, frame: CGRect?)]) {
        if let label = node.label {
            append(label, frame: node.frame, to: &lines)
            return
        }
        let before = lines.count
        let last = lines.last?.text
        for child in node.children {
            collect(child, into: &lines)
        }
        if let caption = node.caption, lines.count == before, lines.last?.text == last {
            append(caption, frame: node.frame, to: &lines)
        }
        // A web table names its header row again after its rows.
        if node.isTable, let end = lines.last?.text, lines.count > before,
           lines[before..<(lines.count - 1)].contains(where: { $0.text == end })
        {
            lines.removeLast()
        }
    }

    /// Runs on one visual line, such as a sentence's link or a table's row, read as one line.
    private func append(
        _ value: String,
        frame: CGRect?,
        to lines: inout [(text: String, frame: CGRect?)]
    ) {
        let text = value
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .joined(separator: "\n")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            return
        }
        if let frame, let last = lines.last, let previous = last.frame,
           !text.contains("\n"), !last.text.contains("\n"),
           frame.minX >= previous.maxX - 2,
           frame.midY > previous.minY, frame.midY < previous.maxY,
           previous.midY > frame.minY, previous.midY < frame.maxY
        {
            lines[lines.count - 1] = ("\(last.text) \(text)", previous.union(frame))
            return
        }
        guard lines.last?.text != text else {
            return
        }
        lines.append((text, frame))
    }
}

private func readWindowContent(
    processIdentifier: Int32,
    windowId: UInt32
) throws -> WindowContent {
    let window = try findScreenWindow(processIdentifier: processIdentifier, windowId: windowId)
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
    accessibilityPoint(copyAccessibilityValue(element, attribute: attribute))
}

private func accessibilityFrame(position: CFTypeRef?, size: CFTypeRef?) -> CGRect? {
    guard let origin = accessibilityPoint(position), let size = accessibilitySize(size) else {
        return nil
    }
    return CGRect(origin: origin, size: size)
}

private func accessibilityPoint(_ value: CFTypeRef?) -> CGPoint? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else {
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
    accessibilitySize(copyAccessibilityValue(element, attribute: attribute))
}

private func accessibilitySize(_ value: CFTypeRef?) -> CGSize? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else {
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
