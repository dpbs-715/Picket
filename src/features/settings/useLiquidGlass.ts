import { useRef, useState } from 'react';

export interface LiquidGlassSetting {
  enabled: boolean | undefined;
  saving: boolean;
  saveFailed: boolean;
  setEnabled(enabled: boolean): void;
}

export function useLiquidGlass(
  enabled: boolean | undefined,
  setLiquidGlass: ((enabled: boolean) => Promise<boolean>) | undefined,
  onSaved: (enabled: boolean) => void,
): LiquidGlassSetting {
  const [pending, setPending] = useState<boolean>();
  const [saveFailed, setSaveFailed] = useState(false);
  const inFlight = useRef(false);

  async function save(next: boolean) {
    if (!setLiquidGlass || enabled === undefined || next === enabled || inFlight.current) return;
    inFlight.current = true;
    setPending(next);
    setSaveFailed(false);
    try {
      onSaved(await setLiquidGlass(next));
    } catch {
      setSaveFailed(true);
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }

  return {
    enabled: pending ?? enabled,
    saving: pending !== undefined,
    saveFailed,
    setEnabled: (next) => void save(next),
  };
}
