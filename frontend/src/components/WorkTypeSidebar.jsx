import React, { useState, useMemo, useCallback, memo } from 'react';
import {
  Search,
  X,
  Minus,
  PanelLeftOpen,
  ClipboardList,
  MapPin,
} from 'lucide-react';
import { ALL_TRACK_LINES, findBestLineForLog } from './SchematicViewer';
import { CategoryBadgeIcon, detectLogCategories } from './CategoryBeaconIcons';
import { resolveLogTime, resolveLogKilometer } from '../utils/workLogHelpers';

const TRACK_LINE_BY_ID = new Map();
const TRACK_LINE_ORDER = new Map();

ALL_TRACK_LINES.forEach((line, idx) => {
  if (!line?.id) return;
  if (!TRACK_LINE_BY_ID.has(line.id)) {
    TRACK_LINE_BY_ID.set(line.id, line);
    TRACK_LINE_ORDER.set(line.id, idx);
  }
});

const WorkTypeGroupBlock = memo(function WorkTypeGroupBlock({
  group,
  isSelected,
  activePopupLocationId,
  onToggleWorkType,
  onSelectLocationRow,
}) {
  return (
    <div
      data-worktype-group={group.actionType}
      className="border-b border-slate-200/80 last:border-b-0"
    >
      {/* Baris Judul Atas: JENIS PEKERJAAN (BOLD) */}
      <button
        type="button"
        data-worktype-header={group.actionType}
        data-worktype-active={isSelected ? 'true' : 'false'}
        onClick={() => onToggleWorkType(group.actionType)}
        title={`Klik untuk ${isSelected ? 'menampilkan semua' : `menyaring peta: ${group.actionType}`}`}
        className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer select-none border-b ${
          isSelected
            ? 'bg-[#2563EB] hover:bg-blue-700 text-white border-blue-700'
            : 'bg-slate-100 hover:bg-slate-200/85 text-slate-900 border-slate-200'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          {group.primaryCategory && (
            <span className="shrink-0">
              <CategoryBadgeIcon
                category={group.primaryCategory}
                size={19}
                monochromeWhite={isSelected}
              />
            </span>
          )}
          <span className="text-[11px] font-black uppercase tracking-tight leading-snug break-words">
            {group.actionType}
          </span>
        </div>

        <span
          data-worktype-count={group.locations.length}
          className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-extrabold font-mono leading-none ${
            isSelected
              ? 'bg-white text-blue-700 shadow-2xs'
              : 'bg-white text-slate-700 border border-slate-300/80 shadow-2xs'
          }`}
        >
          {group.locations.length}
        </span>
      </button>

      {/* Daftar Lokasi Unik di Bawah Setiap Jenis Pekerjaan */}
      <div className={isSelected ? 'bg-[#EFF6FF]' : 'bg-white'}>
        {group.locations.map((loc) => {
          const isPopupFocused = activePopupLocationId && loc.line?.id === activePopupLocationId;
          return (
            <button
              key={`${group.actionType}::${loc.locationKey}`}
              type="button"
              data-worktype-location={loc.line?.id || loc.locationKey}
              onClick={() => onSelectLocationRow(loc.line, group.actionType)}
              title={`Lihat detail pekerjaan pada ${loc.label}`}
              className={`w-full text-left px-3 py-1.5 border-b border-slate-100 last:border-b-0 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                isPopupFocused
                  ? 'bg-blue-100/90 text-blue-900 font-bold'
                  : isSelected
                  ? 'bg-[#EFF6FF] hover:bg-blue-100/75 text-slate-900'
                  : 'bg-white hover:bg-slate-50 text-slate-800'
              }`}
            >
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor: loc.line?.color || '#64748b',
                  }}
                />
                <span className="text-[11px] font-semibold leading-snug truncate">
                  {loc.label}
                </span>
              </div>

              {loc.count > 1 && (
                <span
                  className={`shrink-0 px-1.5 py-0.5 rounded text-[9.5px] font-bold leading-none ${
                    isSelected
                      ? 'bg-blue-200/80 text-blue-800 border border-blue-300/60'
                      : 'bg-slate-100 text-slate-600 border border-slate-200'
                  }`}
                  title={`${loc.count} kali tercatat (${loc.yearsLabel || ''})`}
                >
                  {loc.yearsLabel || `${loc.count}×`}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
});

const WorkTypeSidebar = memo(function WorkTypeSidebar({
  logs = [],
  selectedWorkType = null,
  activePopupLocationId = null,
  onSelectWorkType,
  onSelectLocationRow,
  isCollapsed = false,
  onToggleCollapse,
  mobileOpen = false,
  onCloseMobile,
}) {
  const [searchQuery, setSearchQuery] = useState('');

  // Pengelompokan dinamis dari state log Neon aktif -> 1 baris lokasi unik per radar peta
  const workTypeGroups = useMemo(() => {
    if (!Array.isArray(logs) || logs.length === 0) return [];

    const groupMap = new Map();

    logs.forEach((log) => {
      if (!log) return;
      const actionType = String(log.actionType || 'PEKERJAAN PEMELIHARAAN')
        .trim()
        .replace(/_/g, ' ')
        .toUpperCase();
      if (!actionType) return;

      const matchedLine =
        (log.targetId && TRACK_LINE_BY_ID.get(log.targetId)) ||
        findBestLineForLog(log, ALL_TRACK_LINES);

      const fallbackCode = String(log.targetCode || '').trim();
      const locationKey =
        matchedLine?.id ||
        String(log.targetId || fallbackCode || '').trim().toLowerCase();
      if (!locationKey) return;

      const label = matchedLine?.title || matchedLine?.code || fallbackCode || '-';
      const km = resolveLogKilometer(log, matchedLine);
      const { tahun } = resolveLogTime(log);

      if (!groupMap.has(actionType)) {
        const categories = detectLogCategories({
          actionType,
          description: '',
        });
        groupMap.set(actionType, {
          actionType,
          primaryCategory: categories[0] || null,
          totalLogs: 0,
          locationsMap: new Map(),
        });
      }

      const group = groupMap.get(actionType);
      group.totalLogs += 1;

      if (!group.locationsMap.has(locationKey)) {
        const fallbackLine =
          matchedLine ||
          {
            id: log.targetId || locationKey,
            code: fallbackCode || label,
            title: label,
            km,
            color: '#2563eb',
          };

        group.locationsMap.set(locationKey, {
          locationKey,
          label,
          km,
          line: fallbackLine,
          orderIndex: TRACK_LINE_ORDER.has(fallbackLine.id)
            ? TRACK_LINE_ORDER.get(fallbackLine.id)
            : 999999,
          count: 0,
          years: new Set(),
        });
      }

      const locEntry = group.locationsMap.get(locationKey);
      locEntry.count += 1;
      if (tahun) locEntry.years.add(tahun);
    });

    const groups = [];
    groupMap.forEach((g) => {
      const locations = Array.from(g.locationsMap.values())
        .map((loc) => {
          const sortedYears = Array.from(loc.years).sort();
          const yearsLabel =
            sortedYears.length > 0 && sortedYears.length <= 2
              ? sortedYears.join(', ')
              : `${loc.count}×`;
          return {
            locationKey: loc.locationKey,
            label: loc.label,
            km: loc.km,
            line: loc.line,
            orderIndex: loc.orderIndex,
            count: loc.count,
            yearsLabel,
          };
        })
        .sort((a, b) => {
          if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex;
          return a.label.localeCompare(b.label, 'id-ID', { numeric: true });
        });

      groups.push({
        actionType: g.actionType,
        primaryCategory: g.primaryCategory,
        totalLogs: g.totalLogs,
        locations,
      });
    });

    groups.sort((a, b) => {
      if (b.locations.length !== a.locations.length) {
        return b.locations.length - a.locations.length;
      }
      if (b.totalLogs !== a.totalLogs) {
        return b.totalLogs - a.totalLogs;
      }
      return a.actionType.localeCompare(b.actionType, 'id-ID');
    });

    return groups;
  }, [logs]);

  // Real-time dual search: cocok nama jenis pekerjaan ATAU nama lokasi
  const filteredGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return workTypeGroups;

    const results = [];
    for (const group of workTypeGroups) {
      if (group.actionType.toLowerCase().includes(q)) {
        results.push(group);
        continue;
      }
      const matchingLocations = group.locations.filter(
        (loc) =>
          loc.label.toLowerCase().includes(q) ||
          (loc.km && loc.km.toLowerCase().includes(q))
      );
      if (matchingLocations.length > 0) {
        results.push({
          ...group,
          locations: matchingLocations,
        });
      }
    }
    return results;
  }, [workTypeGroups, searchQuery]);

  const handleToggleWorkType = useCallback(
    (workType) => {
      if (!onSelectWorkType) return;
      onSelectWorkType(selectedWorkType === workType ? null : workType);
    },
    [onSelectWorkType, selectedWorkType]
  );

  const handleLocationClick = useCallback(
    (line, workType) => {
      if (onSelectLocationRow) {
        onSelectLocationRow(line, workType);
      }
      if (onCloseMobile) {
        onCloseMobile();
      }
    },
    [onSelectLocationRow, onCloseMobile]
  );

  const panelBody = (isMobileDrawer = false) => (
    <div
      data-worktype-sidebar="true"
      className="bg-white border border-slate-200 rounded-xl sm:rounded-2xl shadow-sm lg:shadow-lg flex flex-col overflow-hidden w-full h-full"
    >
      {/* Header Panel */}
      <div className="px-3 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <ClipboardList className="w-3.5 h-3.5 text-blue-600 shrink-0" />
          <h2 className="text-[11px] font-black text-slate-900 uppercase tracking-wide truncate">
            DAFTAR JENIS PEKERJAAN &amp; LOKASI
          </h2>
        </div>

        <button
          type="button"
          data-collapse-worktype-btn="true"
          onClick={isMobileDrawer ? onCloseMobile : onToggleCollapse}
          className="w-6 h-6 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 flex items-center justify-center transition cursor-pointer shrink-0"
          title={isMobileDrawer ? 'Tutup Daftar' : 'Lipat Panel Daftar Pekerjaan'}
          aria-label={isMobileDrawer ? 'Tutup Daftar' : 'Lipat Panel'}
        >
          {isMobileDrawer ? <X className="w-3.5 h-3.5" /> : <Minus className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Kotak Pencarian Real-Time */}
      <div className="px-2.5 py-2 bg-slate-50/80 border-b border-slate-200 shrink-0">
        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari pekerjaan atau lokasi..."
            data-worktype-search="true"
            className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-200 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 rounded-lg text-slate-800 placeholder:text-slate-400 outline-none transition"
          />
          {searchQuery && (
            <button
              type="button"
              data-clear-worktype-search="true"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 p-0.5 rounded-full text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition cursor-pointer"
              title="Hapus Pencarian"
              aria-label="Hapus Pencarian"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="mt-1.5 flex items-center justify-between text-[10px] font-semibold text-slate-500 px-0.5">
          <span>{workTypeGroups.length} Jenis Pekerjaan</span>
          {selectedWorkType ? (
            <button
              type="button"
              onClick={() => onSelectWorkType && onSelectWorkType(null)}
              className="text-blue-600 hover:text-blue-800 font-bold cursor-pointer"
            >
              Reset Filter
            </button>
          ) : (
            <span className="flex items-center gap-1 text-slate-400">
              <MapPin className="w-2.5 h-2.5" />
              Klik judul untuk filter
            </span>
          )}
        </div>
      </div>

      {/* Daftar Terkelompok Scrollable Vertikal */}
      <div
        data-worktype-scroll="true"
        className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden bg-white"
      >
        {filteredGroups.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-slate-500 font-medium">
            Tidak ada jenis pekerjaan atau lokasi yang cocok.
          </div>
        ) : (
          filteredGroups.map((group) => (
            <WorkTypeGroupBlock
              key={group.actionType}
              group={group}
              isSelected={selectedWorkType === group.actionType}
              activePopupLocationId={activePopupLocationId}
              onToggleWorkType={handleToggleWorkType}
              onSelectLocationRow={handleLocationClick}
            />
          ))
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop (>= lg): Left Column Card Aligned Seamlessly With Map */}
      {isCollapsed ? (
        <div className="hidden lg:flex shrink-0 items-start pt-1">
          <button
            type="button"
            data-expand-worktype-btn="true"
            onClick={onToggleCollapse}
            className="bg-white hover:bg-blue-50 border border-slate-200 hover:border-blue-300 text-slate-700 hover:text-blue-700 rounded-xl px-2.5 py-2.5 shadow-sm flex flex-col items-center gap-2 transition cursor-pointer group"
            title="Tampilkan Panel Daftar Jenis Pekerjaan & Lokasi"
          >
            <PanelLeftOpen className="w-4 h-4 text-blue-600 group-hover:scale-110 transition-transform" />
            <span
              className="text-[10px] font-black uppercase tracking-wider text-slate-700 group-hover:text-blue-700"
              style={{ writingMode: 'vertical-rl' }}
            >
              Jenis Pekerjaan ({workTypeGroups.length})
            </span>
          </button>
        </div>
      ) : (
        <aside className="hidden lg:block w-[310px] xl:w-[330px] shrink-0 lg:self-stretch relative">
          <div className="lg:absolute lg:inset-0 flex flex-col">
            {panelBody(false)}
          </div>
        </aside>
      )}

      {/* Mobile & Tablet (< lg): Clean Collapsible Slide-Over Drawer */}
      {mobileOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 w-[86vw] max-w-[340px] h-full p-2 bg-slate-100 shadow-2xl flex flex-col animate-in slide-in-from-left duration-200">
            {panelBody(true)}
          </div>
        </div>
      )}
    </>
  );
});

export default WorkTypeSidebar;
