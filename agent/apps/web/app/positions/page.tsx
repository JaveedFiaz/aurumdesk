'use client';
import { useAgent } from '../../components/session';
import { PositionTable, usePositions, WaitingOrders } from '../../components/trades';
import { PageHead } from '../../components/ui';

export default function PositionsPage() {
  const { trades, settings } = useAgent().overview!;
  const demo = usePositions('open', 'DEMO').data?.positions;
  return (
    <>
      <PageHead title="Positions">{trades.openPositions} of {settings.risk.maxOpenTrades} allowed trades open.</PageHead>
      <section className="panel mt-5 overflow-hidden" aria-label="Open positions"><PositionTable state="open" /></section>
      {(settings.demoOrders || !!demo?.length) && <section className="panel mt-4 overflow-hidden" aria-label="Exness demo positions"><h2 className="panel-title">On your Exness demo account</h2><PositionTable state="open" environment="DEMO" /></section>}
      <section className="panel mt-4 overflow-hidden" aria-label="Waiting orders"><h2 className="panel-title">Waiting orders</h2><WaitingOrders /></section>
    </>
  );
}
