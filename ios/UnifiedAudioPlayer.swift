import AVFoundation
import AudioToolbox

/// Isolated two-deck engine. The existing playback backend remains the default
/// until real-device transition and route tests have passed.
final class UnifiedAudioPlayer: EngineAudioPlaying {
    private struct Deck {
        let source: AudioSourceAccess
        let file: AVAudioFile
        let node: AVAudioPlayerNode
    }

    private let engine = AVAudioEngine()
    private let mix = AVAudioMixerNode()
    private let equalizer = AVAudioUnitEQ(numberOfBands: LocalEqualizer.frequencies.count + 2)
    private let limiter = AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
        componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_PeakLimiter,
        componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
    private let nodes = [AVAudioPlayerNode(), AVAudioPlayerNode()]
    private var active = 0
    private var source: AudioSourceAccess
    private var file: AVAudioFile
    private var next: (source: AudioSourceAccess, file: AVAudioFile)?
    private var fadingSource: AudioSourceAccess?
    private var fadeTimer: Timer?
    private var startFrame: AVAudioFramePosition = 0
    private var generation = UUID()
    var finished: (() -> Void)?

    var playing: Bool { nodes[active].isPlaying && engine.isRunning }
    var duration: Double { Double(file.length) / file.processingFormat.sampleRate }
    var position: Double {
        let node = nodes[active]
        let frame = node.isPlaying ? (node.lastRenderTime.flatMap { node.playerTime(forNodeTime: $0)?.sampleTime } ?? 0) : 0
        return min(duration, Double(startFrame + max(0, frame)) / file.processingFormat.sampleRate)
    }

    init(source: AudioSourceAccess, settings: LocalEqualizer) throws {
        self.source = source
        file = try AVAudioFile(forReading: source.url)
        let format = file.processingFormat
        guard format.sampleRate > 0, (1...2).contains(format.channelCount), file.length > 0,
              file.length <= Int64(UInt32.max) else { throw CocoaError(.fileReadUnsupportedScheme) }
        nodes.forEach(engine.attach)
        engine.attach(mix)
        engine.attach(equalizer)
        engine.attach(limiter)
        // The mixer converts each deck to the output format before shared processing.
        for node in nodes { engine.connect(node, to: mix, format: format) }
        engine.connect(mix, to: equalizer, format: engine.mainMixerNode.outputFormat(forBus: 0))
        engine.connect(equalizer, to: limiter, format: nil)
        engine.connect(limiter, to: engine.mainMixerNode, format: nil)
        for (band, frequency) in zip(equalizer.bands, LocalEqualizer.frequencies) {
            band.filterType = .parametric
            band.frequency = min(frequency, Float(format.sampleRate * 0.45))
            band.bandwidth = 1
        }
        equalizer.bands[LocalEqualizer.frequencies.count].filterType = .lowShelf
        equalizer.bands[LocalEqualizer.frequencies.count].frequency = 150
        equalizer.bands[LocalEqualizer.frequencies.count + 1].filterType = .highShelf
        equalizer.bands[LocalEqualizer.frequencies.count + 1].frequency = 5000
        configure(settings)
    }

    func configure(_ settings: LocalEqualizer) {
        equalizer.bypass = !settings.enabled
        equalizer.globalGain = settings.preamp
        for (band, gain) in zip(equalizer.bands, settings.gains) { band.gain = gain }
        let bass = equalizer.bands[LocalEqualizer.frequencies.count]
        let treble = equalizer.bands[LocalEqualizer.frequencies.count + 1]
        bass.gain = settings.bass ?? 0
        treble.gain = settings.treble ?? 0
        bass.bypass = settings.toneEnabled != true
        treble.bypass = settings.toneEnabled != true
        limiter.bypass = settings.limiter != true
    }

    func setVolume(_ volume: Float) { engine.mainMixerNode.outputVolume = volume }

    func play(from seconds: Double) throws {
        stop(at: seconds)
        let remaining = file.length - startFrame
        guard remaining > 0 else { return }
        let token = generation
        try engine.start()
        let node = nodes[active]
        node.scheduleSegment(file, startingFrame: startFrame, frameCount: AVAudioFrameCount(remaining), at: nil,
                             completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == token else { return }
                self.stop(at: self.duration)
                self.finished?()
            }
        }
        node.play()
    }

    func prepareNext(_ source: AudioSourceAccess) throws {
        let file = try AVAudioFile(forReading: source.url)
        guard file.length > 0, file.length <= Int64(UInt32.max),
              (1...2).contains(file.processingFormat.channelCount) else { throw CocoaError(.fileReadUnsupportedScheme) }
        next = (source, file)
    }

    /// Begin an overlap. The caller advances its queue when this returns true.
    @discardableResult
    func crossfade(seconds: Double, incomingGain: Float) -> Bool {
        guard playing, let next, seconds > 0 else { return false }
        let outgoing = nodes[active]
        let incomingIndex = 1 - active
        let incoming = nodes[incomingIndex]
        incoming.stop()
        incoming.volume = 0
        generation = UUID() // The outgoing completion must not advance twice.
        let token = generation
        incoming.scheduleSegment(next.file, startingFrame: 0, frameCount: AVAudioFrameCount(next.file.length), at: nil,
                                 completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async { [weak self] in
                guard let self, self.generation == token else { return }
                self.stop(at: self.duration)
                self.finished?()
            }
        }
        incoming.play()
        fadingSource = source
        source = next.source
        file = next.file
        self.next = nil
        active = incomingIndex
        startFrame = 0
        fadeTimer?.invalidate()
        let start = Date()
        let oldGain = outgoing.volume
        let timer = Timer(timeInterval: 0.02, repeats: true) { [weak self, weak outgoing, weak incoming] timer in
            guard let self, let outgoing, let incoming, self.generation == token else { timer.invalidate(); return }
            let fraction = min(1, Date().timeIntervalSince(start) / seconds)
            outgoing.volume = oldGain * Float(1 - fraction)
            incoming.volume = incomingGain * Float(fraction)
            if fraction >= 1 {
                timer.invalidate()
                self.fadeTimer = nil
                outgoing.stop()
                self.fadingSource = nil
            }
        }
        fadeTimer = timer
        RunLoop.main.add(timer, forMode: .common)
        return true
    }

    func stop(at seconds: Double) {
        generation = UUID()
        fadeTimer?.invalidate()
        fadeTimer = nil
        nodes.forEach { $0.stop(); $0.volume = 1 }
        engine.stop()
        next = nil
        fadingSource = nil
        startFrame = min(file.length, AVAudioFramePosition(max(0, seconds) * file.processingFormat.sampleRate))
    }
}
