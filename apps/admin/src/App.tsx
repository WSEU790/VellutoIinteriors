import { Route, Routes } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { modules } from './modules';
import Dashboard from './pages/Dashboard';
import ModulePage from './pages/ModulePage';
import NotFound from './pages/NotFound';

export default function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<Dashboard />} />
        {modules
          .filter((m) => m.path)
          .map((m) => (
            <Route key={m.id} path={`${m.path}/*`} element={<ModulePage module={m} />} />
          ))}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
