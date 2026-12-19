import { EInvoiceNew } from './screens/EInvoiceNew'
import { Navigate, Route, Routes, useParams } from 'react-router-dom'
import { useSession } from './auth/session'
import { isNativeApp } from './platform/server'
import { Card, Loading } from './components/ui'
import { Shell } from './components/Shell'
import { EInvoiceDetail, EInvoiceQueue } from './screens/EInvoiceQueue'
import { EwayBillEditor, EwayBillList } from './screens/EwayBills'
import { GateEntryEditor, GateEntryList } from './screens/gate/GateEntry'
import { UploadPhotos } from './screens/gate/UploadPhotos'
import { PendingChallans } from './screens/gate/PendingChallans'
import { DailyStockRegister, JobWorkRegister, JobWorkStockRegister } from './screens/gate/Registers'
import { IssueEditor, IssueList, MergeEditor, MergeList } from './screens/gate/StockDocs'
import { PendingReturns, ReturnableIssueEditor, ReturnableIssueList } from './screens/gate/ReturnableIssues'
import { NrgpEditor, NrgpList } from './screens/Nrgp'
import { ReceiptEditor, ReceiptList } from './screens/gate/Receipt'
import { AuditLog, CompanySettings, Login } from './screens/Home'
import { HomeScreen } from './screens/home/Landing'
import { AppWelcome, resetWelcome, shouldWelcome } from './screens/home/AppWelcome'
import { CompanyRules } from './screens/admin/Rules'
import { BrandingScreen } from './screens/admin/Branding'
import { Favourites } from './screens/admin/Favourites'
import { ForcedPasswordChange } from './screens/auth/Login'
import { Launcher } from './screens/launcher/Launcher'
import { AppPreview } from './screens/launcher/Preview'
import { ManagementDashboard, canJobWorkBoard, isManagement } from './screens/management/Management'
import { JobWorkBoardPage } from './screens/management/JobWorkBoard'
import { UsersScreen } from './screens/admin/Users'
import { InvoiceEditor } from './screens/InvoiceEditor'
import { DocumentList } from './screens/InvoiceList'
import {
  AccountGroupScreen, HsnScreen, ItemGroupScreen, ItemsScreen, LedgerScreen, LocationScreen, DepartmentScreen, RackScreen, PlantScreen, TransporterScreen, VehicleScreen, PartiesScreen, RateListScreen, SeriesScreen, UomScreen, YearsScreen,
} from './screens/masters'
import { NoteEditor } from './screens/NoteEditor'
import { OrderEditor, OrderList } from './screens/Orders'
import { PendingMrn, PurchaseBillEditor, PurchaseBillList } from './screens/purchase/Bills'
import { PurchaseOrderEditor, PurchaseOrderList } from './screens/purchase/PurchaseOrders'
import { SupplierEditor, SupplierList } from './screens/purchase/Suppliers'
import { MaterialReceiptEditor, MaterialReceiptList } from './screens/purchase/Receipts'
import { IncomingInspections, IndentEditor, IndentList, PendingIndents, PurchaseReturnEditor, PurchaseReturnList } from './screens/purchase/Buying'
import { ProductionEditor, ProductionList } from './screens/production/Entries'
import {
  BomEditor, BomList, CheckSheetEditor, CheckSheetList, MachineScreen, OperatorScreen, ProductionSettings, ReasonScreen, ShiftScreen,
} from './screens/production/Masters'
import { HeldParts, InspectForm, InspectionView, QcPending } from './screens/production/Quality'
import { MaterialShortage, ProductionPlan } from './screens/production/Planning'
import { PlanVsActual, ProductionRegister, RejectionAnalysis } from './screens/production/Reports'
import { WorkOrderEditor, WorkOrderList } from './screens/production/WorkOrders'
import { PaymentAllocation } from './screens/accounts/Allocation'
import { BalanceSheet, BankReconciliation, DayBook, Depreciation, LedgerStatement, ProfitLoss, TdsRegister, TrialBalance } from './screens/accounts/Books'
import { AccountVoucherEditor, AccountVoucherList } from './screens/accounts/Vouchers'
import { Autopack, PackingExpire } from './screens/despatch/Autopack'
import { PackingListEditor, PackingListList } from './screens/despatch/PackingLists'
import { DespatchPlanning, SchedulePerformance } from './screens/despatch/Reports'
import { DiEditor, DiList, ScheduleEditor, ScheduleList } from './screens/despatch/Schedules'
import { Gstr1Report, Outstanding, SalesRegister, StockSummary } from './screens/reports/Reports'

/** Home. In the Android app, the first visit after it starts (or after signing in) opens the welcome dashboard first.
 *  Decided here, as Home renders, so it sees the "already welcomed" mark set by the welcome screen's Enter button. */
function HomeIndex() {
  const { user } = useSession()
  if (isNativeApp() && user && shouldWelcome(user.id)) return <Navigate to="/welcome" replace />
  return <HomeScreen />
}

export default function App() {
  const { user, loading, can } = useSession()
  if (loading) return <Loading page />
  if (!user) {
    resetWelcome()
    return (
      <Routes>
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }
  if (user.must_change_password) return <ForcedPasswordChange />
  return (
    <Routes>
      <Route path="/login" element={<Navigate to="/apps" replace />} />
      {/* The Android app is only the ERP: no app launcher. */}
      <Route path="/apps" element={isNativeApp() ? <Navigate to="/" replace /> : <Launcher />} />
      <Route path="/apps/:key" element={isNativeApp() ? <Navigate to="/" replace /> : <AppPreview />} />
      {/* The Android app opens on its welcome dashboard after sign-in; the website never goes there. */}
      <Route path="/welcome" element={<AppWelcome />} />
      <Route path="/management" element={isManagement(user, can) ? <ManagementDashboard /> : <Navigate to="/apps" replace />} />
      <Route path="/management/job-work" element={canJobWorkBoard(user, can) ? <JobWorkBoardPage /> : <Navigate to="/apps" replace />} />
      <Route element={<Shell />}>
        <Route index element={<HomeIndex />} />
        <Route path="masters/parties" element={<PartiesScreen />} />
        <Route path="masters/items" element={<ItemsScreen />} />
        <Route path="masters/item-groups" element={<ItemGroupScreen />} />
        <Route path="masters/hsn" element={<HsnScreen />} />
        <Route path="masters/rate-list" element={<RateListScreen />} />
        <Route path="masters/uoms" element={<UomScreen />} />
        <Route path="masters/locations" element={<LocationScreen />} />
        <Route path="masters/departments" element={<DepartmentScreen />} />
        <Route path="masters/racks" element={<RackScreen />} />
        <Route path="masters/plants" element={<PlantScreen />} />
        <Route path="masters/transporters" element={<TransporterScreen />} />
        <Route path="masters/vehicles" element={<VehicleScreen />} />
        <Route path="masters/ledgers" element={<LedgerScreen />} />
        <Route path="masters/account-groups" element={<AccountGroupScreen />} />
        <Route path="gate/photos" element={<UploadPhotos />} />
        <Route path="gate/entries" element={<GateEntryList />} />
        <Route path="gate/entries/:id" element={<GateEntryEditor />} />
        <Route path="gate/receipts" element={<ReceiptList />} />
        <Route path="gate/receipts/:id" element={<ReceiptEditor />} />
        <Route path="gate/pending-challans" element={<PendingChallans />} />
        <Route path="gate/job-work-register" element={<JobWorkRegister />} />
        <Route path="gate/job-work-stock" element={<JobWorkStockRegister />} />
        <Route path="gate/daily-stock-register" element={<DailyStockRegister />} />
        <Route path="gate/issues" element={<IssueList />} />
        <Route path="gate/issues/:id" element={<IssueEditor />} />
        <Route path="gate/returnable-issues" element={<ReturnableIssueList />} />
        <Route path="gate/returnable-issues/:id" element={<ReturnableIssueEditor />} />
        <Route path="gate/pending-returns" element={<PendingReturns />} />
        <Route path="gate/item-merges" element={<MergeList />} />
        <Route path="gate/item-merges/:id" element={<MergeEditor />} />
        <Route path="purchase/orders" element={<PurchaseOrderList />} />
        <Route path="purchase/orders/:id" element={<PurchaseOrderEditor />} />
        <Route path="purchase/approval" element={<PurchaseOrderList key="approval" approval />} />
        <Route path="purchase/receipts" element={<MaterialReceiptList />} />
        <Route path="purchase/receipts/:id" element={<MaterialReceiptEditor />} />
        <Route path="purchase/pending-mrn" element={<PendingMrn />} />
        <Route path="purchase/bills" element={<PurchaseBillList />} />
        <Route path="purchase/bills/:id" element={<PurchaseBillEditor />} />
        <Route path="purchase/indents" element={<IndentList />} />
        <Route path="purchase/indents/:id" element={<IndentEditor />} />
        <Route path="purchase/pending-indents" element={<PendingIndents />} />
        <Route path="purchase/incoming-inspection" element={<IncomingInspections />} />
        <Route path="purchase/returns" element={<PurchaseReturnList />} />
        <Route path="purchase/returns/:id" element={<PurchaseReturnEditor />} />
        <Route path="sales/orders" element={<OrderList />} />
        <Route path="sales/orders/:id" element={<OrderEditor />} />
        <Route path="sales/nrgp" element={<NrgpList />} />
        <Route path="sales/nrgp/:id" element={<NrgpEditor />} />
        <Route path="sales/invoices" element={<DocumentList kind="invoices" />} />
        {/* The stage (bill / transport / irn) and the transport page are part of the address, so a refresh stays there. */}
        <Route path="sales/invoices/:id/:stage?/:page?" element={<InvoiceEditorFor />} />
        <Route path="sales/notes" element={<DocumentList kind="notes" />} />
        <Route path="sales/notes/:id" element={<NoteEditor />} />
        <Route path="despatch/schedules" element={<ScheduleList />} />
        <Route path="despatch/schedules/:id" element={<ScheduleEditor />} />
        <Route path="despatch/di" element={<DiList />} />
        <Route path="despatch/di/:id" element={<DiEditor />} />
        <Route path="despatch/planning" element={<DespatchPlanning />} />
        <Route path="despatch/packing-lists" element={<PackingListList />} />
        <Route path="despatch/packing-lists/:id" element={<PackingListEditor />} />
        <Route path="despatch/autopack" element={<Autopack />} />
        <Route path="despatch/expire" element={<PackingExpire />} />
        <Route path="despatch/schedule-performance" element={<SchedulePerformance />} />
        <Route path="production/machines" element={<MachineScreen />} />
        <Route path="production/operators" element={<OperatorScreen />} />
        <Route path="production/shifts" element={<ShiftScreen />} />
        <Route path="production/reasons" element={<ReasonScreen />} />
        <Route path="production/settings" element={<ProductionSettings />} />
        <Route path="production/boms" element={<BomList />} />
        <Route path="production/boms/:id" element={<BomEditor />} />
        <Route path="production/check-sheets" element={<CheckSheetList />} />
        <Route path="production/check-sheets/:id" element={<CheckSheetEditor />} />
        <Route path="production/work-orders" element={<WorkOrderList />} />
        <Route path="production/work-orders/:id" element={<WorkOrderEditor />} />
        <Route path="production/entries" element={<ProductionList />} />
        <Route path="production/entries/:id" element={<ProductionEditor />} />
        <Route path="production/register" element={<ProductionRegister />} />
        <Route path="production/plan-vs-actual" element={<PlanVsActual />} />
        <Route path="production/plan" element={<ProductionPlan />} />
        <Route path="production/shortage" element={<MaterialShortage />} />
        <Route path="quality/inspection" element={<QcPending />} />
        <Route path="quality/inspect/:lineId" element={<InspectForm />} />
        <Route path="quality/inspections/:id" element={<InspectionView />} />
        <Route path="quality/held" element={<HeldParts />} />
        <Route path="quality/rejection-analysis" element={<RejectionAnalysis />} />
        <Route path="accounts/cash" element={<AccountVoucherList key="C" kind="C" />} />
        <Route path="accounts/cash/:id" element={<AccountVoucherEditor key="C" kind="C" />} />
        <Route path="accounts/bank" element={<AccountVoucherList key="B" kind="B" />} />
        <Route path="accounts/bank/:id" element={<AccountVoucherEditor key="B" kind="B" />} />
        <Route path="accounts/journal" element={<AccountVoucherList key="J" kind="J" />} />
        <Route path="accounts/journal/:id" element={<AccountVoucherEditor key="J" kind="J" />} />
        <Route path="accounts/allocation" element={<PaymentAllocation />} />
        <Route path="accounts/bank-reco" element={<BankReconciliation />} />
        <Route path="accounts/ledger" element={<LedgerStatement />} />
        <Route path="accounts/day-book" element={<DayBook />} />
        <Route path="accounts/tds-register" element={<TdsRegister />} />
        <Route path="accounts/trial-balance" element={<TrialBalance />} />
        <Route path="accounts/profit-loss" element={<ProfitLoss />} />
        <Route path="accounts/balance-sheet" element={<BalanceSheet />} />
        <Route path="accounts/depreciation" element={<Depreciation />} />
        <Route path="gst/einvoices" element={<EInvoiceQueue />} />
        <Route path="gst/einvoices/new" element={<EInvoiceNew />} />
        <Route path="gst/einvoices/:id" element={<EInvoiceDetail />} />
        <Route path="gst/eway-bills" element={<EwayBillList />} />
        <Route path="purchase/suppliers" element={<SupplierList />} />
        <Route path="purchase/suppliers/:id" element={<SupplierEditor />} />
        <Route path="gst/eway-bills/:id" element={<EwayBillEditor />} />
        <Route path="reports/sales-register" element={<SalesRegister />} />
        <Route path="reports/outstanding" element={<Outstanding />} />
        <Route path="reports/stock" element={<StockSummary />} />
        <Route path="reports/gstr1" element={<Gstr1Report />} />
        <Route path="admin/company" element={<CompanySettings />} />
        <Route path="admin/settings" element={<CompanyRules />} />
        <Route path="admin/series" element={<SeriesScreen />} />
        <Route path="admin/users" element={<UsersScreen />} />
        <Route path="admin/years" element={<YearsScreen />} />
        <Route path="admin/audit" element={<AuditLog />} />
        <Route path="admin/favourites" element={<Favourites />} />
        <Route path="admin/branding" element={<BrandingScreen />} />
        <Route path="*" element={<Card title="Page not found">This screen does not exist. Use the menu on the left.</Card>} />
      </Route>
    </Routes>
  )
}

/** A fresh editor for each bill: opening "New" from another bill starts empty instead of keeping that bill. */
function InvoiceEditorFor() {
  const { id } = useParams()
  return <InvoiceEditor key={id} />
}
