import { useEffect, useSyncExternalStore } from 'react';
import type { IntercomEngine } from '../lib/intercomLines';
import { IntercomBar } from './IntercomBar';

/** How often idle detection and deferred lines are evaluated. */
export const INTERCOM_TICK_MS = 500;

type LiveIntercomProps = {
  engine: IntercomEngine;
  /** False while the How to Play modal is open, so idle lines wait. */
  active: boolean;
};

/**
 * Renders the engine's current line. Subscribes through useSyncExternalStore,
 * so only this banner re-renders when the line changes.
 */
export function LiveIntercom({ engine, active }: LiveIntercomProps) {
  const message = useSyncExternalStore(engine.subscribe, engine.current, engine.current);

  useEffect(() => {
    if (!active) return undefined;
    // Coming back (tab switch, closing help) is not "idle" time.
    engine.activity();
    const id = window.setInterval(() => engine.tick(), INTERCOM_TICK_MS);
    return () => window.clearInterval(id);
  }, [engine, active]);

  return <IntercomBar message={message.text} trigger={message.trigger} variant={message.variant} hint={message.hint} />;
}
