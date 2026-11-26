export interface CloseInputs {
  openingFloatKes: number;
  cashTakingsKes: number;
  mpesaConfirmedKes: number;
  mpesaPendingKes: number;
  mpesaDismissedKes: number;
  countedCashKes: number;
  countedMpesaKes: number;
}

export interface CloseResult {
  expectedCashKes: number;
  expectedMpesaKes: number;
  cashVarianceKes: number;
  mpesaVarianceKes: number;
}

/**
 * End-of-day arithmetic. Variance is counted minus expected, so a shortfall is negative.
 *
 * Cash: the drawer should hold the opening float plus the cash taken for orders.
 * M-Pesa: the till statement shows every payment that arrived, whether or not it has been matched
 * to an order yet, so expected is confirmed + still-pending + dismissed. A pending payment does not
 * hide a variance; it is reported separately so the owner knows what is not yet tied to an order.
 */
export function computeClose(i: CloseInputs): CloseResult {
  const expectedCashKes = i.openingFloatKes + i.cashTakingsKes;
  const expectedMpesaKes = i.mpesaConfirmedKes + i.mpesaPendingKes + i.mpesaDismissedKes;
  return {
    expectedCashKes,
    expectedMpesaKes,
    cashVarianceKes: i.countedCashKes - expectedCashKes,
    mpesaVarianceKes: i.countedMpesaKes - expectedMpesaKes,
  };
}
