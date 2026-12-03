import React, { useState } from 'react';
import { DownOutlined, RightOutlined } from '@ant-design/icons';

interface StatsPageLayoutProps {
  filters: React.ReactNode;
  metrics: React.ReactNode;
  summary: React.ReactNode;
  details: React.ReactNode;
  lastRefresh: string;
}

function ReportSection({ label, className, children, lastRefresh }: {
  label: string;
  className: string;
  children: React.ReactNode;
  lastRefresh?: string;
}) {
  const [expanded, setExpanded] = useState(true);
  const action = (expanded ? '收起' : '展开') + label;
  return (
    <section className={className} aria-label={label}>
      <div className="fee-section-controls">
        {lastRefresh && <small>上次刷新：{lastRefresh}</small>}
        <button className="fee-toggle" aria-label={action} title={action}
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? <DownOutlined /> : <><RightOutlined /> {label}</>}
        </button>
      </div>
      {expanded && children}
    </section>
  );
}

export default function StatsPageLayout({ filters, metrics, summary, details, lastRefresh }: StatsPageLayoutProps) {
  return (
    <div className="stats-page-layout">
      <div className="stats-page-layout__sticky">
        <ReportSection label="费用概览" className="stats-page-layout__metrics" lastRefresh={lastRefresh}>{metrics}</ReportSection>
        <ReportSection label="筛选条件" className="stats-page-layout__filters">{filters}</ReportSection>
      </div>
      {summary && <div className="stats-page-layout__summary">{summary}</div>}
      <div className="stats-page-layout__details">{details}</div>
    </div>
  );
}
