import { beforeEach, describe, expect, it } from 'vitest';
import {
  buildLocalAssetSummary,
  canManageAssets,
  calculateSavingsMaturityDate,
  deleteLocalGoldAsset,
  deleteLocalSavingsAccount,
  deleteLocalSecuritiesInvestment,
  expectedSavingsInterest,
  expectedSavingsInterestToDate,
  formatAssetMoneyInput,
  sanitizeDecimalInput,
  goldEstimatedValue,
  goldPurchaseAmount,
  goldAssetInputSchema,
  getLocalAssetData,
  isLocalAssetTransaction,
  recordLocalGoldSaleAggregate,
  restoreLocalGoldSale,
  recordLocalSavingsMovement,
  recordLocalGoldSale,
  recordLocalSecuritiesInvestment,
  recordLocalSecuritiesSale,
  settleLocalSavingsAccount,
  setLocalSecuritiesCurrentValue,
  summarizeGoldHoldings,
  securitiesCurrentValueInputSchema,
  securitiesInvestmentInputSchema,
  securitiesSaleInputSchema,
  savingsAccountInputSchema,
  savingsMovementInputSchema,
  savingsSettlementInputSchema,
  upsertLocalGoldAsset,
  upsertLocalSavingsAccount,
  setLocalGoldBuybackPrice,
} from './assets';

describe('asset domain', () => {
  beforeEach(() => window.localStorage.clear());

  it('formats asset money inputs with Vietnamese thousand separators', () => {
    expect(formatAssetMoneyInput('5000000')).toBe('5.000.000');
    expect(formatAssetMoneyInput('5.000.000')).toBe('5.000.000');
    expect(formatAssetMoneyInput('')).toBe('');
  });

  it('keeps only one decimal separator and numeric characters while typing', () => {
    expect(sanitizeDecimalInput('8sda')).toBe('8');
    expect(sanitizeDecimalInput('8,25')).toBe('8.25');
    expect(sanitizeDecimalInput('1.2.3')).toBe('1.23');
    expect(sanitizeDecimalInput('8.')).toBe('8.');
  });

  it('allows both owners and members to manage assets', () => {
    expect(canManageAssets('owner')).toBe(true);
    expect(canManageAssets('member')).toBe(true);
    expect(canManageAssets(null)).toBe(false);
  });

  it('calculates maturity from opening date and term, including month-end dates', () => {
    expect(calculateSavingsMaturityDate('2026-07-26', 6)).toBe('2027-01-26');
    expect(calculateSavingsMaturityDate('2026-01-31', 1)).toBe('2026-02-28');
    expect(calculateSavingsMaturityDate('', 6)).toBe('');
  });

  it('calculates savings interest and days-independent gold amount deterministically', () => {
    const account = {
      principal: 100_000_000,
      annualInterestRate: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
    };
    expect(expectedSavingsInterest(account)).toBe(Math.round(100_000_000 * 0.06 * 181 / 365));
    expect(goldPurchaseAmount(1.25, 8_000_000)).toBe(10_000_000);
  });

  it('calculates savings interest through today and caps it at maturity', () => {
    const account = {
      principal: 100_000_000,
      annualInterestRate: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
    };

    expect(expectedSavingsInterestToDate(account, '2026-04-02')).toBe(
      Math.round(100_000_000 * 0.06 * 91 / 365),
    );
    expect(expectedSavingsInterestToDate(account, '2026-12-31')).toBe(expectedSavingsInterest(account));
    expect(expectedSavingsInterestToDate(account, '2025-12-31')).toBe(0);
  });

  it('keeps a gold lot quantity and estimated value after a partial sale', () => {
    const input = goldAssetInputSchema.parse({
      purchaseDate: '2026-01-01',
      quantityChi: 2,
      purchasePricePerChi: 7_500_000,
      estimatedSellPricePerChi: 8_000_000,
      paymentMethodId: 'cash',
    });
    const asset = upsertLocalGoldAsset('family-a', input, 'gold-1', null);
    const sale = {
      saleDate: '2026-02-01',
      quantityChi: 0.5,
      salePricePerChi: 8_000_000,
      paymentMethodId: 'cash',
    };
    const saved = recordLocalGoldSale('family-a', asset.id, goldAssetInputToSale(sale), 'tx-1', 'sale-1');
    expect(saved.asset.remainingQuantityChi).toBe(1.5);
    expect(goldEstimatedValue(saved.asset)).toBe(12_000_000);
    expect(saved.sale.amount).toBe(4_000_000);
  });

  it('summarizes quantity, weighted average cost and estimated P/L across gold lots', () => {
    const summary = summarizeGoldHoldings([
      { remainingQuantityChi: 1.5, purchasePricePerChi: 8_000_000 },
      { remainingQuantityChi: 0.5, purchasePricePerChi: 10_000_000 },
    ], 9_000_000);

    expect(summary).toEqual({
      quantityChi: 2,
      cost: 17_000_000,
      averageCostPerChi: 8_500_000,
      estimatedValue: 18_000_000,
      unrealizedPnl: 1_000_000,
    });
  });

  it('records one aggregate local sale while allocating history across FIFO lots', () => {
    upsertLocalGoldAsset('family-a', goldAssetInputSchema.parse({
      purchaseDate: '2026-01-01',
      quantityChi: 1,
      purchasePricePerChi: 7_500_000,
    }), 'gold-1', null);
    upsertLocalGoldAsset('family-a', goldAssetInputSchema.parse({
      purchaseDate: '2026-02-01',
      quantityChi: 2,
      purchasePricePerChi: 8_000_000,
    }), 'gold-2', null);

    const result = recordLocalGoldSaleAggregate('family-a', {
      saleDate: '2026-03-01',
      quantityChi: 1.5,
      salePricePerChi: 9_000_000,
      paymentMethodId: 'cash',
      note: 'Bán tổng hợp',
    }, 'tx-sale');
    const data = getLocalAssetData('family-a');

    expect(result.sales).toHaveLength(2);
    expect(result.sales.map((sale) => sale.quantityChi)).toEqual([1, 0.5]);
    expect(result.sales.every((sale) => sale.transactionId === 'tx-sale')).toBe(true);
    expect(result.sales.reduce((total, sale) => total + sale.amount, 0)).toBe(13_500_000);
    expect(data.goldAssets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'gold-1', remainingQuantityChi: 0, status: 'sold' }),
      expect.objectContaining({ id: 'gold-2', remainingQuantityChi: 1.5, status: 'active' }),
    ]));
  });

  it('restores an aggregate local sale and removes its linked income transaction', () => {
    upsertLocalGoldAsset('family-a', goldAssetInputSchema.parse({
      purchaseDate: '2026-01-01',
      quantityChi: 1,
      purchasePricePerChi: 7_500_000,
    }), 'gold-1', null);
    upsertLocalGoldAsset('family-a', goldAssetInputSchema.parse({
      purchaseDate: '2026-02-01',
      quantityChi: 2,
      purchasePricePerChi: 8_000_000,
    }), 'gold-2', null);
    const sale = recordLocalGoldSaleAggregate('family-a', {
      saleDate: '2026-03-01',
      quantityChi: 1.5,
      salePricePerChi: 9_000_000,
      paymentMethodId: 'cash',
    }, 'tx-sale');

    const restored = restoreLocalGoldSale('family-a', sale.sales[0]!.id);
    const data = getLocalAssetData('family-a');

    expect(restored.transactionIds).toEqual(['tx-sale']);
    expect(data.goldSales).toEqual([]);
    expect(data.goldAssets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'gold-1', remainingQuantityChi: 1, status: 'active' }),
      expect.objectContaining({ id: 'gold-2', remainingQuantityChi: 2, status: 'active' }),
    ]));
  });

  it('applies one shared buy-back price to every local gold lot', () => {
    const first = goldAssetInputSchema.parse({
      purchaseDate: '2026-01-01',
      quantityChi: 1,
      purchasePricePerChi: 7_500_000,
      estimatedSellPricePerChi: 8_000_000,
    });
    const second = goldAssetInputSchema.parse({
      purchaseDate: '2026-02-01',
      quantityChi: 2,
      purchasePricePerChi: 8_000_000,
      estimatedSellPricePerChi: 9_000_000,
    });
    upsertLocalGoldAsset('family-a', first, 'gold-1', null);
    upsertLocalGoldAsset('family-a', second, 'gold-2', null);

    setLocalGoldBuybackPrice('family-a', 10_000_000);
    const shared = getLocalAssetData('family-a');
    expect(shared.goldBuybackPricePerChi).toBe(10_000_000);
    expect(shared.goldAssets.map((asset) => asset.estimatedSellPricePerChi)).toEqual([10_000_000, 10_000_000]);

    setLocalGoldBuybackPrice('family-a', null);
    expect(getLocalAssetData('family-a').goldAssets.every((asset) => asset.estimatedSellPricePerChi === null)).toBe(true);
  });

  it('tracks savings movements and net cash from actual transactions', () => {
    const accountInput = savingsAccountInputSchema.parse({
      bankName: 'ACB',
      name: 'Sổ 6 tháng',
      principal: 50_000_000,
      annualInterestRate: 5,
      termMonths: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
      interestMethod: 'end_of_term',
      paymentMethodId: 'bank',
    });
    const account = upsertLocalSavingsAccount('family-a', accountInput, 'saving-1', 'tx-opening');
    const movement = savingsMovementInputSchema.parse({
      type: 'interest',
      amount: 1_200_000,
      movementDate: '2026-07-01',
      paymentMethodId: 'bank',
    });
    const changed = recordLocalSavingsMovement('family-a', account.id, movement, 'tx-interest', 'movement-1');
    expect(changed.account.currentBalance).toBe(50_000_000);
    expect(changed.movement.transactionId).toBe('tx-interest');

    const summary = buildLocalAssetSummary('family-a', [
      {
        id: 'tx-opening',
        familyId: 'family-a',
        transactionDate: '2026-01-01',
        transactionType: 'Chi tiêu',
        status: 'Thực tế',
        description: 'Gửi tiết kiệm',
        amount: 50_000_000,
        purposeId: 'purpose',
        expenseTypeId: 'savings',
        paymentMethodId: 'bank',
        source: 'asset',
        aiGenerated: false,
      },
      {
        id: 'tx-interest',
        familyId: 'family-a',
        transactionDate: '2026-07-01',
        transactionType: 'Thu nhập',
        status: 'Thực tế',
        description: 'Lãi',
        amount: 1_200_000,
        purposeId: 'purpose',
        expenseTypeId: 'interest',
        paymentMethodId: 'bank',
        source: 'asset',
        aiGenerated: false,
      },
    ]);
    expect(summary.netCash).toBe(-48_800_000);
    expect(summary.savingsTotal).toBe(50_000_000);
  });

  it('deletes local assets, their histories and only their linked transactions', () => {
    const familyId = 'family-delete';
    const accountInput = savingsAccountInputSchema.parse({
      bankName: 'ACB',
      name: 'Sổ cần xóa',
      principal: 20_000_000,
      annualInterestRate: 5,
      termMonths: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
      interestMethod: 'end_of_term',
      paymentMethodId: 'bank',
    });
    const account = upsertLocalSavingsAccount(familyId, accountInput, 'saving-delete', 'tx-opening');
    recordLocalSavingsMovement(
      familyId,
      account.id,
      savingsMovementInputSchema.parse({
        type: 'interest',
        amount: 500_000,
        movementDate: '2026-07-01',
        paymentMethodId: 'bank',
      }),
      'tx-interest',
      'movement-delete',
    );
    const gold = upsertLocalGoldAsset(familyId, goldAssetInputSchema.parse({
      purchaseDate: '2026-01-01',
      quantityChi: 1,
      purchasePricePerChi: 8_000_000,
      estimatedSellPricePerChi: 8_500_000,
    }), 'gold-delete', 'tx-purchase');
    recordLocalGoldSale(familyId, gold.id, goldAssetInputToSale({
      saleDate: '2026-02-01',
      quantityChi: 0.25,
      salePricePerChi: 8_500_000,
      paymentMethodId: 'cash',
    }), 'tx-sale', 'sale-delete');

    deleteLocalSavingsAccount(familyId, account.id);
    deleteLocalGoldAsset(familyId, gold.id);

    const data = getLocalAssetData(familyId);
    expect(data.savingsAccounts).toEqual([]);
    expect(data.savingsMovements).toEqual([]);
    expect(data.goldAssets).toEqual([]);
    expect(data.goldSales).toEqual([]);
    expect(isLocalAssetTransaction({ source: 'asset', sourceReference: 'asset:savings:saving-delete:movement:movement-delete' }, 'savings', account.id)).toBe(true);
    expect(isLocalAssetTransaction({ source: 'asset', sourceReference: 'asset:gold:other:purchase' }, 'gold', gold.id)).toBe(false);
    expect(isLocalAssetTransaction({ source: 'manual', sourceReference: 'asset:savings:saving-delete:opening' }, 'savings', account.id)).toBe(false);
  });

  it('settles a savings book with principal and interest in one local action', () => {
    const accountInput = savingsAccountInputSchema.parse({
      bankName: 'ACB',
      name: 'Sổ đáo hạn',
      principal: 50_000_000,
      annualInterestRate: 5,
      termMonths: 6,
      openedOn: '2026-01-01',
      maturityOn: '2026-07-01',
      interestMethod: 'end_of_term',
      paymentMethodId: 'bank',
    });
    const account = upsertLocalSavingsAccount('family-a', accountInput, 'saving-2', 'tx-opening-2');
    const settlement = savingsSettlementInputSchema.parse({
      interestAmount: 1_200_000,
      settlementDate: '2026-07-01',
      paymentMethodId: 'bank',
      note: 'Đã nhận đủ',
    });

    const changed = settleLocalSavingsAccount(
      'family-a',
      account.id,
      settlement,
      'tx-settlement',
      'tx-settlement-interest',
      'movement-settlement',
      'movement-settlement-interest',
    );

    expect(changed.account.status).toBe('closed');
    expect(changed.account.currentBalance).toBe(0);
    expect(changed.settlementMovement.amount).toBe(50_000_000);
    expect(changed.settlementMovement.balanceAfter).toBe(0);
    expect(changed.interestMovement?.amount).toBe(1_200_000);
    expect(getLocalAssetData('family-a').savingsMovements.map((item) => item.movementType)).toEqual([
      'opening',
      'settlement',
      'interest',
    ]);
  });

  it('tracks dated securities deposits, manual current value and realized loss on sale', () => {
    const familyId = 'family-securities';
    const first = securitiesInvestmentInputSchema.parse({
      investmentDate: '2026-01-01',
      amount: 50_000_000,
      paymentMethodId: 'bank',
      note: 'Lần 1',
    });
    const second = securitiesInvestmentInputSchema.parse({
      investmentDate: '2026-02-01',
      amount: 100_000_000,
      paymentMethodId: 'bank',
    });

    recordLocalSecuritiesInvestment(familyId, first, 'tx-invest-1', 'invest-1');
    recordLocalSecuritiesInvestment(familyId, second, 'tx-invest-2', 'invest-2');
    expect(buildLocalAssetSummary(familyId, []).securitiesInvested).toBe(150_000_000);
    expect(buildLocalAssetSummary(familyId, []).securitiesCurrentValue).toBe(0);

    setLocalSecuritiesCurrentValue(familyId, securitiesCurrentValueInputSchema.parse({ currentValue: 160_000_000 }));
    expect(buildLocalAssetSummary(familyId, []).securitiesCurrentValue).toBe(160_000_000);
    expect(buildLocalAssetSummary(familyId, []).securitiesPnl).toBe(10_000_000);

    const sale = recordLocalSecuritiesSale(familyId, securitiesSaleInputSchema.parse({
      saleDate: '2026-03-01',
      saleValue: 130_000_000,
      paymentMethodId: 'bank',
    }), 'tx-sale', 'sale-1');
    expect(sale.sale).toMatchObject({
      investedValue: 150_000_000,
      saleValue: 130_000_000,
      realizedPnl: -20_000_000,
      currentValueBefore: 160_000_000,
    });
    expect(getLocalAssetData(familyId).securitiesInvestments.every((item) => item.status === 'sold')).toBe(true);
    const closed = buildLocalAssetSummary(familyId, []);
    expect(closed.securitiesInvested).toBe(0);
    expect(closed.securitiesCurrentValue).toBe(0);
    expect(closed.securitiesSales[0]).toMatchObject({ realizedPnl: -20_000_000 });
  });

  it('deletes active securities deposits and closes the portfolio after the last one', () => {
    const familyId = 'family-securities-delete';
    const input = securitiesInvestmentInputSchema.parse({
      investmentDate: '2026-01-01',
      amount: 50_000_000,
      paymentMethodId: 'bank',
    });
    const secondInput = securitiesInvestmentInputSchema.parse({
      investmentDate: '2026-02-01',
      amount: 100_000_000,
      paymentMethodId: 'bank',
    });

    recordLocalSecuritiesInvestment(familyId, input, 'tx-delete-1', 'invest-delete-1');
    recordLocalSecuritiesInvestment(familyId, secondInput, 'tx-delete-2', 'invest-delete-2');
    setLocalSecuritiesCurrentValue(familyId, securitiesCurrentValueInputSchema.parse({ currentValue: 160_000_000 }));

    const removed = deleteLocalSecuritiesInvestment(familyId, 'invest-delete-1');
    expect(removed.transactionId).toBe('tx-delete-1');
    expect(buildLocalAssetSummary(familyId, []).securitiesInvested).toBe(100_000_000);
    expect(buildLocalAssetSummary(familyId, []).securitiesCurrentValue).toBe(160_000_000);

    const lastRemoved = deleteLocalSecuritiesInvestment(familyId, 'invest-delete-2');
    expect(lastRemoved.transactionId).toBe('tx-delete-2');
    expect(lastRemoved.asset.status).toBe('closed');
    expect(lastRemoved.asset.currentValue).toBe(0);
    expect(buildLocalAssetSummary(familyId, []).securitiesInvested).toBe(0);
    expect(buildLocalAssetSummary(familyId, []).securitiesCurrentValue).toBe(0);
  });
});

function goldAssetInputToSale(input: {
  saleDate: string;
  quantityChi: number;
  salePricePerChi: number;
  paymentMethodId: string;
}) {
  return {
    saleDate: input.saleDate,
    quantityChi: input.quantityChi,
    salePricePerChi: input.salePricePerChi,
    paymentMethodId: input.paymentMethodId,
    note: '',
  };
}
