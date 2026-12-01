interface NavigatorAudioSession extends EventTarget {
  type: 'auto' | 'playback' | 'transient' | 'transient-solo' | 'ambient';
  readonly state?: 'active' | 'inactive' | 'interrupted';
}

interface Navigator {
  audioSession?: NavigatorAudioSession;
}
