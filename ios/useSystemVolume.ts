import { useLayoutEffect, useRef } from 'react';

type VolumeFrame = { visible: boolean; x?: number; y?: number; width?: number; height?: number };

export function useSystemVolume(active: boolean, send: (action: string, value: VolumeFrame) => void) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!active || !slot.current) return;
    const element = slot.current;
    const scroll = element.closest('.offline-player-scroll');
    let frame = 0;
    let lastFrame = '';
    const update = () => {
      frame = 0;
      const rect = element.getBoundingClientRect();
      const viewport = scroll?.getBoundingClientRect();
      const visible = rect.bottom > Math.max(0, viewport?.top ?? 0) &&
        rect.top < Math.min(window.innerHeight, viewport?.bottom ?? window.innerHeight) && rect.width > 0;
      const nextFrame = [visible, rect.left, rect.top, rect.width, rect.height]
        .map(value => typeof value === 'number' ? Math.round(value * 10) / 10 : value).join(':');
      if (nextFrame === lastFrame) return;
      lastFrame = nextFrame;
      send('systemVolumeFrame', { visible, x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    update();
    scroll?.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(element);
    // Waveform and artwork can move the native slider without changing the slot size.
    const positionCheck = window.setInterval(schedule, 150);
    return () => {
      window.clearInterval(positionCheck);
      scroll?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      send('systemVolumeFrame', { visible: false });
    };
  }, [active, send]);
  return slot;
}
