import { useEffect, useState } from 'react';
import { formatTanaDate, formatTanaTime } from '../lib/time.ts';

interface ClockTanaProps {
  serverOffsetMs: number;
  compact?: boolean;
}

export function ClockTana({ serverOffsetMs, compact = false }: ClockTanaProps) {
  const [nowMs, setNowMs] = useState(() => Date.now() + serverOffsetMs);

  useEffect(() => {
    setNowMs(Date.now() + serverOffsetMs);
    const timer = window.setInterval(() => {
      setNowMs(Date.now() + serverOffsetMs);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [serverOffsetMs]);

  const current = new Date(nowMs);

  if (compact) {
    return (
      <span className="font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap shrink-0">
        {formatTanaTime(current)} EAT
      </span>
    );
  }

  return (
    <div className="flex items-baseline gap-2 text-slate-700">
      <span className="font-mono text-sm font-medium tabular-nums text-slate-900 whitespace-nowrap shrink-0">
        {formatTanaTime(current)}
      </span>
      <span aria-hidden="true" className="text-slate-300">
        ·
      </span>
      <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
        {formatTanaDate(current)} (Antananarivo)
      </span>
    </div>
  );
}
