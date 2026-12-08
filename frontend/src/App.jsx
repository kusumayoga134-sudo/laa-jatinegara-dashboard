import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Header from './components/Header';
import SchematicViewer, { computeLinesWithLogs } from './components/SchematicViewer';
import WorkTypeSidebar from './components/WorkTypeSidebar';
import WorkHistoryPanel from './components/WorkHistoryPanel';
import LoginModal from './components/LoginModal';
import PdfExportModal from './components/PdfExportModal';
import { api } from './services/api';
import { CheckCircle2, AlertCircle } from 'lucide-react';

const ALL_LOGS_LOCATION = {
  code: '',
  title: 'Daftar Seluruh Riwayat Pekerjaan LAA',
  km: 'Seluruh Lintas LAA 1.9',
  category: 'TOTAL PEKERJAAN',
  isAllLogs: true,
};

function areLogListsEqual(prevList, nextList) {
  if (prevList === nextList) return true;
  if (!Array.isArray(prevList) || !Array.isArray(nextList) || prevList.length !== nextList.length) {
    return false;
  }
  for (let i = 0; i < prevList.length; i += 1) {
    const a = prevList[i];
    const b = nextList[i];
    if (a === b) continue;
    if (
      a?.id !== b?.id ||
      a?.targetId !== b?.targetId ||
      a?.title !== b?.title ||
      a?.km !== b?.km ||
      a?.description !== b?.description ||
      a?.date !== b?.date ||
      a?.updatedAt !== b?.updatedAt
    ) {
      return false;
    }
  }
  return true;
}

export default function App() {
  const [stations, setStations] = useState([]);
  const [switches, setSwitches] = useState([]);
  const [logs, setLogs] = useState([]);
  
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);
  const toastTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  // Authentication State (Dual System: Public Monitoring vs. Admin Mode)
  const [isAdmin, setIsAdmin] = useState(() => {
    try {
      const saved = localStorage.getItem('laa_admin_auth');
      return Boolean(saved && JSON.parse(saved)?.role === 'ADMIN');
    } catch {
      return false;
    }
  });

  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isExportPdfOpen, setIsExportPdfOpen] = useState(false);

  // Isolated Monitoring-Only Work Type Filter & Left Sidebar State
  const [selectedWorkType, setSelectedWorkType] = useState(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isMobileWorkTypeOpen, setIsMobileWorkTypeOpen] = useState(false);
  const [focusedLocationRequest, setFocusedLocationRequest] = useState(null);
  const [activePopupLocationId, setActivePopupLocationId] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    setToastMessage({ message, type });
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      if (isMountedRef.current) setToastMessage(null);
    }, 4000);
  }, []);

  const syncLogsIfChanged = useCallback((nextLogs) => {
    if (!Array.isArray(nextLogs) || !isMountedRef.current) return;
    setLogs((prev) => (areLogListsEqual(prev, nextLogs) ? prev : nextLogs));
  }, []);

  const loadInitialData = useCallback(async () => {
    try {
      // Clear legacy client-side ID blacklist so DB resets/imports always sync 1:1
      try {
        localStorage.removeItem('laa_deleted_log_ids');
      } catch {}

      const [stationsRes, switchesRes, logsRes] = await Promise.all([
        api.getStations().catch(() => ({ data: [] })),
        api.getSwitches().catch(() => ({ data: [] })),
        api.getLogs(500).catch(() => ({ data: [] })),
      ]);

      if (!isMountedRef.current) return;
      if (stationsRes.data) setStations(stationsRes.data);
      if (switchesRes.data) setSwitches(switchesRes.data);
      if (Array.isArray(logsRes?.data)) syncLogsIfChanged(logsRes.data);
    } catch (err) {
      console.error('Error loading initial data:', err);
    }
  }, [syncLogsIfChanged]);

  useEffect(() => {
    isMountedRef.current = true;
    loadInitialData();
    const interval = setInterval(async () => {
      try {
        const logsRes = await api.getLogs(500);
        if (isMountedRef.current && Array.isArray(logsRes?.data)) {
          syncLogsIfChanged(logsRes.data);
        }
      } catch (err) {}
    }, 10000);
    return () => {
      isMountedRef.current = false;
      clearInterval(interval);
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
  }, [loadInitialData, syncLogsIfChanged]);

  // Admin Login & Logout
  const handleLoginSuccess = useCallback((adminData) => {
    setIsAdmin(true);
    showToast(`Selamat datang, ${adminData.name || 'Admin UPT 1.9'}. Mode Admin Aktif.`, 'success');
  }, [showToast]);

  const handleLogout = useCallback(() => {
    localStorage.removeItem('laa_admin_auth');
    setIsAdmin(false);
    showToast('Telah keluar dari Mode Admin. Beralih ke Mode Monitoring Pengguna.', 'success');
  }, [showToast]);

  // CRUD Log Handlers
  const handleAddLog = useCallback(async (logData) => {
    try {
      await api.createLog(logData);
      showToast('Catatan pekerjaan baru berhasil disimpan!', 'success');
      const logsRes = await api.getLogs(500);
      if (Array.isArray(logsRes?.data)) syncLogsIfChanged(logsRes.data);
    } catch (err) {
      showToast(err.message || 'Gagal menyimpan catatan pekerjaan', 'error');
      throw err;
    }
  }, [showToast, syncLogsIfChanged]);

  const handleUpdateLog = useCallback(async (id, logData) => {
    try {
      await api.updateLog(id, logData);
      showToast('Catatan pekerjaan berhasil diperbarui!', 'success');
      const logsRes = await api.getLogs(500);
      if (Array.isArray(logsRes?.data)) syncLogsIfChanged(logsRes.data);
    } catch (err) {
      showToast(err.message || 'Gagal memperbarui catatan pekerjaan', 'error');
      throw err;
    }
  }, [showToast, syncLogsIfChanged]);

  const handleDeleteLog = useCallback(async (id) => {
    const numId = Number(id);
    // 1. Optimistic instant removal from state
    setLogs((prev) => prev.filter((l) => Number(l.id) !== numId && String(l.id) !== String(id)));

    // 2. Call backend API & refresh from single source of truth
    try {
      await api.deleteLog(id);
      showToast('Catatan pekerjaan berhasil dihapus!', 'success');
      const logsRes = await api.getLogs(500);
      if (Array.isArray(logsRes?.data)) syncLogsIfChanged(logsRes.data);
    } catch (err) {
      showToast(err.message || 'Gagal menghapus catatan pekerjaan', 'error');
      const logsRes = await api.getLogs(500).catch(() => null);
      if (Array.isArray(logsRes?.data)) syncLogsIfChanged(logsRes.data);
    }
  }, [showToast, syncLogsIfChanged]);

  // Quick Open Add Log from Header or Line (Directly opens the input modal prefilled without showing history drawer)
  const handleOpenAddLog = useCallback((lineTarget) => {
    if (lineTarget) {
      setSelectedLocation({
        ...lineTarget,
        onlyForm: true,
        autoOpenForm: true,
      });
    } else {
      setSelectedLocation({
        code: '',
        title: 'Input Catatan Pekerjaan Baru',
        km: 'Lintas LAA 1.9',
        category: 'INPUT PEKERJAAN',
        onlyForm: true,
        autoOpenForm: true,
        isAllLogs: true,
      });
    }
  }, []);

  const handleOpenLogin = useCallback(() => setIsLoginModalOpen(true), []);
  const handleCloseLogin = useCallback(() => setIsLoginModalOpen(false), []);
  const handleOpenExportPdf = useCallback(() => setIsExportPdfOpen(true), []);
  const handleCloseExportPdf = useCallback(() => setIsExportPdfOpen(false), []);
  const handleOpenAllLogs = useCallback(() => setSelectedLocation(ALL_LOGS_LOCATION), []);
  const handleCloseLocation = useCallback(() => setSelectedLocation(null), []);
  const handleSelectLocation = useCallback((loc) => setSelectedLocation(loc), []);

  const handleSelectWorkType = useCallback((workType) => {
    setSelectedWorkType(workType || null);
  }, []);

  const handleClearWorkType = useCallback(() => {
    setSelectedWorkType(null);
  }, []);

  const handleToggleSidebarCollapse = useCallback(() => {
    setIsSidebarCollapsed((prev) => !prev);
  }, []);

  const handleOpenMobileWorkTypes = useCallback(() => {
    setIsMobileWorkTypeOpen(true);
  }, []);

  const handleCloseMobileWorkTypes = useCallback(() => {
    setIsMobileWorkTypeOpen(false);
  }, []);

  const handleSelectLocationFromSidebar = useCallback((line, workType) => {
    if (!line) return;
    setFocusedLocationRequest({
      line,
      workType: workType || null,
      seq: Date.now(),
    });
  }, []);

  const exportLinesWithLogs = useMemo(() => {
    return isExportPdfOpen ? computeLinesWithLogs(logs) : [];
  }, [isExportPdfOpen, logs]);

  return (
    <div className="h-[100dvh] md:h-auto md:min-h-screen bg-slate-100 text-slate-800 flex flex-col font-sans selection:bg-blue-600 selection:text-white overflow-hidden md:overflow-visible">
      
      {/* Toast Notification */}
      {toastMessage && (
        <div
          className={`fixed bottom-6 right-6 z-60 px-4 py-3 rounded-2xl shadow-xl flex items-center space-x-2.5 text-xs sm:text-sm font-bold backdrop-blur-md animate-in slide-in-from-bottom duration-200 border ${
            toastMessage.type === 'error'
              ? 'bg-rose-50 text-rose-800 border-rose-300'
              : 'bg-emerald-50 text-emerald-800 border-emerald-300'
          }`}
        >
          {toastMessage.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          )}
          <span>{toastMessage.message}</span>
        </div>
      )}

      {/* Header with Dual System (Monitoring vs. Admin) */}
      <Header
        totalLogsCount={logs.length}
        isAdmin={isAdmin}
        onOpenLogin={handleOpenLogin}
        onLogout={handleLogout}
        onOpenAddLog={handleOpenAddLog}
        onOpenExportPdf={handleOpenExportPdf}
        onOpenAllLogs={handleOpenAllLogs}
      />

      {/* Main 2-Column Monitoring Workspace: Left Table Sidebar + Right AutoCAD Map */}
      <main className="flex-1 min-h-0 max-w-[1720px] w-full mx-auto p-0 sm:px-6 sm:py-4 flex flex-col lg:flex-row lg:items-stretch gap-0 lg:gap-4 overflow-hidden md:overflow-visible">
        <WorkTypeSidebar
          logs={logs}
          selectedWorkType={selectedWorkType}
          activePopupLocationId={activePopupLocationId}
          onSelectWorkType={handleSelectWorkType}
          onSelectLocationRow={handleSelectLocationFromSidebar}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={handleToggleSidebarCollapse}
          mobileOpen={isMobileWorkTypeOpen}
          onCloseMobile={handleCloseMobileWorkTypes}
        />

        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <SchematicViewer
            logs={logs}
            selectedLocation={selectedLocation}
            onSelectLocation={handleSelectLocation}
            isAdmin={isAdmin}
            onOpenAddLog={handleOpenAddLog}
            totalLogsCount={logs.length}
            onOpenExportPdf={handleOpenExportPdf}
            onOpenAllLogs={handleOpenAllLogs}
            selectedWorkType={selectedWorkType}
            onClearWorkType={handleClearWorkType}
            focusedLocationRequest={focusedLocationRequest}
            onOpenMobileWorkTypes={handleOpenMobileWorkTypes}
            onActivePopupLocationChange={setActivePopupLocationId}
          />
        </div>
      </main>

      {/* Work History Drawer & Form (Read-only for public, Full CRUD for Admin) */}
      {selectedLocation && (
        <WorkHistoryPanel
          locationData={selectedLocation}
          logs={logs}
          isAdmin={isAdmin}
          onClose={handleCloseLocation}
          onAddLog={handleAddLog}
          onUpdateLog={handleUpdateLog}
          onDeleteLog={handleDeleteLog}
          onOpenLogin={handleOpenLogin}
        />
      )}

      {/* Admin Login Modal (Security: User 1.9, Password 191) */}
      <LoginModal
        isOpen={isLoginModalOpen}
        onClose={handleCloseLogin}
        onLoginSuccess={handleLoginSuccess}
      />

      {/* Ultra HD PDF & Print Export Modal */}
      <PdfExportModal
        isOpen={isExportPdfOpen}
        onClose={handleCloseExportPdf}
        linesWithLogs={exportLinesWithLogs}
      />

      {/* Minimalist White Footer (Disembunyikan di HP agar 100% full-screen pas tanpa scroll) */}
      <footer className="hidden md:block bg-white border-t border-slate-200 py-3.5 px-6 text-xs text-slate-500 mt-auto shrink-0 select-none">
        <div className="max-w-[1720px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1.5 text-center sm:text-left">
          <div>
            <strong className="text-slate-700 font-bold">UPT RESOR LAA 1.9 JATINEGARA</strong> — <span>Sistem Monitoring Riwayat Pekerjaan Lintas Jaringan LAA</span>
          </div>
          <div>
            <span>PT Kereta Api Indonesia (Persero) & Danantara Indonesia Sovereign Fund © {new Date().getFullYear()}</span>
          </div>
        </div>
      </footer>

    </div>
  );
}
