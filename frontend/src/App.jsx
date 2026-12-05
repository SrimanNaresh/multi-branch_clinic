import { useEffect, useState } from 'react';
import { AuthProvider, useAuth } from './lib/auth.jsx';
import { LangProvider, useT } from './lib/i18n.jsx';
import { matchRoute, navigate, useLocation } from './lib/router.jsx';
import { ToastProvider, Loading, Empty } from './components/ui.jsx';
import Layout from './components/Layout.jsx';
import { homePath } from './menu.js';

import Login from './pages/Login.jsx';
import Profile from './pages/Profile.jsx';
// Main Clinic
import Dashboard from './pages/main/Dashboard.jsx';
import { ClinicsPage, PharmaciesPage, LabsPage } from './pages/main/Units.jsx';
import EmployeeForm from './pages/main/EmployeeForm.jsx';
import EmployeeList from './pages/main/EmployeeList.jsx';
import MenuPermissions from './pages/main/MenuPermissions.jsx';
// Branch clinic
import PatientForm from './pages/branch/PatientForm.jsx';
import PatientList from './pages/branch/PatientList.jsx';
import PatientView from './pages/branch/PatientView.jsx';
import ConfirmSearch from './pages/branch/ConfirmSearch.jsx';
import ConfirmList from './pages/branch/ConfirmList.jsx';
import Tokens from './pages/branch/Tokens.jsx';
import Examine from './pages/branch/Examine.jsx';
import PrescriptionPrint from './pages/branch/PrescriptionPrint.jsx';
import DayBookPrint from './pages/branch/DayBookPrint.jsx';
import ConsentForm from './pages/branch/ConsentForm.jsx';
import PatientHistory from './pages/branch/PatientHistory.jsx';
import ItemForm from './pages/branch/ItemForm.jsx';
import ItemList from './pages/branch/ItemList.jsx';
import ItemBulk from './pages/branch/ItemBulk.jsx';
import PatientBulk from './pages/branch/PatientBulk.jsx';
import SuppliersPage from './pages/branch/Suppliers.jsx';
import Dispense from './pages/branch/Dispense.jsx';
import SaleForm from './pages/branch/SaleForm.jsx';
import SaleList from './pages/branch/SaleList.jsx';
import VendorForm from './pages/branch/VendorForm.jsx';
import PurchaseForm from './pages/branch/PurchaseForm.jsx';
import PurchaseList from './pages/branch/PurchaseList.jsx';
import StockInForm from './pages/branch/StockInForm.jsx';
import StockInList from './pages/branch/StockInList.jsx';
import ReturnForm from './pages/branch/ReturnForm.jsx';
import ReturnList from './pages/branch/ReturnList.jsx';
import StockReport from './pages/branch/StockReport.jsx';
import VendorPayments from './pages/branch/VendorPayments.jsx';
import VendorPaymentEntry from './pages/branch/VendorPaymentEntry.jsx';
import SalesReturnForm from './pages/branch/SalesReturnForm.jsx';
import SalesReturnList from './pages/branch/SalesReturnList.jsx';
import StockAdjustmentForm from './pages/branch/StockAdjustmentForm.jsx';
import StockAdjustmentList from './pages/branch/StockAdjustmentList.jsx';
import PharmacyDashboard from './pages/branch/PharmacyDashboard.jsx';
import StockIps from './pages/branch/StockIps.jsx';
import AllInOneReport from './pages/branch/AllInOneReport.jsx';
import PatientBill from './pages/branch/PatientBill.jsx';
import BillList from './pages/branch/BillList.jsx';
import BillView from './pages/branch/BillView.jsx';
import Tickets from './pages/branch/Tickets.jsx';

// branch: true → needs an active clinic (admins pick one in the switcher)
const ROUTES = [
  { path: '/dashboard', perm: 'dashboard.view', el: Dashboard },
  { path: '/clinics', perm: 'clinic.manage', el: ClinicsPage },
  { path: '/pharmacies', perm: 'pharmacy.manage', el: PharmaciesPage },
  { path: '/labs', perm: 'lab.manage', el: LabsPage },
  { path: '/employees', perm: 'employee.create', el: EmployeeList, props: { scope: 'main' } },
  { path: '/employees/new', perm: 'employee.create', el: EmployeeForm, props: { scope: 'main' } },
  { path: '/employees/:id/edit', perm: 'employee.edit', el: EmployeeForm, props: { scope: 'main' } },
  { path: '/permissions', perm: 'permission.manage', el: MenuPermissions },

  { path: '/patients/new', perm: 'patient.create', el: PatientForm, branch: true },
  { path: '/patients', perm: 'patient.view', el: PatientList, branch: true },
  { path: '/patients/bulk', perm: 'patient.edit', superAdmin: true, el: PatientBulk, branch: true },
  { path: '/patients/:id', perm: 'patient.view', el: PatientView, branch: true },
  { path: '/patients/:id/edit', perm: 'patient.edit', el: PatientForm, branch: true },
  { path: '/clinic/employees', perm: 'employee.view', el: EmployeeList, props: { scope: 'branch' }, branch: true },
  { path: '/clinic/employees/new', perm: 'employee.create', el: EmployeeForm, props: { scope: 'branch' }, branch: true },
  { path: '/clinic/employees/:id/edit', perm: 'employee.edit', el: EmployeeForm, props: { scope: 'branch' }, branch: true },

  { path: '/queue/confirm', perm: 'queue.confirm', el: ConfirmSearch, branch: true },
  { path: '/queue', perm: 'queue.view', el: ConfirmList, branch: true },
  { path: '/queue/tokens', perm: 'queue.view', el: Tokens, branch: true },
  { path: '/queue/consent', perm: 'patient.view', el: ConsentForm, branch: true },
  { path: '/queue/consent/:patientId', perm: 'patient.view', el: ConsentForm, branch: true },

  { path: '/doctor/examine', perm: 'visit.examine', el: Examine, branch: true },
  { path: '/doctor/examine/:visitId', perm: 'visit.examine', el: Examine, branch: true },
  { path: '/doctor/prescription/:visitId', perm: 'patient.history', el: PrescriptionPrint, branch: true },
  { path: '/doctor/daybook/:visitId', perm: 'patient.history', el: DayBookPrint, branch: true },
  { path: '/doctor/history', perm: 'patient.history', el: PatientHistory, branch: true },
  { path: '/doctor/history/:patientId', perm: 'patient.history', el: PatientHistory, branch: true },

  { path: '/items/new', perm: 'item.manage', el: ItemForm, branch: true },
  { path: '/items', perm: 'item.view', el: ItemList, branch: true },
  { path: '/items/bulk', perm: 'item.manage', el: ItemBulk, branch: true },
  { path: '/items/:id/edit', perm: 'item.manage', el: ItemForm, branch: true },
  { path: '/suppliers', perm: 'supplier.manage', el: SuppliersPage, branch: true },
  { path: '/suppliers/new', perm: 'supplier.manage', el: VendorForm, branch: true },
  { path: '/suppliers/:id/edit', perm: 'supplier.manage', el: VendorForm, branch: true },
  { path: '/dispense', perm: 'dispense', el: Dispense, branch: true },
  { path: '/dispense/:visitId', perm: 'dispense', el: Dispense, branch: true },
  { path: '/purchase/new', perm: 'stock.manage', el: PurchaseForm, branch: true },
  { path: '/purchase/:id/edit', perm: 'stock.manage', el: PurchaseForm, branch: true },
  { path: '/purchase', perm: 'stock.manage', el: PurchaseList, branch: true },
  { path: '/stock-in/new', perm: 'stock.manage', el: StockInForm, branch: true },
  { path: '/stock-in/:id/edit', perm: 'stock.manage', el: StockInForm, branch: true },
  { path: '/stock-in', perm: 'stock.manage', el: StockInList, branch: true },
  { path: '/stock-in/ips', perm: 'stock.manage', el: StockIps, branch: true },
  { path: '/returns/new', perm: 'stock.manage', el: ReturnForm, branch: true },
  { path: '/returns/:id/edit', perm: 'stock.manage', el: ReturnForm, branch: true },
  { path: '/returns', perm: 'stock.manage', el: ReturnList, branch: true },
  { path: '/sales/new', perm: 'dispense', el: SaleForm, branch: true },
  { path: '/sales/:id/edit', perm: 'dispense', el: SaleForm, branch: true },
  { path: '/sales', perm: 'dispense', el: SaleList, branch: true },
  { path: '/reports/stock', perm: 'item.view', el: StockReport, branch: true },
  { path: '/reports/vendor-payments', perm: 'stock.manage', el: VendorPayments, branch: true },
  { path: '/reports/all-in-one', perm: 'stock.manage', el: AllInOneReport, branch: true },
  { path: '/vendor-payments', perm: 'vendor.pay', el: VendorPaymentEntry, branch: true },
  { path: '/sales-returns/new', perm: 'sales.return', el: SalesReturnForm, branch: true },
  { path: '/sales-returns/:id/edit', perm: 'sales.return', el: SalesReturnForm, branch: true },
  { path: '/sales-returns', perm: 'sales.return', el: SalesReturnList, branch: true },
  { path: '/stock-adjustments/new', perm: 'stock.adjust', el: StockAdjustmentForm, branch: true },
  { path: '/stock-adjustments/:id/edit', perm: 'stock.adjust', el: StockAdjustmentForm, branch: true },
  { path: '/stock-adjustments', perm: 'stock.adjust', el: StockAdjustmentList, branch: true },
  { path: '/pharmacy', perm: ['item.view', 'dispense', 'stock.manage'], el: PharmacyDashboard, branch: true },

  { path: '/billing', perm: 'bill.create', el: PatientBill, branch: true },
  { path: '/billing/:visitId', perm: 'bill.create', el: PatientBill, branch: true },
  { path: '/bills', perm: 'bill.view', el: BillList, branch: true },
  { path: '/bills/:id', perm: ['bill.view', 'bill.create'], el: BillView, branch: true },

  { path: '/tickets', perm: 'ticket.view', el: Tickets, branch: true },

  { path: '/profile', el: Profile },
];

function Router() {
  const auth = useAuth();
  const { t } = useT();
  const { path, query } = useLocation();

  useEffect(() => {
    if (auth.user && (path === '/' || path === '/login')) navigate(homePath(auth), { replace: true });
  }, [auth, path]);

  if (auth.loading) return <div className="center-screen"><Loading /></div>;
  if (!auth.user) return <Login />;

  let route = null;
  let params = {};
  for (const r of ROUTES) {
    const m = matchRoute(r.path, path);
    if (m) { route = r; params = m; break; }
  }

  let page;
  if (!route) {
    page = <Empty>{t('common.pageNotFound')}</Empty>;
  } else if ((route.perm && ![].concat(route.perm).some((p) => auth.can(p))) || (route.superAdmin && auth.user?.role !== 'super_admin')) {
    page = <Empty>{t('common.noAccess')}</Empty>;
  } else if (route.branch && !auth.activeClinic) {
    page = <Empty>{t('nav.selectClinicFirst')}</Empty>;
  } else {
    const El = route.el;
    // key: remount the page when the admin switches clinic, so it reloads that clinic's data
    page = <El key={`${auth.activeClinicId}|${path}`} params={params} query={query} {...(route.props || {})} />;
  }
  return <Layout path={path}>{page}</Layout>;
}

// The built page loads one hashed bundle (assets/index-<hash>.js). A tab left open keeps running the old
// bundle after an update, so check index.html every minute and offer a reload when the bundle changed.
const bundleOf = (html) => html.match(/assets\/index-[\w-]+\.js/)?.[0] || null;

function UpdateBanner() {
  const { t } = useT();
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const current = bundleOf(document.documentElement.innerHTML);
    if (!current) return undefined;   // Vite dev server: no bundle to compare
    const check = async () => {
      try {
        const res = await fetch(window.location.pathname, { cache: 'no-store' });
        const latest = bundleOf(await res.text());
        if (latest && latest !== current) setStale(true);
      } catch { /* offline – try again next time */ }
    };
    const h = setInterval(check, 60000);
    window.addEventListener('focus', check);
    return () => { clearInterval(h); window.removeEventListener('focus', check); };
  }, []);
  if (!stale) return null;
  return (
    <div className="update-banner" role="status">
      <span>{t('app.updateAvailable')}</span>
      <button type="button" className="btn btn-primary btn-sm" onClick={() => window.location.reload()}>{t('app.reload')}</button>
    </div>
  );
}

export default function App() {
  return (
    <LangProvider>
      <UpdateBanner />
      <ToastProvider>
        <AuthProvider>
          <Router />
        </AuthProvider>
      </ToastProvider>
    </LangProvider>
  );
}
