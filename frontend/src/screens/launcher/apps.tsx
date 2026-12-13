/** The Hi-Tech apps shown on the app screen. Only the ERP is switched on today; the others open a preview. */
import {
  RiBriefcase4Line, RiCalendarCheckLine, RiChat3Line, RiDashboardLine, RiDraftLine, RiFileChart2Line, RiTable2,
  RiSlideshowLine, RiFileTextLine, RiFolderLine, RiGroupLine, RiHome5Line, RiInboxLine, RiMailLine, RiMoneyRupeeCircleLine,
  RiNotification3Line, RiPhoneLine, RiSendPlaneLine, RiShareLine, RiSparkling2Line, RiTeamLine,
  RiTimerLine, RiUserAddLine, RiUserStarLine, RiVideoChatLine, RiVideoOnLine, RiWaterFlashLine, RiWebcamLine,
  RiAlarmWarningLine, RiCalendarLine, RiContactsLine, RiArchiveLine, RiDoorOpenLine, RiToolsLine, RiTruckLine,
  RiShoppingBag3Line, RiQrCodeLine, RiFundsLine, RiStackLine, RiGlobalLine, RiPagesLine, RiImageLine, RiSearchEyeLine, RiSmartphoneLine,
} from '@remixicon/react'
import type { ComponentType } from 'react'

export type IconType = ComponentType<{ className?: string }>

export function ErpIcon({ className }: { className?: string }) {
  // The favicon's gear with an H, drawn in white for the coloured tile.
  const teeth = 10
  const step = (Math.PI * 2) / teeth
  const pts: string[] = []
  const at = (a: number, r: number) => `${(12 + Math.cos(a) * r).toFixed(2)} ${(12 + Math.sin(a) * r).toFixed(2)}`
  for (let i = 0; i < teeth; i++) {
    const a = i * step
    pts.push(at(a - step * 0.5, 8.4), at(a - step * 0.22, 8.4), at(a - step * 0.14, 10.6), at(a + step * 0.14, 10.6), at(a + step * 0.22, 8.4))
  }
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden>
      <path className="lx-gear" d={`M${pts.join(' L')} Z`} fill="currentColor" />
      <circle cx="12" cy="12" r="5.6" fill="#2C50E0" />
      <path d="M9.9 9.3v5.4M14.1 9.3v5.4M9.9 12h4.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </svg>
  )
}

export interface App {
  key: string
  name: string
  icon: IconType
  tint: string // r g b
  /** A lighter step of the same colour for dark mode, where the tint is also used for text. */
  tintDark?: string
  live?: boolean
  /** Not built yet: the tile says "Coming soon" and its page shows what is planned, not sample data. */
  comingSoon?: boolean
  tagline: string
  about: string
  /** The app's main parts, shown under its description. On the live app each opens its first screen (if the user
   *  has the right); on a locked app each carries a small lock and opens the preview. */
  areas: { label: string; line: string; icon: IconType; to?: string; perm?: string }[]
  /** The app's own menu, shown down the left of its preview. */
  menu?: { label: string; icon: IconType; open?: boolean }[]
}

export const APPS: App[] = [
  {
    key: 'erp', name: 'ERP', icon: ErpIcon, tint: '37 71 208', live: true,
    tagline: 'Sales, purchase, stock, production and accounts',
    about: 'Everything that runs the plant: job-work challans at the gate, work orders, production and quality, despatch, '
      + 'invoices with e-invoice and e-way bill, buying and the books.',
    areas: [
      { label: 'Gate & job work', line: 'Challans in, stock tracked', icon: RiDoorOpenLine, to: '/gate/entries', perm: 'gate.view_gateentry' },
      { label: 'Production & quality', line: 'Work orders, output, inspection', icon: RiToolsLine, to: '/production/work-orders', perm: 'production.view_workorder' },
      { label: 'Sales & despatch', line: 'Orders, packing, invoices', icon: RiTruckLine, to: '/sales/invoices', perm: 'sales.view_salesinvoice' },
      { label: 'Purchase & stores', line: 'Indent to bill, with approvals', icon: RiShoppingBag3Line, to: '/purchase/orders', perm: 'purchase.view_purchaseorder' },
      { label: 'GST & e-invoice', line: 'IRN, e-way bill, GSTR-1', icon: RiQrCodeLine, to: '/gst/einvoices', perm: 'gst.view_einvoice' },
      { label: 'Accounts & reports', line: 'Vouchers, ledgers, P&L', icon: RiFundsLine, to: '/accounts/ledger', perm: 'accounts.view_voucher' },
    ],
  },
  {
    key: 'hr', name: 'HR', icon: RiTeamLine, tint: '16 150 120',
    tagline: 'Your people, from hiring to payslip',
    about: 'Every employee, every punch, every payslip in one place. Attendance flows in from the punch machine '
      + 'and salary runs itself, with PF, ESI and TDS done right.',
    areas: [
      { label: 'Staff records', line: 'Joining to exit, with documents', icon: RiGroupLine },
      { label: 'Attendance', line: 'Live from the punch machine', icon: RiTimerLine },
      { label: 'Shifts & overtime', line: 'Rosters and extra hours', icon: RiCalendarCheckLine },
      { label: 'Leave', line: 'Apply and approve in a tap', icon: RiCalendarLine },
      { label: 'Payroll', line: 'PF, ESI and TDS done right', icon: RiMoneyRupeeCircleLine },
      { label: 'Hiring & appraisals', line: 'Recruit, review, reward', icon: RiUserStarLine },
    ],
    menu: [
      { label: 'Dashboard', icon: RiDashboardLine }, { label: 'Employees', icon: RiGroupLine }, { label: 'Attendance', icon: RiTimerLine },
      { label: 'Leave', icon: RiCalendarCheckLine }, { label: 'Payroll', icon: RiMoneyRupeeCircleLine }, { label: 'Recruitment', icon: RiUserAddLine },
      { label: 'Appraisals', icon: RiUserStarLine }, { label: 'Reports', icon: RiFileChart2Line },
    ],
  },
  {
    key: 'email', name: 'Email', icon: RiMailLine, tint: '220 110 30',
    tagline: 'Business mail that talks to your ERP',
    about: 'Professional mail on your own domain, with calendar and contacts built in. Invoices, orders and statements '
      + 'go from the ERP straight to your customer\'s inbox.',
    areas: [
      { label: 'Smart inbox', line: 'Folders and rules that sort for you', icon: RiInboxLine },
      { label: 'Shared inboxes', line: 'sales@ and accounts@ for the team', icon: RiGroupLine },
      { label: 'Calendar', line: 'Meetings and invites', icon: RiCalendarLine },
      { label: 'Contacts', line: 'Customers and suppliers in sync', icon: RiContactsLine },
      { label: 'Mail from ERP', line: 'Invoices and statements in a click', icon: RiSendPlaneLine },
      { label: 'Archive & search', line: 'Find any mail in seconds', icon: RiArchiveLine },
    ],
    menu: [
      { label: 'Inbox', icon: RiInboxLine }, { label: 'Sent', icon: RiSendPlaneLine }, { label: 'Drafts', icon: RiDraftLine },
      { label: 'Archive', icon: RiArchiveLine }, { label: 'Calendar', icon: RiCalendarLine }, { label: 'Contacts', icon: RiContactsLine },
    ],
  },
  {
    key: 'dmeet', name: 'D-Meet', icon: RiVideoChatLine, tint: '14 140 170',
    tagline: 'Chat, call and meet, all in one place',
    about: 'Your team\'s private workspace inside Hi-Tech. Message anyone, jump on a call or host a video meeting '
      + 'with screen sharing, with no outside apps needed.',
    areas: [
      { label: 'Chat', line: 'One-to-one and group', icon: RiChat3Line },
      { label: 'Channels', line: 'A room for every team', icon: RiGroupLine },
      { label: 'Calls', line: 'Voice calls in one tap', icon: RiPhoneLine },
      { label: 'Video meetings', line: 'HD, with screen sharing', icon: RiVideoOnLine },
      { label: 'Calendar', line: 'Book and join meetings', icon: RiCalendarLine },
      { label: 'Files', line: 'Shared with the right people', icon: RiFolderLine },
    ],
    menu: [
      { label: 'Activity', icon: RiNotification3Line }, { label: 'Chat', icon: RiChat3Line }, { label: 'Channels', icon: RiGroupLine },
      { label: 'Calendar', icon: RiCalendarLine }, { label: 'Calls', icon: RiPhoneLine }, { label: 'Meetings', icon: RiVideoOnLine },
      { label: 'Files', icon: RiFolderLine },
    ],
  },
  {
    key: 'office', name: 'Office', icon: RiBriefcase4Line, tint: '124 82 220',
    tagline: 'Your AI-powered office suite',
    about: 'Docs, sheets and slides with AI at the core. Just say what you need: AI drafts the quotation, builds the sheet, '
      + 'writes the formulas and turns a 20-page report into five key points, in seconds.',
    areas: [
      { label: 'AI writer', line: 'Drafts letters and quotations', icon: RiSparkling2Line },
      { label: 'Docs', line: 'Write and edit together', icon: RiFileTextLine },
      { label: 'Sheets', line: 'Formulas filled in by AI', icon: RiTable2 },
      { label: 'Slides', line: 'A deck from one prompt', icon: RiSlideshowLine },
      { label: 'AI summaries', line: 'Long reports in five points', icon: RiFileChart2Line },
      { label: 'Shared drive', line: 'Files for every team', icon: RiShareLine },
    ],
    menu: [
      { label: 'Home', icon: RiHome5Line }, { label: 'Documents', icon: RiFileTextLine }, { label: 'Spreadsheets', icon: RiTable2 },
      { label: 'Presentations', icon: RiSlideshowLine }, { label: 'Shared with me', icon: RiShareLine }, { label: 'AI assistant', icon: RiSparkling2Line },
    ],
  },
  {
    key: 'hangers', name: 'Hanger Watch', icon: RiWebcamLine, tint: '36 102 79', tintDark: '108 184 148', // Hi-Tech plating green
    tagline: 'Are your workers loading and dipping right?',
    about: 'A camera on the plating line checks every row: are all the hangers loaded, how long did loading take, and does it '
      + 'stay the right time in each tank? You see how each of your shifts did and which workers are doing well or need a word.',
    areas: [
      { label: 'Shift scores', line: 'Morning, evening and night', icon: RiTimerLine },
      { label: 'Workers', line: 'Who is doing well, who needs a word', icon: RiUserStarLine },
      { label: 'The line now', line: 'Every row, every tank', icon: RiWebcamLine },
      { label: 'Missing hangers', line: 'Rows not fully loaded', icon: RiStackLine },
      { label: 'Loading time', line: 'How long each row takes to load', icon: RiTimerLine },
      { label: 'Time in tank', line: 'Taken out early or left too long', icon: RiAlarmWarningLine },
      { label: 'Daily report', line: 'Sent to you every evening', icon: RiFileChart2Line },
    ],
    menu: [
      { label: 'Today', icon: RiDashboardLine }, { label: 'Shifts', icon: RiTimerLine, open: true }, { label: 'Workers', icon: RiUserStarLine },
      { label: 'The line now', icon: RiWebcamLine }, { label: 'Mistakes', icon: RiAlarmWarningLine }, { label: 'Reports', icon: RiFileChart2Line },
    ],
  },
  {
    key: 'stp', name: 'STP Plant', icon: RiWaterFlashLine, tint: '76 140 32',
    tagline: 'Treatment plant status, live',
    about: 'Sensors on the treatment plant read pH, BOD, COD and suspended solids every few minutes and show tank levels '
      + 'stage by stage. A reading near its limit raises an alert before the discharge goes out of norms.',
    areas: [
      { label: 'Plant status', line: 'Every stage, running or stopped', icon: RiDashboardLine },
      { label: 'Water quality', line: 'pH, BOD, COD, TSS against limits', icon: RiWaterFlashLine },
      { label: 'Tank levels', line: 'Equalisation to treated water', icon: RiStackLine },
      { label: 'Limit alerts', line: 'Before it goes out of norms', icon: RiAlarmWarningLine },
      { label: 'Pollution board log', line: 'Daily readings, ready to show', icon: RiFileTextLine },
      { label: 'Monthly report', line: 'Trends and treated volume', icon: RiFileChart2Line },
    ],
    menu: [
      { label: 'Overview', icon: RiDashboardLine }, { label: 'Readings', icon: RiWaterFlashLine }, { label: 'Tanks', icon: RiStackLine },
      { label: 'Alerts', icon: RiAlarmWarningLine }, { label: 'Daily log', icon: RiFileTextLine }, { label: 'Reports', icon: RiFileChart2Line },
    ],
  },
  {
    key: 'website', name: 'Website', icon: RiGlobalLine, tint: '14 140 170',
    tagline: 'Your company website, kept up to date',
    about: 'A ready website for your plant: what you plate, your capacity, certificates and photos. Enquiries from it come '
      + 'straight into the ERP as leads, and you can change any page yourself without a web designer.',
    areas: [
      { label: 'Your website', line: 'All 6 pages, live inside the app', icon: RiPagesLine },
      { label: 'Enquiries', line: 'Straight into the ERP as leads', icon: RiInboxLine },
      { label: 'Services & finishes', line: 'What you plate, with photos', icon: RiShoppingBag3Line },
      { label: 'Photos & certificates', line: 'Plant, line, ISO and approvals', icon: RiImageLine },
      { label: 'Visitors', line: 'Who looked, from where', icon: RiSearchEyeLine },
      { label: 'Google listing', line: 'Found when buyers search', icon: RiGlobalLine },
    ],
    menu: [
      { label: 'Overview', icon: RiDashboardLine }, { label: 'Pages', icon: RiPagesLine }, { label: 'Enquiries', icon: RiInboxLine },
      { label: 'Services', icon: RiShoppingBag3Line }, { label: 'Photos', icon: RiImageLine }, { label: 'Visitors', icon: RiSearchEyeLine },
    ],
  },
  {
    key: 'mobile', name: 'Mobile App', icon: RiSmartphoneLine, tint: '230 100 40', comingSoon: true,
    tagline: 'Your plant in your pocket',
    about: 'For owners: the day’s figures, alerts and approvals on the phone. For the shop floor: check customer material '
      + 'at the gate, fill the PDI report before despatch, and see how each hanger row and shift is doing. Android and iPhone.',
    areas: [
      { label: 'Dashboard', line: 'Sales, money, production; for each role', icon: RiDashboardLine },
      { label: 'Hanger efficiency', line: 'Row and dip-time alerts, shift scores', icon: RiWebcamLine },
      { label: 'Material check at gate', line: 'Count, photo, rack, authorise', icon: RiTruckLine },
      { label: 'PDI online', line: 'Filled on the phone, printed with the bill', icon: RiFileTextLine },
      { label: 'Approvals', line: 'Everything waiting on you, one tap', icon: RiCalendarCheckLine },
      { label: 'Alerts', line: 'Late payments, holds, GST limit, low stock', icon: RiNotification3Line },
    ],
    menu: [
      { label: 'Overview', icon: RiDashboardLine }, { label: 'Dashboard', icon: RiFileChart2Line }, { label: 'Hangers', icon: RiWebcamLine },
      { label: 'Gate check', icon: RiTruckLine }, { label: 'PDI', icon: RiFileTextLine }, { label: 'Approvals', icon: RiCalendarCheckLine },
    ],
  },
]

export const appByKey = (key: string | undefined) => APPS.find((a) => a.key === key)
