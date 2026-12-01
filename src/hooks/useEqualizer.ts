import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocalStorage } from './useLocalStorage';
import { recordPlaybackEvent } from '../lib/playback-diagnostics';

export const EQ_BANDS = [
  { frequency: 60, label: '60 Hz', name: 'Graves' },
  { frequency: 250, label: '250 Hz', name: 'Bas médiums' },
  { frequency: 1000, label: '1 kHz', name: 'Médiums' },
  { frequency: 4000, label: '4 kHz', name: 'Hauts médiums' },
  { frequency: 12000, label: '12 kHz', name: 'Aigus' }
];

export const EQ_LIMIT = 12;
export const EQ_PRESETS = [
  { id: 'flat', name: 'Neutre', gains: [0, 0, 0, 0, 0] },
  { id: 'bass', name: 'Graves renforcés', gains: [6, 2, 0, 0, 0] },
  { id: 'voice', name: 'Voix', gains: [-3, -2, 2, 4, 0] },
  { id: 'treble', name: 'Aigus renforcés', gains: [0, 0, 0, 2, 5] }
];

type EqualizerStatus = 'off' | 'starting' | 'on';

export interface EqualizerControls {
  supported: boolean;
  status: EqualizerStatus;
  error: string;
  gains: number[];
  onToggle: () => void;
  onGains: (gains: number[]) => void;
}

interface EqualizerNodes {
  filters: BiquadFilterNode[];
  headroom: GainNode;
}

interface EqualizerGraph {
  audio: HTMLAudioElement;
  context: AudioContext;
  nodes: EqualizerNodes | null;
  restoreAudioSession: () => void;
  stopLogging: () => void;
}

function setPlaybackAudioSession() {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  const previousType = session?.type;
  if (!session || !previousType) return () => {};
  try { session.type = 'playback'; } catch { /* Optional browser API. */ }
  return () => {
    try { session.type = previousType; } catch { /* Optional browser API. */ }
  };
}

function applyGains(context: AudioContext, nodes: EqualizerNodes, gains: number[], immediate = false) {
  const now = context.currentTime;
  const change = (param: AudioParam, value: number) => {
    param.cancelScheduledValues(now);
    if (immediate) param.setValueAtTime(value, now);
    else param.setTargetAtTime(value, now, 0.025);
  };

  // The positive gains bound the boost of the cascaded filters, even when bands overlap.
  const boost = gains.reduce((sum, gain) => sum + Math.max(0, gain), 0);
  change(nodes.headroom.gain, 10 ** (-boost / 20));
  nodes.filters.forEach((filter, index) => change(filter.gain, gains[index]));
}

export function useEqualizer() {
  const [storedGains, setGains] = useLocalStorage<number[]>('wave.equalizerGains', EQ_PRESETS[0].gains);
  const gains = useMemo(() => EQ_BANDS.map((_, index) => {
    const gain = Array.isArray(storedGains) ? storedGains[index] : 0;
    return Number.isFinite(gain) ? Math.max(-EQ_LIMIT, Math.min(EQ_LIMIT, Math.round(gain))) : 0;
  }), [storedGains]);
  const gainsRef = useRef(gains);
  gainsRef.current = gains;
  const graphRef = useRef<EqualizerGraph | null>(null);
  const [status, setStatus] = useState<EqualizerStatus>('off');
  const [error, setError] = useState('');
  const supported = typeof AudioContext !== 'undefined';

  const closeGraph = useCallback(() => {
    const graph = graphRef.current;
    graphRef.current = null;
    if (!graph) return;
    graph.stopLogging();
    void graph.context.close().catch(() => undefined);
    graph.restoreAudioSession();
  }, []);

  const enable = async (audio: HTMLAudioElement) => {
    if (!supported || graphRef.current) return;
    setStatus('starting');
    recordPlaybackEvent('equalizer.enable');
    setError('');
    let graph: EqualizerGraph | undefined;
    let timeout: number | undefined;
    try {
      const context = new AudioContext();
      const logState = () => recordPlaybackEvent('equalizer.context', { state: context.state });
      context.addEventListener('statechange', logState);
      graph = {
        audio, context, nodes: null,
        restoreAudioSession: setPlaybackAudioSession(),
        stopLogging: () => context.removeEventListener('statechange', logState)
      };
      graphRef.current = graph;
      // Start the context during the click before routing playback through it.
      await Promise.race([
        context.resume(),
        new Promise<never>((_, reject) => {
          timeout = window.setTimeout(() => reject(new Error('Audio context did not start')), 3000);
        })
      ]);
      if (graphRef.current !== graph) return;
      if (context.state !== 'running') throw new Error('Audio context is not running');
      const headroom = context.createGain();
      const filters = EQ_BANDS.map(({ frequency }) => {
        const filter = context.createBiquadFilter();
        filter.type = 'peaking';
        filter.frequency.value = Math.min(frequency, context.sampleRate * 0.49);
        filter.Q.value = 0.9;
        return filter;
      });
      const nodes = { headroom, filters };
      applyGains(context, nodes, gainsRef.current, true);
      let output: AudioNode = headroom;
      for (const filter of filters) output = output.connect(filter);
      output.connect(context.destination);
      context.createMediaElementSource(audio).connect(headroom);
      graph.nodes = nodes;
      setStatus('on');
    } catch (error) {
      if (graph && graphRef.current !== graph) return;
      recordPlaybackEvent('equalizer.rejected', { error: error instanceof Error ? error.name : 'unknown' });
      closeGraph();
      setStatus('off');
      setError("L’égaliseur n’a pas pu démarrer. La lecture directe reste disponible.");
    } finally {
      window.clearTimeout(timeout);
    }
  };

  const disable = () => {
    recordPlaybackEvent('equalizer.disable');
    closeGraph();
    setStatus('off');
    setError('');
  };

  const resume = useCallback(() => {
    const graph = graphRef.current;
    if (graph?.nodes && graph.context.state !== 'running') {
      void graph.context.resume().catch(error => {
        recordPlaybackEvent('equalizer.resume-rejected', { error: error instanceof Error ? error.name : 'unknown' });
      });
    }
  }, []);

  useEffect(() => {
    const graph = graphRef.current;
    if (graph?.nodes) applyGains(graph.context, graph.nodes, gains);
  }, [gains]);

  useEffect(() => {
    const resumeInForeground = () => {
      if (document.visibilityState === 'visible' && graphRef.current?.audio.paused === false) resume();
    };
    document.addEventListener('visibilitychange', resumeInForeground);
    return () => {
      document.removeEventListener('visibilitychange', resumeInForeground);
      closeGraph();
    };
  }, [closeGraph, resume]);

  return { supported, status, error, gains, setGains, enable, disable, resume };
}
