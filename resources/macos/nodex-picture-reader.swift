// Finds the words in pictures for Nodex Core, with Vision, on this Mac.
//
// This is a process of its own because Vision's models take hundreds of megabytes, because
// pictures are untrusted bytes, and because Vision can wait forever and then blocks every later
// request of its process. Ending the process answers all three.
//
// Each line of input is {"path": "..."}; each answer is one line, {"lines": [...]} or
// {"unreadable": true} when the file is not a picture this Mac can open. It answers or ends:
// an end without an answer means the words could not be found out.

import CoreGraphics
import Darwin
import Foundation
import ImageIO
import Vision

private struct Request: Decodable {
  let path: String
}

/// The frame is in pixels from the top left corner.
private struct Line: Encodable {
  let text: String
  let x: Double
  let y: Double
  let width: Double
  let height: Double
}

private struct Answer: Encodable {
  var lines: [Line]?
  var unreadable: Bool?
}

/// The current revision, 3, is the one seen to wait forever on macOS 27. This one knows no Japanese
/// or Korean, and its first language picks the model that reads the whole picture.
private let recognizerRevision = 2
private enum Model: String {
  /// Reads English too, but takes one letter for another now and then.
  case chinese = "zh-Hans"
  /// Makes nonsense of Chinese.
  case english = "en-US"

  var languages: [String] { self == .chinese ? [rawValue, "zh-Hant", "en-US"] : [rawValue] }
}

/// Decoded, this is 400 MB. A larger picture is scaled down to it.
private let mostPixels = 1e8
/// A smaller picture holds no words, and Vision refuses the smallest.
private let fewestPixelsAcross = 12

private func decode(_ path: String) -> CGImage? {
  let options = [kCGImageSourceShouldCache: false] as CFDictionary
  guard
    let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, options),
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
    let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
    let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
    width > 0, height > 0
  else { return nil }
  let scale = min(1, (mostPixels / (width * height)).squareRoot())
  // The thumbnail turns a photo the way its orientation says, which the plain image does not.
  return CGImageSourceCreateThumbnailAtIndex(
    source, 0,
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: Int(max(width, height) * scale),
    ] as CFDictionary)
}

/// Part of a tall picture, with the rows it answers for.
private struct Band {
  let rows: Range<Int>
  let own: Range<Int>
}

/// Vision shrinks what it reads, so the text of a long page would come out too small in one look.
/// The bands overlap by more than a line, and each row belongs to exactly one of them.
private func bands(height: Int, most: Int) -> [Band] {
  let overlap = 240
  if height <= most { return [Band(rows: 0..<height, own: 0..<height)] }
  let count = (height - overlap + most - overlap - 1) / (most - overlap)
  let start = { (index: Int) in (height - overlap) * index / count }
  return (0..<count).map { index in
    let rows = start(index)..<(start(index + 1) + overlap)
    return Band(
      rows: rows,
      own: (index == 0 ? 0 : rows.lowerBound + overlap / 2)..<(index + 1 == count
        ? height : rows.upperBound - overlap / 2))
  }
}

private func recognize(_ image: CGImage, top: Double) throws -> [Line] {
  let lines = try recognize(image, with: .chinese, top: top)
  // An icon can pass for a single Chinese character, so one alone does not make a picture Chinese.
  let chinese = lines.contains {
    $0.text.range(of: "\\p{Han}{2}", options: .regularExpression) != nil
  }
  return lines.isEmpty || chinese ? lines : try recognize(image, with: .english, top: top)
}

private func recognize(_ image: CGImage, with model: Model, top: Double) throws -> [Line] {
  let request = VNRecognizeTextRequest()
  if VNRecognizeTextRequest.supportedRevisions.contains(recognizerRevision) {
    request.revision = recognizerRevision
  }
  request.recognitionLevel = .accurate
  request.recognitionLanguages = model.languages
  watchdog.begin(with: model)
  try VNImageRequestHandler(cgImage: image).perform([request])
  let (width, height) = (Double(image.width), Double(image.height))
  return (request.results ?? []).compactMap { observation in
    guard let text = observation.topCandidates(1).first?.string else { return nil }
    let box = observation.boundingBox
    return Line(
      text: model == .english ? latin(text) : text,
      x: box.minX * width,
      y: top + (1 - box.maxY) * height,
      width: box.width * width,
      height: box.height * height)
  }
}

/// The English model knows Cyrillic letters too, and writes one now and then for its Latin twin.
private func latin(_ text: String) -> String {
  String(text.map { twins[$0] ?? $0 })
}
private let twins = Dictionary(
  uniqueKeysWithValues: zip("АВЕКМНОРСТУХІЈЅаеорсухіјѕ", "ABEKMHOPCTYXIJSaeopcyxijs"))

private func read(_ path: String) throws -> Answer {
  guard let image = decode(path) else { return Answer(unreadable: true) }
  guard min(image.width, image.height) >= fewestPixelsAcross else { return Answer(lines: []) }
  var lines: [Line] = []
  for band in bands(height: image.height, most: max(2 * image.width, 3000)) {
    let frame = CGRect(x: 0, y: band.rows.lowerBound, width: image.width, height: band.rows.count)
    guard let part = image.cropping(to: frame) else { throw CocoaError(.fileReadCorruptFile) }
    lines += try recognize(part, top: Double(band.rows.lowerBound)).filter {
      band.own.contains(Int($0.y + $0.height / 2))
    }
  }
  return Answer(lines: lines)
}

/// Ends the process when reading makes no progress. Progress is processor time and not wall time,
/// because on a busy Mac a healthy picture can take longer than any fixed limit.
private final class Watchdog: @unchecked Sendable {
  private let condition = NSCondition()
  private var busySince: Date?
  private var turn = 0
  private var used: Set<Model> = []
  private var patience: TimeInterval = 0
  private let progress: TimeInterval = 0.05

  func start() {
    let thread = Thread { [self] in watch() }
    thread.qualityOfService = .utility
    thread.start()
  }

  /// macOS prepares a model when a program first uses it, in a process of its own. That takes
  /// seconds, and more than ten minutes on a Mac busy with other work.
  func begin(with model: Model? = nil) {
    let first = model.map { used.insert($0).inserted } ?? false
    change(to: Date(), patience: first ? 1800 : 60)
  }
  func end() { change(to: nil) }

  private func change(to since: Date?, patience: TimeInterval = 0) {
    condition.lock()
    busySince = since
    self.patience = patience
    turn += 1
    condition.signal()
    condition.unlock()
  }

  private func watch() {
    condition.lock()
    while true {
      guard let since = busySince else {
        condition.wait()
        continue
      }
      let (watched, before) = (turn, Self.processorTime())
      let limit = patience + 900
      let deadline = Date(timeIntervalSinceNow: patience)
      while turn == watched, condition.wait(until: deadline) {}
      if turn != watched { continue }
      if Self.processorTime() - before < progress || Date().timeIntervalSince(since) > limit {
        // An orderly exit could wait for Vision too.
        _exit(1)
      }
    }
  }

  private static func processorTime() -> TimeInterval {
    var usage = rusage()
    getrusage(RUSAGE_SELF, &usage)
    let seconds = { (time: timeval) in Double(time.tv_sec) + Double(time.tv_usec) / 1e6 }
    return seconds(usage.ru_utime) + seconds(usage.ru_stime)
  }
}

private let watchdog = Watchdog()

@main
private struct PictureReader {
  static func main() throws {
    // Background work on the efficiency cores gives way to whatever the person is doing.
    pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0)
    watchdog.start()
    let (decoder, encoder) = (JSONDecoder(), JSONEncoder())
    while let input = readLine(strippingNewline: true) {
      let request = try decoder.decode(Request.self, from: Data(input.utf8))
      watchdog.begin()
      let answer = try autoreleasepool { try read(request.path) }
      watchdog.end()
      try FileHandle.standardOutput.write(contentsOf: encoder.encode(answer) + Data("\n".utf8))
    }
  }
}
