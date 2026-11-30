import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthProvider';
import { RequireAuth, RequirePermission } from './auth/RequireAuth';
import { AppShell } from './components/AppShell';
import { modules } from './modules';
import AccountPage from './pages/AccountPage';
import Dashboard from './pages/Dashboard';
import ModulePage from './pages/ModulePage';
import NotFound from './pages/NotFound';
import LoginPage from './pages/auth/LoginPage';
import SetupPage from './pages/auth/SetupPage';
import AuditPage from './pages/settings/AuditPage';
import SettingsLayout from './pages/settings/SettingsLayout';
import UsersPage from './pages/settings/UsersPage';
import LeadsPage from './pages/leads/LeadsPage';
import LeadPage from './pages/leads/LeadPage';
import CustomersPage from './pages/customers/CustomersPage';
import OpportunityPage from './pages/pipeline/OpportunityPage';
import EstimatePage from './pages/estimates/EstimatePage';
import { CatalogPage, EstimateSettingsPage, EstimatesLayout, EstimatesListPage } from './pages/estimates/EstimatesPages';
import { PipelineBoardView, PipelineLayout, PipelineListView, PipelineResultsView } from './pages/pipeline/PipelinePages';
import PipelineStagesPage from './pages/settings/PipelineStagesPage';
import CustomerPage from './pages/customers/CustomerPage';
import { CampaignsPage, MarketingLayout, MarketingReportPage, SourcesPage } from './pages/marketing/MarketingPages';
import { ProfitabilityPage, ProjectsLayout, ProjectsListPage, VendorsPage } from './pages/projects/ProjectsPages';
import ProjectPage from './pages/projects/ProjectPage';
import { BillingSettingsPage, InvoicesListPage, PaymentsLayout, PaymentsListPage, ReceivablesPage, StatementsPage } from './pages/payments/PaymentsPages';
import InvoicePage from './pages/payments/InvoicePage';

function SettingsHome() {
  const { can } = useAuth();
  return <Navigate to={can('users:read') ? '/settings/users' : '/account'} replace />;
}

export default function App() {
  return (
    <Routes>
      {/* Public: sign-in and one-time setup links. */}
      <Route path="login" element={<LoginPage />} />
      <Route path="setup" element={<SetupPage />} />

      {/* Everything else requires a session. */}
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route index element={<Dashboard />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="settings" element={<SettingsLayout />}>
          <Route index element={<SettingsHome />} />
          <Route
            path="users"
            element={
              <RequirePermission permission="users:read">
                <UsersPage />
              </RequirePermission>
            }
          />
          <Route
            path="audit"
            element={
              <RequirePermission permission="audit:read">
                <AuditPage />
              </RequirePermission>
            }
          />
          <Route
            path="pipeline"
            element={
              <RequirePermission permission="pipeline:manage">
                <PipelineStagesPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          path="leads"
          element={
            <RequirePermission permission="leads:read">
              <LeadsPage />
            </RequirePermission>
          }
        />
        <Route
          path="leads/:id"
          element={
            <RequirePermission permission="leads:read">
              <LeadPage />
            </RequirePermission>
          }
        />
        <Route
          path="customers"
          element={
            <RequirePermission permission="customers:read">
              <CustomersPage />
            </RequirePermission>
          }
        />
        <Route
          path="customers/:id"
          element={
            <RequirePermission permission="customers:read">
              <CustomerPage />
            </RequirePermission>
          }
        />
        <Route
          path="pipeline"
          element={
            <RequirePermission permission="pipeline:read">
              <PipelineLayout />
            </RequirePermission>
          }
        >
          <Route index element={<PipelineBoardView />} />
          <Route path="list" element={<PipelineListView />} />
          <Route path="results" element={<PipelineResultsView />} />
        </Route>
        <Route
          path="estimates"
          element={
            <RequirePermission permission="estimates:read">
              <EstimatesLayout />
            </RequirePermission>
          }
        >
          <Route index element={<EstimatesListPage />} />
          <Route path="catalog" element={<CatalogPage />} />
          <Route
            path="settings"
            element={
              <RequirePermission permission="estimates:manage">
                <EstimateSettingsPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          path="estimates/:id"
          element={
            <RequirePermission permission="estimates:read">
              <EstimatePage />
            </RequirePermission>
          }
        />
        <Route
          path="pipeline/:id"
          element={
            <RequirePermission permission="pipeline:read">
              <OpportunityPage />
            </RequirePermission>
          }
        />
        <Route
          path="projects"
          element={
            <RequirePermission permission={['projects:read', 'projects:field']}>
              <ProjectsLayout />
            </RequirePermission>
          }
        >
          <Route index element={<ProjectsListPage />} />
          <Route
            path="vendors"
            element={
              <RequirePermission permission={['projects:read', 'projects:financials']}>
                <VendorsPage />
              </RequirePermission>
            }
          />
          <Route
            path="profitability"
            element={
              <RequirePermission permission="projects:financials">
                <ProfitabilityPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          path="projects/:id"
          element={
            <RequirePermission permission={['projects:read', 'projects:field']}>
              <ProjectPage />
            </RequirePermission>
          }
        />
        <Route
          path="payments"
          element={
            <RequirePermission permission="invoices:read">
              <PaymentsLayout />
            </RequirePermission>
          }
        >
          <Route index element={<ReceivablesPage />} />
          <Route path="invoices" element={<InvoicesListPage />} />
          <Route path="received" element={<PaymentsListPage />} />
          <Route path="statements" element={<StatementsPage />} />
          <Route
            path="settings"
            element={
              <RequirePermission permission="invoices:write">
                <BillingSettingsPage />
              </RequirePermission>
            }
          />
        </Route>
        <Route
          path="payments/invoices/:id"
          element={
            <RequirePermission permission="invoices:read">
              <InvoicePage />
            </RequirePermission>
          }
        />
        <Route
          path="marketing"
          element={
            <RequirePermission permission="marketing:read">
              <MarketingLayout />
            </RequirePermission>
          }
        >
          <Route index element={<MarketingReportPage />} />
          <Route path="campaigns" element={<CampaignsPage />} />
          <Route path="sources" element={<SourcesPage />} />
        </Route>
        {modules
          .filter((m) => m.path && m.status === 'planned')
          .map((m) => (
            <Route key={m.id} path={`${m.path}/*`} element={<ModulePage module={m} />} />
          ))}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
