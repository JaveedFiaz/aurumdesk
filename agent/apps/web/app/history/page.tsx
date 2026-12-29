'use client';
import { Performance, PositionTable, Replays, usePositions } from '../../components/trades';
import { useAgent } from '../../components/session';
import { PageHead } from '../../components/ui';

export default function HistoryPage() {
  const { demoOrders } = useAgent().overview!.settings, demo = usePositions('closed', 'DEMO').data?.positions;
  return (
    <>
      <PageHead title="Trade history">As the agent recorded them. Paper and demo money is simulated.</PageHead>
      <section className="panel mt-5 max-w-4xl"><h2 className="panel-title">Performance</h2><Performance full /></section>
      <section className="panel mt-4 overflow-hidden"><h2 className="panel-title">Closed paper trades</h2><PositionTable state="closed" /></section>
      {(demoOrders || !!demo?.length) && <section className="panel mt-4 overflow-hidden" aria-label="Exness demo history"><h2 className="panel-title">Closed on your Exness demo account</h2><PositionTable state="closed" environment="DEMO" /></section>}
      <section className="panel mt-4 overflow-hidden" aria-label="Replays"><h2 className="panel-title">Replays on past prices</h2><Replays /></section>
    </>
  );
}
