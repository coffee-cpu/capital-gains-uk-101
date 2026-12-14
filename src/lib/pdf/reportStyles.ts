import { REPORT_FONTS } from './fonts'

type PdfLibrary = typeof import('@react-pdf/renderer')

/** The renderer is supplied by the caller so the browser can load it on demand. */
export interface ReportSection {
  Text: PdfLibrary['Text']
  View: PdfLibrary['View']
  styles: ReturnType<typeof createStyles>
}

/**
 * Amounts are black; only losses are red, and they are also in brackets, so the
 * report reads the same printed in black and white
 */
export const TEXT = '#111827'
export const LOSS = '#dc2626'

export function createStyles(StyleSheet: PdfLibrary['StyleSheet']) {
  return StyleSheet.create({
    page: {
      padding: 40,
      paddingBottom: 70,
      fontSize: 10,
      fontFamily: REPORT_FONTS.mono,
    },
    title: {
      fontSize: 16,
      marginBottom: 10,
      fontFamily: REPORT_FONTS.monoBold,
      textTransform: 'uppercase',
      letterSpacing: 1,
    },
    subtitle: {
      fontSize: 11,
      marginBottom: 8,
      marginTop: 16,
      fontFamily: REPORT_FONTS.monoBold,
      textTransform: 'uppercase',
      letterSpacing: 1.2,
      paddingBottom: 4,
      borderBottomWidth: 1.5,
      borderBottomColor: '#111827',
    },
    section: {
      marginBottom: 12,
    },
    table: {
      width: '100%',
      marginBottom: 12,
    },
    tableRow: {
      flexDirection: 'row',
      borderBottomWidth: 1,
      borderBottomColor: '#e5e7eb',
      paddingVertical: 4,
    },
    tableHeader: {
      flexDirection: 'row',
      borderBottomWidth: 2,
      borderBottomColor: '#374151',
      paddingVertical: 6,
      marginBottom: 4,
      backgroundColor: '#f3f4f6',
    },
    tableHeaderCell: {
      fontFamily: REPORT_FONTS.monoBold,
      fontSize: 9,
    },
    tableCell: {
      fontSize: 8,
    },
    // The transaction history's narrow columns need the narrower font: a long
    // ticker or a seven-figure amount in monospace runs into the next column
    historyRow: {
      fontFamily: REPORT_FONTS.text,
    },
    originalAmount: {
      fontSize: 7,
      color: '#6b7280',
      textAlign: 'right',
    },
    summaryBox: {
      backgroundColor: '#f9fafb',
      padding: 12,
      borderRadius: 4,
      marginBottom: 12,
    },
    summaryRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginBottom: 4,
    },
    summaryLabel: {
      fontSize: 10,
    },
    summaryValue: {
      fontSize: 10,
      fontFamily: REPORT_FONTS.monoBold,
    },
    totalRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: 8,
      paddingTop: 8,
      borderTopWidth: 2,
      borderTopColor: '#374151',
    },
    totalLabel: {
      fontSize: 12,
      fontFamily: REPORT_FONTS.monoBold,
    },
    totalValue: {
      fontSize: 12,
      fontFamily: REPORT_FONTS.monoBold,
    },
    note: {
      fontFamily: REPORT_FONTS.text, // explanatory text stays proportional
      fontSize: 7,
      color: '#6b7280',
      marginTop: 4,
    },
    disclaimer: {
      fontFamily: REPORT_FONTS.text, // explanatory text stays proportional
      fontSize: 7,
      color: '#6b7280',
      marginTop: 20,
      padding: 10,
      backgroundColor: '#f9fafb',
      borderRadius: 4,
    },
    footer: {
      position: 'absolute',
      bottom: 0,
      left: 0,
      right: 0,
      paddingVertical: 10,
      paddingHorizontal: 40,
      backgroundColor: '#0f766e',
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    footerText: {
      fontSize: 8,
      color: '#ffffff',
      lineHeight: 1.4,
    },
    pageNumber: {
      position: 'absolute',
      bottom: 11,
      right: 40,
      fontSize: 8,
      color: '#ffffff',
      textAlign: 'right',
    },
    footerBold: {
      fontFamily: REPORT_FONTS.monoBold,
    },
    gainGroup: {
      fontSize: 7,
      padding: 2,
      borderRadius: 2,
      marginRight: 4,
    },
    sameDayGroup: {
      backgroundColor: '#dbeafe',
      color: '#1e40af',
    },
    thirtyDayGroup: {
      backgroundColor: '#fed7aa',
      color: '#c2410c',
    },
    section104Group: {
      backgroundColor: '#d1fae5',
      color: '#065f46',
    },
    shortSellGroup: {
      backgroundColor: '#fce7f3',
      color: '#9d174d',
    },
    warningBox: {
      backgroundColor: '#fef2f2',
      borderWidth: 1,
      borderColor: '#fca5a5',
      borderRadius: 4,
      padding: 10,
      marginBottom: 12,
    },
    warningTitle: {
      fontSize: 10,
      fontFamily: REPORT_FONTS.monoBold,
      color: '#991b1b',
      marginBottom: 4,
    },
    warningText: {
      fontFamily: REPORT_FONTS.text, // explanatory text stays proportional
      fontSize: 8,
      color: '#991b1b',
      marginBottom: 3,
    },
    disposalCard: {
      marginBottom: 8,
      padding: 8,
      backgroundColor: '#ffffff',
      borderWidth: 1,
      borderColor: '#e5e7eb',
      borderRadius: 4,
    },
  })
}
