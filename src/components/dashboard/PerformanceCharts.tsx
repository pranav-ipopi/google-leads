'use client';

import React from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatCurrency, formatNumber } from '@/lib/format';
import type {
  DailyPerformancePoint,
  SpendingOverviewReport,
} from '@/types/ads';

function shortDateLabel(isoDate: unknown): string {
  const s = String(isoDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [, m, d] = s.split('-');
    const months = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    const mLabel = months[Number(m) - 1] || m;
    return `${mLabel} ${Number(d)}`;
  }
  return s;
}

const DARK_TOOLTIP_STYLE = {
  backgroundColor: '#0f172a',
  border: '1px solid rgba(255, 255, 255, 0.1)',
  borderRadius: '12px',
  boxShadow: '0 16px 32px -8px rgba(15, 23, 42, 0.35)',
  padding: '10px 14px',
  fontSize: '12px',
};

const DARK_TOOLTIP_ITEM_STYLE = {
  color: '#f8fafc',
  fontWeight: 600,
  padding: '2px 0',
};

const DARK_TOOLTIP_LABEL_STYLE = {
  color: '#94a3b8',
  fontSize: '11px',
  fontWeight: 600,
  marginBottom: '4px',
};

export function GoogleAdsPerformanceCharts({
  series,
  campaignSpending,
  currencyCode,
}: {
  series: DailyPerformancePoint[];
  campaignSpending: SpendingOverviewReport['campaignSpending'];
  currencyCode: string;
}) {
  const topCampaigns = campaignSpending.slice(0, 8).map((c) => ({
    name:
      c.campaignName.length > 24
        ? `${c.campaignName.slice(0, 22)}…`
        : c.campaignName,
    fullName: c.campaignName,
    spend: c.spend,
  }));

  const periodSpend = series.reduce((sum, pt) => sum + pt.spend, 0);
  const periodClicks = series.reduce((sum, pt) => sum + pt.clicks, 0);
  const periodImpr = series.reduce((sum, pt) => sum + pt.impressions, 0);
  const periodConv = series.reduce((sum, pt) => sum + pt.conversions, 0);

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      {/* 1. Daily Advertising Spending */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Daily Advertising Spending
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Day-by-day Google Ads expenditure ({currencyCode})
            </p>
          </div>
          <span className="rounded-lg bg-blue-50 px-2.5 py-1 font-mono text-xs font-bold text-blue-700 tabular-nums">
            {formatCurrency(periodSpend, currencyCode)}
          </span>
        </div>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series}>
              <defs>
                <linearGradient id="spendGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#2563eb" stopOpacity={0.32} />
                  <stop offset="95%" stopColor="#2563eb" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#f1f5f9"
              />
              <XAxis
                dataKey="date"
                tickFormatter={shortDateLabel}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={60}
                tickFormatter={(v) => formatNumber(Number(v))}
              />
              <Tooltip
                contentStyle={DARK_TOOLTIP_STYLE}
                itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                formatter={(val) =>
                  formatCurrency(Number(val ?? 0), currencyCode)
                }
              />
              <Area
                type="monotone"
                dataKey="spend"
                name="Ad Spend"
                stroke="#2563eb"
                fill="url(#spendGradient)"
                strokeWidth={2.4}
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#ffffff' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 2. Campaign-wise Spending */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Campaign-wise Expenditure
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Top active campaigns ranked by spend ({currencyCode})
            </p>
          </div>
          <span className="rounded-lg bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700">
            Top {topCampaigns.length}
          </span>
        </div>
        <div className="h-64 w-full">
          {topCampaigns.length === 0 ? (
            <div className="flex h-full items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/50 text-xs font-medium text-slate-400">
              No campaign expenditure recorded in this date window.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topCampaigns} layout="vertical" barSize={18}>
                <defs>
                  <linearGradient id="campBarGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#2563eb" />
                    <stop offset="100%" stopColor="#4f46e5" />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  horizontal={false}
                  strokeDasharray="3 3"
                  stroke="#f1f5f9"
                />
                <XAxis
                  type="number"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  tickFormatter={(v) => formatNumber(Number(v))}
                />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={142}
                  axisLine={false}
                  tickLine={false}
                  tick={{ fontSize: 11, fill: '#334155', fontWeight: 500 }}
                />
                <Tooltip
                  cursor={{ fill: 'rgba(241, 245, 249, 0.7)' }}
                  contentStyle={DARK_TOOLTIP_STYLE}
                  itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                  labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                  formatter={(val) =>
                    formatCurrency(Number(val ?? 0), currencyCode)
                  }
                />
                <Bar
                  dataKey="spend"
                  name="Campaign Spend"
                  fill="url(#campBarGrad)"
                  radius={[0, 6, 6, 0]}
                />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* 3. Daily Clicks */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Daily Ad Clicks
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              High-intent clicks driving traffic &amp; phone calls
            </p>
          </div>
          <span className="rounded-lg bg-sky-50 px-2.5 py-1 font-mono text-xs font-bold text-sky-700 tabular-nums">
            {formatNumber(periodClicks)} clicks
          </span>
        </div>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={series}>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#f1f5f9"
              />
              <XAxis
                dataKey="date"
                tickFormatter={shortDateLabel}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={48}
              />
              <Tooltip
                cursor={{ fill: 'rgba(241, 245, 249, 0.7)' }}
                contentStyle={DARK_TOOLTIP_STYLE}
                itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                formatter={(val) => formatNumber(Number(val ?? 0))}
              />
              <Bar
                dataKey="clicks"
                name="Clicks"
                fill="#0ea5e9"
                radius={[5, 5, 0, 0]}
              />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 4. Daily Impressions */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Daily Impressions &amp; Visibility
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Search, Display, Video &amp; Smart network reach
            </p>
          </div>
          <span className="rounded-lg bg-indigo-50 px-2.5 py-1 font-mono text-xs font-bold text-indigo-700 tabular-nums">
            {formatNumber(periodImpr)} impr.
          </span>
        </div>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series}>
              <defs>
                <linearGradient id="imprGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#6366f1" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#6366f1" stopOpacity={0.01} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#f1f5f9"
              />
              <XAxis
                dataKey="date"
                tickFormatter={shortDateLabel}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={58}
                tickFormatter={(v) => formatNumber(Number(v))}
              />
              <Tooltip
                contentStyle={DARK_TOOLTIP_STYLE}
                itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                formatter={(val) => formatNumber(Number(val ?? 0))}
              />
              <Area
                type="monotone"
                dataKey="impressions"
                name="Impressions"
                stroke="#6366f1"
                fill="url(#imprGradient)"
                strokeWidth={2.4}
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#ffffff' }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 5. Daily Conversions & Verified Leads */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Conversions vs. Captured CRM Leads
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Google Ads conversion actions alongside stored MySQL lead records
            </p>
          </div>
          <span className="rounded-lg bg-emerald-50 px-2.5 py-1 font-mono text-xs font-bold text-emerald-700 tabular-nums">
            {formatNumber(periodConv, 1)} conv.
          </span>
        </div>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series}>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#f1f5f9"
              />
              <XAxis
                dataKey="date"
                tickFormatter={shortDateLabel}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={48}
              />
              <Tooltip
                contentStyle={DARK_TOOLTIP_STYLE}
                itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                formatter={(val) => formatNumber(Number(val ?? 0), 2)}
              />
              <Legend
                iconType="circle"
                wrapperStyle={{ fontSize: 12, paddingTop: 8 }}
              />
              <Line
                type="monotone"
                dataKey="conversions"
                name="Google Ads Conversions"
                stroke="#10b981"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#ffffff' }}
              />
              <Line
                type="monotone"
                dataKey="leads"
                name="Verified Stored Leads"
                stroke="#f59e0b"
                strokeWidth={2.5}
                dot={false}
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#ffffff' }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* 6. Cost Per Conversion Trends */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-6 shadow-card transition hover:shadow-card-hover">
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold tracking-tight text-slate-900">
              Cost Per Conversion (CPA) Trend
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Daily acquisition efficiency in {currencyCode}
            </p>
          </div>
          <span className="rounded-lg bg-rose-50 px-2.5 py-1 text-xs font-semibold text-rose-700">
            CPA Efficiency
          </span>
        </div>
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series}>
              <CartesianGrid
                vertical={false}
                strokeDasharray="3 3"
                stroke="#f1f5f9"
              />
              <XAxis
                dataKey="date"
                tickFormatter={shortDateLabel}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                dy={6}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: '#64748b' }}
                width={58}
                tickFormatter={(v) => formatNumber(Number(v))}
              />
              <Tooltip
                contentStyle={DARK_TOOLTIP_STYLE}
                itemStyle={DARK_TOOLTIP_ITEM_STYLE}
                labelStyle={DARK_TOOLTIP_LABEL_STYLE}
                formatter={(val) =>
                  formatCurrency(Number(val ?? 0), currencyCode)
                }
              />
              <Line
                type="monotone"
                dataKey="costPerConversion"
                name="Cost / Conversion"
                stroke="#f43f5e"
                strokeWidth={2.4}
                dot={false}
                activeDot={{ r: 5, strokeWidth: 2, stroke: '#ffffff' }}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
