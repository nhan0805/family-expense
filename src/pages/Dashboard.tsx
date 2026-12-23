import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { PieLabelRenderProps } from 'recharts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  CalendarDays,
  ChartCandlestick,
  ChevronDown,
  Gem,
  Crown,
  Landmark,
  PiggyBank,
  Scale,
  Sparkles,
  TrendingDown,
  TrendingUp,
  WalletCards,
} from 'lucide-react';
import { EmptyState, PageSkeleton } from '../components/AsyncStates';
import { Amount } from '../components/ui/Amount';
import { useApp } from '../context/AppContext';
import { useOptionalLanguage } from '../context/LanguageContext';
import { dashboardSummaryResponseSchema } from '../lib/ai';
import { aiErrorMessage, invokeAiFunction } from '../lib/aiClient';
import { buildLocalBudgetSummary, formatBudgetInput, type BudgetSummary } from '../lib/budget';
import { fetchBudgetSummary } from '../lib/budgetsApi';
import { buildLocalAssetSummary, expectedSavingsInterest, expectedSavingsInterestToDate, summarizeGoldHoldings, type AssetSummary } from '../lib/assets';
import { fetchAssetSummary } from '../lib/assetsApi';
import { formatCompactVnd, formatVnd, getCatalogDisplayName, normalizeText, type CatalogItem, type CatalogLanguage, type Transaction } from '../lib/domain';
import { isSupabaseConfigured } from '../lib/supabase';
import { reportClientError } from '../lib/telemetry';
import {
  fetchDashboardAggregates,
  fetchTransactionYears,
  REMOTE_DASHBOARD_REFRESH_INTERVAL_MS,
  type DashboardAggregate,
} from '../lib/transactionsApi';

type DashboardMode = 'month' | '6m' | '12m' | 'year' | 'custom';
type Period = { key: string; label: string };
type DateRange = { from: string; to: string };
type TrendSeriesKey = 'expense' | 'income' | 'net';

const trendSeriesMeta: Record<TrendSeriesKey, { vi: string; en: string; color: string }> = {
  expense: { vi: 'Chi tiêu', en: 'Expenses', color: 'var(--chart-expense)' },
  income: { vi: 'Thu nhập', en: 'Income', color: 'var(--chart-income)' },
  net: { vi: 'Thu ròng', en: 'Net value', color: 'var(--chart-net)' },
};

const monthOptions = Array.from({ length: 12 }, (_, index) => ({
  value: String(index + 1).padStart(2, '0'),
  label: `Tháng ${index + 1}`,
}));
const englishMonthNames = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const chartColors = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
];
const modeLabels: Record<DashboardMode, { vi: string; en: string }> = {
  month: { vi: 'Tháng', en: 'Month' },
  '6m': { vi: '6 tháng', en: '6 months' },
  '12m': { vi: '12 tháng', en: '12 months' },
  year: { vi: 'Năm', en: 'Year' },
  custom: { vi: 'Tùy chỉnh', en: 'Custom' },
};

const isDashboardMode = (value: string | null): value is DashboardMode => value === 'month' || value === '6m' || value === '12m' || value === 'year' || value === 'custom';

const isIsoDate = (value: string | null): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const todayKey = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

const currentMonthKey = () => todayKey().slice(0, 7);

const addMonths = (monthKey: string, offset: number) => {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year || 1970, (month || 1) - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
};

const monthStart = (monthKey: string) => `${monthKey}-01`;

const monthEnd = (monthKey: string) => {
  const [year, month] = monthKey.split('-').map(Number);
  const date = new Date(Date.UTC(year || 1970, month || 1, 0));
  return date.toISOString().slice(0, 10);
};

const dateFromDaysBefore = (dateValue: string, days: number) => {
  const date = new Date(`${dateValue}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
};

const MAX_DASHBOARD_RANGE_DAYS = 366;

const dateRangeDuration = (range: DateRange) => {
  if (!range.from || !range.to) return null;
  const from = new Date(`${range.from}T00:00:00Z`).getTime();
  const to = new Date(`${range.to}T00:00:00Z`).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.round((to - from) / 86_400_000);
};

const exceedsDashboardRangeLimit = (range: DateRange) =>
  (dateRangeDuration(range) ?? 0) > MAX_DASHBOARD_RANGE_DAYS;

const monthPeriods = (fromKey: string, toKey: string): Period[] => {
  if (fromKey > toKey) return [];
  const periods: Period[] = [];
  let current = fromKey;
  while (current <= toKey && periods.length < 120) {
    const month = Number(current.slice(5, 7));
    periods.push({ key: current, label: `T${month}` });
    current = addMonths(current, 1);
  }
  return periods;
};

const periodsForMode = (
  anchorKey: string,
  mode: DashboardMode,
  customFrom: string,
  customTo: string,
) => {
  if (mode === 'custom') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(customFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(customTo) || customFrom > customTo)
      return [];
    return monthPeriods(customFrom.slice(0, 7), customTo.slice(0, 7));
  }
  if (mode === 'month') return monthPeriods(anchorKey, anchorKey);
  if (mode === 'year') {
    const year = anchorKey.slice(0, 4);
    return monthPeriods(`${year}-01`, `${year}-12`);
  }
  const count = mode === '12m' ? 12 : 6;
  return monthPeriods(addMonths(anchorKey, -(count - 1)), anchorKey);
};

const rangeForPeriods = (periods: Period[], customFrom = '', customTo = ''): DateRange => ({
  from: customFrom || (periods[0] ? monthStart(periods[0].key) : ''),
  to: customTo || (periods.length ? monthEnd(periods[periods.length - 1]!.key) : ''),
});

const rangeForPeriod = (period: Period, mode: DashboardMode, customFrom: string, customTo: string) => ({
  from: mode === 'custom' ? (customFrom > monthStart(period.key) ? customFrom : monthStart(period.key)) : monthStart(period.key),
  to: mode === 'custom' ? (customTo < monthEnd(period.key) ? customTo : monthEnd(period.key)) : monthEnd(period.key),
});

export const buildDashboardDrilldownLink = (
  type: string | undefined,
  range: DateRange,
  options: { allTransactionTypes?: boolean } = {},
) => {
  const params = new URLSearchParams();
  if (type) params.set('transactionType', type);
  else if (options.allTransactionTypes) params.set('transactionType', 'all');
  params.set('status', 'Thực tế');
  if (range.from) params.set('dateFrom', range.from);
  if (range.to) params.set('dateTo', range.to);
  params.set('includeAllPurposes', '1');
  return `/giao-dich?${params.toString()}`;
};

const previousRange = (periods: Period[], mode: DashboardMode, customFrom: string, customTo: string): DateRange => {
  if (mode === 'custom' && customFrom && customTo) {
    const duration = dateRangeDuration({ from: customFrom, to: customTo }) ?? 0;
    const to = dateFromDaysBefore(customFrom, 1);
    return { from: dateFromDaysBefore(to, duration), to };
  }
  const first = periods[0]?.key;
  if (!first) return { from: '', to: '' };
  const previousEnd = addMonths(first, -1);
  const previousStart = addMonths(first, -periods.length);
  return { from: monthStart(previousStart), to: monthEnd(previousEnd) };
};

const formatPercent = (value: number) =>
  new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(Math.abs(value));

const changePercent = (current: number, previous: number) =>
  previous === 0 ? (current === 0 ? 0 : null) : ((current - previous) / previous) * 100;

const isIncome = (type: Transaction['transactionType']) =>
  type === 'Thu nhập';

const isExpense = (type: Transaction['transactionType']) =>
  type === 'Chi tiêu';

const incomeValue = (transaction: Transaction) => (isIncome(transaction.transactionType) ? transaction.amount : 0);

const expenseValue = (transaction: Transaction) => {
  if (isExpense(transaction.transactionType)) return transaction.amount;
  return 0;
};

const sumIncome = (transactions: Transaction[]) => transactions.reduce((total, item) => total + incomeValue(item), 0);

const investmentPurposeName = normalizeText('Đầu tư');
const investmentPurposeNameEn = normalizeText('Investments');

const isInvestmentPurpose = (item: CatalogItem) =>
  normalizeText(item.name) === investmentPurposeName || normalizeText(item.nameEn || '') === investmentPurposeNameEn;

const investmentPurposeIds = (purposes: CatalogItem[]) =>
  new Set(purposes.filter(isInvestmentPurpose).map((purpose) => purpose.id));

const isInvestmentPurposeGroup = (
  group: { id: string | null; code?: string | null; name: string; name_en?: string | null },
  purposeIds: Set<string>,
) =>
  group.code === 'purpose-8'
  || (group.id ? purposeIds.has(group.id) : false)
  || normalizeText(group.name) === investmentPurposeName
  || normalizeText(group.name_en || '') === investmentPurposeNameEn;

const filterNonInvestmentExpenseTransactions = (transactions: Transaction[], purposeIds: Set<string>) =>
  transactions.filter((transaction) => !isExpense(transaction.transactionType) || !purposeIds.has(transaction.purposeId));

export const sumNonInvestmentExpenses = (transactions: Transaction[], purposes: CatalogItem[]) => {
  const investmentIds = investmentPurposeIds(purposes);
  return transactions.reduce(
    (total, transaction) => total + (isExpense(transaction.transactionType) && !investmentIds.has(transaction.purposeId) ? transaction.amount : 0),
    0,
  );
};

export const getNonInvestmentAggregateExpense = (
  aggregate: Pick<DashboardAggregate, 'totalExpense' | 'byPurpose'>,
  purposes: CatalogItem[],
) => {
  const investmentIds = investmentPurposeIds(purposes);
  const investmentExpense = aggregate.byPurpose.reduce(
    (total, group) => total + (isInvestmentPurposeGroup(group, investmentIds) ? Number(group.value) : 0),
    0,
  );
  return Math.max(0, Number(aggregate.totalExpense) - investmentExpense);
};

const transactionInRange = (transaction: Transaction, range: DateRange) =>
  Boolean(range.from && range.to && transaction.transactionDate >= range.from && transaction.transactionDate <= range.to);

function groupTransactions(
  transactions: Transaction[],
  items: CatalogItem[],
  key: 'purposeId' | 'expenseTypeId',
  valueFor: (transaction: Transaction) => number,
  language: CatalogLanguage,
) {
  const grouped = new Map<string, { id: string; name: string; value: number }>();
  const itemNames = new Map(items.map((item) => [item.id, getCatalogDisplayName(item, language)]));
  transactions.forEach((transaction) => {
    const value = valueFor(transaction);
    if (!value) return;
    const id = transaction[key];
    const itemId = id || 'uncategorized';
    const current = grouped.get(itemId) || { id: itemId, name: itemNames.get(itemId) || (language === 'en' ? 'Uncategorized' : 'Chưa phân loại'), value: 0 };
    current.value += value;
    grouped.set(itemId, current);
  });
  return [...grouped.values()]
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value)
    .map((item, index) => ({ ...item, fill: chartColors[index % chartColors.length] || 'var(--chart-1)' }));
}
type ExpenseChartItem = { id: string; name: string; value: number; fill: string };
type PieChartItem = ExpenseChartItem & { isOther?: boolean; hiddenItems?: ExpenseChartItem[] };

function mapAggregateGroups(
  groups: Array<{ id: string | null; name: string; name_en?: string | null; value: number | string }>,
  language: CatalogLanguage,
): ExpenseChartItem[] {
  return groups
    .filter((item) => Number(item.value) > 0)
    .map((item, index) => ({
      id: item.id || 'uncategorized',
      name: language === 'en' ? item.name_en || item.name : item.name,
      value: Number(item.value),
      fill: chartColors[index % chartColors.length] || 'var(--chart-1)',
    }));
}

const pieLabelMinPercent = 0.05;
const pieMaxSlices = 6;

export const formatPieLabel = ({ percent, value }: Pick<PieLabelRenderProps, 'percent' | 'value'>) => Number(percent) >= pieLabelMinPercent ? `${formatCompactVnd(Number(value)).replace(' ₫', '')} · ${Math.round(Number(percent) * 100)}%` : null;

export const summarizePieData = (data: ExpenseChartItem[], language: CatalogLanguage = 'vi'): PieChartItem[] => {
  const sorted = data.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  if (sorted.length <= pieMaxSlices) return sorted;
  const uncategorized = sorted.find((item) => item.id === 'uncategorized');
  const categorized = uncategorized ? sorted.filter((item) => item.id !== 'uncategorized') : sorted;
  const visible = categorized.slice(0, uncategorized ? pieMaxSlices - 2 : pieMaxSlices - 1);
  const hiddenItems = categorized.slice(visible.length);
  const visibleItems = uncategorized
    ? [...visible, uncategorized].sort((a, b) => b.value - a.value)
    : visible;
  return [...visibleItems, {
    id: 'other',
    name: language === 'en' ? 'Other' : 'Khác',
    value: hiddenItems.reduce((total, item) => total + item.value, 0),
    fill: '#94a3b8',
    isOther: true,
    hiddenItems,
  }];
};

export function Dashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSyncRef = useRef(false);
  const skipUrlWriteRef = useRef(false);
  const lastSearchParamsRef = useRef(searchParams.toString());
  const queryClient = useQueryClient();
  const { language } = useOptionalLanguage();
  const en = language === 'en';
  const { familyId, transactions, purposes, expenseTypes } = useApp();
  const currentMonth = currentMonthKey();
  const [currentYear, currentMonthNumber] = currentMonth.split('-');
  const requestedYear = searchParams.get('year');
  const requestedMonth = searchParams.get('month');
  const requestedMode = searchParams.get('dashboardMode');
  const requestedFrom = searchParams.get('from');
  const requestedTo = searchParams.get('to');
  const [selectedYear, setSelectedYear] = useState(() => requestedYear && /^\d{4}$/.test(requestedYear) ? requestedYear : currentYear || '');
  const [selectedMonth, setSelectedMonth] = useState(() => requestedMonth && /^(0[1-9]|1[0-2])$/.test(requestedMonth) ? requestedMonth : currentMonthNumber || '01');
  const [mode, setMode] = useState<DashboardMode>(() => isDashboardMode(requestedMode) ? requestedMode : 'month');
  const [customFrom, setCustomFrom] = useState(() => isIsoDate(requestedFrom) ? requestedFrom : `${currentMonth}-01`);
  const [customTo, setCustomTo] = useState(() => isIsoDate(requestedTo) ? requestedTo : todayKey());
  const [showTrendTable, setShowTrendTable] = useState(false);
  const [hiddenTrendSeries, setHiddenTrendSeries] = useState<TrendSeriesKey[]>([]);
  useEffect(() => {
    if (urlSyncRef.current) {
      urlSyncRef.current = false;
      lastSearchParamsRef.current = searchParams.toString();
      return;
    }
    const serialized = searchParams.toString();
    if (lastSearchParamsRef.current === serialized) return;
    lastSearchParamsRef.current = serialized;
    skipUrlWriteRef.current = true;
    const requestedUrlMode = searchParams.get('dashboardMode');
    const requestedUrlYear = searchParams.get('year');
    const requestedUrlMonth = searchParams.get('month');
    const requestedUrlFrom = searchParams.get('from');
    const requestedUrlTo = searchParams.get('to');
    const nextMode: DashboardMode = isDashboardMode(requestedUrlMode) ? requestedUrlMode : 'month';
    const nextYear = requestedUrlYear && /^\d{4}$/.test(requestedUrlYear) ? requestedUrlYear : currentYear || '';
    const nextMonth = requestedUrlMonth && /^(0[1-9]|1[0-2])$/.test(requestedUrlMonth) ? requestedUrlMonth : currentMonthNumber || '01';
    const nextFrom = isIsoDate(requestedUrlFrom) ? requestedUrlFrom : `${currentMonth}-01`;
    const nextTo = isIsoDate(requestedUrlTo) ? requestedUrlTo : todayKey();
    setMode(nextMode);
    setSelectedYear(nextYear);
    setSelectedMonth(nextMonth);
    setCustomFrom(nextFrom);
    setCustomTo(nextTo);
  }, [currentMonth, currentMonthNumber, currentYear, searchParams]);
  useEffect(() => {
    if (skipUrlWriteRef.current) {
      skipUrlWriteRef.current = false;
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set('dashboardMode', mode);
    if (/^\d{4}$/.test(selectedYear)) next.set('year', selectedYear);
    else next.delete('year');
    if (/^(0[1-9]|1[0-2])$/.test(selectedMonth)) next.set('month', selectedMonth);
    else next.delete('month');
    if (mode === 'custom') {
      if (isIsoDate(customFrom)) next.set('from', customFrom);
      else next.delete('from');
      if (isIsoDate(customTo)) next.set('to', customTo);
      else next.delete('to');
    } else {
      next.delete('from');
      next.delete('to');
    }
    if (next.toString() === searchParams.toString()) return;
    urlSyncRef.current = true;
    setSearchParams(next, { replace: true });
  }, [customFrom, customTo, mode, searchParams, selectedMonth, selectedYear, setSearchParams]);
  const toggleTrendSeries = (series: TrendSeriesKey) => {
    setHiddenTrendSeries((current) => current.includes(series)
      ? current.filter((item) => item !== series)
      : [...current, series]);
  };
  const anchorKey = `${selectedYear}-${selectedMonth}`;
  const selectedPeriods = useMemo(() => periodsForMode(anchorKey, mode, customFrom, customTo), [anchorKey, mode, customFrom, customTo]);
  const selectedRange = useMemo(() => rangeForPeriods(selectedPeriods, mode === 'custom' ? customFrom : '', mode === 'custom' ? customTo : ''), [selectedPeriods, mode, customFrom, customTo]);
  const compareRange = useMemo(() => previousRange(selectedPeriods, mode, customFrom, customTo), [selectedPeriods, mode, customFrom, customTo]);
  const chartPeriods = useMemo(() => mode === 'month' ? periodsForMode(anchorKey, '6m', '', '') : selectedPeriods, [anchorKey, mode, selectedPeriods]);
  const chartRange = useMemo(() => rangeForPeriods(chartPeriods, mode === 'custom' ? customFrom : '', mode === 'custom' ? customTo : ''), [chartPeriods, mode, customFrom, customTo]);
  const customRangeReversed = mode === 'custom' && Boolean(customFrom && customTo && customFrom > customTo);
  const customRangeTooLong = mode === 'custom' && exceedsDashboardRangeLimit(selectedRange);
  const customRangeInvalid = mode === 'custom' && selectedPeriods.length === 0;
  const customRangeError = customRangeReversed || customRangeTooLong || customRangeInvalid;
  const validRange = selectedPeriods.length > 0 && !customRangeTooLong;
  const customRangeErrorMessage = customRangeReversed
    ? (en ? 'The start date must be on or before the end date. Please choose a valid range.' : 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc. Vui lòng chọn lại khoảng ngày.')
    : customRangeTooLong
      ? (en ? `Dashboard supports custom ranges up to ${MAX_DASHBOARD_RANGE_DAYS} days. Please choose a shorter range.` : `Dashboard chỉ hỗ trợ khoảng tùy chỉnh tối đa ${MAX_DASHBOARD_RANGE_DAYS} ngày. Vui lòng chọn khoảng ngắn hơn.`)
      : (en ? 'Choose a valid date range.' : 'Vui lòng chọn khoảng ngày hợp lệ.');
  const queryFrom = [selectedRange.from, compareRange.from, chartRange.from].filter(Boolean).sort()[0] || '';
  const queryTo = selectedRange.to || '';
  const localAvailableYears = useMemo(() => Array.from(new Set([
    currentYear,
    ...transactions.map((transaction) => transaction.transactionDate.slice(0, 4)).filter((year) => /^\d{4}$/.test(year)),
  ])).sort((a, b) => Number(b) - Number(a)), [currentYear, transactions]);
  const yearsQuery = useQuery({
    queryKey: ['transaction-years', familyId],
    queryFn: () => fetchTransactionYears(familyId),
    enabled: isSupabaseConfigured && Boolean(familyId),
    staleTime: 5 * 60_000,
  });
  const dashboardQuery = useQuery({
    queryKey: [
      'dashboard-data',
      familyId,
      chartRange.from,
      chartRange.to,
      selectedRange.from,
      selectedRange.to,
      compareRange.from,
      compareRange.to,
    ],
    queryFn: async () => {
      return fetchDashboardAggregates(familyId, {
        chart: chartRange,
        selected: selectedRange,
        comparison: compareRange,
      });
    },
    enabled: isSupabaseConfigured && Boolean(familyId) && validRange,
    refetchInterval: isSupabaseConfigured && Boolean(familyId) && validRange
      ? REMOTE_DASHBOARD_REFRESH_INTERVAL_MS
      : false,
    staleTime: REMOTE_DASHBOARD_REFRESH_INTERVAL_MS,
    refetchOnWindowFocus: true,
  });
  useEffect(() => {
    if (dashboardQuery.error) reportClientError(dashboardQuery.error, 'query');
  }, [dashboardQuery.error]);
  const budgetQuery = useQuery({
    queryKey: ['budgets', familyId, Number(selectedYear), Number(selectedMonth)],
    queryFn: () => fetchBudgetSummary(familyId, Number(selectedYear), Number(selectedMonth)),
    enabled: isSupabaseConfigured && Boolean(familyId),
    retry: false,
    staleTime: 60_000,
  });
  const assetSummaryQuery = useQuery({
    queryKey: ['asset-summary', familyId],
    queryFn: () => fetchAssetSummary(familyId),
    enabled: isSupabaseConfigured && Boolean(familyId),
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
  const localAssetSummary = useMemo(
    () => buildLocalAssetSummary(familyId, transactions),
    [familyId, transactions],
  );
  const assetSummary = isSupabaseConfigured ? assetSummaryQuery.data : localAssetSummary;
  const availableYears = isSupabaseConfigured
    ? Array.from(new Set([currentYear, ...(yearsQuery.data || [])])).sort((a, b) => Number(b) - Number(a))
    : localAvailableYears;
  const sourceTransactions = useMemo(() => isSupabaseConfigured
    ? []
    : validRange
      ? transactions.filter((transaction) => !transaction.deletedAt && transaction.status === 'Thực tế' && transactionInRange(transaction, { from: queryFrom, to: queryTo }))
      : [],
  [queryFrom, queryTo, transactions, validRange]);
  const selectedTransactions = sourceTransactions.filter((transaction) => transactionInRange(transaction, selectedRange));
  const comparisonTransactions = sourceTransactions.filter((transaction) => transactionInRange(transaction, compareRange));
  const selectedAggregate = dashboardQuery.data?.selected;
  const comparisonAggregate = dashboardQuery.data?.comparison;
  const chartAggregate = dashboardQuery.data?.chart;
  const investmentIds = useMemo(() => investmentPurposeIds(purposes), [purposes]);
  const selectedExpenseChartTransactions = filterNonInvestmentExpenseTransactions(selectedTransactions, investmentIds);
  const comparisonExpenseChartTransactions = filterNonInvestmentExpenseTransactions(comparisonTransactions, investmentIds);
  const monthlyAggregates = useMemo(() => {
    const byMonth = new Map<string, { expense: number; income: number }>();
    const categoryByMonth = new Map<string, Map<string, number>>();
    filterNonInvestmentExpenseTransactions(sourceTransactions, investmentIds).forEach((transaction) => {
      const monthKey = transaction.transactionDate.slice(0, 7);
      const month = byMonth.get(monthKey) || { expense: 0, income: 0 };
      if (isExpense(transaction.transactionType)) month.expense += transaction.amount;
      if (isIncome(transaction.transactionType)) month.income += transaction.amount;
      byMonth.set(monthKey, month);
      if (isExpense(transaction.transactionType)) {
        const category = categoryByMonth.get(monthKey) || new Map<string, number>();
        category.set(transaction.expenseTypeId, (category.get(transaction.expenseTypeId) || 0) + transaction.amount);
        categoryByMonth.set(monthKey, category);
      }
    });
    return { byMonth, categoryByMonth };
  }, [investmentIds, sourceTransactions]);
  const selectedExpense = isSupabaseConfigured && selectedAggregate
    ? getNonInvestmentAggregateExpense(selectedAggregate, purposes)
    : sumNonInvestmentExpenses(selectedTransactions, purposes);
  const selectedIncome = isSupabaseConfigured && selectedAggregate ? Number(selectedAggregate.totalIncome) : sumIncome(selectedTransactions);
  const comparisonExpense = isSupabaseConfigured && comparisonAggregate
    ? getNonInvestmentAggregateExpense(comparisonAggregate, purposes)
    : sumNonInvestmentExpenses(comparisonTransactions, purposes);
  const comparisonIncome = isSupabaseConfigured && comparisonAggregate ? Number(comparisonAggregate.totalIncome) : sumIncome(comparisonTransactions);
  const expenseChange = changePercent(selectedExpense, comparisonExpense);
  const incomeChange = changePercent(selectedIncome, comparisonIncome);
  const byPurpose = isSupabaseConfigured && selectedAggregate
    ? mapAggregateGroups(selectedAggregate.byPurpose.filter((group) => !isInvestmentPurposeGroup(group, investmentIds)), language)
    : groupTransactions(selectedExpenseChartTransactions, purposes, 'purposeId', expenseValue, language);
  const byExpenseType = isSupabaseConfigured && selectedAggregate
    ? mapAggregateGroups(selectedAggregate.byExpenseType, language)
    : groupTransactions(selectedExpenseChartTransactions, expenseTypes, 'expenseTypeId', expenseValue, language);
  const incomeByPurpose = isSupabaseConfigured && selectedAggregate
    ? mapAggregateGroups(selectedAggregate.incomeByPurpose, language)
    : groupTransactions(selectedTransactions, purposes, 'purposeId', incomeValue, language);
  const incomeByExpenseType = isSupabaseConfigured && selectedAggregate
    ? mapAggregateGroups(selectedAggregate.incomeByExpenseType, language)
    : groupTransactions(selectedTransactions, expenseTypes, 'expenseTypeId', incomeValue, language);
  const trend = chartPeriods.map((period) => {
    if (isSupabaseConfigured && chartAggregate) {
      const totals = chartAggregate.monthlyTrend.find((item) => item.key === period.key) || { expense: 0, income: 0, net: 0 };
      return { ...period, expense: Number(totals.expense), income: Number(totals.income), net: Number(totals.net) };
    }
    if (mode !== 'custom') {
      const totals = monthlyAggregates.byMonth.get(period.key) || { expense: 0, income: 0 };
      return { ...period, ...totals, net: totals.income - totals.expense };
    }
    const periodRange = rangeForPeriod(period, mode, customFrom, customTo);
    const periodTransactions = sourceTransactions.filter((transaction) => transactionInRange(transaction, periodRange));
    const expense = sumNonInvestmentExpenses(periodTransactions, purposes);
    const income = sumIncome(periodTransactions);
    return { ...period, expense, income, net: income - expense };
  });
  const trendHasData = trend.some((item) => item.expense || item.income);
  const trendSummary = trendHasData
    ? trend.map((item) => `${formatPeriodKey(item.key, en)}: ${en ? 'expenses' : 'chi'} ${formatVnd(item.expense)}, ${en ? 'income' : 'thu'} ${formatVnd(item.income)}`).join('; ')
    : (en ? 'No trend data for this period.' : 'Chưa có dữ liệu xu hướng trong kỳ này.');
  const periodLabel = mode === 'month'
    ? `${en ? 'Month' : 'Tháng'} ${selectedMonth}/${selectedYear}`
    : mode === 'year'
      ? `${en ? 'Year' : 'Năm'} ${selectedYear}`
      : mode === 'custom'
        ? (validRange ? `${formatDate(customFrom)} – ${formatDate(customTo)}` : (en ? 'Invalid custom range' : 'Khoảng tùy chỉnh không hợp lệ'))
        : `${modeLabels[mode][en ? 'en' : 'vi']} ${en ? 'to' : 'đến'} T${selectedMonth}/${selectedYear}`;
  const periodFilterLink = (type?: string, range = selectedRange) => buildDashboardDrilldownLink(type, range);
  const budgetSummary = isSupabaseConfigured
    ? budgetQuery.data
    : buildLocalBudgetSummary(purposes, transactions, Number(selectedYear), Number(selectedMonth));
  const topCategories = byExpenseType.slice(0, 5).map((item) => ({
    ...item,
    trend: chartPeriods.map((period) => {
      if (isSupabaseConfigured && chartAggregate)
        return Number(chartAggregate.monthlyCategories.find((entry) => entry.month === period.key && (entry.id || 'uncategorized') === item.id)?.value || 0);
      if (mode !== 'custom') return monthlyAggregates.categoryByMonth.get(period.key)?.get(item.id) || 0;
      const periodRange = rangeForPeriod(period, mode, customFrom, customTo);
      return filterNonInvestmentExpenseTransactions(sourceTransactions, investmentIds)
        .filter((transaction) => transactionInRange(transaction, periodRange) && transaction.expenseTypeId === item.id)
        .reduce((total, transaction) => total + expenseValue(transaction), 0);
    }),
    previousValue: isSupabaseConfigured && comparisonAggregate
      ? Number(comparisonAggregate.byExpenseType.find((entry) => (entry.id || 'uncategorized') === item.id)?.value || 0)
      : comparisonExpenseChartTransactions.filter((transaction) => transaction.expenseTypeId === item.id).reduce((total, transaction) => total + expenseValue(transaction), 0),
  }));
  const insights = buildInsights({ en, trend: mode === 'month' ? [] : trend });
  const error = dashboardQuery.isError || yearsQuery.isError;
  const aiSummaryQueryKey = [
    'ai-dashboard-summary',
    familyId,
    selectedRange.from,
    selectedRange.to,
    periodLabel,
    language,
  ] as const;
  const fetchAiSummary = async ({ signal }: { signal: AbortSignal }) => {
    const data = await invokeAiFunction<unknown>('summarize-dashboard', {
      familyId,
      dateFrom: selectedRange.from,
      dateTo: selectedRange.to,
      periodLabel,
      language,
      timezone: 'Asia/Ho_Chi_Minh',
    }, signal);
    const response = dashboardSummaryResponseSchema.safeParse(data);
    if (!response.success) throw new Error('AI_RESPONSE_INVALID');
    return response.data;
  };
  const aiSummaryQuery = useQuery({
    queryKey: aiSummaryQueryKey,
    queryFn: fetchAiSummary,
    enabled: false,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
    retry: false,
  });
  const aiSummaryBusy = aiSummaryQuery.isFetching;

  const chooseMode = (nextMode: DashboardMode) => {
    setMode(nextMode);
    if (nextMode === 'custom' && customTo < customFrom) setCustomTo(customFrom);
  };
  const changeMonth = (event: ChangeEvent<HTMLSelectElement>) => setSelectedMonth(event.target.value);
  const changeYear = (event: ChangeEvent<HTMLSelectElement>) => setSelectedYear(event.target.value);
  const runAiSummary = async () => {
    if (!isSupabaseConfigured || !familyId || !validRange || aiSummaryBusy) return;
    try {
      await queryClient.fetchQuery({
        queryKey: aiSummaryQueryKey,
        queryFn: fetchAiSummary,
        staleTime: 60_000,
        gcTime: 5 * 60_000,
        retry: false,
      });
    } catch {
      // The query keeps the error so the UI can offer an explicit retry.
    }
  };
  if (isSupabaseConfigured && !familyId)
    return <p role="alert" className="rounded-xl bg-red-50 p-4 text-red-700 dark:bg-red-950/30 dark:text-red-300">{en ? 'No active family was found. Please reload and try again.' : 'Không tìm thấy gia đình đang hoạt động. Vui lòng tải lại rồi thử lại.'}</p>;
  if (isSupabaseConfigured && dashboardQuery.isPending && validRange && Boolean(familyId))
    return <PageSkeleton label={en ? 'Loading financial overview…' : 'Đang tải tổng quan tài chính…'} />;
  if (isSupabaseConfigured && dashboardQuery.isError && !dashboardQuery.data)
    return (
      <div className="dashboard-page space-y-5">
        <header className="page-header">
          <p className="page-kicker"><BarChart3 size={16} aria-hidden="true" />{en ? 'Family spending analytics' : 'Phân tích chi tiêu gia đình'}</p>
          <h1 className="page-title">{en ? 'Financial overview' : 'Tổng quan tài chính'}</h1>
        </header>
        <div role="alert" className="card border-red-200 bg-red-50 p-5 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200">
          <p className="font-semibold">{en ? 'Could not load dashboard data.' : 'Không thể tải dữ liệu Dashboard.'}</p>
          <p className="mt-1">{en ? 'No financial values are shown until the request succeeds.' : 'Chưa hiển thị số liệu tài chính cho đến khi tải dữ liệu thành công.'}</p>
          <button type="button" className="btn-secondary mt-3" onClick={() => void dashboardQuery.refetch()}>{en ? 'Retry' : 'Thử lại'}</button>
        </div>
      </div>
    );

  return (
    <div className="dashboard-page space-y-5">
      <header className="page-header flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="page-kicker"><BarChart3 size={16} aria-hidden="true" />{en ? 'Family spending analytics' : 'Phân tích chi tiêu gia đình'}</p>
          <h1 className="page-title">{en ? 'Financial overview' : 'Tổng quan tài chính'}</h1>
          <p className="page-subtitle">{en ? 'See what changed and where the money went.' : 'Theo dõi điều gì đã thay đổi và tiền đang đi đâu.'}</p>
        </div>
      </header>

      <section className="dashboard-hero card" aria-labelledby="dashboard-hero-title">
        <div className="dashboard-hero-copy">
          <p className="dashboard-hero-eyebrow">{en ? 'Period overview' : 'Tổng quan kỳ'}</p>
          <h3 id="dashboard-hero-title" className="dashboard-hero-title">{en ? 'Financial summary' : 'Tóm tắt tài chính'}</h3>
          <p className="dashboard-hero-period" title={periodLabel}>{en ? 'Selected period' : 'Kỳ đang xem'}</p>
        </div>
        <Link
          className="dashboard-hero-balance dashboard-hero-balance-link"
          to={buildDashboardDrilldownLink(undefined, selectedRange, { allTransactionTypes: true })}
          aria-label={en ? 'View all transactions for this period' : 'Xem toàn bộ giao dịch trong kỳ'}
          title={en ? 'View all transactions for this period' : 'Xem toàn bộ giao dịch trong kỳ'}
        >
          <span className="dashboard-hero-label">{en ? 'Net for selected period' : 'Giá trị ròng trong kỳ'}</span>
          <Amount value={selectedIncome - selectedExpense} className="dashboard-hero-value whitespace-nowrap" label={en ? 'Net for selected period' : 'Giá trị ròng trong kỳ'} />
          <span className={`dashboard-hero-status ${selectedIncome >= selectedExpense ? 'dashboard-hero-status-positive' : 'dashboard-hero-status-negative'}`}>
            {selectedIncome >= selectedExpense ? (en ? 'Income is ahead' : 'Thu đang cao hơn chi') : (en ? 'Expenses are ahead' : 'Chi đang cao hơn thu')}
          </span>
        </Link>
        <div className="dashboard-hero-stats" aria-label={en ? 'Period totals' : 'Tổng quan trong kỳ'}>
          <Link className="dashboard-hero-stat dashboard-hero-stat-income" to={periodFilterLink('Thu nhập')}>
            <span className="dashboard-hero-stat-label"><ArrowDownToLine size={15} aria-hidden="true" />{en ? 'Income' : 'Thu nhập'}</span>
            <Amount value={selectedIncome} variant="compact" className="dashboard-hero-stat-value whitespace-nowrap" label={en ? 'Income' : 'Thu nhập'} />
            <span className="dashboard-hero-stat-meta"><ChangeBadge value={incomeChange} en={en} metric="income" />{incomeChange !== null && <span>{en ? 'vs previous period' : 'so với kỳ trước'}</span>}</span>
          </Link>
          <Link className="dashboard-hero-stat dashboard-hero-stat-expense" to={periodFilterLink('Chi tiêu')}>
            <span className="dashboard-hero-stat-label"><ArrowUpFromLine size={15} aria-hidden="true" />{en ? 'Expenses' : 'Chi tiêu'}</span>
            <Amount value={selectedExpense} variant="compact" className="dashboard-hero-stat-value whitespace-nowrap" label={en ? 'Expenses' : 'Chi tiêu'} />
            <span className="dashboard-hero-stat-meta"><ChangeBadge value={expenseChange} en={en} metric="expense" />{expenseChange !== null && <span>{en ? 'vs previous period' : 'so với kỳ trước'}</span>}</span>
          </Link>
        </div>
      </section>

      <section className="card dashboard-controls space-y-4 p-4 sm:p-5" aria-label={en ? 'Dashboard period controls' : 'Bộ lọc kỳ Dashboard'}>
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
          <div className="period-switcher flex min-w-0 max-w-full flex-nowrap gap-1 overflow-x-auto overscroll-x-contain rounded-xl p-1" role="group" aria-label={en ? 'View periods' : 'Kỳ xem'}>
            {(Object.keys(modeLabels) as DashboardMode[]).map((item) => <button key={item} type="button" aria-pressed={mode === item} className={`shrink-0 whitespace-nowrap rounded-lg px-2.5 py-2 text-sm font-semibold transition sm:px-3 ${mode === item ? 'bg-[var(--primary)] text-[var(--primary-contrast)] shadow-sm hover:bg-[var(--primary-strong)]' : 'text-[var(--muted)] hover:text-[var(--primary)]'}`} onClick={() => chooseMode(item)}>{modeLabels[item][en ? 'en' : 'vi']}</button>)}
          </div>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            <label className="min-w-0"><span className="label">{en ? 'Month' : 'Tháng'}</span><select id="dashboard-month" aria-label={en ? 'Month' : 'Tháng'} className="field px-2 sm:min-w-32" value={selectedMonth} onChange={changeMonth}>{monthOptions.map((option) => <option key={option.value} value={option.value}>{en ? englishMonthNames[Number(option.value) - 1] : option.label}</option>)}</select></label>
            <label className="min-w-0"><span className="label">{en ? 'Year' : 'Năm'}</span><select id="dashboard-year" aria-label={en ? 'Year' : 'Năm'} className="field px-2 sm:min-w-28" value={selectedYear} onChange={changeYear}>{availableYears.map((year) => <option key={year} value={year}>{year}</option>)}</select></label>
          </div>
        </div>
        {mode === 'custom' && <div className="ui-enter grid gap-3 sm:grid-cols-2"><label htmlFor="dashboard-custom-from"><span className="label">{en ? 'From date' : 'Từ ngày'}</span><input id="dashboard-custom-from" className="field" type="date" value={customFrom} aria-describedby={customRangeError ? 'dashboard-custom-range-error' : undefined} aria-invalid={customRangeError} onInput={(event) => setCustomFrom(event.currentTarget.value)} onChange={(event) => setCustomFrom(event.currentTarget.value)} /></label><label htmlFor="dashboard-custom-to"><span className="label">{en ? 'To date' : 'Đến ngày'}</span><input id="dashboard-custom-to" className="field" type="date" value={customTo} aria-describedby={customRangeError ? 'dashboard-custom-range-error' : undefined} aria-invalid={customRangeError} onInput={(event) => setCustomTo(event.currentTarget.value)} onChange={(event) => setCustomTo(event.currentTarget.value)} /></label>{customRangeError && <p id="dashboard-custom-range-error" className="sm:col-span-2 text-sm text-red-700 dark:text-red-300">{customRangeErrorMessage}</p>}</div>}
        <div className="period-context flex flex-wrap items-center gap-2 text-sm text-gray-500 dark:text-gray-400"><CalendarDays size={16} aria-hidden="true" /><span className="font-semibold text-gray-700 dark:text-gray-200">{periodLabel}</span><span aria-hidden="true">·</span><span>{en ? 'Actual transactions only' : 'Chỉ giao dịch thực tế'}</span></div>
      </section>

      {(!validRange || error) && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300"><span>{customRangeError ? customRangeErrorMessage : !validRange ? (en ? 'Choose a valid date range.' : 'Vui lòng chọn khoảng ngày hợp lệ.') : (dashboardQuery.data ? (en ? 'Showing the last loaded dashboard data. Refresh failed.' : 'Đang hiển thị dữ liệu Dashboard đã tải trước đó. Lần làm mới vừa thất bại.') : (en ? 'Could not load part of the dashboard.' : 'Không thể tải một phần Dashboard.'))}</span>{validRange && <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => { void dashboardQuery.refetch(); void yearsQuery.refetch(); }}>{en ? 'Retry' : 'Thử lại'}</button>}</div>}

      {budgetQuery.isError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200"><span>{en ? 'Budget data could not be loaded.' : 'Không thể tải dữ liệu ngân sách.'}</span><button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void budgetQuery.refetch()}>{en ? 'Retry' : 'Thử lại'}</button></div>}
      {!budgetQuery.isError && <BudgetSnapshot summary={budgetSummary} en={en} month={selectedMonth} year={selectedYear} />}
      {assetSummaryQuery.isError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 dark:text-amber-200"><span>{en ? 'Asset data could not be loaded.' : 'Không thể tải dữ liệu tài sản.'}</span><button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void assetSummaryQuery.refetch()}>{en ? 'Retry' : 'Thử lại'}</button></div>}
      <AssetSnapshot summary={assetSummary} en={en} loading={assetSummaryQuery.isPending && isSupabaseConfigured} />
      <section className="card dashboard-chart-card min-w-0 overflow-hidden p-4 sm:p-5" aria-labelledby="dashboard-trend-title">
        <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h3 id="dashboard-trend-title" className="text-lg font-bold">{en ? 'Spending and income trend' : 'Xu hướng thu chi'}</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">{mode === 'month' ? (en ? 'Six months ending in the selected month' : 'Sáu tháng kết thúc tại tháng đang chọn') : (en ? 'Monthly breakdown for this view' : 'Phân bổ theo từng tháng trong kỳ xem')}</p>
          </div>
          {trendHasData && <button type="button" className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs" aria-expanded={showTrendTable} aria-controls="dashboard-trend-table" onClick={() => setShowTrendTable((value) => !value)}>{showTrendTable ? (en ? 'Hide table' : 'Ẩn bảng') : (en ? 'View table' : 'Xem dạng bảng')}</button>}
        </div>
        {trendHasData && <div className="mb-2 border-t border-black/5 pt-2 dark:border-white/10"><TrendLegend en={en} hiddenSeries={hiddenTrendSeries} onToggle={toggleTrendSeries} /></div>}
        <p id="dashboard-trend-summary" className="sr-only">{trendSummary}{trendHasData ? (en ? ' Use View table for the same values without hover.' : ' Chọn Xem dạng bảng để đọc cùng dữ liệu mà không cần rê chuột.') : ''}</p>
        <div className="h-80 min-w-0 max-w-full" role="group" aria-labelledby="dashboard-trend-title" aria-describedby="dashboard-trend-summary">
          {trendHasData ? <ResponsiveContainer><ComposedChart data={trend} margin={{ top: 20, right: 12, left: 4, bottom: 6 }}><CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" /><XAxis dataKey="label" /><YAxis tickFormatter={(value) => formatCompactVnd(Number(value)).replace(' ₫', '')} width={54} /><Tooltip labelFormatter={(label) => formatPeriodKey(String(trend.find((item) => item.label === label)?.key || ''), en)} formatter={(value) => formatVnd(Number(value))} /><Bar name={en ? 'Expenses' : 'Chi tiêu'} dataKey="expense" fill="var(--chart-expense)" hide={hiddenTrendSeries.includes('expense')} radius={[8, 8, 0, 0]} cursor="pointer" onClick={(_, index) => { const period = trend[index]; if (period) navigate(buildDashboardDrilldownLink('Chi tiêu', rangeForPeriod(period, mode, customFrom, customTo))); }}><LabelList dataKey="expense" position="top" formatter={(value) => Number(value) > 0 ? formatCompactVnd(Number(value)).replace(' ₫', '') : ''} /></Bar><Line name={en ? 'Income' : 'Thu nhập'} type="monotone" dataKey="income" hide={hiddenTrendSeries.includes('income')} stroke="var(--chart-income)" strokeWidth={3} dot={{ r: 4 }} /><Line name={en ? 'Net value' : 'Thu ròng'} type="monotone" dataKey="net" hide={hiddenTrendSeries.includes('net')} stroke="var(--chart-net)" strokeWidth={2} strokeDasharray="5 5" dot={false} /></ComposedChart></ResponsiveContainer> : <EmptyState title={en ? 'No trend data' : 'Chưa có dữ liệu xu hướng'} description={en ? 'The trend will appear when the selected period has actual transactions.' : 'Xu hướng sẽ xuất hiện khi kỳ đang chọn có giao dịch thực tế.'} />}
        </div>
        {showTrendTable && trendHasData && <div id="dashboard-trend-table" className="mt-3 overflow-x-auto rounded-xl border border-black/10 dark:border-white/10"><table className="w-full min-w-[34rem] text-left text-xs"><caption className="sr-only">{en ? 'Spending and income by period' : 'Thu chi theo từng kỳ'}</caption><thead className="bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300"><tr><th scope="col" className="px-3 py-2 font-semibold">{en ? 'Period' : 'Kỳ'}</th><th scope="col" className="px-3 py-2 text-right font-semibold">{en ? 'Expenses' : 'Chi tiêu'}</th><th scope="col" className="px-3 py-2 text-right font-semibold">{en ? 'Income' : 'Thu nhập'}</th><th scope="col" className="px-3 py-2 text-right font-semibold">{en ? 'Net' : 'Thu ròng'}</th></tr></thead><tbody className="divide-y divide-black/10 dark:divide-white/10">{trend.map((item) => <tr key={item.key}><th scope="row" className="px-3 py-2 font-medium">{formatPeriodKey(item.key, en)}</th><td className="px-3 py-2 text-right tabular-nums">{formatVnd(item.expense)}</td><td className="px-3 py-2 text-right tabular-nums">{formatVnd(item.income)}</td><td className="px-3 py-2 text-right tabular-nums">{formatVnd(item.net)}</td></tr>)}</tbody></table></div>}
      </section>

      <section className="ui-stagger grid gap-4 lg:grid-cols-2"><div className="card dashboard-pie-card min-w-0 overflow-hidden p-4 sm:p-5"><ExpensePieChart title={en ? 'Expenses by purpose' : 'Chi tiêu theo mục đích'} data={byPurpose} to={periodFilterLink()} filterKey="purposeId" en={en} /></div><div className="card dashboard-pie-card min-w-0 overflow-hidden p-4 sm:p-5"><ExpensePieChart title={en ? 'Expenses by category' : 'Chi tiêu theo danh mục'} data={byExpenseType} to={periodFilterLink()} filterKey="expenseTypeId" en={en} /></div></section>

      <details className="group card dashboard-breakdown-card min-w-0 overflow-hidden">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 p-4 sm:p-5 [&::-webkit-details-marker]:hidden">
          <div className="min-w-0">
            <h3 className="text-lg font-bold">{en ? 'Category trends' : 'Xu hướng theo danh mục'}</h3>
            <p className="text-sm text-gray-500 dark:text-gray-400">{en ? 'Open a row to compare category movement over time.' : 'Mở một dòng để xem biến động danh mục theo thời gian.'}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="ui-chip">{topCategories.length ? `${topCategories.length} ${en ? 'categories' : 'danh mục'}` : (en ? 'No data' : 'Chưa có dữ liệu')}</span>
            <TrendingUp className="text-[var(--chart-net)]" size={22} aria-hidden="true" />
            <ChevronDown size={18} aria-hidden="true" className="transition-transform group-open:rotate-180" />
          </div>
        </summary>
        <div className="dashboard-disclosure-panel px-4 pb-4 sm:px-5 sm:pb-5">
          {topCategories.length ? <div className="space-y-2">{topCategories.map((item) => <Link key={item.id} to={`${periodFilterLink(undefined)}&expenseTypeId=${encodeURIComponent(item.id)}`} className="card-interactive grid grid-cols-[minmax(0,1fr)_minmax(120px,1.6fr)_auto] items-center gap-3 rounded-xl border border-black/5 p-3 hover:bg-black/[.025] focus-visible:outline focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:border-white/10 dark:hover:bg-white/5"><div className="min-w-0"><p className="break-words font-semibold [overflow-wrap:anywhere]">{item.name}</p><p className="text-xs text-gray-500">{formatVnd(item.value)}</p></div><MiniTrend values={item.trend} label={`${item.name}: ${formatVnd(item.value)}`} /><ChangeBadge value={changePercent(item.value, item.previousValue)} en={en} metric="expense" /></Link>)}</div> : <div className="rounded-xl bg-black/[.025] px-4 py-7 text-center text-sm text-gray-500 dark:bg-white/[.04]">{en ? 'No category data in this period.' : 'Chưa có dữ liệu danh mục trong kỳ này.'}</div>}
        </div>
      </details>

      <details className="group card dashboard-details overflow-hidden p-4 sm:p-5">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-bold [&::-webkit-details-marker]:hidden">
          <span>{en ? 'Income breakdown' : 'Phân bổ thu nhập'}</span>
          <ChevronDown size={18} aria-hidden="true" className="transition-transform group-open:rotate-180" />
        </summary>
        <div className="dashboard-disclosure-panel ui-stagger mt-4 grid gap-4 lg:grid-cols-2"><div className="card dashboard-pie-card min-w-0 overflow-hidden p-4 sm:p-5"><ExpensePieChart title={en ? 'Income by purpose' : 'Thu nhập theo mục đích'} data={incomeByPurpose} to={periodFilterLink('Thu nhập')} filterKey="purposeId" en={en} income /></div><div className="card dashboard-pie-card min-w-0 overflow-hidden p-4 sm:p-5"><ExpensePieChart title={en ? 'Income by category' : 'Thu nhập theo danh mục'} data={incomeByExpenseType} to={periodFilterLink('Thu nhập')} filterKey="expenseTypeId" en={en} income /></div></div>
      </details>

      <details className="group card attention-card dashboard-insights-card overflow-hidden border-amber-200 bg-amber-50/60 dark:border-amber-900/60 dark:bg-amber-950/20" aria-labelledby="dashboard-insights-title">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 p-4 sm:p-5 [&::-webkit-details-marker]:hidden">
          <div className="flex min-w-0 items-center gap-2">
            <Sparkles size={19} className="shrink-0 text-amber-600" aria-hidden="true" />
            <div className="min-w-0">
              <h3 id="dashboard-insights-title" className="font-bold">{en ? 'Observations' : 'Nhận xét'}</h3>
              <p className="text-xs text-gray-600 dark:text-gray-300">{insights.length ? `${insights.length} ${en ? 'observations available' : 'nhận xét sẵn có'}` : (en ? 'Open to view observations and AI summary.' : 'Mở để xem nhận xét và tóm tắt AI.')}</p>
            </div>
          </div>
          <ChevronDown size={18} aria-hidden="true" className="shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <div className="dashboard-disclosure-panel px-4 pb-4 sm:px-5 sm:pb-5">
          <div className="mb-3 flex justify-end"><button type="button" className="btn-secondary inline-flex shrink-0 items-center gap-2 text-sm" disabled={!isSupabaseConfigured || !validRange || aiSummaryBusy} onClick={() => void runAiSummary()} title={!isSupabaseConfigured ? (en ? 'Connect Supabase to use AI' : 'Cần kết nối Supabase để dùng AI') : undefined}><Sparkles size={16} aria-hidden="true" />{aiSummaryBusy ? (en ? 'Summarizing…' : 'Đang tóm tắt…') : aiSummaryQuery.isError ? (en ? 'Retry AI summary' : 'Thử lại tóm tắt AI') : (en ? 'Summarize with AI' : 'Tóm tắt bằng AI')}</button></div>
          {aiSummaryQuery.data ? <div className="rounded-xl border border-amber-200 bg-white/75 p-3 text-sm dark:border-amber-900/60 dark:bg-white/5"><p className="mb-2 text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300">{en ? 'AI summary' : 'Tóm tắt bằng AI'}</p><p className="leading-6">{aiSummaryQuery.data.summary}</p>{aiSummaryQuery.data.highlights.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-gray-700 dark:text-gray-300">{aiSummaryQuery.data.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>}</div> : insights.length ? <ul className="grid gap-2 text-sm sm:grid-cols-2">{insights.map((insight) => <li key={insight} className="rounded-xl border border-amber-100 bg-white/70 p-3 dark:border-amber-900/40 dark:bg-white/5">{insight}</li>)}</ul> : <p className="text-sm text-gray-600 dark:text-gray-300">{en ? 'Observations will appear when there is enough actual data.' : 'Nhận xét sẽ xuất hiện khi có đủ dữ liệu giao dịch thực tế.'}</p>}
          {aiSummaryQuery.isError && <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-100/70 p-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300"><span>{aiErrorMessage(aiSummaryQuery.error, en, 'summary')}</span><button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={() => void runAiSummary()}>{en ? 'Retry' : 'Thử lại'}</button></div>}
        </div>
      </details>
    </div>
  );
}

function formatDate(value: string) {
  if (!value) return '';
  const [year, month, day] = value.split('-');
  return `${day}/${month}/${year}`;
}

function formatPeriodKey(value: string, en: boolean) {
  if (!value) return en ? 'No data' : 'Chưa có dữ liệu';
  return `${en ? 'Month' : 'Tháng'} ${value.slice(5, 7)}/${value.slice(0, 4)}`;
}

function formatSignedVnd(value: number) {
  return `${value > 0 ? '+' : ''}${formatVnd(value)}`;
}
function AssetSnapshot({ summary, en, loading }: { summary?: AssetSummary; en: boolean; loading: boolean }) {
  const [showSavingsList, setShowSavingsList] = useState(false);
  const [showGoldList, setShowGoldList] = useState(false);
  if (!summary && loading)
    return <section className="card p-4 sm:p-5" aria-label={en ? 'Loading assets' : 'Đang tải tài sản'}><p className="text-sm text-gray-500 dark:text-gray-400">{en ? 'Loading asset snapshot…' : 'Đang tải tổng hợp tài sản…'}</p></section>;
  if (!summary) return null;
  const goldHolding = summarizeGoldHoldings(summary.gold, summary.goldBuybackPricePerChi);
  const goldPnl = goldHolding.unrealizedPnl;
  const activeSavings = summary.savings.filter((account) => account.status === 'active');
  const savingsInterestToDate = activeSavings.reduce((total, account) => total + expectedSavingsInterestToDate(account), 0);
  const savingsInterestFullTerm = activeSavings.reduce((total, account) => total + expectedSavingsInterest(account), 0);
  const totalAssets = summary.netCash + summary.savingsTotal + summary.goldEstimatedTotal + summary.securitiesCurrentValue;
  const SavingsPnlIcon = savingsInterestToDate > 0 ? TrendingUp : Scale;
  const GoldPnlIcon = goldPnl === null ? Scale : goldPnl > 0 ? TrendingUp : goldPnl < 0 ? TrendingDown : Scale;
  const SecuritiesPnlIcon = summary.securitiesPnl > 0 ? TrendingUp : summary.securitiesPnl < 0 ? TrendingDown : Scale;
  const goldPnlClass = goldPnl === null
    ? 'text-[var(--warning-strong)]'
    : goldPnl >= 0
      ? 'text-[var(--success-strong)]'
      : 'text-[var(--danger-strong)]';
  const quantityLabel = `${goldHolding.quantityChi.toLocaleString('vi-VN', { maximumFractionDigits: 3 })} ${en ? 'mace' : 'chỉ'}`;
  const averageCostLabel = goldHolding.averageCostPerChi === null
    ? '—'
    : `${formatVnd(goldHolding.averageCostPerChi)}/${en ? 'mace' : 'chỉ'}`;
  return <section className="card overflow-hidden p-4 sm:p-5" aria-labelledby="dashboard-assets-title">
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)]"><Gem size={20} aria-hidden="true" /></span><div className="min-w-0"><h3 id="dashboard-assets-title" className="text-lg font-extrabold">{en ? 'Assets' : 'Tài sản'}</h3><p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{en ? 'Actual transactions · current balance' : 'Tổng hợp theo giao dịch thực tế · số dư hiện tại'}</p></div></div>
      <Link className="btn-secondary inline-flex items-center justify-center text-sm" to="/tai-san">{en ? 'Manage assets' : 'Quản lý tài sản'}</Link>
    </div>
    <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
      <div className="asset-summary-card asset-summary-card-total"><div className="flex items-center gap-2 text-sm font-semibold"><Gem size={17} aria-hidden="true" />{en ? 'Total assets' : 'Tổng tài sản'}</div><p className="mt-2 break-words text-xl font-extrabold tabular-nums">{formatVnd(totalAssets)}</p><p className="mt-1 text-xs opacity-75">{en ? 'Net cash + savings + gold + securities value' : 'Tiền ròng + tiết kiệm + vàng + giá trị chứng khoán'}</p></div>
      <div className="asset-summary-card asset-summary-card-cash"><div className="flex items-center gap-2 text-sm font-semibold"><WalletCards size={17} aria-hidden="true" />{en ? 'Cash on hand' : 'Tiền ròng hiện có'}</div><p className="mt-2 break-words text-xl font-extrabold tabular-nums">{formatVnd(summary.netCash)}</p><p className="mt-1 text-xs opacity-75">{en ? 'All actual transactions · income − expenses' : 'Toàn bộ giao dịch thực tế · thu nhập − chi tiêu'}</p></div>
      <div className="asset-summary-card asset-summary-card-savings"><div className="flex items-center gap-2 text-sm font-semibold"><Landmark size={17} aria-hidden="true" />{en ? 'Savings' : 'Sổ tiết kiệm'}</div><p className="mt-2 break-words text-xl font-extrabold tabular-nums">{formatVnd(summary.savingsTotal)}</p><p className="mt-1 text-xs opacity-75">{summary.savingsCount} {en ? 'book(s)' : 'sổ'}</p><div className="mt-1 grid gap-0.5 text-xs font-semibold"><span className="inline-flex max-w-full items-center gap-1"><SavingsPnlIcon size={14} aria-hidden="true" /><span>{en ? 'Interest to date' : 'Lãi đến hiện tại'} {formatSignedVnd(savingsInterestToDate)}</span></span><span className="pl-5">{en ? 'Full term' : 'Toàn kỳ'} {formatSignedVnd(savingsInterestFullTerm)}</span></div></div>
      <div className="asset-summary-card asset-summary-card-gold"><div className="flex items-center gap-2 text-sm font-semibold"><Crown size={17} aria-hidden="true" />{en ? 'Gold estimate' : 'Vàng ước tính'}</div><p className="mt-2 break-words text-xl font-extrabold tabular-nums">{formatVnd(summary.goldEstimatedTotal)}</p><p className="mt-1 text-xs opacity-75">{quantityLabel}</p><p className="mt-1 text-xs opacity-75">{en ? 'Avg. cost' : 'Giá vốn bình quân'} {averageCostLabel}{summary.goldMissingEstimateCount ? ` · ${en ? 'missing price' : 'chưa có giá'}` : ''}</p><p className={`mt-1 inline-flex max-w-full items-center gap-1 text-xs font-semibold ${goldPnlClass}`}><GoldPnlIcon size={14} aria-hidden="true" /><span>{en ? 'Est. P/L' : 'Lãi/lỗ ước tính'} {goldPnl === null ? '—' : formatSignedVnd(goldPnl)}</span></p></div>
      <div className="asset-summary-card asset-summary-card-securities"><div className="flex items-center gap-2 text-sm font-semibold"><ChartCandlestick size={17} aria-hidden="true" />{en ? 'Securities' : 'Chứng khoán'}</div><p className="mt-2 break-words text-xl font-extrabold tabular-nums">{formatVnd(summary.securitiesCurrentValue)}</p><p className="mt-1 text-xs opacity-75">{en ? `${summary.securitiesInvestmentCount} active deposit(s)` : `${summary.securitiesInvestmentCount} lần nộp đang hoạt động`}</p><p className="mt-1 inline-flex max-w-full items-center gap-1 text-xs font-semibold"><SecuritiesPnlIcon size={14} aria-hidden="true" /><span>{en ? 'Current P/L' : 'Lãi/lỗ hiện tại'} {formatSignedVnd(summary.securitiesPnl)}</span></p></div>
    </div>
    {(summary.savings.length || summary.gold.length) ? <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <div className="rounded-2xl border border-black/10 p-3 dark:border-white/10"><div className="flex items-center justify-between gap-2"><h4 id="dashboard-savings-list-title" className="flex min-w-0 items-center gap-2 font-bold"><Landmark size={22} className="shrink-0" aria-hidden="true" />{en ? 'Savings books' : 'Sổ tiết kiệm'}</h4>{summary.savings.length > 0 && <button type="button" className="btn-secondary inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 px-3 py-1.5 text-xs" aria-expanded={showSavingsList} aria-controls="dashboard-savings-list" aria-label={showSavingsList ? (en ? 'Collapse savings books list' : 'Thu gọn danh sách sổ tiết kiệm') : (en ? `Show savings books list (${summary.savings.length})` : `Mở danh sách sổ tiết kiệm (${summary.savings.length})`)} onClick={() => setShowSavingsList((value) => !value)}><span>{showSavingsList ? (en ? 'Collapse' : 'Thu gọn') : (en ? 'Show list' : 'Xem danh sách')}</span><ChevronDown size={15} aria-hidden="true" className={`transition-transform ${showSavingsList ? 'rotate-180' : ''}`} /></button>}</div>{summary.savings.length ? <ul id="dashboard-savings-list" aria-labelledby="dashboard-savings-list-title" hidden={!showSavingsList} className="mt-2 divide-y divide-black/10 text-sm dark:divide-white/10">{summary.savings.map((account) => <li key={account.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span className="min-w-0"><span className="block break-words font-semibold [overflow-wrap:anywhere]">{account.bankName} · {account.name}</span><span className="text-xs text-gray-500">{en ? 'Maturity' : 'Đáo hạn'} {formatDate(account.maturityOn)}</span></span><span className="font-bold tabular-nums">{formatVnd(account.currentBalance)}</span></li>)}</ul> : <p className="mt-2 text-sm text-gray-500">{en ? 'No active books.' : 'Chưa có sổ đang theo dõi.'}</p>}</div>
      <div className="rounded-2xl border border-black/10 p-3 dark:border-white/10"><div className="flex items-center justify-between gap-2"><h4 id="dashboard-gold-list-title" className="flex min-w-0 items-center gap-2 font-bold"><Crown size={22} className="shrink-0" aria-hidden="true" />{en ? 'Gold' : 'Vàng'}</h4><div className="flex shrink-0 items-center gap-2">{summary.gold.length > 0 && <button type="button" className="btn-secondary inline-flex min-h-11 items-center justify-center gap-1.5 px-3 py-1.5 text-xs" aria-expanded={showGoldList} aria-controls="dashboard-gold-list" aria-label={showGoldList ? (en ? 'Collapse gold list' : 'Thu gọn danh sách vàng') : (en ? `Show gold list (${summary.gold.length})` : `Mở danh sách vàng (${summary.gold.length})`)} onClick={() => setShowGoldList((value) => !value)}><span>{showGoldList ? (en ? 'Collapse' : 'Thu gọn') : (en ? 'Show list' : 'Xem danh sách')}</span><ChevronDown size={15} aria-hidden="true" className={`transition-transform ${showGoldList ? 'rotate-180' : ''}`} /></button>}</div></div>{summary.gold.length ? <ul id="dashboard-gold-list" aria-labelledby="dashboard-gold-list-title" hidden={!showGoldList} className="mt-2 divide-y divide-black/10 text-sm dark:divide-white/10">{summary.gold.map((asset) => <li key={asset.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><span className="block font-semibold">{asset.remainingQuantityChi.toLocaleString('vi-VN', { maximumFractionDigits: 3 })} {en ? 'mace' : 'chỉ'}</span><span className="text-xs text-gray-500">{en ? 'Bought' : 'Ngày mua'} {formatDate(asset.purchaseDate)} · {formatVnd(asset.purchasePricePerChi)}/{en ? 'mace' : 'chỉ'}</span></span><span className="font-bold tabular-nums">{asset.estimatedSellPricePerChi === null ? '—' : formatVnd(Math.round(asset.remainingQuantityChi * asset.estimatedSellPricePerChi))}</span></li>)}</ul> : <p className="mt-2 text-sm text-gray-500">{en ? 'No gold yet.' : 'Chưa có vàng đang giữ.'}</p>}</div>
    </div> : <p className="mt-4 rounded-xl bg-black/[.025] p-3 text-sm text-gray-500 dark:bg-white/[.04]">{en ? 'Add a savings book or gold to see the asset list here.' : 'Thêm sổ tiết kiệm hoặc vàng để xem danh sách tài sản tại đây.'}</p>}
  </section>;
}

function BudgetSnapshot({ summary, en, month, year }: { summary?: BudgetSummary; en: boolean; month: string; year: string }) {
  if (!summary) return null;
  const hasBudgets = summary.budgetCount > 0;
  const statusText = summary.overCount > 0
    ? (en ? `${summary.overCount} over budget` : `${summary.overCount} mục đã vượt`)
    : summary.warningCount > 0
      ? (en ? `${summary.warningCount} near the limit` : `${summary.warningCount} mục sắp vượt`)
      : (en ? 'All set budgets are within limits' : 'Các mục đã đặt đều trong hạn mức');
  return <section className="card budget-snapshot p-4 sm:p-5" aria-labelledby="dashboard-budget-title"><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div className="flex min-w-0 items-start gap-3"><span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-[var(--primary-soft)] text-[var(--primary)]"><PiggyBank size={20} aria-hidden="true" /></span><div className="min-w-0"><h3 id="dashboard-budget-title" className="font-extrabold">{en ? 'Monthly budget' : 'Ngân sách tháng'}</h3><p className="mt-1 text-sm text-gray-600 dark:text-gray-300">{hasBudgets ? `${formatBudgetInput(summary.budgetedSpent)} ₫ / ${formatBudgetInput(summary.totalBudget)} ₫` : (en ? 'No budget set for this month.' : 'Tháng này chưa đặt ngân sách.')}</p></div></div><Link className="btn-secondary inline-flex items-center justify-center text-sm" to="/ngan-sach">{en ? 'View budgets' : 'Xem ngân sách'}</Link></div>{hasBudgets && <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-600 dark:text-gray-300"><span>{statusText}</span>{summary.unbudgetedSpent > 0 && <span>{en ? `${formatBudgetInput(summary.unbudgetedSpent)} ₫ without a budget` : `${formatBudgetInput(summary.unbudgetedSpent)} ₫ chưa có ngân sách`}</span>}<span>{en ? `for ${month}/${year}` : `tháng ${month}/${year}`}</span></div>}</section>;
}

function buildInsights({
  en,
  trend,
}: {
  en: boolean;
  trend: Array<{ key: string; expense: number; income: number; net: number }>;
}) {
  const insights: string[] = [];
  const recent = trend.slice(-3);
  const spendingIncreased = recent.length >= 3 && recent.every((item, index) => index === 0 || item.expense >= recent[index - 1]!.expense) && recent[recent.length - 1]!.expense > recent[0]!.expense;
  const spendingDecreased = recent.length >= 3 && recent.every((item, index) => index === 0 || item.expense <= recent[index - 1]!.expense) && recent[recent.length - 1]!.expense < recent[0]!.expense;
  if (spendingIncreased)
    insights.push(en ? 'Spending has risen for three consecutive points.' : 'Chi tiêu tăng trong ba mốc liên tiếp.');
  else if (spendingDecreased)
    insights.push(en ? 'Spending has fallen for three consecutive points.' : 'Chi tiêu giảm trong ba mốc liên tiếp.');
  return insights.slice(0, 2);
}

function ChangeBadge({ value, en, metric }: { value: number | null; en: boolean; metric: 'income' | 'expense' }) {
  if (value === null) return <span className="whitespace-nowrap text-xs text-gray-500">—</span>;
  const up = value > 0;
  const favorable = metric === 'income' ? up : value < 0;
  const tone = value === 0
    ? 'text-gray-500'
    : favorable
      ? 'text-emerald-700 dark:text-emerald-300'
      : 'text-rose-600 dark:text-rose-300';
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap text-xs font-bold ${tone}`}>{up ? <TrendingUp size={14} aria-hidden="true" /> : value < 0 ? <TrendingDown size={14} aria-hidden="true" /> : null}{value === 0 ? (en ? 'No change' : 'Không đổi') : `${value > 0 ? '+' : '-'}${formatPercent(value)}%`}</span>;
}

function MiniTrend({ values, label }: { values: number[]; label: string }) {
  const width = 180;
  const height = 42;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = Math.max(max - min, 1);
  const points = values.map((value, index) => `${(index / Math.max(values.length - 1, 1)) * width},${height - ((value - min) / span) * (height - 6) - 3}`).join(' ');
  return <svg viewBox={`0 0 ${width} ${height}`} className="h-10 w-full min-w-0 text-[var(--chart-net)]" role="img" aria-label={label}><polyline points={points} fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function TrendLegend({ en, hiddenSeries, onToggle }: { en: boolean; hiddenSeries: TrendSeriesKey[]; onToggle: (series: TrendSeriesKey) => void }) {
  return <div className="flex flex-wrap justify-end gap-x-2 gap-y-1 text-xs" role="group" aria-label={en ? 'Trend series' : 'Các loại dữ liệu xu hướng'}>{(Object.keys(trendSeriesMeta) as TrendSeriesKey[]).map((series) => {
    const label = trendSeriesMeta[series][en ? 'en' : 'vi'];
    const hidden = hiddenSeries.includes(series);
    return <button key={series} type="button" className={`flex min-h-11 items-center gap-1.5 rounded-lg px-2 transition-opacity hover:bg-black/5 focus-visible:outline focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] dark:hover:bg-white/5 ${hidden ? 'opacity-50' : ''}`} aria-pressed={!hidden} aria-label={`${hidden ? (en ? 'Show' : 'Hiện') : (en ? 'Hide' : 'Ẩn')} ${label}`} onClick={() => onToggle(series)}><span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: trendSeriesMeta[series].color }} aria-hidden="true" /><span className={hidden ? 'line-through' : undefined}>{label}</span></button>;
  })}</div>;
}

function ExpensePieChart({ title, data, to, filterKey, en, income = false }: { title: string; data: ExpenseChartItem[]; to: string; filterKey: 'purposeId' | 'expenseTypeId'; en: boolean; income?: boolean }) {
  const navigate = useNavigate();
  const pieData = summarizePieData(data, en ? 'en' : 'vi');
  const otherItem = pieData.find((item) => item.isOther);
  const [showTable, setShowTable] = useState(false);
  const tableId = `dashboard-${income ? 'income' : 'expense'}-${filterKey}-pie-table`;
  const summaryId = `${tableId}-summary`;
  const total = pieData.reduce((sum, item) => sum + item.value, 0);
  const openItem = (item: PieChartItem) => {
    if (item.isOther) {
      const hiddenIds = item.hiddenItems?.map((hiddenItem) => hiddenItem.id).filter(Boolean) || [];
      if (hiddenIds.length) navigate(`${to}&${hiddenIds.map((id) => `${filterKey}=${encodeURIComponent(id)}`).join('&')}`);
      return;
    }
    if (item.id && item.id !== 'uncategorized') navigate(`${to}&${filterKey}=${encodeURIComponent(item.id)}`);
  };
  return <>
    <div className="flex items-start justify-between gap-3"><h3 className="font-bold">{title}</h3>{pieData.length > 0 && <button type="button" className="btn-secondary shrink-0 px-2.5 py-1.5 text-xs" aria-expanded={showTable} aria-controls={tableId} onClick={() => setShowTable((value) => !value)}>{showTable ? (en ? 'Hide table' : 'Ẩn bảng') : (en ? 'View table' : 'Xem dạng bảng')}</button>}</div>
    <div className="min-h-72 min-w-0 max-w-full pt-3" role="group" aria-label={title} aria-describedby={summaryId}>
      <p id={summaryId} className="sr-only">{pieData.length ? (en ? `${title}: ${formatVnd(total)} across ${pieData.length} categories. Use the table for exact values.` : `${title}: ${formatVnd(total)} qua ${pieData.length} danh mục. Mở bảng để đọc giá trị chính xác.`) : (en ? `No data for ${title}.` : `Chưa có dữ liệu cho ${title}.`)}</p>
      {pieData.length ? <>
        <div className="h-56 sm:h-64"><ResponsiveContainer><PieChart margin={{ top: 18, right: 18, left: 18, bottom: 0 }}><Pie data={pieData} dataKey="value" nameKey="name" innerRadius={45} outerRadius={75} labelLine={false} label={formatPieLabel}>{pieData.map((item) => { const interactive = item.id !== 'uncategorized' && (item.isOther ? Boolean(item.hiddenItems?.length) : true); return <Cell key={item.id || item.name} fill={item.fill} cursor={interactive ? 'pointer' : undefined} role={interactive ? 'button' : undefined} tabIndex={interactive ? 0 : undefined} aria-label={item.isOther ? `${item.name}: ${formatVnd(item.value)} (${item.hiddenItems?.length || 0} danh mục)` : `${item.name}: ${formatVnd(item.value)}`} onClick={() => openItem(item)} onKeyDown={(event) => { if (interactive && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openItem(item); } }} />; })}</Pie><Tooltip content={<PieTooltip />} /></PieChart></ResponsiveContainer></div>
        <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-3" aria-label={`${title} legend`}>{pieData.map((item) => { const interactive = item.id !== 'uncategorized' && (item.isOther ? Boolean(item.hiddenItems?.length) : true); return <li key={item.id || item.name} className="min-w-0"><button type="button" className="flex min-h-11 w-full min-w-0 items-center gap-1.5 rounded-lg px-1 text-left hover:bg-black/5 disabled:cursor-default disabled:hover:bg-transparent dark:hover:bg-white/5 dark:disabled:hover:bg-transparent" disabled={!interactive} onClick={() => openItem(item)} aria-label={`${item.name}: ${formatVnd(item.value)}`}><span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: item.fill }} aria-hidden="true" /><span className="min-w-0 break-words leading-tight [overflow-wrap:anywhere]" title={`${item.name}: ${formatVnd(item.value)}`}>{item.name}</span></button></li>; })}</ul>
        {otherItem && <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">{en ? `${otherItem.hiddenItems?.length || 0} smaller categories grouped into “Other”; tap, click, or focus “Other” to see details.` : `${otherItem.hiddenItems?.length || 0} danh mục nhỏ được gộp vào “Khác”; nhấn, bấm hoặc dùng phím Enter trên “Khác” để xem chi tiết.`}</p>}
        {showTable && <div id={tableId} className="mt-3 overflow-x-auto rounded-xl border border-black/10 dark:border-white/10"><table className="w-full min-w-[18rem] text-left text-xs"><caption className="sr-only">{title}</caption><thead className="bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300"><tr><th scope="col" className="px-3 py-2 font-semibold">{en ? 'Category' : 'Danh mục'}</th><th scope="col" className="px-3 py-2 text-right font-semibold">{en ? 'Amount' : 'Số tiền'}</th><th scope="col" className="px-3 py-2 text-right font-semibold">%</th></tr></thead><tbody className="divide-y divide-black/10 dark:divide-white/10">{pieData.map((item) => <tr key={item.id || item.name}><th scope="row" className="max-w-[12rem] px-3 py-2 font-medium break-words">{item.name}</th><td className="px-3 py-2 text-right tabular-nums">{formatVnd(item.value)}</td><td className="px-3 py-2 text-right tabular-nums">{total ? `${Math.round((item.value / total) * 100)}%` : '0%'}</td></tr>)}</tbody></table></div>}
      </> : <EmptyState title={en ? 'No chart data' : 'Chưa có dữ liệu biểu đồ'} description={en ? `No actual ${income ? 'income' : 'expense'} transactions in this period.` : `Chưa có giao dịch thực tế ${income ? 'thu nhập' : 'chi tiêu'} trong kỳ này.`} />}
    </div>
  </>;
}

function PieTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload?: PieChartItem; value?: number }> }) {
  if (!active || !payload?.length) return null;
  const item = payload[0]?.payload;
  if (!item) return null;
  return <div className="rounded-xl border border-black/10 bg-white px-3 py-2 text-xs shadow-lg dark:border-white/10 dark:bg-[var(--surface)]"><p className="font-bold">{item.name}: {formatVnd(item.value)}</p>{item.hiddenItems?.length ? <ul className="mt-1 space-y-0.5 text-gray-600 dark:text-gray-300">{item.hiddenItems.map((hiddenItem) => <li key={hiddenItem.id}>{hiddenItem.name}: {formatVnd(hiddenItem.value)}</li>)}</ul> : null}</div>;
}
