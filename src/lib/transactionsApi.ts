import type { Transaction } from './domain';
import { supabase } from './supabase';

// Recurring transactions are created by Supabase Cron outside the current
// browser session, so active screens need a bounded refresh interval.
export const REMOTE_TRANSACTION_REFRESH_INTERVAL_MS = 30_000;
export const REMOTE_DASHBOARD_REFRESH_INTERVAL_MS = 60_000;

export type ServerTransactionFilters = {
  query: string;
  transactionType: string;
  status: string;
  purposeIds: string[];
  expenseTypeIds: string[];
  paymentMethodIds: string[];
  excludePurposeIds: string[];
  excludeExpenseTypeIds: string[];
  excludePaymentMethodIds: string[];
  amountMin: string;
  amountMax: string;
  month: string;
  year: string;
  dateFrom: string;
  dateTo: string;
  sort: string;
};

export type TransactionPageCursor = {
  transactionDate: string;
  createdAt: string;
  id: string;
};

type TransactionRow = {
  id: string;
  family_id: string;
  transaction_date: string;
  transaction_type: Transaction['transactionType'];
  status: Transaction['status'];
  description: string;
  amount: number | string;
  purpose_id: string;
  expense_type_id: string;
  beneficiary_id: string | null;
  payment_method_id: string | null;
  note: string | null;
  source: Transaction['source'];
  source_reference: string | null;
  ai_generated: boolean;
  recurring_transaction_id?: string | null;
  created_by: string;
  created_at: string;
  deleted_at: string | null;
};

export const mapTransactionRow = (row: TransactionRow): Transaction => ({
  id: row.id,
  familyId: row.family_id,
  transactionDate: row.transaction_date,
  transactionType: row.transaction_type,
  status: row.status,
  description: row.description,
  amount: Number(row.amount),
  purposeId: row.purpose_id,
  expenseTypeId: row.expense_type_id,
  beneficiaryId: row.beneficiary_id,
  paymentMethodId: row.payment_method_id,
  note: row.note,
  source: row.source,
  sourceReference: row.source_reference,
  aiGenerated: row.ai_generated,
  createdBy: row.created_by,
  createdAt: row.created_at,
  deletedAt: row.deleted_at,
  recurringTransactionId: row.recurring_transaction_id || null,
});

export async function fetchTransactionPage(
  familyId: string,
  filters: ServerTransactionFilters,
  pageParam: number | TransactionPageCursor,
  pageSize = 50,
) {
  const useCursor = filters.sort === 'date-desc' || filters.sort === 'date-asc';
  const cursor = typeof pageParam === 'object' ? pageParam : null;
  const rpcName = useCursor ? 'list_family_transactions_v3' : 'list_family_transactions_v2';
  const rpcArgs = {
    p_family_id: familyId,
    p_limit: pageSize,
    ...(useCursor
      ? {
          p_cursor_date: cursor?.transactionDate || null,
          p_cursor_created_at: cursor?.createdAt || null,
          p_cursor_id: cursor?.id || null,
          p_include_totals: !cursor,
        }
      : { p_offset: (typeof pageParam === 'number' ? pageParam : 0) * pageSize }),
    p_query: filters.query,
    p_transaction_type: filters.transactionType,
    p_status: filters.status,
    p_purpose_ids: filters.purposeIds,
    p_expense_type_ids: filters.expenseTypeIds,
    p_payment_method_ids: filters.paymentMethodIds,
    p_exclude_purpose_ids: filters.excludePurposeIds,
    p_exclude_expense_type_ids: filters.excludeExpenseTypeIds,
    p_exclude_payment_method_ids: filters.excludePaymentMethodIds,
    p_amount_min: filters.amountMin ? Number(filters.amountMin) : null,
    p_amount_max: filters.amountMax ? Number(filters.amountMax) : null,
    p_month: filters.month ? Number(filters.month) : null,
    p_year: filters.year ? Number(filters.year) : null,
    p_date_from: filters.dateFrom || null,
    p_date_to: filters.dateTo || null,
    p_sort: filters.sort,
  };
  const { data, error } = await supabase.rpc(rpcName, rpcArgs);
  if (error) throw error;
  const result = data as unknown as {
    rows?: TransactionRow[];
    hasMore?: boolean;
    totalAmount?: number | string;
    totalCount?: number;
    nextCursor?: TransactionPageCursor | null;
  };
  return {
    rows: (result.rows || []).map(mapTransactionRow),
    hasMore: Boolean(result.hasMore),
    totalAmount: Number(result.totalAmount || 0),
    totalCount: Number(result.totalCount || 0),
    page: typeof pageParam === 'number' ? pageParam : 0,
    nextCursor: result.nextCursor || undefined,
  };
}

type DuplicateCandidate = Pick<Transaction, 'transactionDate' | 'amount' | 'description'>;

export async function fetchTransactionDuplicateCandidates(
  familyId: string,
  candidates: DuplicateCandidate[],
) {
  const uniquePairs = Array.from(new Map(
    candidates.map((candidate) => [
      `${candidate.transactionDate}|${candidate.amount}`,
      { date: candidate.transactionDate, amount: candidate.amount },
    ]),
  ).values());
  const matches: DuplicateCandidate[] = [];
  for (let from = 0; from < uniquePairs.length; from += 100) {
    const filters = uniquePairs
      .slice(from, from + 100)
      .map(({ date, amount }) => `and(transaction_date.eq.${date},amount.eq.${amount})`)
      .join(',');
    const { data, error } = await supabase
      .from('transactions')
      .select('transaction_date,amount,description')
      .eq('family_id', familyId)
      .is('deleted_at', null)
      .or(filters);
    if (error) throw error;
    matches.push(...((data || []) as Array<{ transaction_date: string; amount: number | string; description: string }>).map((row) => ({
      transactionDate: row.transaction_date,
      amount: Number(row.amount),
      description: row.description,
    })));
  }
  return matches;
}

export async function fetchTransaction(familyId: string, id: string) {
  const { data, error } = await supabase
    .from('transactions')
    .select('*')
    .eq('family_id', familyId)
    .eq('id', id)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw error;
  return data ? mapTransactionRow(data as TransactionRow) : null;
}

export async function fetchTransactionYears(familyId: string) {
  const { data, error } = await supabase.rpc('get_transaction_years', {
    p_family_id: familyId,
  });
  if (error) throw error;
  return ((data || []) as number[]).map(String);
}

export async function fetchDashboardTransactions(
  familyId: string,
  dateFrom: string,
  dateTo: string,
): Promise<Transaction[]> {
  const pageSize = 1000;
  const rows: Array<Pick<TransactionRow, 'id' | 'transaction_date' | 'transaction_type' | 'amount' | 'purpose_id' | 'expense_type_id'>> = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('transactions')
      .select('id,transaction_date,transaction_type,amount,purpose_id,expense_type_id')
      .eq('family_id', familyId)
      .eq('status', 'Thực tế')
      .is('deleted_at', null)
      .gte('transaction_date', dateFrom)
      .lte('transaction_date', dateTo)
      .order('transaction_date', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    const page = (data || []) as Array<Pick<TransactionRow, 'id' | 'transaction_date' | 'transaction_type' | 'amount' | 'purpose_id' | 'expense_type_id'>>;
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }

  return rows.map((row) => ({
    id: row.id,
    familyId,
    transactionDate: row.transaction_date,
    transactionType: row.transaction_type,
    status: 'Thực tế' as const,
    description: '',
    amount: Number(row.amount),
    purposeId: row.purpose_id,
    expenseTypeId: row.expense_type_id,
    source: 'manual' as const,
    aiGenerated: false,
  }));
}

export type DashboardAggregateGroup = {
  id: string | null;
  code?: string | null;
  name: string;
  name_en?: string | null;
  value: number | string;
};

export type DashboardAggregate = {
  totalIncome: number | string;
  totalExpense: number | string;
  byPurpose: DashboardAggregateGroup[];
  byExpenseType: DashboardAggregateGroup[];
  incomeByPurpose: DashboardAggregateGroup[];
  incomeByExpenseType: DashboardAggregateGroup[];
  monthlyTrend: Array<{ key: string; expense: number | string; income: number | string; net: number | string }>;
  monthlyCategories: Array<{ month: string; id: string | null; value: number | string }>;
};

export type DashboardAggregateRange = {
  from: string;
  to: string;
};

export async function fetchDashboardAggregate(
  familyId: string,
  dateFrom: string,
  dateTo: string,
): Promise<DashboardAggregate> {
  const { data, error } = await supabase.rpc('get_dashboard_aggregate', {
    p_family_id: familyId,
    p_date_from: dateFrom,
    p_date_to: dateTo,
  });
  if (error) throw error;
  const result = (data || {}) as DashboardAggregate;
  return {
    totalIncome: Number(result.totalIncome || 0),
    totalExpense: Number(result.totalExpense || 0),
    byPurpose: (result.byPurpose || []).map((item) => ({ ...item, value: Number(item.value) })),
    byExpenseType: (result.byExpenseType || []).map((item) => ({ ...item, value: Number(item.value) })),
    incomeByPurpose: (result.incomeByPurpose || []).map((item) => ({ ...item, value: Number(item.value) })),
    incomeByExpenseType: (result.incomeByExpenseType || []).map((item) => ({ ...item, value: Number(item.value) })),
    monthlyTrend: (result.monthlyTrend || []).map((item) => ({ ...item, expense: Number(item.expense), income: Number(item.income), net: Number(item.net) })),
    monthlyCategories: (result.monthlyCategories || []).map((item) => ({ ...item, value: Number(item.value) })),
  };
}

export async function fetchDashboardAggregates(
  familyId: string,
  ranges: {
    chart: DashboardAggregateRange;
    selected: DashboardAggregateRange;
    comparison: DashboardAggregateRange;
  },
) {
  const rangeEntries = [
    ['chart', ranges.chart],
    ['selected', ranges.selected],
    ['comparison', ranges.comparison],
  ] as const;
  const uniqueRanges = Array.from(new Map(
    rangeEntries.map(([, range]) => [`${range.from}|${range.to}`, range]),
  ).entries());
  const aggregates = new Map(
    await Promise.all(uniqueRanges.map(async ([key, range]) => [
      key,
      await fetchDashboardAggregate(familyId, range.from, range.to),
    ] as const)),
  );
  return {
    chart: aggregates.get(`${ranges.chart.from}|${ranges.chart.to}`)!,
    selected: aggregates.get(`${ranges.selected.from}|${ranges.selected.to}`)!,
    comparison: aggregates.get(`${ranges.comparison.from}|${ranges.comparison.to}`)!,
  };
}

export async function fetchDashboardDueTransactions(
  familyId: string,
  today: string,
): Promise<Transaction[]> {
  const pageSize = 1000;
  const rows: TransactionRow[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await supabase
      .from('transactions')
      .select('*')
      .eq('family_id', familyId)
      .eq('status', 'Dự kiến')
      .is('deleted_at', null)
      .lte('transaction_date', today)
      .order('transaction_date', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);
    if (error) throw error;

    const page = (data || []) as TransactionRow[];
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }

  return rows.map(mapTransactionRow);
}

export async function fetchDeletedTransactionPage(familyId: string, filters: ServerTransactionFilters, page: number, pageSize = 50) {
  const { data, error } = await supabase.rpc('list_deleted_transactions_v2', { p_family_id: familyId, p_limit: pageSize, p_offset: page * pageSize, p_query: filters.query, p_transaction_type: filters.transactionType, p_purpose_ids: filters.purposeIds, p_expense_type_ids: filters.expenseTypeIds, p_payment_method_ids: filters.paymentMethodIds, p_exclude_purpose_ids: filters.excludePurposeIds, p_exclude_expense_type_ids: filters.excludeExpenseTypeIds, p_exclude_payment_method_ids: filters.excludePaymentMethodIds, p_amount_min: filters.amountMin ? Number(filters.amountMin) : null, p_amount_max: filters.amountMax ? Number(filters.amountMax) : null, p_month: filters.month ? Number(filters.month) : null, p_year: filters.year ? Number(filters.year) : null, p_date_from: filters.dateFrom || null, p_date_to: filters.dateTo || null });
  if (error) throw error;
  const result = data as unknown as { rows?: TransactionRow[]; hasMore?: boolean; totalCount?: number };
  return { rows: (result.rows || []).map(mapTransactionRow), hasMore: Boolean(result.hasMore), totalCount: Number(result.totalCount || 0), page };
}

export type DashboardSummary = {
  totalIncome: number;
  totalExpense: number;
  byPurpose: Array<{ name: string; nameEn?: string; value: number }>;
  byExpenseType: Array<{ name: string; nameEn?: string; value: number }>;
  incomeByPurpose: Array<{ name: string; nameEn?: string; value: number }>;
  incomeByExpenseType: Array<{ name: string; nameEn?: string; value: number }>;
  trend: Array<{ m: string; v: number }>;
  recentTransactions: Transaction[];
  dueTransactions: Transaction[];
};

export type DashboardTrends = {
  income: Array<{ m: string; v: number }>;
  expense: Array<{ m: string; v: number }>;
};

export async function fetchDashboardTrends(
  familyId: string,
  year: number,
  month: number,
): Promise<DashboardTrends> {
  const { data, error } = await supabase.rpc('get_dashboard_trends', {
    p_family_id: familyId,
    p_year: year,
    p_month: month,
  });
  if (error) throw error;
  const result = data as DashboardTrends;
  return {
    income: (result.income || []).map((item) => ({ m: item.m, v: Number(item.v) })),
    expense: (result.expense || []).map((item) => ({ m: item.m, v: Number(item.v) })),
  };
}

export async function fetchDashboardSummary(
  familyId: string,
  year: number,
  month: number,
): Promise<DashboardSummary> {
  const { data, error } = await supabase.rpc('get_dashboard_summary', {
    p_family_id: familyId,
    p_year: year,
    p_month: month,
  });
  if (error) throw error;
  const result = data as unknown as Omit<
    DashboardSummary,
    'recentTransactions' | 'dueTransactions'
  > & {
    recentTransactions?: TransactionRow[];
    dueTransactions?: TransactionRow[];
  };
  return {
    totalIncome: Number(result.totalIncome || 0),
    totalExpense: Number(result.totalExpense || 0),
    byPurpose: (result.byPurpose || []).map((item) => ({
      name: item.name,
      nameEn: item.nameEn,
      value: Number(item.value),
    })),
    byExpenseType: (result.byExpenseType || []).map((item) => ({
      name: item.name,
      nameEn: item.nameEn,
      value: Number(item.value),
    })),
    incomeByPurpose: (result.incomeByPurpose || []).map((item) => ({ name: item.name, nameEn: item.nameEn, value: Number(item.value) })),
    incomeByExpenseType: (result.incomeByExpenseType || []).map((item) => ({ name: item.name, nameEn: item.nameEn, value: Number(item.value) })),
    trend: (result.trend || []).map((item) => ({
      m: item.m,
      v: -Number(item.v),
    })),
    recentTransactions: (result.recentTransactions || []).map(
      mapTransactionRow,
    ),
    dueTransactions: (result.dueTransactions || []).map(mapTransactionRow),
  };
}
