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

func unit(_ vector: [Double]) -> [Double]? {
  let norm = sqrt(vector.reduce(0) { $0 + $1 * $1 })
  guard norm.isFinite, norm > 0 else { return nil }
  return vector.map { $0 / norm }
}

struct Passage: Decodable {
  let text: String
  /// What the rest of the note is written in, for a passage too short to tell.
  let language: String?
}

// Ordinary sentences about nothing in particular. Every vector of the
// contextual model shares a large part with all others of its language. Its
// average over these is taken away, which is what lets texts be compared.
// A change here moves every vector: change `recipe` with it.
let ordinary: [NLLanguage: [String]] = [
  .english: [
    "The train leaves the station at half past seven every morning.",
    "She painted the kitchen walls a pale shade of green.",
    "Heavy rain is expected along the coast this weekend.",
    "The committee will publish its report in the autumn.",
    "He tuned the guitar before walking on stage.",
    "Most birds build their nests in early spring.",
    "The museum is closed on Mondays and public holidays.",
    "A good knife should be sharpened at least once a month.",
    "The bridge was designed to withstand strong winds.",
    "They walked through the forest until it grew dark.",
    "The company hired twenty new engineers last year.",
    "Water the plants twice a week during the summer.",
    "The old lighthouse can be seen from ten miles away.",
    "Her novel was translated into more than thirty languages.",
    "The printer is out of paper again.",
    "Farmers in the valley grow olives and grapes.",
    "The patient should rest for two days after the operation.",
    "Our team lost the final by a single point.",
    "The recipe calls for butter, sugar and three eggs.",
    "Astronomers discovered a small planet orbiting a distant star.",
    "The city council voted to widen the main road.",
    "This fabric is soft, light and easy to wash.",
    "The dog slept beside the fireplace all evening.",
    "Prices of fresh vegetables usually fall in June.",
    "The orchestra rehearsed the second movement three times.",
    "A map of the region hangs on the classroom wall.",
    "The glacier has been retreating for several decades.",
    "Please sign the form and return it by Friday.",
    "The actor forgot his lines during the first act.",
    "Ships once carried spices, silk and tea across the ocean.",
    "The software update fixes a problem with the camera.",
    "Children learn to read at different ages.",
    "The cathedral took almost two centuries to complete.",
    "An electric motor turns the wheel at constant speed.",
    "The teacher wrote a long equation on the board.",
    "Wolves were hunted until few remained in the country.",
    "The theory explains only part of the observations.",
    "Voters went to the polls in record numbers.",
    "He keeps his passport in a drawer near the door.",
    "The lake freezes over in January."
  ],
  .french: [
    "Le train quitte la gare à sept heures et demie chaque matin.",
    "Elle a peint les murs de la cuisine en vert pâle.",
    "De fortes pluies sont attendues sur la côte ce week-end.",
    "La commission publiera son rapport à l’automne.",
    "Il a accordé sa guitare avant de monter sur scène.",
    "La plupart des oiseaux construisent leur nid au début du printemps.",
    "Le musée est fermé le lundi et les jours fériés.",
    "Un bon couteau doit être aiguisé au moins une fois par mois.",
    "Le pont a été conçu pour résister aux vents violents.",
    "Ils ont marché dans la forêt jusqu’à la tombée de la nuit.",
    "L’entreprise a embauché vingt ingénieurs l’année dernière.",
    "Arrosez les plantes deux fois par semaine pendant l’été.",
    "Le vieux phare se voit à quinze kilomètres.",
    "Son livre a été traduit dans plus de trente langues.",
    "Il n’y a plus de papier dans l’imprimante.",
    "Les agriculteurs de la vallée cultivent des olives et du raisin.",
    "Le patient doit se reposer deux jours après l’opération.",
    "Notre équipe a perdu la finale d’un seul point.",
    "La recette demande du beurre, du sucre et trois œufs.",
    "Des astronomes ont découvert une petite planète autour d’une étoile lointaine.",
    "Le conseil municipal a voté l’élargissement de la route principale.",
    "Ce tissu est doux, léger et facile à laver.",
    "Le chien a dormi près de la cheminée toute la soirée.",
    "Le prix des légumes frais baisse souvent en juin.",
    "L’orchestre a répété trois fois le deuxième mouvement.",
    "Une carte de la région est accrochée au mur de la classe.",
    "Le glacier recule depuis plusieurs décennies.",
    "Merci de signer le formulaire et de le renvoyer avant vendredi.",
    "L’acteur a oublié son texte pendant le premier acte.",
    "Les navires transportaient autrefois des épices, de la soie et du thé.",
    "La mise à jour du logiciel corrige un problème de caméra.",
    "Les enfants apprennent à lire à des âges différents.",
    "Il a fallu presque deux siècles pour achever la cathédrale.",
    "Un moteur électrique fait tourner la roue à vitesse constante.",
    "Le professeur a écrit une longue équation au tableau.",
    "Les loups ont été chassés jusqu’à presque disparaître du pays.",
    "La théorie n’explique qu’une partie des observations.",
    "Les électeurs se sont déplacés en nombre record.",
    "Il garde son passeport dans un tiroir près de la porte.",
    "Le lac gèle en janvier."
  ],
]
let recipe = "1"

/// macOS's models, opened once per helper process. The contextual one reads
/// both languages and is much the better. The older pair serves a Mac that
/// does not have it yet. Nothing here asks macOS to download anything.
final class Embedder {
  private(set) var version = ""
  private var contextual: NLContextualEmbedding?
  private var usual: [NLLanguage: [Double]] = [:]
  private var older: [NLLanguage: NLEmbedding] = [:]
  private let ignored: Set<String>

  init(ignoring words: Set<String>) {
    ignored = words
    if let model = NLContextualEmbedding(language: .french), model.languages.contains(.english),
      model.hasAvailableAssets, (try? model.load()) != nil
    {
      contextual = model
      version = "apple-contextual/\(model.modelIdentifier)-\(model.revision)/\(recipe)"
      return
    }
    var versions: [String] = []
    for language in [NLLanguage.english, .french] {
      if let model = NLEmbedding.sentenceEmbedding(for: language) {
        older[language] = model
        versions.append("\(language.rawValue)-\(model.revision)-\(model.dimension)")
      }
    }
    version = versions.joined(separator: "/")
  }

  /// The average of a language, worked out when it is first needed: a question
  /// must not wait for the one it is not written in.
  private func average(
    _ model: NLContextualEmbedding, _ language: NLLanguage
  ) -> [Double]? {
    if let known = usual[language] { return known }
    var sum = [Double](repeating: 0, count: model.dimension)
    var count = 0.0
    for sentence in ordinary[language] ?? [] {
      for (_, vector) in tokens(model, sentence, language) {
        for i in sum.indices { sum[i] += vector[i] }
        count += 1
      }
    }
    guard count > 0 else { return nil }
    usual[language] = sum.map { $0 / count }
    return usual[language]
  }

  private func tokens(
    _ model: NLContextualEmbedding, _ text: String, _ language: NLLanguage
  ) -> [(Substring, [Double])] {
    guard let result = try? model.embeddingResult(for: text, language: language) else { return [] }
    var found: [(Substring, [Double])] = []
    result.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { vector, range in
      found.append((text[range], vector))
      return true
    }
    return found
  }

  /// Words that say what a text is about, as `is_content_word` in the core.
  private func telling(_ word: Substring) -> Bool {
    let folded = word.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil)
      .lowercased()
    return !ignored.contains(folded) && word.contains(where: \.isLetter)
      && (folded.count >= 3 || word.contains(where: { $0.isNumber || $0.isUppercase }))
  }

  func vector(_ text: String, _ language: NLLanguage) -> [Double]? {
    guard let model = contextual else {
      return older[language]?.vector(for: text).flatMap(unit)
    }
    guard let usual = average(model, language) else { return nil }
    var all = [Double](repeating: 0, count: model.dimension)
    var kept = all
    var some = false
    // The model reads 256 tokens at most and would drop the rest.
    for part in pieces(text) {
      for (word, vector) in tokens(model, part, language) {
        guard let vector = unit(zip(vector, usual).map { $0 - $1 }) else { continue }
        for i in all.indices { all[i] += vector[i] }
        if telling(word) {
          some = true
          for i in kept.indices { kept[i] += vector[i] }
        }
      }
    }
    return unit(some ? kept : all)
  }

  private func pieces(_ text: String) -> [String] {
    var result: [String] = []
    var rest = Substring(text)
    while rest.count > 450 {
      let limit = rest.index(rest.startIndex, offsetBy: 450)
      let cut = rest[..<limit].lastIndex(of: " ") ?? limit
      result.append(String(rest[..<cut]))
      rest = rest[cut...].drop(while: { $0 == " " })
    }
    if !rest.isEmpty { result.append(String(rest)) }
    return result
  }

  /// The language to read a passage in, or `nil` for one that is neither.
  func language(of passage: Passage) -> NLLanguage? {
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(passage.text)
    let best = recognizer.languageHypotheses(withMaximum: 1).first
    let known: (NLLanguage?) -> NLLanguage? = { $0 == .english || $0 == .french ? $0 : nil }
    if let hint = known(passage.language.map { NLLanguage($0) }),
      passage.text.count < 40 || (best?.value ?? 0) < 0.75
    {
      return hint
    }
    return known(best?.key)
  }
}

func embeddings(_ passages: [Passage], _ embedder: Embedder) {
  let rows: [Any] = passages.map { passage -> Any in
    guard let language = embedder.language(of: passage),
      let vector = embedder.vector(passage.text, language)
    else { return NSNull() }
    return ["language": language.rawValue, "vector": vector] as [String: Any]
  }
  emit(["model": embedder.version, "vectors": rows])
}

let arguments = CommandLine.arguments.dropFirst()
guard let command = arguments.first else {
  fail(Failure(code: "usage", message: "notabene-speech status|install|detect|transcribe|live"))
}
if command == "embedding-worker" {
  let ignored = Set((arguments.dropFirst().first ?? "").split(separator: ",").map(String.init))
  let embedder = Embedder(ignoring: ignored)
  while let line = readLine() {
    autoreleasepool {
      guard line.utf8.count <= 262144,
        let passages = try? JSONDecoder().decode([Passage].self, from: Data(line.utf8)),
        passages.count <= 32, passages.allSatisfy({ $0.text.utf8.count <= 4096 })
      else { fail(Failure(code: "usage", message: "invalid embedding batch")) }
      embeddings(passages, embedder)
    }
  }
  exit(0)
}
if command == "embedding-assets" {
  // Only after the student asks for it in Settings. The files are Apple's.
  guard let model = NLContextualEmbedding(language: .french) else {
    fail(Failure(code: "unavailable", message: "no contextual model"))
  }
  let done = DispatchSemaphore(value: 0)
  var available = model.hasAvailableAssets
  if !available {
    model.requestAssets { result, _ in
      available = result == .available
      done.signal()
    }
    _ = done.wait(timeout: .now() + 600)
  }
  emit(["available": available])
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
