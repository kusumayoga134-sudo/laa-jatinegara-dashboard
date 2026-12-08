import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  FileText,
  Printer,
  Download,
  Image as ImageIcon,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  CheckCircle2,
  Sparkles,
  Info,
  Loader2,
  GripVertical,
  Check,
  Calendar,
  AlertCircle,
  Layers,
} from 'lucide-react';
import {
  VIRTUAL_CANVAS,
  computeCalloutLayout,
  getElbowSvgPath,
  getCleanLogDetails,
  extractAvailableYearsSummary,
  filterLinesWithLogsByYear,
  downloadMapPdf,
  downloadMapPng,
  printMapWindow,
} from '../utils/pdfExportEngine';
import { CategoryBadgeIcon, detectLogCategories } from './CategoryBeaconIcons';

export default function PdfExportModal({
  isOpen,
  onClose,
  linesWithLogs = [],
}) {
  const { CANVAS_W, CANVAS_H } = VIRTUAL_CANVAS;

  const [paperSize, setPaperSize] = useState('NATIVE'); // 'NATIVE' | 'A3' | 'A4'
  const [showCallouts, setShowCallouts] = useState(true);
  const [showRadar, setShowRadar] = useState(true);

  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(null); // { currentPage, totalPages, year }
  const [exportSuccessMsg, setExportSuccessMsg] = useState(null);

  // Extract unique years sorted ascending dynamically from active DB data
  const yearSummaryList = useMemo(
    () => extractAvailableYearsSummary(linesWithLogs),
    [linesWithLogs]
  );

  // Selected years for export/preview (default: all available years selected on open)
  const [selectedYears, setSelectedYears] = useState([]);
  const [activeYear, setActiveYear] = useState(null);
  const hasInitializedYearsRef = useRef(false);

  // Independent per-year manual drag overrides: { [year]: { [cardId]: { x, y } } }
  const [positionsByYear, setPositionsByYear] = useState({});
  const [draggingCard, setDraggingCard] = useState(null); // { year, id }
  const cardDragRef = useRef(null);
  const pagePaperRefs = useRef({});
  const pageBlockRefs = useRef({});

  // Preview Stage Zoom (100% - 1500%) & Scroll Container Measurements
  const [previewZoom, setPreviewZoom] = useState(1);
  const [isPanningScroll, setIsPanningScroll] = useState(false);
  const panStartRef = useRef({ x: 0, y: 0, scrollLeft: 0, scrollTop: 0 });
  const previewContainerRef = useRef(null);
  const [containerDim, setContainerDim] = useState({ width: 1120, height: 680 });
  const pinchRef = useRef({ distance: 0, initialZoom: 1 });

  // Reset & initialize default all-years selection whenever modal opens
  useEffect(() => {
    if (!isOpen) {
      hasInitializedYearsRef.current = false;
      setExportProgress(null);
      return;
    }

    const allYears = yearSummaryList.map((y) => y.year);
    if (!hasInitializedYearsRef.current && allYears.length > 0) {
      setSelectedYears(allYears);
      setActiveYear(allYears[0]);
      hasInitializedYearsRef.current = true;
    } else if (hasInitializedYearsRef.current) {
      // Keep only valid years still present in DB
      setSelectedYears((prev) => prev.filter((y) => allYears.includes(y)));
    }
  }, [isOpen, yearSummaryList]);

  // Ensure chronological ascending order of selected years at all times
  const selectedYearsSorted = useMemo(() => {
    const orderMap = new Map(yearSummaryList.map((item, idx) => [item.year, idx]));
    return [...selectedYears]
      .filter((y) => orderMap.has(y))
      .sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0));
  }, [selectedYears, yearSummaryList]);

  // Ensure activeYear always points to a valid selected year
  useEffect(() => {
    if (selectedYearsSorted.length === 0) {
      setActiveYear(null);
    } else if (!activeYear || !selectedYearsSorted.includes(activeYear)) {
      setActiveYear(selectedYearsSorted[0]);
    }
  }, [selectedYearsSorted, activeYear]);

  // Measure right preview viewport dimensions for responsive fit-to-width scale
  useEffect(() => {
    if (!isOpen) return;
    const updateDim = () => {
      if (previewContainerRef.current) {
        const { clientWidth, clientHeight } = previewContainerRef.current;
        if (clientWidth > 100 && clientHeight > 100) {
          setContainerDim({ width: clientWidth, height: clientHeight });
        }
      }
    };
    updateDim();
    const timer = setTimeout(updateDim, 60);
    window.addEventListener('resize', updateDim);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', updateDim);
    };
  }, [isOpen]);

  // Fit scale: comfortably fits a 3275 x 1835 CAD page inside the right preview stage
  const fitScale = useMemo(() => {
    const padW = Math.max(240, containerDim.width - 48);
    const padH = Math.max(200, containerDim.height - 90);
    return Math.min(padW / CANVAS_W, padH / CANVAS_H);
  }, [containerDim, CANVAS_W, CANVAS_H]);

  const currentScale = fitScale * previewZoom;

  // Compute independent per-year data + non-colliding callout layouts
  const pagesData = useMemo(() => {
    const totalPages = selectedYearsSorted.length;
    return selectedYearsSorted.map((year, idx) => {
      const yearLines = filterLinesWithLogsByYear(linesWithLogs, year);
      const customPositions = positionsByYear[year] || {};
      const cards = computeCalloutLayout({
        linesWithLogs: yearLines,
        customPositions,
      });
      const totalJobs = yearLines.reduce((sum, item) => sum + item.logs.length, 0);

      return {
        year,
        pageIndex: idx + 1,
        totalPages,
        yearLines,
        cards,
        locationCount: yearLines.length,
        totalJobs,
        customCount: Object.keys(customPositions).length,
      };
    });
  }, [selectedYearsSorted, linesWithLogs, positionsByYear]);

  const activePage = useMemo(
    () => pagesData.find((p) => p.year === activeYear) || pagesData[0] || null,
    [pagesData, activeYear]
  );

  // Badge status label
  const selectionStatusBadge = useMemo(() => {
    const n = selectedYearsSorted.length;
    if (n === 0) return '0 Tahun Dipilih';
    if (n === 1) return `1 Halaman PDF (Tahun ${selectedYearsSorted[0]})`;
    return `${n} Halaman PDF (Urut: ${selectedYearsSorted[0]} → ${selectedYearsSorted[n - 1]})`;
  }, [selectedYearsSorted]);

  // Year toggle handlers
  const handleToggleYear = (year) => {
    setSelectedYears((prev) => {
      if (prev.includes(year)) {
        return prev.filter((y) => y !== year);
      }
      return [...prev, year];
    });
  };

  const handleSelectAllYears = () => {
    const allYears = yearSummaryList.map((y) => y.year);
    setSelectedYears(allYears);
    if (allYears.length > 0 && !allYears.includes(activeYear)) {
      setActiveYear(allYears[0]);
    }
  };

  // Scroll right preview canvas directly to clicked sidebar page
  const handleFocusYearPage = useCallback((year) => {
    setActiveYear(year);
    const el = pageBlockRefs.current[year];
    if (el && previewContainerRef.current) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, []);

  // Automatically highlight the page currently closest to the preview viewport center
  const handlePreviewScroll = useCallback(() => {
    const container = previewContainerRef.current;
    if (!container || pagesData.length === 0) return;

    const cRect = container.getBoundingClientRect();
    const targetY = cRect.top + cRect.height * 0.35;
    let closestYear = null;
    let bestDist = Infinity;

    for (const page of pagesData) {
      const el = pageBlockRefs.current[page.year];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midY = rect.top + rect.height / 2;
      const dist = Math.abs(midY - targetY);
      if (dist < bestDist) {
        bestDist = dist;
        closestYear = page.year;
      }
    }

    if (closestYear && closestYear !== activeYear) {
      setActiveYear(closestYear);
    }
  }, [pagesData, activeYear]);

  // Minimum & Maximum Preview Zoom (100% - 1500%)
  const MIN_PREVIEW_ZOOM = 1.0;
  const MAX_PREVIEW_ZOOM = 15.0;

  // Ctrl+Wheel Zoom (plain Wheel scrolls vertical pages naturally!)
  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container || !isOpen) return;

    const handleWheel = (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const zoomDelta =
        e.deltaY < 0
          ? previewZoom >= 3.0
            ? 0.5
            : 0.2
          : previewZoom > 3.0
          ? -0.5
          : -0.2;

      setPreviewZoom((prevZoom) => {
        const nextZoom = Math.min(Math.max(prevZoom + zoomDelta, MIN_PREVIEW_ZOOM), MAX_PREVIEW_ZOOM);
        return parseFloat(nextZoom.toFixed(2));
      });
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [isOpen, previewZoom]);

  const handleZoomIn = () =>
    setPreviewZoom((z) => {
      const step = z >= 4.0 ? 1.0 : z >= 2.0 ? 0.5 : 0.25;
      return Math.min(parseFloat((z + step).toFixed(2)), MAX_PREVIEW_ZOOM);
    });

  const handleZoomOut = () =>
    setPreviewZoom((z) => {
      const step = z > 4.0 ? 1.0 : z > 2.0 ? 0.5 : 0.25;
      return Math.max(parseFloat((z - step).toFixed(2)), MIN_PREVIEW_ZOOM);
    });

  const handleResetZoom = () => {
    setPreviewZoom(1);
    if (previewContainerRef.current) {
      previewContainerRef.current.scrollTo({ left: 0, behavior: 'smooth' });
    }
  };

  // Reset manual callout positions ONLY for targetYear (default activeYear)
  const handleResetCalloutsForYear = (targetYear = activeYear) => {
    if (!targetYear) return;
    setPositionsByYear((prev) => {
      if (!prev[targetYear]) return prev;
      const next = { ...prev };
      delete next[targetYear];
      return next;
    });
  };

  // ========================================================
  // UNIFIED POINTER EVENTS CALLOUT DRAG-AND-DROP (PER-YEAR ISOLATED)
  // ========================================================
  const handleCardPointerDown = (e, card, pageYear) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    setActiveYear(pageYear);

    const rect = pagePaperRefs.current[pageYear]?.getBoundingClientRect();
    const actualScale = rect && rect.width > 0 ? rect.width / CANVAS_W : currentScale;

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}

    cardDragRef.current = {
      cardYear: pageYear,
      cardId: card.id,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCardX: card.x,
      startCardY: card.y,
      cardW: card.w || VIRTUAL_CANVAS.CARD_W,
      cardH: card.h || VIRTUAL_CANVAS.CARD_H,
      actualScale: actualScale > 0 ? actualScale : 1,
      targetElement: target,
    };

    setDraggingCard({ year: pageYear, id: card.id });
  };

  useEffect(() => {
    if (!draggingCard) return;

    const stopDragging = () => {
      const drag = cardDragRef.current;
      if (drag?.targetElement && drag.pointerId !== undefined) {
        try {
          drag.targetElement.releasePointerCapture(drag.pointerId);
        } catch {}
      }
      cardDragRef.current = null;
      setDraggingCard(null);
    };

    const handlePointerMove = (e) => {
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        stopDragging();
        return;
      }

      const drag = cardDragRef.current;
      if (!drag) return;
      e.preventDefault();

      const deltaX = (e.clientX - drag.startClientX) / drag.actualScale;
      const deltaY = (e.clientY - drag.startClientY) / drag.actualScale;

      const nextX = Math.max(0, Math.min(CANVAS_W - drag.cardW, Math.round(drag.startCardX + deltaX)));
      const nextY = Math.max(0, Math.min(CANVAS_H - drag.cardH, Math.round(drag.startCardY + deltaY)));

      setPositionsByYear((prev) => ({
        ...prev,
        [drag.cardYear]: {
          ...(prev[drag.cardYear] || {}),
          [drag.cardId]: { x: nextX, y: nextY },
        },
      }));
    };

    const handlePointerUp = () => stopDragging();
    const handlePointerCancel = () => stopDragging();
    const handleWindowBlur = () => stopDragging();

    window.addEventListener('pointermove', handlePointerMove, { passive: false });
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerCancel);
    window.addEventListener('blur', handleWindowBlur);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerCancel);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [draggingCard, CANVAS_W, CANVAS_H]);

  // Panning stage by dragging background when zoomed in
  const handleStageMouseDown = (e) => {
    if (e.button !== 0 || previewZoom <= 1) return;
    if (e.target.closest('[data-callout-card]') || e.target.closest('button')) return;
    const container = previewContainerRef.current;
    if (!container) return;
    setIsPanningScroll(true);
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: container.scrollLeft,
      scrollTop: container.scrollTop,
    };
  };

  const handleStageMouseMove = (e) => {
    if (!isPanningScroll || !previewContainerRef.current) return;
    const dx = e.clientX - panStartRef.current.x;
    const dy = e.clientY - panStartRef.current.y;
    previewContainerRef.current.scrollLeft = panStartRef.current.scrollLeft - dx;
    previewContainerRef.current.scrollTop = panStartRef.current.scrollTop - dy;
  };

  const handleStageMouseUp = () => {
    if (isPanningScroll) setIsPanningScroll(false);
  };

  useEffect(() => {
    if (!isPanningScroll) return;
    const onWinUp = () => setIsPanningScroll(false);
    window.addEventListener('mouseup', onWinUp);
    return () => window.removeEventListener('mouseup', onWinUp);
  }, [isPanningScroll]);

  // Two-finger pinch zoom on touch devices
  const handleTouchStart = (e) => {
    if (e.touches.length === 2) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchRef.current = { distance: dist, initialZoom: previewZoom };
    }
  };

  const handleTouchMove = (e) => {
    if (draggingCard) return;
    if (e.touches.length === 2 && pinchRef.current.distance > 0) {
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      const nextZoom = Math.min(
        Math.max(pinchRef.current.initialZoom * (dist / pinchRef.current.distance), MIN_PREVIEW_ZOOM),
        MAX_PREVIEW_ZOOM
      );
      setPreviewZoom(parseFloat(nextZoom.toFixed(2)));
    }
  };

  const handleTouchEnd = () => {
    pinchRef.current = { distance: 0, initialZoom: 1 };
  };

  // Export Multi-Page PDF Handler
  const handleDownloadPdf = async () => {
    if (pagesData.length === 0) return;
    setIsExporting(true);
    setExportProgress({
      currentPage: 1,
      totalPages: pagesData.length,
      year: pagesData[0].year,
    });

    try {
      const filename = await downloadMapPdf({
        pages: pagesData.map((p) => ({
          year: p.year,
          linesWithLogs: p.yearLines,
          customCardPositions: positionsByYear[p.year] || {},
          locationCount: p.locationCount,
          jobCount: p.totalJobs,
        })),
        showCallouts,
        showRadar,
        paperSize,
        quality: 0.96,
        onProgress: (prog) => setExportProgress(prog),
      });
      setExportSuccessMsg(
        `PDF ${pagesData.length} halaman berhasil diunduh: ${filename}`
      );
      setTimeout(() => setExportSuccessMsg(null), 5000);
    } catch (err) {
      alert('Gagal mengekspor PDF: ' + err.message);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  // Multi-Page Print Handler
  const handlePrintPdf = async () => {
    if (pagesData.length === 0) return;
    setIsExporting(true);
    setExportProgress({
      currentPage: 1,
      totalPages: pagesData.length,
      year: pagesData[0].year,
    });

    try {
      await printMapWindow({
        pages: pagesData.map((p) => ({
          year: p.year,
          linesWithLogs: p.yearLines,
          customCardPositions: positionsByYear[p.year] || {},
          locationCount: p.locationCount,
          jobCount: p.totalJobs,
        })),
        showCallouts,
        showRadar,
        onProgress: (prog) => setExportProgress(prog),
      });
    } catch (err) {
      alert('Gagal mencetak dokumen: ' + err.message);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  // Export Active Year PNG HD Handler
  const handleDownloadPng = async (targetPage = activePage) => {
    if (!targetPage) return;
    setIsExporting(true);
    setExportProgress({
      currentPage: targetPage.pageIndex,
      totalPages: targetPage.totalPages,
      year: targetPage.year,
    });

    try {
      const filename = await downloadMapPng({
        linesWithLogs: targetPage.yearLines,
        showCallouts,
        showRadar,
        customCardPositions: positionsByYear[targetPage.year] || {},
        yearMeta: {
          year: targetPage.year,
          pageIndex: targetPage.pageIndex,
          totalPages: targetPage.totalPages,
          locationCount: targetPage.locationCount,
          jobCount: targetPage.totalJobs,
        },
      });
      setExportSuccessMsg(
        `Gambar Ultra HD Tahun ${targetPage.year} berhasil diunduh: ${filename}`
      );
      setTimeout(() => setExportSuccessMsg(null), 5000);
    } catch (err) {
      alert('Gagal mengekspor PNG: ' + err.message);
    } finally {
      setIsExporting(false);
      setExportProgress(null);
    }
  };

  if (!isOpen) return null;

  const noYearSelected = selectedYearsSorted.length === 0;
  const allYearsSelected =
    yearSummaryList.length > 0 && selectedYearsSorted.length === yearSummaryList.length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-1.5 sm:p-3 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200">
      <div className="bg-slate-900 border border-slate-700/80 rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col w-full max-w-[1620px] h-[96vh] max-h-[1000px] overflow-hidden text-slate-100">

        {/* ========================================================
            MODAL HEADER BAR
            ======================================================== */}
        <div className="px-3 sm:px-5 py-2.5 bg-slate-900/95 border-b border-slate-800 flex items-center justify-between shrink-0 gap-2">
          <div className="flex items-center space-x-2 sm:space-x-3 min-w-0">
            <div className="p-1.5 sm:p-2 bg-red-500/10 border border-red-500/20 text-red-400 rounded-lg sm:rounded-xl shrink-0 shadow-xs">
              <FileText className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <h2 className="text-xs sm:text-sm md:text-base font-black text-white tracking-tight truncate">
                  PREVIEW & EXPORT PDF — PETA WILAYAH UPT RESOR LAA 1.9 JATINEGARA
                </h2>
                <span className="hidden md:inline-flex items-center gap-1 text-[10px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 shrink-0">
                  <Sparkles className="w-2.5 h-2.5" /> Ultra HD 600 DPI
                </span>
              </div>
              <p className="hidden sm:block text-[11px] text-slate-400 mt-0.5 truncate">
                Export Multi-Halaman Kronologis (1 Halaman = 1 Tahun) • Peta Dasar Utuh 100% + Kotak Keterangan & Callout Independen
              </p>
            </div>
          </div>

          {/* Header Quick Actions */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              onClick={handlePrintPdf}
              disabled={isExporting || noYearSelected}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
              title="Cetak seluruh halaman tahun terpilih via Browser Print"
            >
              <Printer className="w-3.5 h-3.5 text-blue-400" />
              <span>Cetak</span>
            </button>

            <button
              onClick={() => handleDownloadPng(activePage)}
              disabled={isExporting || !activePage}
              className="hidden lg:flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-xs font-bold transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
              title={
                activePage
                  ? `Download PNG Ultra HD 600 DPI untuk Tahun ${activePage.year}`
                  : 'Pilih minimal 1 tahun terlebih dahulu'
              }
            >
              <ImageIcon className="w-3.5 h-3.5 text-purple-400" />
              <span>PNG HD ({activePage ? activePage.year : '-'})</span>
            </button>

            <button
              onClick={handleDownloadPdf}
              disabled={isExporting || noYearSelected}
              data-export-pdf-header-btn="true"
              className="hidden sm:flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-extrabold text-xs shadow-md shadow-red-900/30 transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
              title={
                noYearSelected
                  ? 'Pilih minimal 1 tahun terlebih dahulu untuk export PDF'
                  : `Download PDF Ultra HD berisi ${selectedYearsSorted.length} halaman kronologis`
              }
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Memproses...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>Download PDF ({selectedYearsSorted.length} Hal)</span>
                </>
              )}
            </button>

            <button
              onClick={onClose}
              className="p-1 sm:p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-lg sm:rounded-xl transition cursor-pointer ml-0.5"
              title="Tutup Modal"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* ========================================================
            BAR MENU PILIH TAHUN CETAK (MULTI-SELECT CHECKBOX PILLS)
            ======================================================== */}
        <div
          data-year-filter-bar="true"
          className="px-3 sm:px-5 py-2 bg-slate-900/80 border-b border-slate-800/90 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0"
        >
          <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-[10.5px] sm:text-[11px] font-black uppercase tracking-wider text-slate-300 mr-1">
              <Calendar className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>PILIH TAHUN CETAK:</span>
            </span>

            {yearSummaryList.map((item) => {
              const isChecked = selectedYearsSorted.includes(item.year);
              return (
                <button
                  key={item.year}
                  type="button"
                  data-year-pill={item.year}
                  aria-pressed={isChecked}
                  onClick={() => handleToggleYear(item.year)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] sm:text-xs font-bold border transition cursor-pointer select-none active:scale-95 ${
                    isChecked
                      ? 'bg-blue-600/20 text-blue-200 border-blue-500/70 shadow-xs hover:bg-blue-600/30'
                      : 'bg-slate-800/70 text-slate-400 border-slate-700 hover:text-slate-200 hover:border-slate-600'
                  }`}
                >
                  <span
                    className={`w-3.5 h-3.5 rounded-full flex items-center justify-center shrink-0 ${
                      isChecked
                        ? 'bg-blue-500 text-white'
                        : 'border border-slate-500 bg-slate-900/70'
                    }`}
                  >
                    {isChecked && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                  </span>
                  <span>
                    {item.year} ({item.totalJobs})
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              onClick={handleSelectAllYears}
              disabled={allYearsSelected || yearSummaryList.length === 0}
              data-select-all-years="true"
              className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] font-bold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
            >
              Pilih Semua
            </button>
          </div>

          {/* Dynamic Page Count & Chronological Order Status Badge */}
          <div className="flex items-center gap-2 shrink-0">
            <span
              data-page-order-badge="true"
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-extrabold border ${
                noYearSelected
                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                  : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span>{selectionStatusBadge}</span>
            </span>
          </div>
        </div>

        {/* ========================================================
            EXPORT PROGRESS / SUCCESS BANNERS
            ======================================================== */}
        {exportProgress && (
          <div className="bg-blue-950/90 border-b border-blue-800/80 px-3 sm:px-5 py-1.5 text-[11px] sm:text-xs text-blue-200 font-bold flex items-center justify-between gap-3 shrink-0">
            <span className="flex items-center gap-2 truncate">
              <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin shrink-0" />
              <span>
                Menyusun PDF: Halaman {exportProgress.currentPage} dari {exportProgress.totalPages} (Tahun {exportProgress.year})...
              </span>
            </span>
            <div className="w-28 sm:w-44 h-1.5 bg-slate-800 rounded-full overflow-hidden shrink-0">
              <div
                className="h-full bg-blue-500 transition-all duration-200"
                style={{
                  width: `${Math.round(
                    (exportProgress.currentPage / Math.max(1, exportProgress.totalPages)) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        )}

        {exportSuccessMsg && (
          <div className="bg-emerald-950/80 border-b border-emerald-800/80 px-3 sm:px-5 py-1.5 text-[11px] sm:text-xs text-emerald-300 font-bold flex items-center justify-between animate-in slide-in-from-top-2 shrink-0">
            <span className="flex items-center gap-2 truncate">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span className="truncate">{exportSuccessMsg}</span>
            </span>
            <button
              onClick={() => setExportSuccessMsg(null)}
              className="text-emerald-400 hover:text-white shrink-0 ml-2"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* ========================================================
            SETTINGS & TOOLBAR STRIP (Options, Active-Year Reset, Paper, Zoom)
            ======================================================== */}
        <div className="px-3 sm:px-5 py-1.5 bg-slate-950/70 border-b border-slate-800/80 flex flex-col md:flex-row md:items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2.5 sm:gap-4 flex-wrap text-[11px] sm:text-xs">
            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showCallouts}
                onChange={(e) => setShowCallouts(e.target.checked)}
                className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded text-red-600 focus:ring-red-500 bg-slate-800 border-slate-700 cursor-pointer"
              />
              <span className="font-semibold text-slate-300 whitespace-nowrap">
                Callout Riwayat
              </span>
            </label>

            <label className="flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showRadar}
                onChange={(e) => setShowRadar(e.target.checked)}
                className="w-3.5 h-3.5 sm:w-4 sm:h-4 rounded text-red-600 focus:ring-red-500 bg-slate-800 border-slate-700 cursor-pointer"
              />
              <span className="font-semibold text-slate-300 whitespace-nowrap">
                Titik Radar
              </span>
            </label>

            {showCallouts && activePage && (
              <button
                onClick={() => handleResetCalloutsForYear(activePage.year)}
                disabled={activePage.customCount === 0}
                data-reset-active-year-btn="true"
                className="flex items-center gap-1 px-2.5 py-0.5 sm:py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 text-[10.5px] sm:text-[11px] font-bold transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                title={`Kembalikan tata letak auto-layout khusus halaman Tahun ${activePage.year}`}
              >
                <RotateCcw className="w-3 h-3 text-amber-400" />
                <span>Reset Posisi ({activePage.year})</span>
                {activePage.customCount > 0 && (
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse" />
                )}
              </button>
            )}
          </div>

          <div className="flex items-center justify-between md:justify-end gap-2 w-full md:w-auto">
            <div className="flex items-center gap-1.5 min-w-0 max-w-[62%] sm:max-w-none">
              <span className="text-slate-400 font-semibold text-[10.5px] sm:text-[11px] shrink-0">
                Kertas:
              </span>
              <select
                value={paperSize}
                onChange={(e) => setPaperSize(e.target.value)}
                className="bg-slate-800 border border-slate-700 text-slate-200 text-[10.5px] sm:text-xs font-bold rounded-lg px-2 py-1 focus:ring-1 focus:ring-red-500 outline-none cursor-pointer truncate max-w-full"
              >
                <option value="NATIVE">Format Asli CAD (3.275 × 1.835 px)</option>
                <option value="A3">A3 Landscape (Standar Gambar Teknik)</option>
                <option value="A4">A4 Landscape</option>
              </select>
            </div>

            <div className="flex items-center space-x-0.5 sm:space-x-1 bg-slate-800/80 rounded-xl p-0.5 sm:p-1 border border-slate-700/80 shrink-0">
              <button
                onClick={handleZoomOut}
                disabled={previewZoom <= MIN_PREVIEW_ZOOM}
                className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition disabled:opacity-40 cursor-pointer"
                title="Perkecil Preview"
              >
                <ZoomOut className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              </button>
              <span className="text-[10px] sm:text-[11px] font-mono font-bold px-1 text-slate-300 min-w-9 text-center">
                {Math.round(previewZoom * 100)}%
              </span>
              <button
                onClick={handleZoomIn}
                disabled={previewZoom >= MAX_PREVIEW_ZOOM}
                className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition disabled:opacity-40 cursor-pointer"
                title="Perbesar Preview (hingga 1500%)"
              >
                <ZoomIn className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              </button>
              <button
                onClick={handleResetZoom}
                className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
                title="Reset Zoom 100%"
              >
                <RotateCcw className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
              </button>
            </div>
          </div>
        </div>

        {/* ========================================================
            MAIN SPLIT BODY: LEFT SIDEBAR (URUTAN HALAMAN PDF) + RIGHT MULTI-PAGE PREVIEW
            ======================================================== */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">

          {/* LEFT SIDEBAR: URUTAN HALAMAN PDF */}
          <aside
            data-pdf-sidebar="true"
            className="w-full md:w-56 lg:w-64 bg-slate-900/95 border-b md:border-b-0 md:border-r border-slate-800 flex flex-col shrink-0 max-h-36 md:max-h-none overflow-hidden"
          >
            <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between shrink-0">
              <span className="text-[10.5px] font-black uppercase tracking-wider text-slate-300">
                URUTAN HALAMAN PDF
              </span>
              <span className="text-[10px] font-bold text-slate-400">
                {pagesData.length} Hal
              </span>
            </div>

            <div className="flex-1 overflow-x-auto md:overflow-x-hidden md:overflow-y-auto p-2 flex flex-row md:flex-col gap-2">
              {pagesData.length === 0 ? (
                <div className="text-[11px] text-slate-500 text-center py-4 px-2 w-full">
                  Belum ada tahun dipilih
                </div>
              ) : (
                pagesData.map((page) => {
                  const isActive = activePage?.year === page.year;
                  return (
                    <button
                      key={`thumb-${page.year}`}
                      type="button"
                      data-sidebar-page={page.year}
                      onClick={() => handleFocusYearPage(page.year)}
                      className={`group shrink-0 w-44 md:w-full text-left rounded-xl p-1.5 border transition cursor-pointer ${
                        isActive
                          ? 'bg-blue-950/40 border-blue-500 ring-2 ring-blue-500/30 shadow-md'
                          : 'bg-slate-800/60 border-slate-700/80 hover:border-slate-500 hover:bg-slate-800'
                      }`}
                    >
                      {/* Miniature Map + Dots + Callouts Thumbnail */}
                      <div className="relative w-full aspect-[3275/1835] bg-white rounded-md overflow-hidden border border-slate-600/60 mb-1.5 hidden md:block">
                        <img
                          src="/peta-laa-model5-hd.png?v=model5"
                          alt={`Thumbnail Tahun ${page.year}`}
                          className="w-full h-full object-contain pointer-events-none select-none"
                          draggable={false}
                        />
                        <svg
                          viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                          className="absolute inset-0 w-full h-full pointer-events-none"
                        >
                          {page.cards.map((card) => (
                            <g key={`mini-${page.year}-${card.id}`}>
                              <line
                                x1={card.startX}
                                y1={card.startY}
                                x2={card.radarX}
                                y2={card.radarY}
                                stroke="#dc2626"
                                strokeWidth="8"
                                opacity="0.7"
                              />
                              <circle
                                cx={card.radarX}
                                cy={card.radarY}
                                r="24"
                                fill="#dc2626"
                              />
                              {showCallouts && (
                                <rect
                                  x={card.x}
                                  y={card.y}
                                  width={card.w}
                                  height={Math.max(42, card.h)}
                                  rx="6"
                                  fill="#ffffff"
                                  stroke="#334155"
                                  strokeWidth="7"
                                />
                              )}
                            </g>
                          ))}
                        </svg>
                      </div>

                      {/* Sidebar Page Label */}
                      <div className="flex items-center justify-between gap-1 px-0.5">
                        <span
                          className={`text-[11px] font-extrabold leading-tight ${
                            isActive ? 'text-blue-300' : 'text-slate-200'
                          }`}
                        >
                          Hal {page.pageIndex} • {page.year}
                        </span>
                        {page.customCount > 0 && (
                          <span
                            className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                            title={`${page.customCount} posisi disesuaikan`}
                          />
                        )}
                      </div>
                      <div className="text-[10px] font-semibold text-slate-400 px-0.5 truncate">
                        ({page.locationCount} Kotak / {page.totalJobs} Pekerjaan)
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* RIGHT WORKSPACE: MULTI-PAGE VERTICAL SCROLLABLE PREVIEW */}
          <div className="flex-1 min-w-0 min-h-0 relative bg-slate-950 flex flex-col">
            <div
              ref={previewContainerRef}
              data-pdf-preview-scroll="true"
              onScroll={handlePreviewScroll}
              onMouseDown={handleStageMouseDown}
              onMouseMove={handleStageMouseMove}
              onMouseUp={handleStageMouseUp}
              onMouseLeave={handleStageMouseUp}
              onTouchStart={handleTouchStart}
              onTouchMove={handleTouchMove}
              onTouchEnd={handleTouchEnd}
              onTouchCancel={handleTouchEnd}
              className="flex-1 overflow-auto p-3 sm:p-5 select-none"
              style={{
                cursor: draggingCard
                  ? 'grabbing'
                  : previewZoom > 1
                  ? isPanningScroll
                    ? 'grabbing'
                    : 'grab'
                  : 'default',
              }}
            >
              {noYearSelected ? (
                <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center px-6">
                  <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 mb-3">
                    <AlertCircle className="w-7 h-7" />
                  </div>
                  <h3 className="text-sm sm:text-base font-black text-white">
                    Belum Ada Tahun Dipilih
                  </h3>
                  <p className="text-xs text-slate-400 max-w-md mt-1 mb-4">
                    Pilih minimal 1 tahun pada menu <span className="text-slate-200 font-bold">PILIH TAHUN CETAK</span> di atas untuk menampilkan pratinjau dan mengaktifkan Download PDF.
                  </p>
                  <button
                    type="button"
                    onClick={handleSelectAllYears}
                    className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-extrabold transition cursor-pointer"
                  >
                    Pilih Semua Tahun
                  </button>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-6 pb-12 min-w-max mx-auto">
                  {pagesData.map((page) => {
                    const isActive = activePage?.year === page.year;
                    const scaledW = Math.round(CANVAS_W * currentScale);
                    const scaledH = Math.round(CANVAS_H * currentScale);

                    return (
                      <section
                        key={`page-sheet-${page.year}`}
                        id={`pdf-preview-page-${page.year}`}
                        data-year-page={page.year}
                        ref={(el) => {
                          pageBlockRefs.current[page.year] = el;
                        }}
                        onClick={() => setActiveYear(page.year)}
                        className={`rounded-xl bg-slate-900/90 border transition-colors shadow-2xl overflow-hidden ${
                          isActive
                            ? 'border-blue-500/80 ring-2 ring-blue-500/20'
                            : 'border-slate-700/80 hover:border-slate-600'
                        }`}
                      >
                        {/* Sheet Page Header Bar */}
                        <div className="px-3 sm:px-4 py-2 bg-slate-900 border-b border-slate-800 flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                                isActive
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-800 text-slate-300 border border-slate-700'
                              }`}
                            >
                              Hal {page.pageIndex} / {page.totalPages}
                            </span>
                            <h3 className="text-xs sm:text-sm font-black text-white tracking-tight truncate">
                              HALAMAN {page.pageIndex} — RIWAYAT PEKERJAAN TAHUN {page.year}
                            </h3>
                          </div>

                          <div className="flex items-center gap-2 text-[11px] shrink-0">
                            <span className="font-bold text-slate-300 bg-slate-800/90 px-2 py-0.5 rounded-md border border-slate-700">
                              {page.locationCount} Kotak • {page.totalJobs} Pekerjaan
                            </span>

                            {page.customCount > 0 && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleResetCalloutsForYear(page.year);
                                }}
                                className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-bold cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Reset ({page.year})</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveYear(page.year);
                                handleDownloadPng(page);
                              }}
                              disabled={isExporting}
                              className="hidden sm:flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-800 hover:bg-slate-700 text-purple-300 border border-slate-700 font-bold cursor-pointer disabled:opacity-40"
                              title={`Download PNG Ultra HD Tahun ${page.year}`}
                            >
                              <ImageIcon className="w-3 h-3" />
                              <span>PNG HD</span>
                            </button>
                          </div>
                        </div>

                        {/* Scaled Native CAD Paper Wrapper */}
                        <div className="p-2 sm:p-3 bg-slate-950/60 flex justify-center">
                          <div
                            style={{
                              width: `${scaledW}px`,
                              height: `${scaledH}px`,
                              position: 'relative',
                              flexShrink: 0,
                            }}
                          >
                            <div
                              ref={(el) => {
                                pagePaperRefs.current[page.year] = el;
                              }}
                              style={{
                                width: `${CANVAS_W}px`,
                                height: `${CANVAS_H}px`,
                                transform: `scale(${currentScale})`,
                                transformOrigin: 'top left',
                              }}
                              className="bg-white border-2 border-slate-700 relative overflow-hidden shadow-xl"
                            >
                              {/* 1. Full 100% Base CAD Map (Never cropped or hidden) */}
                              <img
                                src="/peta-laa-model5-hd.png?v=model5"
                                alt={`Peta Wilayah LAA Tahun ${page.year}`}
                                style={{
                                  position: 'absolute',
                                  left: 0,
                                  top: 0,
                                  width: `${CANVAS_W}px`,
                                  height: `${CANVAS_H}px`,
                                  objectFit: 'contain',
                                  pointerEvents: 'none',
                                  userSelect: 'none',
                                  imageRendering: 'high-quality',
                                }}
                                draggable={false}
                              />

                              {/* 1B. CAD Year & Page Stamp Badge in Safe Top-Header White Space (matching PDF export 1:1) */}
                              <div
                                data-year-stamp={page.year}
                                style={{
                                  position: 'absolute',
                                  left: '2435px',
                                  top: '52px',
                                  width: '365px',
                                  height: '76px',
                                  zIndex: 12,
                                  pointerEvents: 'none',
                                }}
                                className="rounded-[8px] bg-slate-50 border-[2.2px] border-blue-700 overflow-hidden flex items-center justify-center shadow-xs"
                              >
                                <div className="absolute left-0 top-0 bottom-0 w-[8px] bg-blue-600" />
                                <div className="pl-[8px] text-center leading-tight">
                                  <div className="text-[21px] font-black text-slate-900 tracking-tight">
                                    TAHUN {page.year} &nbsp;•&nbsp; Hal {page.pageIndex} / {page.totalPages}
                                  </div>
                                  <div className="text-[14.5px] font-bold text-blue-700 mt-[2px]">
                                    {page.locationCount} Kotak &nbsp;•&nbsp; {page.totalJobs} Pekerjaan
                                  </div>
                                </div>
                              </div>

                              {/* 2. Radar Glow Beacons (Exclusive to Year Y) */}
                              {showRadar &&
                                page.cards.map((card) => {
                                  const cx = card.radarX;
                                  const cy = card.radarY;
                                  const count = card.logs.length;
                                  return (
                                    <div
                                      key={`radar-${page.year}-${card.id}`}
                                      data-radar-dot="true"
                                      style={{
                                        position: 'absolute',
                                        left: `${cx}px`,
                                        top: `${cy}px`,
                                        transform: 'translate(-50%, -50%)',
                                        pointerEvents: 'none',
                                        zIndex: 15,
                                      }}
                                      className="flex items-center justify-center"
                                    >
                                      <span className="absolute w-10 h-10 rounded-full bg-red-500/25 animate-ping opacity-75" />
                                      <span className="absolute w-7 h-7 rounded-full border-2 border-red-500/80" />
                                      <span className="w-3.5 h-3.5 rounded-full bg-red-600 border-2 border-white shadow-md" />
                                      {count > 1 && (
                                        <span className="absolute -top-3 -right-3 px-1.5 py-0.5 rounded-full bg-red-700 text-white font-extrabold text-[9px] shadow-sm leading-none border border-white">
                                          {count}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })}

                              {/* 3. SVG Orthogonal Elbow Leader Lines */}
                              {showCallouts && page.cards.length > 0 && (
                                <svg
                                  viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                                  className="absolute inset-0 w-full h-full pointer-events-none"
                                  style={{ zIndex: 20 }}
                                >
                                  {page.cards.map((card) => {
                                    const svgPath = getElbowSvgPath(card);
                                    const beaconRadius = 8;
                                    const arrowEndY = card.isUpper
                                      ? card.radarY - beaconRadius
                                      : card.radarY + beaconRadius;
                                    const headLen = 5.5;
                                    const headW = 3.3;

                                    return (
                                      <g key={`arrow-${page.year}-${card.id}`}>
                                        <path
                                          d={svgPath}
                                          fill="none"
                                          stroke="#ffffff"
                                          strokeWidth="2.8"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        />
                                        <path
                                          d={svgPath}
                                          fill="none"
                                          stroke="#dc2626"
                                          strokeWidth="1.35"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        />
                                        <polygon
                                          points={
                                            card.isUpper
                                              ? `${card.radarX},${arrowEndY} ${card.radarX - headW},${arrowEndY - headLen} ${card.radarX},${arrowEndY - headLen * 0.75} ${card.radarX + headW},${arrowEndY - headLen}`
                                              : `${card.radarX},${arrowEndY} ${card.radarX - headW},${arrowEndY + headLen} ${card.radarX},${arrowEndY + headLen * 0.75} ${card.radarX + headW},${arrowEndY + headLen}`
                                          }
                                          fill="#dc2626"
                                        />
                                        <circle cx={card.startX} cy={card.startY} r="2.2" fill="#dc2626" />
                                        <circle cx={card.startX} cy={card.startY} r="1.0" fill="#ffffff" />
                                      </g>
                                    );
                                  })}
                                </svg>
                              )}

                              {/* 4. Interactive Draggable Callout Cards (Independent per Year) */}
                              {showCallouts &&
                                page.cards.map((card) => {
                                  const isDraggingThis =
                                    draggingCard?.year === page.year &&
                                    draggingCard?.id === card.id;
                                  const trackColor = card.line.color || '#334155';

                                  return (
                                    <div
                                      key={`card-${page.year}-${card.id}`}
                                      data-callout-card="true"
                                      data-callout-year={page.year}
                                      data-callout-id={card.id}
                                      onPointerDown={(e) => handleCardPointerDown(e, card, page.year)}
                                      draggable={false}
                                      style={{
                                        position: 'absolute',
                                        left: `${card.x}px`,
                                        top: `${card.y}px`,
                                        width: `${card.w}px`,
                                        height: `${card.h}px`,
                                        cursor: isDraggingThis ? 'grabbing' : 'grab',
                                        zIndex: isDraggingThis ? 50 : 30,
                                        touchAction: 'none',
                                        userSelect: 'none',
                                      }}
                                      className={`rounded-[4px] bg-white border ${
                                        isDraggingThis
                                          ? 'ring-2 ring-blue-500 shadow-lg scale-[1.02] border-blue-500'
                                          : 'border-slate-300 shadow-md hover:shadow-lg hover:border-slate-400'
                                      } select-none overflow-hidden flex flex-col transition-shadow`}
                                    >
                                      <div
                                        className="absolute left-0 top-0 bottom-0 w-[2.5px]"
                                        style={{ backgroundColor: trackColor }}
                                      />

                                      <div
                                        className="bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-1 pl-[7px] pr-[5px] py-[2.5px] shrink-0"
                                        style={{ minHeight: `${card.headerH || 14}px` }}
                                      >
                                        <div className="flex items-center gap-1 min-w-0 flex-1">
                                          <span
                                            className="w-[5px] h-[5px] rounded-full shrink-0 border border-white shadow-2xs"
                                            style={{ backgroundColor: trackColor }}
                                          />
                                          <span
                                            className="font-bold text-[6.8px] leading-[8.2px] text-slate-900 whitespace-normal break-words"
                                            title={card.line.title || card.line.code}
                                          >
                                            {card.line.title || card.line.code}
                                          </span>
                                        </div>
                                        <GripVertical className="w-2.5 h-2.5 text-slate-400 shrink-0" />
                                      </div>

                                      <div className="pl-[7px] pr-[5px] py-[3px] flex-1 flex flex-col justify-start bg-white overflow-hidden">
                                        {card.displayLogs.map((log, idx) => {
                                          const { actionName, timeLabel, kilometer, description, hasDescription } =
                                            getCleanLogDetails(log, card.line);
                                          const itemCategories = detectLogCategories(log);

                                          return (
                                            <div
                                              key={idx}
                                              className={
                                                idx > 0 ? 'border-t border-slate-200/80 mt-[2px] pt-[2px]' : ''
                                              }
                                            >
                                              <div
                                                className={
                                                  itemCategories.length > 0
                                                    ? 'flex items-start justify-between gap-[3px] min-h-[10.5px]'
                                                    : ''
                                                }
                                              >
                                                <div
                                                  className="font-bold text-[6.4px] leading-[7.6px] text-slate-900 whitespace-normal break-words min-w-0 flex-1"
                                                  title={actionName}
                                                >
                                                  {actionName}
                                                </div>
                                                {itemCategories.length > 0 && (
                                                  <div className="flex items-center gap-[1.5px] shrink-0">
                                                    {itemCategories.map((cat) => (
                                                      <CategoryBadgeIcon key={cat.key} category={cat} size={10.5} />
                                                    ))}
                                                  </div>
                                                )}
                                              </div>

                                              {kilometer && (
                                                <div
                                                  className="font-bold text-[6.0px] leading-[7.2px] text-blue-600 whitespace-normal break-words mt-[1px]"
                                                  title={kilometer}
                                                >
                                                  {kilometer}
                                                </div>
                                              )}

                                              {hasDescription && (
                                                <div
                                                  className="font-bold text-[6.4px] leading-[7.6px] text-[#DC2626] whitespace-normal break-words mt-[1px]"
                                                  title={description}
                                                >
                                                  {description}
                                                </div>
                                              )}

                                              {timeLabel && (
                                                <div
                                                  className="font-bold text-[6.4px] leading-[7.6px] text-slate-900 whitespace-normal break-words mt-[1px]"
                                                  title={timeLabel}
                                                >
                                                  {timeLabel}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}

                                        {card.logs.length > 4 && (
                                          <div className="text-center text-[5.5px] leading-[7px] font-semibold italic text-slate-400 border-t border-slate-200/80 mt-[2px] pt-[1px]">
                                            + {card.logs.length - 4} pekerjaan lainnya
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                            </div>
                          </div>
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Bottom Floating Helper Pill */}
            {!noYearSelected && activePage && (
              <div className="hidden sm:flex absolute bottom-3 left-4 bg-slate-900/90 backdrop-blur-md border border-slate-800 text-[11px] text-slate-300 px-3 py-1 rounded-full shadow-lg items-center gap-2 pointer-events-none">
                <Info className="w-3.5 h-3.5 text-blue-400 shrink-0" />
                <span>
                  Halaman aktif: <strong className="text-white">Tahun {activePage.year}</strong> ({activePage.locationCount} kotak / {activePage.totalJobs} pekerjaan) • Geser kotak callout per tahun • Ctrl+Scroll / tombol Zoom.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* ========================================================
            MODAL FOOTER SUMMARY & ACTION BAR
            ======================================================== */}
        <div className="px-3 sm:px-5 py-2.5 bg-slate-900 border-t border-slate-800 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-400 shrink-0 gap-2">
          <div className="flex items-center space-x-1.5 text-[10px] sm:text-xs text-slate-400 w-full sm:w-auto justify-center sm:justify-start overflow-hidden truncate">
            <span className="font-mono text-slate-300 font-bold shrink-0">Model 4:</span>
            <span className="truncate">3.275 × 1.835 px</span>
            <span>•</span>
            <span className="text-emerald-400 font-bold shrink-0">600 DPI Ultra HD</span>
            {activePage && activePage.customCount > 0 && (
              <>
                <span>•</span>
                <span className="text-amber-400 font-bold shrink-0">
                  {activePage.year}: {activePage.customCount} disesuaikan
                </span>
              </>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2 w-full sm:w-auto sm:flex sm:items-center sm:gap-2">
            <button
              onClick={handlePrintPdf}
              disabled={isExporting || noYearSelected}
              className="h-9 w-full sm:w-32 flex items-center justify-center gap-1.5 px-2 sm:px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] sm:text-xs font-bold transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
              title="Cetak seluruh halaman tahun terpilih via Browser Print"
            >
              <Printer className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span className="truncate">Cetak</span>
            </button>

            <button
              onClick={() => handleDownloadPng(activePage)}
              disabled={isExporting || !activePage}
              className="h-9 w-full sm:w-40 flex items-center justify-center gap-1.5 px-2 sm:px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 text-[11px] sm:text-xs font-bold transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shadow-xs"
              title={
                activePage
                  ? `Download Gambar Ultra HD Tahun ${activePage.year} (PNG 600 DPI)`
                  : 'Pilih minimal 1 tahun terlebih dahulu'
              }
            >
              <ImageIcon className="w-3.5 h-3.5 text-purple-400 shrink-0" />
              <span className="truncate">
                PNG HD ({activePage ? activePage.year : '-'})
              </span>
            </button>

            <button
              onClick={handleDownloadPdf}
              disabled={isExporting || noYearSelected}
              data-export-pdf-footer-btn="true"
              className="h-9 w-full sm:w-44 flex items-center justify-center gap-1.5 px-2 sm:px-3 rounded-xl bg-red-600 hover:bg-red-500 text-white border border-red-500 font-extrabold text-[11px] sm:text-xs transition cursor-pointer shadow-md shadow-red-900/30 active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed"
              title={
                noYearSelected
                  ? 'Pilih minimal 1 tahun terlebih dahulu'
                  : `Download Dokumen PDF (${selectedYearsSorted.length} Halaman)`
              }
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span className="truncate">Proses...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">
                    Download PDF ({selectedYearsSorted.length} Hal)
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
