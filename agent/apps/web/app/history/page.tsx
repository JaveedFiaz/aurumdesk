'use client';
import { useAgent } from '../../components/session';
import { Performance, PositionTable } from '../../components/trades';
import { PageHead } from '../../components/ui';

export default function HistoryPage() {
  const { trades } = useAgent().overview!;
  return (
    <>
      <PageHead title="Trade history">Paper trades only, as the agent recorded them.</PageHead>
      <section className="panel mt-5 max-w-3xl"><h2 className="panel-title">Performance</h2><Performance trades={trades} /></section>
      <section className="panel mt-4 overflow-hidden"><h2 className="panel-title">Closed trades</h2><PositionTable state="closed" /></section>
    </>
  );
}
