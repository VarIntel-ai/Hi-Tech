/**
 * Main menu, laid out like the old CMC ERP V5 sidebar: modules (the buttons at
 * the bottom of the sidebar, same names and order as the old program), each with
 * sections (the tree shown above the buttons). Codes match the old menu codes so
 * users can type them in the menu search. Modules with no screens yet are hidden.
 */
import {
  RiBankLine, RiBarChartBoxLine, RiBuilding2Line, RiCalendarScheduleLine, RiContactsBook3Line, RiDoorOpenLine, RiFileList3Line, RiHashtag, RiHistoryLine, RiInboxArchiveLine, RiListOrdered2, RiMapPin2Line, RiSteering2Line, RiPriceTag3Line, RiQrCodeLine, RiTruckLine, RiReceiptLine, RiRulerLine, RiShoppingCart2Line, RiStackLine, RiTimeLine, RiWallet3Line, RiExchangeDollarLine, RiGovernmentLine, RiShoppingBag3Line, RiCheckDoubleLine, RiFileList2Line, RiArchive2Line, RiMagicLine, RiCalendarEventLine, RiRoadMapLine, RiCalendarCloseLine, RiLineChartLine, RiBookOpenLine, RiBookletLine, RiCalendarCheckLine, RiFundsLine, RiScales2Line, RiScales3Line, RiPercentLine, RiHammerLine, RiToolsLine, RiNodeTree, RiListCheck3, RiShieldCheckLine, RiPauseCircleLine, RiPieChart2Line, RiBarChart2Line, RiSettings3Line, RiUserSettingsLine, RiTimerLine, RiErrorWarningLine, RiRobot2Line, type RemixiconComponentType, RiArchiveStackLine, RiCalendarLine, RiLogoutBoxRLine, RiMergeCellsHorizontal, RiListCheck2, RiArrowGoBackLine, RiDatabase2Line, RiStore2Line, RiShoppingBasketLine, RiSettings5Line, RiLineChartFill, RiCoinsLine, RiQuestionAnswerLine, RiFileChartLine, RiShieldUserLine, RiFileSettingsLine, RiStarLine, RiCameraLine, RiPaletteLine,
} from '@remixicon/react'

export interface MenuItem {
  code: string
  label: string
  path: string
  perm?: string
  icon: RemixiconComponentType
  /** Other addresses that belong to this screen (its record pages kept under a different path). */
  also?: string[]
  /** Other words people search for this screen by. */
  keywords?: string
}

export interface MenuSection {
  label: string
  items: MenuItem[]
}

export interface MenuModule {
  label: string
  icon: RemixiconComponentType
  sections: MenuSection[]
}

/** Flat list per module, for search and lookups. */
export interface MenuGroup {
  label: string
  items: MenuItem[]
}

export const MODULES: MenuModule[] = [
  {
    label: 'Master',
    icon: RiDatabase2Line,
    sections: [
      {
        label: 'Accounts',
        items: [
          { code: 'S1014', label: 'Account Master – Customers', path: '/masters/parties', icon: RiContactsBook3Line, perm: 'masters.view_party' },
          { code: 'S1014S', label: 'Account Master – Suppliers', path: '/purchase/suppliers', icon: RiBuilding2Line, perm: 'masters.view_party' },
          { code: 'S1014L', label: 'Account Master – Ledgers', path: '/masters/ledgers', icon: RiBankLine, perm: 'accounts.view_ledgeraccount' },
          { code: 'S1014G', label: 'Account Groups', path: '/masters/account-groups', icon: RiBankLine, perm: 'accounts.view_accountgroup' },
        ],
      },
      {
        label: 'Item',
        items: [
          { code: 'S1009', label: 'Item Master', path: '/masters/items', icon: RiStackLine, perm: 'masters.view_item' },
          { code: 'S1009G', label: 'Item Group Master', path: '/masters/item-groups', icon: RiStackLine, perm: 'masters.view_itemgroup', keywords: 'item group sub group category prefix numbering inspection' },
          { code: 'S1070', label: 'HSN / SAC Code Master', path: '/masters/hsn', icon: RiHashtag, perm: 'masters.view_hsn' },
          { code: 'S1001', label: 'Measuring Units', path: '/masters/uoms', icon: RiRulerLine, perm: 'masters.view_uom' },
          { code: 'S1027', label: 'Series Master', path: '/admin/series', icon: RiListOrdered2, perm: 'core.view_numberseries' },
        ],
      },
      {
        label: 'Plants & stores',
        items: [
          { code: 'S1002', label: 'Plant Master', path: '/masters/plants', icon: RiBuilding2Line, perm: 'masters.view_plant', keywords: 'plant factory works unit branch dispatch address gstin' },
          { code: 'S1003', label: 'Store / Location Master', path: '/masters/locations', icon: RiMapPin2Line, perm: 'masters.view_location', keywords: 'store location godown dispatch from' },
          { code: 'S1003R', label: 'Rack Master', path: '/masters/racks', icon: RiMapPin2Line, perm: 'masters.view_rack', keywords: 'rack bin shelf store location put away' },
          { code: 'S1003D', label: 'Department Master', path: '/masters/departments', icon: RiBuilding2Line, perm: 'masters.view_department', keywords: 'department dept store purchase accounts quality dispatch' },
        ],
      },
      {
        label: 'Transport',
        items: [
          { code: 'S1004', label: 'Transporter Master', path: '/masters/transporters', icon: RiTruckLine, perm: 'masters.view_transporter', keywords: 'transporter transport gstin transin e-way bill' },
          { code: 'S1005', label: 'Vehicle Master', path: '/masters/vehicles', icon: RiSteering2Line, perm: 'masters.view_vehicle', keywords: 'vehicle truck lorry number driver' },
        ],
      },
      {
        label: 'Production',
        items: [
          { code: 'S1017', label: 'Bill of Material', path: '/production/boms', icon: RiNodeTree, perm: 'production.view_bom' },
          { code: 'S1034', label: 'Machine Master', path: '/production/machines', icon: RiRobot2Line, perm: 'production.view_machine' },
          { code: 'S1020', label: 'Operator Master', path: '/production/operators', icon: RiUserSettingsLine, perm: 'production.view_operator' },
          { code: 'SHIFT', label: 'Shift Master', path: '/production/shifts', icon: RiTimerLine, perm: 'production.view_shift' },
          { code: 'S1019', label: 'Rejection / Shortfall Reason Master', path: '/production/reasons', icon: RiErrorWarningLine, perm: 'production.view_reason' },
          { code: 'S1041', label: 'Inspection Parameter Master', path: '/production/check-sheets', icon: RiListCheck3, perm: 'production.view_inspectionplan' },
        ],
      },
    ],
  },
  {
    label: 'Material Management',
    icon: RiStore2Line,
    sections: [
      {
        label: 'Gate',
        items: [
          { code: 'S3002', label: 'Gate Inward Entry', path: '/gate/entries', icon: RiDoorOpenLine, perm: 'gate.view_gateentry' },
          { code: 'S3002P', label: 'Upload Challan Photos', path: '/gate/photos', icon: RiCameraLine, perm: 'gate.change_gateentry', keywords: 'camera mobile phone picture scan tray' },
        ],
      },
      {
        label: 'Job Work',
        items: [
          { code: 'S3052', label: 'Material Receipt Job Work', path: '/gate/receipts', icon: RiInboxArchiveLine, perm: 'gate.view_jobworkreceipt' },
          { code: 'S3016', label: 'Job Work Register', path: '/gate/job-work-register', icon: RiBookOpenLine, perm: 'gate.view_jobworkreceipt' },
          { code: 'S3015', label: 'Pending Challan Report', path: '/gate/pending-challans', icon: RiTimeLine, perm: 'gate.view_jobworkreceipt' },
          { code: 'S3017', label: 'Stock Register (Job Work)', path: '/gate/job-work-stock', icon: RiArchiveStackLine, perm: 'gate.view_jobworkreceipt' },
          { code: 'S3018', label: 'Daily Stock Register', path: '/gate/daily-stock-register', icon: RiCalendarLine, perm: 'inventory.view_stockmovement' },
          { code: 'S3019', label: 'Non Returnable Issue – GST', path: '/gate/issues', icon: RiLogoutBoxRLine, perm: 'inventory.view_stockissue' },
        ],
      },
      {
        label: 'Returnable (RGP)',
        items: [
          { code: 'RQ', label: 'Issue Requisition', path: '/purchase/indents?f_purpose=I', icon: RiFileList3Line, perm: 'purchase.view_indent', keywords: 'requisition rq repair sandblasting issue' },
          { code: 'A0', label: 'Returnable Issue (RGP Out)', path: '/gate/returnable-issues', icon: RiLogoutBoxRLine, perm: 'inventory.view_returnableissue', keywords: 'returnable rgp delivery challan sandblasting repair job work out a0' },
          { code: 'A0P', label: 'Pending Returnable Goods', path: '/gate/pending-returns', icon: RiTimeLine, perm: 'inventory.view_returnableissue', keywords: 'returnable pending rgp out with supplier overdue' },
        ],
      },
      {
        label: 'Regular Purchase',
        items: [
          { code: 'S3003', label: 'Material Receipt Entry', path: '/purchase/receipts', icon: RiInboxArchiveLine, perm: 'purchase.view_materialreceipt' },
          { code: 'S3004', label: 'Incoming Inspection', path: '/purchase/incoming-inspection', icon: RiShieldCheckLine, perm: 'purchase.view_incominginspection' },
        ],
      },
      {
        label: 'Stock',
        items: [
          { code: 'S3028', label: 'Stock Query', path: '/reports/stock', icon: RiBarChartBoxLine, perm: 'inventory.view_stockmovement' },
        ],
      },
    ],
  },
  {
    label: 'Purchase and Planning',
    icon: RiShoppingBasketLine,
    sections: [
      {
        label: 'Indent',
        items: [
          { code: 'S2001', label: 'Purchase Indent', path: '/purchase/indents', icon: RiFileList3Line, perm: 'purchase.view_indent' },
          { code: 'S2002', label: 'Pending Indents', path: '/purchase/pending-indents', icon: RiListCheck2, perm: 'purchase.view_purchaseorder' },
        ],
      },
      {
        label: 'Purchase Order',
        items: [
          { code: 'S2029', label: 'Purchase / Job Order (GST)', path: '/purchase/orders', icon: RiShoppingBag3Line, perm: 'purchase.view_purchaseorder' },
          { code: 'S2021', label: 'P.O. Approval', path: '/purchase/approval', icon: RiCheckDoubleLine, perm: 'purchase.authorise_purchaseorder' },
        ],
      },
    ],
  },
  {
    label: 'Production and Planning',
    icon: RiSettings5Line,
    sections: [
      {
        label: 'Planning',
        items: [
          { code: 'S4009', label: 'Production Plan', path: '/production/plan', icon: RiCalendarScheduleLine, perm: 'production.view_workorder' },
          { code: 'S4010', label: 'Material Requirement (Kit List)', path: '/production/shortage', icon: RiStackLine, perm: 'production.view_workorder' },
          { code: 'S4001', label: 'Work Orders', path: '/production/work-orders', icon: RiHammerLine, perm: 'production.view_workorder' },
        ],
      },
      {
        label: 'Production',
        items: [
          { code: 'S4004', label: 'Production Entry', path: '/production/entries', icon: RiToolsLine, perm: 'production.view_productionentry' },
          { code: 'S4005', label: 'Production Register', path: '/production/register', icon: RiFileList2Line, perm: 'production.view_productionentry' },
          { code: 'S4015', label: 'Production Plan V/S Actual', path: '/production/plan-vs-actual', icon: RiBarChart2Line, perm: 'production.view_workorder' },
        ],
      },
      {
        label: 'Quality',
        items: [
          { code: 'S1511', label: 'Production Inspection', path: '/quality/inspection', icon: RiShieldCheckLine, perm: 'production.view_inspection', also: ['/quality/inspect', '/quality/inspections'] },
          { code: 'S1503', label: 'Held Parts & Deviation', path: '/quality/held', icon: RiPauseCircleLine, perm: 'production.view_inspection' },
          { code: 'S1526', label: 'Rejection Analysis', path: '/quality/rejection-analysis', icon: RiPieChart2Line, perm: 'production.view_productionentry' },
        ],
      },
      {
        label: 'Settings',
        items: [
          { code: 'S9036', label: 'Production Settings', path: '/production/settings', icon: RiSettings3Line, perm: 'production.view_qualitysettings' },
        ],
      },
    ],
  },
  {
    label: 'Sale and Marketing',
    icon: RiLineChartFill,
    sections: [
      {
        label: 'Order',
        items: [
          { code: 'S5001', label: 'Customer Order', path: '/sales/orders', icon: RiShoppingCart2Line, perm: 'sales.view_customerorder' },
          { code: 'S5020', label: 'Rate List (Customer)', path: '/masters/rate-list', icon: RiPriceTag3Line, perm: 'masters.view_partyitem' },
        ],
      },
      {
        label: 'Schedule',
        items: [
          { code: 'S5033', label: 'Monthly Schedule Entry', path: '/despatch/schedules', icon: RiCalendarScheduleLine, perm: 'despatch.view_monthlyschedule' },
          { code: 'S5004', label: 'DI Schedule Entry', path: '/despatch/di', icon: RiCalendarEventLine, perm: 'despatch.view_deliveryinstruction' },
          { code: 'S5032', label: 'Despatch Planning', path: '/despatch/planning', icon: RiRoadMapLine, perm: 'despatch.view_deliveryinstruction' },
          { code: 'S5006', label: 'Sale Schedule Performance', path: '/despatch/schedule-performance', icon: RiLineChartLine, perm: 'despatch.view_monthlyschedule' },
        ],
      },
      {
        label: 'Packing',
        items: [
          { code: 'S5016', label: 'Packing List Entry', path: '/despatch/packing-lists', icon: RiArchive2Line, perm: 'despatch.view_packinglist' },
          { code: 'S5045', label: 'Autopack Invoicing (GST)', path: '/despatch/autopack', icon: RiMagicLine, perm: 'sales.add_salesinvoice' },
          { code: 'S5054', label: 'Packing List Expire', path: '/despatch/expire', icon: RiCalendarCloseLine, perm: 'despatch.expire_packingline' },
        ],
      },
      {
        label: 'Billing',
        items: [
          { code: 'S5052', label: 'Sale Bill Entry', path: '/sales/invoices', icon: RiReceiptLine, perm: 'sales.view_salesinvoice' },
          { code: 'S5050', label: 'NRGP Challan', path: '/sales/nrgp', icon: RiTruckLine, perm: 'gate.view_nrgpchallan' },
          { code: 'EWB', label: 'E-Way Bill', path: '/gst/eway-bills', icon: RiTruckLine, perm: 'gst.view_ewaybill' },
          { code: 'S5052E', label: 'E-Invoice', path: '/gst/einvoices', icon: RiQrCodeLine, perm: 'gst.view_einvoice' },
        ],
      },
    ],
  },
  {
    label: 'Financial Accounting',
    icon: RiCoinsLine,
    sections: [
      {
        label: 'GST',
        items: [
          { code: 'S6039', label: 'GSTR-1', path: '/reports/gstr1', icon: RiGovernmentLine, perm: 'sales.view_salesinvoice' },
        ],
      },
      {
        label: 'Vouchers',
        items: [
          { code: 'S7003', label: 'Cash Voucher Entry', path: '/accounts/cash', icon: RiWallet3Line, perm: 'accounts.view_accountvoucher' },
          { code: 'S7004', label: 'Bank Voucher Entry', path: '/accounts/bank', icon: RiBankLine, perm: 'accounts.view_accountvoucher' },
          { code: 'S7002', label: 'Journal Voucher Entry', path: '/accounts/journal', icon: RiBookOpenLine, perm: 'accounts.view_accountvoucher' },
        ],
      },
      {
        label: 'Credit & Debit Notes',
        items: [
          { code: 'S7055', label: 'Credit / Debit Notes (Sales) – GST', path: '/sales/notes', icon: RiExchangeDollarLine, perm: 'sales.view_salesnote', keywords: 'credit note debit note cn dn rate difference rejection return' },
        ],
      },
      {
        label: 'Purchase Bills',
        items: [
          { code: 'S7051', label: 'Pending MRN for Bill Pass', path: '/purchase/pending-mrn', icon: RiFileList2Line, perm: 'purchase.view_materialreceipt' },
          { code: 'S7048', label: 'Purchase Bill Entry (GST)', path: '/purchase/bills', icon: RiReceiptLine, perm: 'purchase.view_purchasebill' },
          { code: 'S7049', label: 'Purchase Return / Debit Note', path: '/purchase/returns', icon: RiArrowGoBackLine, perm: 'purchase.view_purchasereturn' },
        ],
      },
      {
        label: 'Adjustment',
        items: [
          { code: 'S7061', label: 'Payment Allocation', path: '/accounts/allocation', icon: RiScales3Line, perm: 'accounts.view_adjustment' },
          { code: 'BRS', label: 'Bank Reconciliation', path: '/accounts/bank-reco', icon: RiBankLine, perm: 'accounts.view_accountvoucher' },
        ],
      },
      {
        label: 'Books',
        items: [
          { code: 'LEDGER', label: 'Ledger', path: '/accounts/ledger', icon: RiBookletLine, perm: 'accounts.view_voucher' },
          { code: 'S8015', label: 'Day Book & Tally Export', path: '/accounts/day-book', icon: RiCalendarCheckLine, perm: 'accounts.view_voucher' },
          { code: 'S7036', label: 'Trial Balance', path: '/accounts/trial-balance', icon: RiScales2Line, perm: 'accounts.view_voucher' },
          { code: 'S7016', label: 'Profit & Loss', path: '/accounts/profit-loss', icon: RiFundsLine, perm: 'accounts.view_voucher' },
          { code: 'S7015', label: 'Balance Sheet', path: '/accounts/balance-sheet', icon: RiScales2Line, perm: 'accounts.view_voucher' },
          { code: 'DEPR', label: 'Depreciation Schedule', path: '/accounts/depreciation', icon: RiScales2Line, perm: 'accounts.view_voucher' },
          { code: 'TDS', label: 'TDS Register', path: '/accounts/tds-register', icon: RiPercentLine, perm: 'purchase.view_purchasebill' },
        ],
      },
    ],
  },
  {
    label: 'Enquiry Management',
    icon: RiQuestionAnswerLine,
    sections: [],
  },
  {
    label: 'Reports',
    icon: RiFileChartLine,
    sections: [
      {
        label: 'Sales',
        items: [
          { code: 'S7065', label: 'Sale Register – GST', path: '/reports/sales-register', icon: RiFileList3Line, perm: 'sales.view_salesinvoice' },
        ],
      },
      {
        label: 'Accounts',
        items: [
          { code: 'S7046', label: 'Pending / Outstanding Ageing', path: '/reports/outstanding', icon: RiWallet3Line, perm: 'accounts.view_openitem' },
        ],
      },
    ],
  },
  {
    label: 'Administration',
    icon: RiShieldUserLine,
    sections: [
      {
        label: 'Setup',
        items: [
          { code: 'S9001', label: 'Company Setup', path: '/admin/company', icon: RiBuilding2Line, perm: 'core.change_company' },
          { code: 'S9003', label: 'Settings', path: '/admin/settings', icon: RiSettings3Line, perm: 'core.change_company', keywords: 'company settings rules switches e-invoice round off negative stock f57 options configuration' },
          { code: 'S9002', label: 'Users & Rights', path: '/admin/users', icon: RiUserSettingsLine, perm: 'auth.view_user' },
          { code: 'S9020', label: 'Financial Year & Date Locking', path: '/admin/years', icon: RiCalendarScheduleLine, perm: 'core.view_financialyear' },
          { code: 'S8016', label: 'Log Audit', path: '/admin/audit', icon: RiHistoryLine, perm: 'core.view_auditlog' },
          // The default home screen for everyone. Each person arranges their own from the home page.
          { code: 'FAV', label: 'Home Screen Favourites', path: '/admin/favourites', icon: RiStarLine, perm: 'core.change_company', keywords: 'favourites favorites home screen default arrange shortcuts dashboard layout' },
          { code: 'BRAND', label: 'Group Branding', path: '/admin/branding', icon: RiPaletteLine, perm: 'core.change_company', keywords: 'logo group name brand header' },
        ],
      },
      {
        label: 'Tools',
        items: [
          { code: 'S3020', label: 'Item Merging (Job Work)', path: '/gate/item-merges', icon: RiMergeCellsHorizontal, perm: 'inventory.view_itemmerge' },
        ],
      },
    ],
  },
  {
    label: 'Custom Reports',
    icon: RiFileSettingsLine,
    sections: [],
  },
]

export const MENU: MenuGroup[] = MODULES.map((m) => ({ label: m.label, items: m.sections.flatMap((s) => s.items) }))

/** The menu item whose screen is at this path (longest match, so /sales/invoices/12 finds Sale Bill Entry). */
export function findMenuItem(pathname: string): { module: MenuModule; item: MenuItem } | undefined {
  let best: { module: MenuModule; item: MenuItem; len: number } | undefined
  for (const module of MODULES)
    for (const s of module.sections)
      for (const item of s.items)
        for (const p of [item.path, ...(item.also ?? [])])
          if ((pathname === p || pathname.startsWith(p + '/')) && (!best || p.length > best.len)) best = { module, item, len: p.length }
  return best && { module: best.module, item: best.item }
}
