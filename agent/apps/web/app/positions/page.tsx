'use client';
import { useAgent } from '../../components/session';
import { PositionTable } from '../../components/trades';
import { PageHead } from '../../components/ui';

export default function PositionsPage() {
  const { trades, settings } = useAgent().overview!;
  return (
    <>
      <PageHead title="Positions">{trades.openPositions} of {settings.risk.maxOpenTrades} allowed trades open.</PageHead>
      <section className="panel mt-5 overflow-hidden" aria-label="Open positions"><PositionTable state="open" /></section>
    </>
  );
}
