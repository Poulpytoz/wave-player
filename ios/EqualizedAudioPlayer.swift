import AVFoundation

struct LocalEqualizer: Codable {
    static let frequencies: [Float] = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
    var enabled = false
    var preamp: Float = 0
    var gains = Array(repeating: Float(0), count: LocalEqualizer.frequencies.count)
}

final class EqualizedAudioPlayer {
    private let file: AVAudioFile
    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let equalizer = AVAudioUnitEQ(numberOfBands: LocalEqualizer.frequencies.count)
    private let speed = AVAudioUnitTimePitch()
    private var startFrame: AVAudioFramePosition = 0
    private var generation = UUID()
    var finished: (() -> Void)?

    var playing: Bool { node.isPlaying && engine.isRunning }
    var duration: Double { Double(file.length) / file.processingFormat.sampleRate }
    var position: Double {
        let frame = playing ? (node.lastRenderTime.flatMap { node.playerTime(forNodeTime: $0)?.sampleTime } ?? 0) : 0
        return min(duration, Double(startFrame + max(0, frame)) / file.processingFormat.sampleRate)
    }

    init(url: URL, settings: LocalEqualizer, rate: Float) throws {
        file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        guard format.sampleRate > 0, (1...2).contains(format.channelCount),
              file.length > 0, file.length <= Int64(UInt32.max) else {
            throw CocoaError(.fileReadUnsupportedScheme)
        }
        engine.attach(node)
        engine.attach(equalizer)
        engine.attach(speed)
        engine.connect(node, to: equalizer, format: format)
        engine.connect(equalizer, to: speed, format: format)
        engine.connect(speed, to: engine.mainMixerNode, format: format)
        for (index, band) in equalizer.bands.enumerated() {
            let frequency = LocalEqualizer.frequencies[index]
            band.filterType = .parametric
            band.frequency = min(frequency, Float(format.sampleRate * 0.45))
            band.bandwidth = 1
            band.bypass = Double(frequency) >= format.sampleRate * 0.45
        }
        configure(settings)
        setRate(rate)
    }

    func configure(_ settings: LocalEqualizer) {
        equalizer.globalGain = settings.preamp
        for (band, gain) in zip(equalizer.bands, settings.gains) { band.gain = gain }
    }

    func setRate(_ rate: Float) { speed.rate = rate }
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
