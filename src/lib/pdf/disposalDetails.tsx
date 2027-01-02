import { nowCalled } from '../assetIdentity'
import type { DisposalRecord, MatchingResult } from '../../types/cgt'
import { formatGbp } from '../../utils/currency'
import {
  getEffectivePrice,
  getEffectiveQuantity,
  getUnitLabel,
  isFullyUnmatched,
  QUANTITY_EPSILON,
} from '../cgt/utils'
import { REPORT_FONTS } from './fonts'
import { hasMissingFx } from './reportData'
import { LOSS, TEXT, type ReportSection } from './reportStyles'
import { formatQuantity, formatReportDate } from './transactionHistory'

/** Cards with more matching lines than this may split across pages rather than overflow one */
const MAX_UNBROKEN_CARD_LINES = 40

/** A quantity with its unit, singular for exactly one: "1 contract", "1,200 shares" */
export function quantityWithUnit(value: number, tx: { underlying_symbol?: string | null }): string {
  const formatted = formatQuantity(value)
  return `${formatted} ${getUnitLabel(tx, formatted !== '1')}`
}

/**
 * One line per acquisition date for a same-day or 30-day match. HMRC treats
 * shares of the same company bought on the same day as one acquisition
 * (TCGA92/S105(1)(b)), so a day bought in several lots shows its total, with
 * the lots after it so each can still be checked against the broker:
 * "10/06/2024: 25 shares at £100.00 (cost: £2,500.00), bought in 4 lots: 10, 4, 4, 7".
 * Lots at different prices are listed with their price per unit, and the
 * day's figure is called an average so it isn't read as a price paid.
 */
export function acquisitionLinesByDay(
  acquisitions: MatchingResult['acquisitions'],
  disposal: { underlying_symbol?: string | null }
): string[] {
  const days = new Map<string, MatchingResult['acquisitions']>()
  for (const acq of acquisitions) {
    if (acq.quantityMatched <= QUANTITY_EPSILON) continue
    const lots = days.get(acq.transaction.date) ?? []
    lots.push(acq)
    days.set(acq.transaction.date, lots)
  }
  const perUnit = (cost: number, quantity: number) => formatGbp(cost / quantity)
  return [...days].map(([date, lots]) => {
    const quantity = lots.reduce((total, lot) => total + lot.quantityMatched, 0)
    const cost = lots.reduce((total, lot) => total + lot.costBasisGbp, 0)
    const samePrice = lots.every(lot => perUnit(lot.costBasisGbp, lot.quantityMatched) === perUnit(lots[0].costBasisGbp, lots[0].quantityMatched))
    const line = `${formatReportDate(date)}: ${quantityWithUnit(quantity, disposal)} at ` +
      `${samePrice ? '' : 'an average of '}${perUnit(cost, quantity)} (cost: ${formatGbp(cost)})`
    if (lots.length === 1) return line
    const lotList = lots
      .map(lot => formatQuantity(lot.quantityMatched) + (samePrice ? '' : ` at ${perUnit(lot.costBasisGbp, lot.quantityMatched)}`))
      .join(', ')
    return `${line}, bought in ${lots.length} lots: ${lotList}`
  })
}

export function renderDisposalDetails({ Text, View, styles }: ReportSection, disposals: DisposalRecord[]) {
  if (disposals.length === 0) return null
  return (
    <>
      {/* Cards don't break across pages, so keep the heading with the first one */}
      <Text style={styles.subtitle} minPresenceAhead={120}>Disposal Details</Text>
      {disposals.map((disposal) => {
        const isGain = disposal.gainOrLossGbp >= 0
        const tx = disposal.disposal
        const unitSingular = getUnitLabel(tx, false)
        const quantity = getEffectiveQuantity(tx)
        const rawQuantity = Math.abs(tx.quantity ?? 0)
        const isSplitAdjusted =
          tx.split_adjusted_quantity != null && Math.abs(tx.split_adjusted_quantity - rawQuantity) > QUANTITY_EPSILON
        const unmatched = disposal.unmatchedQuantity ?? 0
        const fee = tx.fee_gbp ?? 0
        const salePrice = tx.underlying_symbol != null
          ? `Sale price: ${formatGbp(getEffectivePrice(tx))} per underlying share` +
            (tx.contract_size ? ` (${formatQuantity(tx.contract_size)} shares per contract)` : '')
          : `Sale price: ${formatGbp(getEffectivePrice(tx))} per ${unitSingular}`
        const acquisitionLines = disposal.matchings.reduce((n, m) => n + 1 + m.acquisitions.length, 0)
        return (
          <View key={disposal.id} style={styles.disposalCard} wrap={acquisitionLines > MAX_UNBROKEN_CARD_LINES}>
            {/* Header: Symbol, Date, Quantity, Gain/Loss */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 5, paddingBottom: 4, borderBottomWidth: 1, borderBottomColor: '#e5e7eb' }}>
              <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                <Text style={{ fontSize: 11, fontFamily: REPORT_FONTS.monoBold }}>{tx.symbol + (nowCalled(tx) ? ` (now ${nowCalled(tx)})` : '')}</Text>
                <Text style={{ fontSize: 9, color: '#6b7280' }}>{formatReportDate(tx.date)}</Text>
                <Text style={{ fontSize: 9, color: '#6b7280' }}>
                  {quantityWithUnit(quantity, tx) +
                    (isSplitAdjusted ? ` (${formatQuantity(rawQuantity)} before split adjustment)` : '')}
                </Text>
              </View>
              <Text style={{ fontSize: 11, fontFamily: REPORT_FONTS.monoBold, color: isGain ? TEXT : LOSS }}>
                {formatGbp(disposal.gainOrLossGbp)}
              </Text>
            </View>

            {hasMissingFx(disposal) && (
              <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 3, padding: 6, marginBottom: 5 }}>
                <Text style={{ fontSize: 7, color: '#991b1b' }}>
                  No GBP exchange rate for this sale or an acquisition matched against it. Those values are counted as £0, so this gain or loss is wrong.
                </Text>
              </View>
            )}

            {/* Calculation, on one line */}
            <Text style={{ fontSize: 8, marginBottom: 1 }}>
              {'Proceeds '}
              <Text style={{ fontFamily: REPORT_FONTS.monoBold }}>{formatGbp(disposal.proceedsGbp)}</Text>
              {' \u2013 allowable costs '}
              <Text style={{ fontFamily: REPORT_FONTS.monoBold }}>{formatGbp(disposal.allowableCostsGbp)}</Text>
              {` = ${isGain ? 'gain' : 'loss'} `}
              <Text style={{ fontFamily: REPORT_FONTS.monoBold, color: isGain ? TEXT : LOSS }}>{formatGbp(disposal.gainOrLossGbp)}</Text>
            </Text>
            <Text style={{ fontSize: 7, color: '#6b7280', marginBottom: 5 }}>
              {salePrice + (fee > 0 ? ` (fees: ${formatGbp(fee)})` : '')}
            </Text>

            {/* Matched Acquisitions */}
            <View>
              {isFullyUnmatched(disposal) ? (
                <View style={{ backgroundColor: '#fef2f2', borderWidth: 1, borderColor: '#fecaca', borderRadius: 3, padding: 6 }}>
                  <Text style={{ fontSize: 8, color: '#991b1b', fontFamily: REPORT_FONTS.monoBold, marginBottom: 2 }}>No Matching Acquisitions</Text>
                  <Text style={{ fontSize: 7, color: '#991b1b' }}>
                    {`${quantityWithUnit(unmatched, tx)} could not be matched to any acquisition records. ` +
                      'Their proceeds, costs and gain are not included in this report: work them out from your own purchase records.'}
                  </Text>
                </View>
              ) : (
                <>
                  {disposal.matchings
                    .filter(matching => matching.quantityMatched > QUANTITY_EPSILON)
                    .map((matching, mIdx) => (
                      <View key={mIdx} style={{ backgroundColor: '#f9fafb', borderRadius: 3, paddingVertical: 4, paddingHorizontal: 6, marginTop: mIdx > 0 ? 3 : 0 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                          <View style={[
                            styles.gainGroup,
                            matching.rule === 'SAME_DAY' ? styles.sameDayGroup :
                            matching.rule === '30_DAY' ? styles.thirtyDayGroup :
                            matching.rule === 'SHORT_SELL' ? styles.shortSellGroup :
                            styles.section104Group
                          ]}>
                            <Text style={{ fontSize: 7 }}>
                              {matching.rule === 'SAME_DAY' ? 'Same Day' :
                               matching.rule === '30_DAY' ? '30-Day Rule' :
                               matching.rule === 'SHORT_SELL' ? 'Short Sell' :
                               'Section 104 Pool'}
                            </Text>
                          </View>
                          <Text style={{ fontSize: 8, fontFamily: REPORT_FONTS.monoBold }}>
                            {quantityWithUnit(matching.quantityMatched, tx)}
                          </Text>
                        </View>
                        {(matching.rule === 'SECTION_104'
                          ? matching.acquisitions
                              .filter(acq => acq.quantityMatched > QUANTITY_EPSILON)
                              .map(acq => `Pool average cost: ${formatGbp(acq.costBasisGbp / acq.quantityMatched)} per ${unitSingular} (total: ${formatGbp(acq.costBasisGbp)})`)
                          : acquisitionLinesByDay(matching.acquisitions, tx)
                        ).map((line, lineIdx) => (
                          <Text key={lineIdx} style={{ fontSize: 7, color: '#4b5563' }}>{line}</Text>
                        ))}
                      </View>
                    ))}
                  {disposal.isIncomplete && unmatched > 0 && (
                    <View style={{ backgroundColor: '#fefce8', borderWidth: 1, borderColor: '#fde047', borderRadius: 3, padding: 6, marginTop: 3 }}>
                      <Text style={{ fontSize: 7, color: '#854d0e' }}>
                        <Text style={{ fontFamily: REPORT_FONTS.monoBold }}>Partially matched: </Text>
                        {`${formatQuantity(unmatched)} of ${quantityWithUnit(quantity, tx)} could not be matched. ` +
                          `The proceeds, costs and gain shown cover only the ${quantityWithUnit(quantity - unmatched, tx)} that were matched; ` +
                          'the rest are not included in this report.'}
                      </Text>
                    </View>
                  )}
                </>
              )}
            </View>
          </View>
        )
      })}
    </>
  )
}
