import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useApp } from '../context/AppContext';
import type { Transaction } from '../lib/domain';
import { buildDashboardDrilldownLink, Dashboard, formatPieLabel, getNonInvestmentAggregateExpense, summarizePieData } from './Dashboard';

vi.mock('../context/AppContext', () => ({ useApp: vi.fn() }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured: false }));

const transaction = (
  id: string,
  transactionDate: string,
  amount: number,
  status: Transaction['status'] = 'Thực tế',
  transactionType: Transaction['transactionType'] = 'Chi tiêu',
): Transaction => ({
  id,
  transactionDate,
  amount,
  transactionType,
  status,
  description: id,
  purposeId: 'p1',
  expenseTypeId: 'e1',
  source: 'manual',
  aiGenerated: false,
});

const confirmPlannedTransaction = vi.fn().mockResolvedValue(null);
const LocationProbe = () => <output data-testid="location-search">{useLocation().search}</output>;
const renderDashboard = (initialEntries = ['/']) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={initialEntries}>
        <LocationProbe />
        <Dashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('Dashboard', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('lọc tổng quan và giao dịch theo tháng được chọn', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        transaction('Chi tháng 1', '2026-01-10', 100_000),
        transaction('Chi tháng 2', '2026-02-10', 250_000),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    expect(screen.getByRole('heading', { name: 'Tổng quan tài chính' })).toHaveClass('page-title');
    expect(screen.getByRole('region', { name: 'Bộ lọc kỳ Dashboard' })).toHaveClass(
      'card',
      'dashboard-controls',
    );
    fireEvent.change(screen.getByLabelText('Tháng'), {
      target: { value: '02' },
    });
    fireEvent.change(screen.getByLabelText('Năm'), {
      target: { value: '2026' },
    });

    expect(screen.getByText('Tháng 02/2026')).toBeInTheDocument();
    expect(screen.getByText('Chi tiêu theo danh mục')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tháng trước' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tháng này' })).not.toBeInTheDocument();
    const incomeLink = screen.getByRole('link', { name: /^Thu nhập Thu nhập/ });
    const expenseLink = screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ });
    const dashboardTransactionsLink = screen.getByRole('link', { name: 'Xem toàn bộ giao dịch trong kỳ' });
    expect(expenseLink).toHaveTextContent('250K');
    expect(incomeLink).toHaveAccessibleName(/Thu nhập/);
    expect(expenseLink).toHaveAccessibleName(/Chi tiêu/);
    expect(dashboardTransactionsLink).toHaveClass('dashboard-hero-balance-link');
    expect(dashboardTransactionsLink).toHaveAttribute(
      'href',
      buildDashboardDrilldownLink(undefined, { from: '2026-02-01', to: '2026-02-28' }, { allTransactionTypes: true }),
    );
    expect(screen.queryByText('Tổng thu')).not.toBeInTheDocument();
    expect(screen.queryByText('Tổng chi')).not.toBeInTheDocument();
    expect(screen.queryByText('Giá trị ròng', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('Trung bình / tháng')).not.toBeInTheDocument();
    expect(screen.queryByText('Tháng cao nhất')).not.toBeInTheDocument();
    expect(screen.queryByText('Tháng thấp nhất')).not.toBeInTheDocument();
    expect(screen.queryByText(/có mức chi cao nhất trong kỳ xem/)).not.toBeInTheDocument();
    expect(screen.queryByText(/có mức chi thấp nhất trong kỳ xem/)).not.toBeInTheDocument();
    expect(incomeLink).toHaveAttribute(
      'href',
      buildDashboardDrilldownLink('Thu nhập', { from: '2026-02-01', to: '2026-02-28' }),
    );
    expect(expenseLink).toHaveAttribute(
      'href',
      buildDashboardDrilldownLink('Chi tiêu', { from: '2026-02-01', to: '2026-02-28' }),
    );
    expect(screen.getByText('Giá trị ròng trong kỳ')).toBeInTheDocument();
    expect(screen.getByLabelText(/Giá trị ròng trong kỳ:/)).toHaveClass('dashboard-hero-value', 'whitespace-nowrap');
    expect(screen.queryByText('Giao dịch thực tế trong tháng')).not.toBeInTheDocument();
    expect(screen.queryByText('Giao dịch gần đây')).not.toBeInTheDocument();
    expect(screen.queryByText('Chi tháng 2')).not.toBeInTheDocument();
    expect(screen.queryByText('Chi tháng 1')).not.toBeInTheDocument();
  });

  it('khôi phục kỳ Dashboard từ URL để có thể chia sẻ hoặc quay lại đúng bộ lọc', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [transaction('Chi năm 2026', '2026-02-10', 250_000)],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard(['/?dashboardMode=year&year=2026&month=02']);

    expect(screen.getByText('Năm 2026')).toBeInTheDocument();
    expect(screen.getByTestId('location-search')).toHaveTextContent('dashboardMode=year');
  });

  it('tô màu biến động theo ngữ nghĩa thu nhập và chi tiêu', () => {
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    const [currentYear, currentMonthNumber] = currentMonth.split('-').map(Number);
    const previousDate = new Date(Date.UTC(currentYear || 1970, (currentMonthNumber || 1) - 2, 1));
    const previousMonth = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}`;
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        transaction('Thu kỳ trước', `${previousMonth}-10`, 100_000, 'Thực tế', 'Thu nhập'),
        transaction('Thu kỳ này', `${currentMonth}-10`, 200_000, 'Thực tế', 'Thu nhập'),
        transaction('Chi kỳ trước', `${previousMonth}-11`, 400_000),
        transaction('Chi kỳ này', `${currentMonth}-11`, 200_000),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const incomeLink = screen.getByRole('link', { name: /^Thu nhập Thu nhập/ });
    const expenseLink = screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ });
    expect(within(incomeLink).getByText('+100%')).toHaveClass('text-emerald-700', 'dark:text-emerald-300');
    expect(within(expenseLink).getByText('-50%')).toHaveClass('text-emerald-700', 'dark:text-emerald-300');
  });

  it('dùng màu cảnh báo khi thu nhập giảm hoặc chi tiêu tăng', () => {
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    const [currentYear, currentMonthNumber] = currentMonth.split('-').map(Number);
    const previousDate = new Date(Date.UTC(currentYear || 1970, (currentMonthNumber || 1) - 2, 1));
    const previousMonth = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}`;
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        transaction('Thu kỳ trước', `${previousMonth}-10`, 200_000, 'Thực tế', 'Thu nhập'),
        transaction('Thu kỳ này', `${currentMonth}-10`, 100_000, 'Thực tế', 'Thu nhập'),
        transaction('Chi kỳ trước', `${previousMonth}-11`, 200_000),
        transaction('Chi kỳ này', `${currentMonth}-11`, 400_000),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const incomeLink = screen.getByRole('link', { name: /^Thu nhập Thu nhập/ });
    const expenseLink = screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ });
    expect(within(incomeLink).getByText('-50%')).toHaveClass('text-rose-600', 'dark:text-rose-300');
    expect(within(expenseLink).getByText('+100%')).toHaveClass('text-rose-600', 'dark:text-rose-300');
  });

  it('giữ đúng khoảng ngày và bao gồm mọi mục đích khi mở giao dịch từ cột xu hướng', () => {
    const link = buildDashboardDrilldownLink('Chi tiêu', {
      from: '2026-02-10',
      to: '2026-02-28',
    });
    const params = new URLSearchParams(link.slice(link.indexOf('?') + 1));

    expect(params.get('transactionType')).toBe('Chi tiêu');
    expect(params.get('status')).toBe('Thực tế');
    expect(params.get('dateFrom')).toBe('2026-02-10');
    expect(params.get('dateTo')).toBe('2026-02-28');
    expect(params.get('includeAllPurposes')).toBe('1');
  });

  it('hiển thị trạng thái trống khi tháng không có giao dịch', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [],
      purposes: [],
      expenseTypes: [],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    expect(screen.getByText('Tổng quan tài chính')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Tóm tắt bằng AI' })).toBeDisabled();
    expect(screen.queryByText('Giao dịch thực tế trong tháng')).not.toBeInTheDocument();
    expect(
      screen.getAllByText('Chưa có dữ liệu biểu đồ'),
    ).toHaveLength(4);
  });

  it('hiển thị tổng tài sản và lãi/lỗ ước tính cho sổ tiết kiệm, vàng và chứng khoán', () => {
    const familyId = 'family-assets';
    window.localStorage.setItem(`family-expense:savings-accounts:${familyId}`, JSON.stringify([{
      id: 'savings-1',
      familyId,
      bankName: 'ACB',
      name: 'Sổ 6 tháng',
      principal: 100_000_000,
      currentBalance: 100_000_000,
      annualInterestRate: 6,
      termMonths: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
      interestMethod: 'end_of_term',
      status: 'active',
      note: null,
    }]));
    window.localStorage.setItem(`family-expense:gold-assets:${familyId}`, JSON.stringify([{
      id: 'gold-1',
      familyId,
      purchaseDate: '2026-01-01',
      quantityChi: 2,
      remainingQuantityChi: 2,
      purchasePricePerChi: 7_500_000,
      estimatedSellPricePerChi: 8_000_000,
      status: 'active',
      transactionId: null,
      note: null,
    }]));
    window.localStorage.setItem(`family-expense:securities-assets:${familyId}`, JSON.stringify([{
      id: 'securities-1',
      familyId,
      currentValue: 20_000_000,
      status: 'active',
      note: null,
    }]));
    window.localStorage.setItem(`family-expense:securities-investments:${familyId}`, JSON.stringify([{
      id: 'securities-investment-1',
      familyId,
      securitiesAssetId: 'securities-1',
      investmentDate: '2026-01-01',
      amount: 15_000_000,
      status: 'active',
      transactionId: null,
      note: null,
    }]));
    vi.mocked(useApp).mockReturnValue({
      familyId,
      transactions: [
        transaction('Thu tiền', '2026-01-02', 10_000_000, 'Thực tế', 'Thu nhập'),
        transaction('Chi tiền', '2026-01-03', 2_000_000),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const snapshot = screen.getByRole('region', { name: 'Tài sản' });
    expect(within(snapshot).getByText('Tổng tài sản')).toBeInTheDocument();
    expect(within(snapshot).getByText(/144\.000\.000/)).toBeInTheDocument();
    expect(within(snapshot).getByText('Chứng khoán')).toBeInTheDocument();
    expect(within(snapshot).getByText(/Lãi\/lỗ hiện tại \+5\.000\.000/)).toBeInTheDocument();
    expect(within(snapshot).getByText(/Lãi đến hiện tại \+2\.975\.342/)).toBeInTheDocument();
    expect(within(snapshot).getByText(/Toàn kỳ \+2\.975\.342/)).toBeInTheDocument();
    expect(within(snapshot).getByText(/Giá vốn bình quân 7\.500\.000\s*₫\/chỉ/)).toBeInTheDocument();
    expect(within(snapshot).getByText(/Lãi\/lỗ ước tính \+1\.000\.000/)).toBeInTheDocument();
    const savingsListTitle = within(snapshot).getByRole('heading', { name: 'Sổ tiết kiệm' });
    expect(savingsListTitle.querySelector('svg')).toHaveAttribute('width', '22');
    const goldListTitle = within(snapshot).getByRole('heading', { name: 'Vàng' });
    expect(goldListTitle.querySelector('svg')).toHaveAttribute('width', '22');
    expect(goldListTitle.parentElement?.parentElement).not.toHaveTextContent(/Lãi\/lỗ/);

    const savingsToggle = within(snapshot).getByRole('button', { name: 'Mở danh sách sổ tiết kiệm (1)' });
    const goldToggle = within(snapshot).getByRole('button', { name: 'Mở danh sách vàng (1)' });
    const savingsList = document.getElementById('dashboard-savings-list');
    const goldList = document.getElementById('dashboard-gold-list');
    expect(savingsToggle).toHaveAttribute('aria-expanded', 'false');
    expect(goldToggle).toHaveAttribute('aria-expanded', 'false');
    expect(savingsList).toHaveAttribute('hidden');
    expect(goldList).toHaveAttribute('hidden');

    fireEvent.click(savingsToggle);
    expect(within(snapshot).getByRole('button', { name: 'Thu gọn danh sách sổ tiết kiệm' })).toHaveAttribute('aria-expanded', 'true');
    expect(savingsList).not.toHaveAttribute('hidden');
    fireEvent.click(goldToggle);
    expect(within(snapshot).getByRole('button', { name: 'Thu gọn danh sách vàng' })).toHaveAttribute('aria-expanded', 'true');
    expect(goldList).not.toHaveAttribute('hidden');
  });

  it('để các phân tích phụ ở trạng thái đóng theo mặc định', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [transaction('Chi tháng hiện tại', '2026-09-10', 200_000)],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const topCategories = screen.getByText('Xu hướng theo danh mục').closest('details');
    const insights = screen.getByText('Nhận xét').closest('details');

    expect(topCategories).toBeInTheDocument();
    expect(topCategories).not.toHaveAttribute('open');
    expect(topCategories?.querySelector('summary')).toHaveClass('min-h-11');
    expect(insights).toBeInTheDocument();
    expect(insights).not.toHaveAttribute('open');
    expect(insights?.querySelector('summary')).toHaveClass('min-h-11');
  });

  it('giữ đúng bộ lọc khi mở giao dịch từ dòng top danh mục', () => {
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()).slice(0, 7);
    vi.mocked(useApp).mockReturnValue({
      transactions: [{
        ...transaction('Gửi tiết kiệm tháng hiện tại', `${currentMonth}-10`, 35_000_000),
        purposeId: 'living-purpose',
        expenseTypeId: 'savings-category',
      }],
      purposes: [{ id: 'living-purpose', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'savings-category', name: 'Gửi tiết kiệm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const topCategories = screen.getByText('Xu hướng theo danh mục').closest('details');
    fireEvent.click(topCategories?.querySelector('summary') as HTMLElement);
    const categoryLink = within(topCategories as HTMLElement).getByRole('link', { name: /Gửi tiết kiệm/ });

    expect(categoryLink).toHaveAttribute('href', expect.stringContaining('includeAllPurposes=1'));
    expect(categoryLink).toHaveAttribute('href', expect.stringContaining('expenseTypeId=savings-category'));
  });

  it('không hiển thị giao dịch Đầu tư trong các biểu đồ chi tiêu và top danh mục', () => {
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date()).slice(0, 7);
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        { ...transaction('Gửi tiết kiệm', `${currentMonth}-10`, 500_000), purposeId: 'investment-purpose', expenseTypeId: 'savings-category' },
        { ...transaction('Tiền điện', `${currentMonth}-11`, 200_000), purposeId: 'living-purpose', expenseTypeId: 'electricity-category' },
      ],
      purposes: [{ id: 'investment-purpose', name: 'Đầu tư' }, { id: 'living-purpose', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'savings-category', name: 'Gửi tiết kiệm' }, { id: 'electricity-category', name: 'Điện' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const purposeCard = screen.getByText('Chi tiêu theo mục đích').closest('.dashboard-pie-card') as HTMLElement;
    fireEvent.click(within(purposeCard).getByRole('button', { name: 'Xem dạng bảng' }));
    expect(within(purposeCard).queryByText('Đầu tư')).not.toBeInTheDocument();
    expect(within(purposeCard).getByRole('row', { name: /Sinh hoạt/ })).toBeInTheDocument();

    const topCategories = screen.getByText('Xu hướng theo danh mục').closest('details') as HTMLElement;
    fireEvent.click(topCategories.querySelector('summary') as HTMLElement);
    expect(within(topCategories).queryByRole('link', { name: /Gửi tiết kiệm/ })).not.toBeInTheDocument();
    expect(within(topCategories).getByRole('link', { name: /Điện/ })).toBeInTheDocument();
  });

  it('không hiển thị khu vực xác nhận giao dịch dự kiến trên Tổng quan', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [transaction('Tiền điện dự kiến', '2020-01-10', 500_000, 'Dự kiến')],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    expect(screen.queryByText('Giao dịch dự kiến đến hạn')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Xác nhận thực tế' })).not.toBeInTheDocument();
  });

  it('ẩn label pie của lát nhỏ để tránh chồng lấp', () => {
    const expenseTypes = Array.from({ length: 9 }, (_, index) => ({
      id: `e${index + 1}`,
      name: `Danh mục ${index + 1}`,
    }));
    vi.mocked(useApp).mockReturnValue({
      transactions: expenseTypes.map((item, index) => ({
        ...transaction(`Khoản ${index + 1}`, `2026-08-${String(index + 1).padStart(2, '0')}`, index === 0 ? 1_000_000 : 1_000 * (10 - index)),
        expenseTypeId: item.id,
      })),
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes,
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    expect(screen.getByText('Chi tiêu theo danh mục')).toBeInTheDocument();
    expect(formatPieLabel({ percent: 0.95, value: 1_000_000 })).toBe('1M · 95%');
    expect(formatPieLabel({ percent: 0.01, value: 10_000 })).toBeNull();
    const summarized = summarizePieData(expenseTypes.map((item, index) => ({
      ...item,
      value: index === 0 ? 1_000_000 : 1_000 * (10 - index),
      fill: '#155e46',
    })));
    expect(summarized).toHaveLength(6);
    expect(summarized.at(-1)).toMatchObject({ id: 'other', name: 'Khác', value: 14_000 });
    expect(summarized.at(-1)?.hiddenItems).toHaveLength(4);
  });

  it('giữ nhóm chưa phân loại ngoài lát Khác để drill-down không bị thiếu giao dịch', () => {
    const summarized = summarizePieData([
      { id: 'uncategorized', name: 'Chưa phân loại', value: 500_000, fill: '#155e46' },
      ...Array.from({ length: 6 }, (_, index) => ({
        id: `e${index + 1}`,
        name: `Danh mục ${index + 1}`,
        value: 100_000 - index * 1_000,
        fill: '#155e46',
      })),
    ]);

    expect(summarized.find((item) => item.id === 'uncategorized')).toMatchObject({ value: 500_000 });
    expect(summarized.find((item) => item.id === 'other')?.hiddenItems?.some((item) => item.id === 'uncategorized')).toBe(false);
  });

  it('cho phép ẩn và hiện từng chuỗi dữ liệu từ legend xu hướng', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [transaction('Chi tháng hiện tại', '2026-09-10', 200_000)],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const expenseLegend = screen.getByRole('button', { name: 'Ẩn Chi tiêu' });
    expect(expenseLegend).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(expenseLegend);

    expect(screen.getByRole('button', { name: 'Hiện Chi tiêu' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('tính đúng hai loại giao dịch và các preset kỳ xem', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        transaction('Chi tháng 1', '2026-01-10', 100_000),
        transaction('Chi tháng 2', '2026-02-10', 200_000),
        transaction('Thu tháng 2', '2026-02-20', 500_000, 'Thực tế', 'Thu nhập'),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const periodGroup = screen.getByRole('group', { name: 'Kỳ xem' });
    expect(periodGroup).toHaveClass('flex-nowrap', 'overflow-x-auto');
    expect(screen.getByRole('button', { name: 'Tùy chỉnh' })).toHaveClass(
      'shrink-0',
      'whitespace-nowrap',
    );
    fireEvent.change(screen.getByLabelText('Tháng'), { target: { value: '02' } });
    fireEvent.click(screen.getByRole('button', { name: '6 tháng' }));

    expect(screen.getByRole('button', { name: '6 tháng' })).toHaveClass('bg-[var(--primary)]', 'text-[var(--primary-contrast)]');
    expect(screen.getByText('6 tháng đến T02/2026')).toBeInTheDocument();
    expect(screen.queryByText('Trung bình / tháng')).not.toBeInTheDocument();
    expect(screen.queryByText('Tháng cao nhất')).not.toBeInTheDocument();
    expect(screen.queryByText('Tháng thấp nhất')).not.toBeInTheDocument();
    const expenseLink = screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ });
    const incomeLink = screen.getByRole('link', { name: /^Thu nhập Thu nhập/ });
    expect(expenseLink).toHaveTextContent('300K');
    expect(incomeLink).toHaveTextContent('500K');
    expect(expenseLink).toHaveAttribute(
      'href',
      expect.stringContaining('dateFrom=2025-09-01'),
    );
    expect(expenseLink).toHaveAttribute(
      'href',
      expect.stringContaining('dateTo=2026-02-28'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Tháng' }));
    expect(screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ })).toHaveTextContent('200K');
    expect(screen.getByText('Chi tiêu theo danh mục')).toBeInTheDocument();
  });

  it('không tính mục đích Đầu tư vào KPI chi tiêu và phần so sánh kỳ trước', () => {
    const currentMonth = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
    }).format(new Date());
    const [currentYear, currentMonthNumber] = currentMonth.split('-').map(Number);
    const previousDate = new Date(Date.UTC(currentYear || 1970, (currentMonthNumber || 1) - 2, 1));
    const previousMonth = `${previousDate.getUTCFullYear()}-${String(previousDate.getUTCMonth() + 1).padStart(2, '0')}`;
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        { ...transaction('Đầu tư kỳ trước', `${previousMonth}-10`, 300_000), purposeId: 'investment-purpose' },
        { ...transaction('Sinh hoạt kỳ trước', `${previousMonth}-11`, 100_000), purposeId: 'living-purpose' },
        { ...transaction('Đầu tư kỳ này', `${currentMonth}-10`, 500_000), purposeId: 'investment-purpose' },
        { ...transaction('Sinh hoạt kỳ này', `${currentMonth}-11`, 200_000), purposeId: 'living-purpose' },
      ],
      purposes: [{ id: 'investment-purpose', name: 'Đầu tư' }, { id: 'living-purpose', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    const expenseLink = screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ });
    expect(expenseLink).toHaveTextContent('200K');
    expect(within(expenseLink).getByText('+100%')).toBeInTheDocument();
  });

  it('loại trừ mục đích Đầu tư khi đọc tổng chi từ aggregate cloud', () => {
    expect(getNonInvestmentAggregateExpense({
      totalExpense: 900_000,
      byPurpose: [
        { id: 'investment-purpose', name: 'Đầu tư', value: 700_000 },
        { id: 'living-purpose', name: 'Sinh hoạt', value: 200_000 },
      ],
    }, [
      { id: 'investment-purpose', name: 'Đầu tư' },
      { id: 'living-purpose', name: 'Sinh hoạt' },
    ])).toBe(200_000);
  });

  it('lọc chính xác ngày trong kỳ tùy chỉnh', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [
        transaction('Ngoài kỳ', '2026-02-01', 100_000),
        transaction('Trong kỳ', '2026-02-15', 200_000),
        transaction('Ngoài kỳ sau', '2026-03-01', 400_000),
      ],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chỉnh' }));
    fireEvent.input(screen.getByLabelText('Từ ngày'), { target: { value: '2026-02-10' } });
    fireEvent.input(screen.getByLabelText('Đến ngày'), { target: { value: '2026-02-28' } });

    expect(screen.getByRole('link', { name: /^Chi tiêu Chi tiêu/ })).toHaveTextContent('200K');
    expect(screen.getByText('10/02/2026 – 28/02/2026')).toBeInTheDocument();
  });

  it('báo lỗi rõ ràng khi kỳ tùy chỉnh vượt quá 366 ngày', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [transaction('Chi dài hạn', '2025-06-01', 200_000)],
      purposes: [{ id: 'p1', name: 'Sinh hoạt' }],
      expenseTypes: [{ id: 'e1', name: 'Thực phẩm' }],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chỉnh' }));
    fireEvent.input(screen.getByLabelText('Từ ngày'), { target: { value: '2025-01-01' } });
    fireEvent.input(screen.getByLabelText('Đến ngày'), { target: { value: '2026-12-31' } });

    const message = 'Dashboard chỉ hỗ trợ khoảng tùy chỉnh tối đa 366 ngày. Vui lòng chọn khoảng ngắn hơn.';
    expect(screen.getAllByText(message)).toHaveLength(2);
    expect(screen.getByLabelText('Từ ngày')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Đến ngày')).toHaveAttribute('aria-describedby', 'dashboard-custom-range-error');
    expect(screen.queryByText('Chi dài hạn')).not.toBeInTheDocument();
  });

  it('không bị loading vô hạn khi ngày bắt đầu sau ngày kết thúc', () => {
    vi.mocked(useApp).mockReturnValue({
      transactions: [],
      purposes: [],
      expenseTypes: [],
      confirmPlannedTransaction,
    } as unknown as ReturnType<typeof useApp>);
    renderDashboard();

    fireEvent.click(screen.getByRole('button', { name: 'Tùy chỉnh' }));
    fireEvent.input(screen.getByLabelText('Từ ngày'), { target: { value: '2026-09-10' } });
    fireEvent.input(screen.getByLabelText('Đến ngày'), { target: { value: '2026-09-01' } });

    const message = 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc. Vui lòng chọn lại khoảng ngày.';
    expect(screen.getAllByText(message)).toHaveLength(2);
    expect(screen.getByLabelText('Từ ngày')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Đang tải tổng quan tài chính…')).not.toBeInTheDocument();
  });
});
