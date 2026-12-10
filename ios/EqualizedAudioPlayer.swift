import AVFoundation
import AudioToolbox

struct LocalEqualizer: Codable {
    static let frequencies: [Float] = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    var enabled = false
    var preamp: Float = 0
    var gains = Array(repeating: Float(0), count: LocalEqualizer.frequencies.count)
    var toneEnabled: Bool?
    var bass: Float?
    var treble: Float?
    var limiter: Bool?
}

protocol EngineAudioPlaying: AnyObject {
    var playing: Bool { get }
    var duration: Double { get }
    var position: Double { get }
    var finished: (() -> Void)? { get set }
    func configure(_ settings: LocalEqualizer)
    func setVolume(_ volume: Float)
    func play(from seconds: Double) throws
    func stop(at seconds: Double)
}

final class EqualizedAudioPlayer: EngineAudioPlaying {
    private let source: AudioSourceAccess
    private let file: AVAudioFile
    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let equalizer = AVAudioUnitEQ(numberOfBands: LocalEqualizer.frequencies.count + 2)
    private let limiter = AVAudioUnitEffect(audioComponentDescription: AudioComponentDescription(
        componentType: kAudioUnitType_Effect, componentSubType: kAudioUnitSubType_PeakLimiter,
        componentManufacturer: kAudioUnitManufacturer_Apple, componentFlags: 0, componentFlagsMask: 0))
    private var startFrame: AVAudioFramePosition = 0
    private var generation = UUID()
    var finished: (() -> Void)?

    var playing: Bool { node.isPlaying && engine.isRunning }
    var duration: Double { Double(file.length) / file.processingFormat.sampleRate }
    var position: Double {
        let frame = playing ? (node.lastRenderTime.flatMap { node.playerTime(forNodeTime: $0)?.sampleTime } ?? 0) : 0
        return min(duration, Double(startFrame + max(0, frame)) / file.processingFormat.sampleRate)
    }

    init(source: AudioSourceAccess, settings: LocalEqualizer) throws {
        self.source = source
        file = try AVAudioFile(forReading: source.url)
        let format = file.processingFormat
        guard format.sampleRate > 0, (1...2).contains(format.channelCount),
              file.length > 0, file.length <= Int64(UInt32.max) else {
            throw CocoaError(.fileReadUnsupportedScheme)
        }
        engine.attach(node)
        engine.attach(equalizer)
        engine.attach(limiter)
        engine.connect(node, to: equalizer, format: format)
        engine.connect(equalizer, to: limiter, format: format)
        engine.connect(limiter, to: engine.mainMixerNode, format: format)
        for (band, frequency) in zip(equalizer.bands, LocalEqualizer.frequencies) {
            band.filterType = .parametric
            band.frequency = min(frequency, Float(format.sampleRate * 0.45))
            band.bandwidth = 1
            band.bypass = Double(frequency) >= format.sampleRate * 0.45
        }
        let bass = equalizer.bands[LocalEqualizer.frequencies.count]
        bass.filterType = .lowShelf
        bass.frequency = min(150, Float(format.sampleRate * 0.4))
        let treble = equalizer.bands[LocalEqualizer.frequencies.count + 1]
        treble.filterType = .highShelf
        treble.frequency = min(5000, Float(format.sampleRate * 0.4))
        configure(settings)
    }

    func configure(_ settings: LocalEqualizer) {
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

    func stop(at seconds: Double) {
        generation = UUID()
        node.stop()
        engine.stop()
        startFrame = min(file.length, AVAudioFramePosition(max(0, seconds) * file.processingFormat.sampleRate))
    }
}
