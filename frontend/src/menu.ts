/**
 * Main menu. Codes match the old CMC ERP V5 menu codes so users can find
 * screens the way they are used to (type the code in the menu search).
 */
import {
  RiBankLine, RiBarChartBoxLine, RiBuilding2Line, RiCalendarScheduleLine, RiContactsBook3Line, RiDoorOpenLine, RiFileList3Line, RiHashtag, RiHistoryLine, RiInboxArchiveLine, RiListOrdered2, RiMapPin2Line, RiPriceTag3Line, RiQrCodeLine, RiTruckLine, RiReceiptLine, RiRulerLine, RiShoppingCart2Line, RiStackLine, RiTimeLine, RiWallet3Line, RiExchangeDollarLine, RiGovernmentLine, RiShoppingBag3Line, RiCheckDoubleLine, RiFileList2Line, RiArchive2Line, RiMagicLine, RiCalendarEventLine, RiRoadMapLine, RiCalendarCloseLine, RiLineChartLine, RiBookOpenLine, RiBookletLine, RiCalendarCheckLine, RiFundsLine, RiScales2Line, RiScales3Line, RiHammerLine, RiToolsLine, RiNodeTree, RiListCheck3, RiShieldCheckLine, RiPauseCircleLine, RiPieChart2Line, RiBarChart2Line, RiSettings3Line, RiUserSettingsLine, RiTimerLine, RiErrorWarningLine, RiRobot2Line, type RemixiconComponentType, RiArchiveStackLine, RiCalendarLine, RiLogoutBoxRLine, RiMergeCellsHorizontal, RiListCheck2, RiArrowGoBackLine,
} from '@remixicon/react'

export interface MenuItem {
  code: string
  label: string
  path: string
  perm?: string
  icon: RemixiconComponentType
}

export interface MenuGroup {
  label: string
  items: MenuItem[]
}

export const MENU: MenuGroup[] = [
  {
    label: 'Masters',
    items: [
      { code: 'S1014', label: 'Parties (customers)', path: '/masters/parties', icon: RiContactsBook3Line, perm: 'masters.view_party' },
      { code: 'S1009', label: 'Items', path: '/masters/items', icon: RiStackLine, perm: 'masters.view_item' },
      { code: 'S1070', label: 'HSN / SAC and GST rates', path: '/masters/hsn', icon: RiHashtag, perm: 'masters.view_hsn' },
      { code: 'S5020', label: 'Customer rate list', path: '/masters/rate-list', icon: RiPriceTag3Line, perm: 'masters.view_partyitem' },
      { code: 'S1001', label: 'Units of measure', path: '/masters/uoms', icon: RiRulerLine, perm: 'masters.view_uom' },
      { code: 'S1003', label: 'Locations', path: '/masters/locations', icon: RiMapPin2Line, perm: 'masters.view_location' },
      { code: 'S1014L', label: 'Ledger accounts', path: '/masters/ledgers', icon: RiBankLine, perm: 'accounts.view_ledgeraccount' },
    ],
  },
  {
    label: 'Gate & stores',
    items: [
      { code: 'S3002', label: 'Gate inward entry', path: '/gate/entries', icon: RiDoorOpenLine, perm: 'gate.view_gateentry' },
      { code: 'S3052', label: 'Material receipt (job work)', path: '/gate/receipts', icon: RiInboxArchiveLine, perm: 'gate.view_jobworkreceipt' },
      { code: 'S3015', label: 'Pending challan report', path: '/gate/pending-challans', icon: RiTimeLine, perm: 'gate.view_jobworkreceipt' },
      { code: 'S3016', label: 'Job work register', path: '/gate/job-work-register', icon: RiBookOpenLine, perm: 'gate.view_jobworkreceipt' },
      { code: 'S3017', label: 'Stock register (job work)', path: '/gate/job-work-stock', icon: RiArchiveStackLine, perm: 'gate.view_jobworkreceipt' },
      { code: 'S3018', label: 'Daily stock register', path: '/gate/daily-stock-register', icon: RiCalendarLine, perm: 'inventory.view_stockmovement' },
      { code: 'S3019', label: 'Non-returnable issue', path: '/gate/issues', icon: RiLogoutBoxRLine, perm: 'inventory.view_stockissue' },
      { code: 'S3020', label: 'Item merging', path: '/gate/item-merges', icon: RiMergeCellsHorizontal, perm: 'inventory.view_itemmerge' },
    ],
  },
  {
    label: 'Purchase',
    items: [
      { code: 'S1014S', label: 'Suppliers (vendor master)', path: '/purchase/suppliers', icon: RiBuilding2Line, perm: 'masters.view_party' },
      { code: 'S2001', label: 'Indents (material requests)', path: '/purchase/indents', icon: RiFileList3Line, perm: 'purchase.view_indent' },
      { code: 'S2002', label: 'Pending indents', path: '/purchase/pending-indents', icon: RiListCheck2, perm: 'purchase.view_purchaseorder' },
      { code: 'S2029', label: 'Purchase / job orders', path: '/purchase/orders', icon: RiShoppingBag3Line, perm: 'purchase.view_purchaseorder' },
      { code: 'S2021', label: 'Purchase order approval', path: '/purchase/approval', icon: RiCheckDoubleLine, perm: 'purchase.authorise_purchaseorder' },
      { code: 'S3003', label: 'Material receipt (MRN)', path: '/purchase/receipts', icon: RiInboxArchiveLine, perm: 'purchase.view_materialreceipt' },
      { code: 'S3004', label: 'Incoming inspection', path: '/purchase/incoming-inspection', icon: RiShieldCheckLine, perm: 'purchase.view_incominginspection' },
      { code: 'S7051', label: 'Pending MRN for bill pass', path: '/purchase/pending-mrn', icon: RiFileList2Line, perm: 'purchase.view_materialreceipt' },
      { code: 'S7048', label: 'Purchase bills (GST)', path: '/purchase/bills', icon: RiReceiptLine, perm: 'purchase.view_purchasebill' },
      { code: 'S7049', label: 'Purchase returns / debit notes', path: '/purchase/returns', icon: RiArrowGoBackLine, perm: 'purchase.view_purchasereturn' },
    ],
  },
  {
    label: 'Sales & billing',
    items: [
      { code: 'S5001', label: 'Customer orders', path: '/sales/orders', icon: RiShoppingCart2Line, perm: 'sales.view_customerorder' },
      { code: 'S5052', label: 'Sales invoices (GST)', path: '/sales/invoices', icon: RiReceiptLine, perm: 'sales.view_salesinvoice' },
      { code: 'S7055', label: 'Debit / credit notes', path: '/sales/notes', icon: RiExchangeDollarLine, perm: 'sales.view_salesnote' },
      { code: 'S5052E', label: 'E-invoice & e-way bill queue', path: '/gst/einvoices', icon: RiQrCodeLine, perm: 'gst.view_einvoice' },
      { code: 'EWB', label: 'E-way bills (without IRN)', path: '/gst/eway-bills', icon: RiTruckLine, perm: 'gst.view_ewaybill' },
    ],
  },
  {
    label: 'Schedules & despatch',
    items: [
      { code: 'S5033', label: 'Monthly schedules', path: '/despatch/schedules', icon: RiCalendarScheduleLine, perm: 'despatch.view_monthlyschedule' },
      { code: 'S5004', label: 'DI schedule', path: '/despatch/di', icon: RiCalendarEventLine, perm: 'despatch.view_deliveryinstruction' },
      { code: 'S5032', label: 'Despatch planning', path: '/despatch/planning', icon: RiRoadMapLine, perm: 'despatch.view_deliveryinstruction' },
      { code: 'S5016', label: 'Packing lists', path: '/despatch/packing-lists', icon: RiArchive2Line, perm: 'despatch.view_packinglist' },
      { code: 'S5045', label: 'Autopack (invoice from packing)', path: '/despatch/autopack', icon: RiMagicLine, perm: 'sales.add_salesinvoice' },
      { code: 'S5054', label: 'Packing list expire', path: '/despatch/expire', icon: RiCalendarCloseLine, perm: 'despatch.expire_packingline' },
      { code: 'S5006', label: 'Schedule performance', path: '/despatch/schedule-performance', icon: RiLineChartLine, perm: 'despatch.view_monthlyschedule' },
    ],
  },
  {
    label: 'Production',
    items: [
      { code: 'S4009', label: 'Production plan', path: '/production/plan', icon: RiCalendarScheduleLine, perm: 'production.view_workorder' },
      { code: 'S4001', label: 'Work orders', path: '/production/work-orders', icon: RiHammerLine, perm: 'production.view_workorder' },
      { code: 'S4010', label: 'Material shortage', path: '/production/shortage', icon: RiStackLine, perm: 'production.view_workorder' },
      { code: 'S4004', label: 'Production entry', path: '/production/entries', icon: RiToolsLine, perm: 'production.view_productionentry' },
      { code: 'S4005', label: 'Production register', path: '/production/register', icon: RiFileList2Line, perm: 'production.view_productionentry' },
      { code: 'S4015', label: 'Plan vs actual', path: '/production/plan-vs-actual', icon: RiBarChart2Line, perm: 'production.view_workorder' },
      { code: 'S1017', label: 'BOM / process', path: '/production/boms', icon: RiNodeTree, perm: 'production.view_bom' },
      { code: 'S1034', label: 'Machines / lines', path: '/production/machines', icon: RiRobot2Line, perm: 'production.view_machine' },
      { code: 'S1020', label: 'Operators', path: '/production/operators', icon: RiUserSettingsLine, perm: 'production.view_operator' },
      { code: 'SHIFT', label: 'Shifts', path: '/production/shifts', icon: RiTimerLine, perm: 'production.view_shift' },
      { code: 'S1019', label: 'Rejection & breakdown reasons', path: '/production/reasons', icon: RiErrorWarningLine, perm: 'production.view_reason' },
      { code: 'S9036', label: 'Production settings', path: '/production/settings', icon: RiSettings3Line, perm: 'production.view_qualitysettings' },
    ],
  },
  {
    label: 'Quality',
    items: [
      { code: 'S1511', label: 'Production inspection', path: '/quality/inspection', icon: RiShieldCheckLine, perm: 'production.view_inspection' },
      { code: 'S1503', label: 'Held parts & deviation', path: '/quality/held', icon: RiPauseCircleLine, perm: 'production.view_inspection' },
      { code: 'S1041', label: 'Inspection check sheets', path: '/production/check-sheets', icon: RiListCheck3, perm: 'production.view_inspectionplan' },
      { code: 'S1526', label: 'Rejection analysis', path: '/quality/rejection-analysis', icon: RiPieChart2Line, perm: 'production.view_productionentry' },
    ],
  },
  {
    label: 'Accounts',
    items: [
      { code: 'S7003', label: 'Cash vouchers', path: '/accounts/cash', icon: RiWallet3Line, perm: 'accounts.view_accountvoucher' },
      { code: 'S7004', label: 'Bank vouchers', path: '/accounts/bank', icon: RiBankLine, perm: 'accounts.view_accountvoucher' },
      { code: 'S7002', label: 'Journal vouchers', path: '/accounts/journal', icon: RiBookOpenLine, perm: 'accounts.view_accountvoucher' },
      { code: 'S7061', label: 'Payment allocation', path: '/accounts/allocation', icon: RiScales3Line, perm: 'accounts.view_adjustment' },
      { code: 'BRS', label: 'Bank reconciliation', path: '/accounts/bank-reco', icon: RiBankLine, perm: 'accounts.view_accountvoucher' },
      { code: 'LEDGER', label: 'Ledger statement', path: '/accounts/ledger', icon: RiBookletLine, perm: 'accounts.view_voucher' },
      { code: 'S8015', label: 'Day book & Tally export', path: '/accounts/day-book', icon: RiCalendarCheckLine, perm: 'accounts.view_voucher' },
      { code: 'S7036', label: 'Trial balance', path: '/accounts/trial-balance', icon: RiScales2Line, perm: 'accounts.view_voucher' },
      { code: 'S7016', label: 'Profit & loss', path: '/accounts/profit-loss', icon: RiFundsLine, perm: 'accounts.view_voucher' },
      { code: 'S7015', label: 'Balance sheet', path: '/accounts/balance-sheet', icon: RiScales2Line, perm: 'accounts.view_voucher' },
    ],
  },
  {
    label: 'Reports',
    items: [
      { code: 'S7065', label: 'Sales register', path: '/reports/sales-register', icon: RiFileList3Line, perm: 'sales.view_salesinvoice' },
      { code: 'S7046', label: 'Outstanding & ageing', path: '/reports/outstanding', icon: RiWallet3Line, perm: 'accounts.view_openitem' },
      { code: 'S3028', label: 'Stock summary', path: '/reports/stock', icon: RiBarChartBoxLine, perm: 'inventory.view_stockmovement' },
      { code: 'S6039', label: 'GSTR-1', path: '/reports/gstr1', icon: RiGovernmentLine, perm: 'sales.view_salesinvoice' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { code: 'S9001', label: 'Company settings', path: '/admin/company', icon: RiBuilding2Line, perm: 'core.change_company' },
      { code: 'S9002', label: 'Users & roles', path: '/admin/users', icon: RiUserSettingsLine, perm: 'auth.view_user' },
      { code: 'S1027', label: 'Number series', path: '/admin/series', icon: RiListOrdered2, perm: 'core.view_numberseries' },
      { code: 'S9020', label: 'Financial years & date locking', path: '/admin/years', icon: RiCalendarScheduleLine, perm: 'core.view_financialyear' },
      { code: 'S8016', label: 'Audit log', path: '/admin/audit', icon: RiHistoryLine, perm: 'core.view_auditlog' },
    ],
  },
]
