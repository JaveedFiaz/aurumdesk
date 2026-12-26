'use client';
import { useAgent } from '../../components/session';
import { PositionTable, WaitingOrders } from '../../components/trades';
import { PageHead } from '../../components/ui';

export default function PositionsPage() {
  const { trades, settings } = useAgent().overview!;
  return (
    <>
      <PageHead title="Positions">{trades.openPositions} of {settings.risk.maxOpenTrades} allowed trades open.</PageHead>
      <section className="panel mt-5 overflow-hidden" aria-label="Open positions"><PositionTable state="open" /></section>
      <section className="panel mt-4 overflow-hidden" aria-label="Waiting orders"><h2 className="panel-title">Waiting orders</h2><WaitingOrders /></section>
    </>
  );
}
