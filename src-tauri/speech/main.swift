// notabene-speech — macOS's own speech recognition, for lecture transcripts
// (plan §10.3, the `apple-speech` engine).
//
// `SpeechAnalyzer` and `SpeechTranscriber` are Swift-only, `async`, and new in
// macOS 26, so there is no Objective-C surface for `objc2` to bind. This is a
// small command-line helper instead, run by `src-tauri/src/asr/apple.rs` the
// way `tts/system.rs` runs `say(1)`: one process per window, JSON on stdout,
// a nonzero exit and `{"error", "message"}` on stderr when it fails. That also
// keeps the decoder that reads untrusted audio out of the app's own process.
//
// Nothing here reaches a network NotaBene chose. The recognition model is
// Apple's, installed per language by `AssetInventory` when the student asks
// for it (`install`), and never as a side effect of `transcribe`.
//
// Built by `src-tauri/build.rs` with a macOS 13 deployment target so it can
// always start and *say* it is unsupported; everything real sits behind
// `#available(macOS 26, *)`.

import AVFoundation
import CoreMedia
import Foundation
import Speech
import NaturalLanguage

struct Failure: Error {
  let code: String
  let message: String
}

func emit(_ value: Any) {
  guard let data = try? JSONSerialization.data(withJSONObject: value),
    let line = String(data: data, encoding: .utf8)
  else { return }
  print(line)
  fflush(stdout)
}

func fail(_ failure: Failure) -> Never {
  if let data = try? JSONSerialization.data(withJSONObject: [
    "error": failure.code, "message": failure.message,
  ]), let line = String(data: data, encoding: .utf8) {
    FileHandle.standardError.write((line + "\n").data(using: .utf8)!)
  }
  exit(1)
}

/// `--flag value` pairs; a flag may repeat (`--locale`, `--context`).
func options(_ arguments: ArraySlice<String>) -> [String: [String]] {
  var result: [String: [String]] = [:]
  var iterator = arguments.makeIterator()
  while let flag = iterator.next() {
    guard flag.hasPrefix("--"), let value = iterator.next() else {
      fail(Failure(code: "usage", message: "unexpected argument \(flag)"))
    }
    result[String(flag.dropFirst(2)), default: []].append(value)
  }
  return result
}

@available(macOS 26, *)
func transcriber(_ locale: Locale) -> SpeechTranscriber {
  SpeechTranscriber(
    locale: locale,
    transcriptionOptions: [],
    reportingOptions: [],
    attributeOptions: [.audioTimeRange, .transcriptionConfidence])
}

/// `installed` needs care: `AssetInventory.status` can answer `supported` for
/// a language whose model is already on the Mac (installed for dictation, not
/// reserved by us), and transcription then works. `installedLocales` is the
/// second opinion.
@available(macOS 26, *)
func languageStatus(_ identifier: String) async -> String {
  guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier))
  else { return "unsupported" }
  let installed = await SpeechTranscriber.installedLocales
  if installed.contains(where: { $0.identifier(.bcp47) == locale.identifier(.bcp47) }) {
    return "installed"
  }
  switch await AssetInventory.status(forModules: [transcriber(locale)]) {
  case .installed: return "installed"
  case .downloading: return "downloading"
  case .supported: return "supported"
  default: return "unsupported"
  }
}

@available(macOS 26, *)
func resolve(_ identifier: String) async throws -> Locale {
  guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier))
  else { throw Failure(code: "language_unsupported", message: identifier) }
  if await languageStatus(identifier) != "installed" {
    throw Failure(code: "language_not_installed", message: identifier)
  }
  return locale
}

struct Transcript {
  var segments: [[String: Any]] = []
  var confidences: [Double] = []

  var meanConfidence: Double {
    confidences.isEmpty ? 0 : confidences.reduce(0, +) / Double(confidences.count)
  }
}

@available(macOS 26, *)
func transcribe(file: URL, locale: Locale, context: [String]) async throws -> Transcript {
  let audio: AVAudioFile
  do {
    audio = try AVAudioFile(forReading: file)
  } catch {
    throw Failure(code: "audio_unreadable", message: error.localizedDescription)
  }
  let module = transcriber(locale)
  let analyzer = SpeechAnalyzer(modules: [module])
  if !context.isEmpty {
    // The course's accepted terms: how its own jargon is spelled.
    let analysis = AnalysisContext()
    analysis.contextualStrings[.general] = context
    try await analyzer.setContext(analysis)
  }
  let collector = Task { () throws -> Transcript in
    var transcript = Transcript()
    for try await result in module.results where result.isFinal {
      var words: [[String: Any]] = []
      for run in result.text.runs {
        let text = String(result.text[run.range].characters)
          .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, let range = run.audioTimeRange else { continue }
        var word: [String: Any] = [
          "text": text, "start": range.start.seconds, "end": range.end.seconds,
        ]
        if let confidence = run.transcriptionConfidence {
          word["confidence"] = confidence
          transcript.confidences.append(confidence)
        } else {
          word["confidence"] = NSNull()
        }
        words.append(word)
      }
      let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty { continue }
      transcript.segments.append([
        "start": result.range.start.seconds,
        "end": result.range.end.seconds,
        "text": text,
        "words": words,
      ])
    }
    return transcript
  }
  if let end = try await analyzer.analyzeSequence(from: audio) {
    try await analyzer.finalizeAndFinish(through: end)
  } else {
    await analyzer.cancelAndFinishNow()
  }
  return try await collector.value
}


// MARK: - live

/// Frames on stdin: a little-endian UInt32 byte count, then that many bytes
/// of 16 kHz mono signed 16-bit PCM. A zero count ends the stream. The cap is
/// the parent's (`asr/live.rs`); a larger frame is a protocol error.
let maxFrameBytes = 64_000

/// How far recognition may fall behind what it was given. Past this the
/// reader stops reading, the pipe fills, and the parent's own bounds decide;
/// the analyzer itself would take any amount of audio and hold it.
let maxBacklogSeconds = 30.0

/// How far the analyzer has got. It moves through silence too, which results
/// do not, so it is the only honest measure of a backlog.
final class Progress: @unchecked Sendable {
  private let lock = NSLock()
  private var seconds = 0.0
  var analysed: Double {
    get { lock.withLock { seconds } }
    set { lock.withLock { seconds = max(seconds, newValue) } }
  }
}

func readExactly(_ handle: FileHandle, _ count: Int) -> Data? {
  var data = Data()
  while data.count < count {
    let chunk = handle.readData(ofLength: count - data.count)
    if chunk.isEmpty { return nil }
    data.append(chunk)
  }
  return data
}

/// Live transcription while a lecture is recorded (1.6, off by default).
/// JSON lines on stdout: `ready`, then `volatile` and `final` results with
/// times in seconds from the first sample received, then `done`.
@available(macOS 26, *)
func live(locale: Locale, context: [String]) async throws {
  let module = SpeechTranscriber(
    locale: locale,
    transcriptionOptions: [],
    reportingOptions: [.volatileResults],
    attributeOptions: [.audioTimeRange, .transcriptionConfidence])
  let analyzer = SpeechAnalyzer(modules: [module])
  if !context.isEmpty {
    let analysis = AnalysisContext()
    analysis.contextualStrings[.general] = context
    try await analyzer.setContext(analysis)
  }
  guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]),
    let source = AVAudioFormat(
      commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
    let converter = AVAudioConverter(from: source, to: target)
  else { throw Failure(code: "audio_format", message: "no usable audio format") }

  let (inputs, feed) = AsyncStream<AnalyzerInput>.makeStream()
  // A recogniser that fails mid-lecture says so now: the main path below is
  // waiting for the end of the input, which may be an hour away.
  let collector = Task {
   do {
    for try await result in module.results {
      let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
      if text.isEmpty {
        // What it thought it heard turned out to be nothing.
        emit(["type": "retract"])
        continue
      }
      var line: [String: Any] = [
        "type": result.isFinal ? "final" : "volatile",
        "text": text,
        "start": result.range.start.seconds,
        "end": result.range.end.seconds,
      ]
      if result.isFinal {
        var words: [[String: Any]] = []
        for run in result.text.runs {
          let word = String(result.text[run.range].characters)
            .trimmingCharacters(in: .whitespacesAndNewlines)
          guard !word.isEmpty, let range = run.audioTimeRange else { continue }
          words.append([
            "text": word, "start": range.start.seconds, "end": range.end.seconds,
            "confidence": run.transcriptionConfidence.map { $0 as Any } ?? NSNull(),
          ])
        }
        line["words"] = words
      }
      emit(line)
    }
   } catch {
    fail(Failure(code: "failed", message: error.localizedDescription))
   }
  }
  try await analyzer.start(inputSequence: inputs)
  emit(["type": "ready"])

  let progress = Progress()
  let watching = Task {
    while !Task.isCancelled {
      if let end = await analyzer.volatileRange?.end.seconds, end.isFinite {
        progress.analysed = end
      }
      try? await Task.sleep(nanoseconds: 100_000_000)
    }
  }

  // Blocking reads off the cooperative pool.
  let reading = Thread {
    let input = FileHandle.standardInput
    var fed = 0.0
    // Ending early on a bad frame must not look like a finished lecture.
    func broken(_ message: String) -> Never {
      fail(Failure(code: "failed", message: message))
    }
    while let header = readExactly(input, 4) {
      let count = Int(header.withUnsafeBytes { $0.loadUnaligned(as: UInt32.self).littleEndian })
      if count == 0 { break }
      if count > maxFrameBytes || count % 2 != 0 { broken("bad frame length") }
      guard let pcm = readExactly(input, count),
        let buffer = AVAudioPCMBuffer(
          pcmFormat: source, frameCapacity: AVAudioFrameCount(count / 2))
      else { broken("the audio ended inside a frame") }
      buffer.frameLength = AVAudioFrameCount(count / 2)
      pcm.withUnsafeBytes { bytes in
        buffer.int16ChannelData![0].update(
          from: bytes.bindMemory(to: Int16.self).baseAddress!, count: count / 2)
      }
      let ratio = target.sampleRate / source.sampleRate
      guard let converted = AVAudioPCMBuffer(
        pcmFormat: target, frameCapacity: AVAudioFrameCount(Double(count / 2) * ratio) + 32)
      else { broken("no audio buffer") }
      var supplied = false
      var error: NSError?
      converter.convert(to: converted, error: &error) { _, status in
        if supplied {
          status.pointee = .noDataNow
          return nil
        }
        supplied = true
        status.pointee = .haveData
        return buffer
      }
      if let error { broken(error.localizedDescription) }
      feed.yield(AnalyzerInput(buffer: converted))
      fed += Double(count / 2) / source.sampleRate
      while fed - progress.analysed > maxBacklogSeconds {
        Thread.sleep(forTimeInterval: 0.05)
      }
    }
    feed.finish()
  }
  reading.start()

  try await analyzer.finalizeAndFinishThroughEndOfInput()
  await collector.value
  watching.cancel()
  emit(["type": "done"])
}

@available(macOS 26, *)
func run(_ command: String, _ flags: [String: [String]]) async throws {
  switch command {
  case "status":
    var languages: [[String: Any]] = []
    for identifier in flags["locale"] ?? [] {
      languages.append(["locale": identifier, "status": await languageStatus(identifier)])
    }
    emit(["available": SpeechTranscriber.isAvailable, "languages": languages])

  case "install":
    guard let identifier = flags["locale"]?.first,
      let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier))
    else { throw Failure(code: "language_unsupported", message: flags["locale"]?.first ?? "") }
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber(locale)]) {
      let observation = request.progress.observe(\.fractionCompleted) { progress, _ in
        emit(["progress": progress.fractionCompleted])
      }
      try await request.downloadAndInstall()
      observation.invalidate()
    }
    emit(["done": true])

  case "detect":
    // Which of the candidate languages this audio is in. Listening in the
    // wrong language still produces words — with a mean confidence around
    // 0.4 against 0.95 in the right one — so the probe is simply both.
    guard let path = flags["file"]?.first else {
      throw Failure(code: "usage", message: "detect needs --file")
    }
    var best: (String, Double)? = nil
    var scores: [String: Double] = [:]
    for identifier in flags["locale"] ?? [] {
      guard let locale = try? await resolve(identifier) else { continue }
      let transcript = try await transcribe(
        file: URL(fileURLWithPath: path), locale: locale, context: [])
      scores[identifier] = transcript.meanConfidence
      if transcript.meanConfidence > (best?.1 ?? -1) {
        best = (identifier, transcript.meanConfidence)
      }
    }
    guard let chosen = best else {
      throw Failure(code: "language_not_installed", message: "no candidate language is installed")
    }
    emit(["language": chosen.0, "scores": scores])

  case "transcribe":
    guard let path = flags["file"]?.first, let identifier = flags["locale"]?.first else {
      throw Failure(code: "usage", message: "transcribe needs --file and --locale")
    }
    let locale = try await resolve(identifier)
    let transcript = try await transcribe(
      file: URL(fileURLWithPath: path), locale: locale, context: flags["context"] ?? [])
    emit(["language": identifier, "segments": transcript.segments])

  case "live":
    guard let identifier = flags["locale"]?.first else {
      throw Failure(code: "usage", message: "live needs --locale")
    }
    let locale = try await resolve(identifier)
    try await live(locale: locale, context: flags["context"] ?? [])

  default:
    throw Failure(code: "usage", message: "unknown command \(command)")
  }
}

func unit(_ model: NLEmbedding, _ text: String) -> [Double]? {
  guard let vector = model.vector(for: text) else { return nil }
  let norm = sqrt(vector.reduce(0) { $0 + $1 * $1 })
  guard norm.isFinite, norm > 0 else { return nil }
  return vector.map { $0 / norm }
}

// Open each installed model once per helper process. Only comparable revisions
// and languages may share a vector space. Never request an asset download.
func installedEmbeddings() -> ([NLLanguage: NLEmbedding], String) {
  var models: [NLLanguage: NLEmbedding] = [:]
  var versions: [String] = []
  for language in [NLLanguage.english, .french] {
    if let model = NLEmbedding.sentenceEmbedding(for: language) {
      models[language] = model
      versions.append("\(language.rawValue)-\(model.revision)-\(model.dimension)")
    }
  }
  return (models, versions.joined(separator: "/"))
}

func embeddings(_ texts: [String], _ models: [NLLanguage: NLEmbedding], _ version: String) {
  let rows: [Any] = texts.map { text -> Any in
    guard let language = NLLanguageRecognizer.dominantLanguage(for: text),
      let model = models[language], let vector = unit(model, text)
    else { return NSNull() }
    return ["language": language.rawValue, "vector": vector] as [String: Any]
  }
  emit(["model": version, "vectors": rows])
}

// Short excerpts only. No asset installation and no text in process arguments.
// Use a single language space for every candidate compared to the same note.
func similarities(_ texts: [String]) -> [Double] {
  guard (2...6).contains(texts.count), let first = texts.first,
    let language = NLLanguageRecognizer.dominantLanguage(for: first),
    language == .english || language == .french,
    let model = NLEmbedding.sentenceEmbedding(for: language)
  else { return [] }
  guard let source = unit(model, first) else { return [] }
  var scores = [Double]()
  for text in texts.dropFirst() {
    guard let other = unit(model, text) else { return [] }
    scores.append(zip(source, other).reduce(0) { $0 + $1.0 * $1.1 })
  }
  return scores
}

let arguments = CommandLine.arguments.dropFirst()
guard let command = arguments.first else {
  fail(Failure(code: "usage", message: "notabene-speech status|install|detect|transcribe|live"))
}
if command == "embeddings" || command == "embedding-worker" {
  let (models, version) = installedEmbeddings()
  while let line = readLine() {
    autoreleasepool {
      guard line.utf8.count <= 262144,
        let texts = try? JSONDecoder().decode([String].self, from: Data(line.utf8)),
        texts.count <= 32, texts.allSatisfy({ $0.utf8.count <= 4096 })
      else { fail(Failure(code: "usage", message: "invalid embedding batch")) }
      embeddings(texts, models, version)
    }
    if command == "embeddings" { break }
  }
  exit(0)
}
if command == "similarity" {
  guard let line = readLine(), line.utf8.count <= 65536,
    let texts = try? JSONDecoder().decode([String].self, from: Data(line.utf8))
  else { fail(Failure(code: "usage", message: "invalid excerpts")) }
  emit(similarities(texts))
  exit(0)
}
let flags = options(arguments.dropFirst())

if #available(macOS 26, *) {
  let semaphore = DispatchSemaphore(value: 0)
  Task {
    do {
      try await run(command, flags)
    } catch let failure as Failure {
      fail(failure)
    } catch {
      fail(Failure(code: "failed", message: error.localizedDescription))
    }
    semaphore.signal()
  }
  semaphore.wait()
} else {
  if command == "status" {
    emit(["available": false, "languages": [] as [Any], "reason": "unsupported_os"])
  } else {
    fail(Failure(code: "unsupported_os", message: "macOS 26 or later is required"))
  }
}
