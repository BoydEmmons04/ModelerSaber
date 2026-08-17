import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { Empty } from './components/ui';
import { AssetDetailPage } from './pages/AssetDetailPage';
import { BrowsePage } from './pages/BrowsePage';
import { MyUploadsPage } from './pages/MyUploadsPage';
import { UploadPage } from './pages/UploadPage';
import { AdminAssets } from './pages/admin/AdminAssets';
import { AdminAudit } from './pages/admin/AdminAudit';
import { AdminDev } from './pages/admin/AdminDev';
import { AdminLayout } from './pages/admin/AdminLayout';
import { AdminSessions } from './pages/admin/AdminSessions';
import { AdminStorage } from './pages/admin/AdminStorage';
import { AdminUsers } from './pages/admin/AdminUsers';

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<BrowsePage />} />
        <Route path="upload" element={<UploadPage />} />
        <Route path="my-uploads" element={<MyUploadsPage />} />
        <Route path="asset/:id" element={<AssetDetailPage />} />

        <Route path="admin" element={<AdminLayout />}>
          <Route index element={<AdminAssets fixedStatus="pending" />} />
          <Route path="assets" element={<AdminAssets />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="sessions" element={<AdminSessions />} />
          <Route path="audit" element={<AdminAudit />} />
          <Route path="storage" element={<AdminStorage />} />
          <Route path="dev" element={<AdminDev />} />
        </Route>

        <Route path="404" element={<Empty>That page does not exist.</Empty>} />

        {/* Static routes above always win over these dynamic ones.
            /pc, /quest, /pc/sabers, /quest/walls … */}
        <Route path=":platform" element={<BrowsePage />} />
        <Route path=":platform/:category" element={<BrowsePage />} />
        <Route path="*" element={<Navigate to="/404" replace />} />
      </Route>
    </Routes>
  );
}
