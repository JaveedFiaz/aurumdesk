'use client';
import { Performance, PositionTable, Replays } from '../../components/trades';
import { PageHead } from '../../components/ui';

export default function HistoryPage() {
  return (
    <>
      <PageHead title="Trade history">Paper trades only, as the agent recorded them. The money is simulated.</PageHead>
      <section className="panel mt-5 max-w-4xl"><h2 className="panel-title">Performance</h2><Performance full /></section>
      <section className="panel mt-4 overflow-hidden"><h2 className="panel-title">Closed trades</h2><PositionTable state="closed" /></section>
      <section className="panel mt-4 overflow-hidden" aria-label="Replays"><h2 className="panel-title">Replays on past prices</h2><Replays /></section>
    </>
  );
}
