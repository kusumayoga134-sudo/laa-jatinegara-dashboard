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
import {
  api,
  getCachedCalloutPositions,
  saveCachedCalloutPositions,
} from '../services/api';

export default function PdfExportModal({
  isOpen,
  onClose,
  linesWithLogs = [],
}) {
  const { CANVAS_W, CANVAS_H } = VIRTUAL_CANVAS;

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

  // Permanent per-year manual positions synced with Neon DB + localStorage instant cache
  const [positionsByYear, setPositionsByYear] = useState(() => getCachedCalloutPositions());
  const positionsByYearRef = useRef(positionsByYear);
  positionsByYearRef.current = positionsByYear;

  const [positionSaveStatus, setPositionSaveStatus] = useState(null); // null | 'saving' | 'saved' | 'error'
  const dirtyLocalKeysRef = useRef(new Set());
  const pendingSavePromiseRef = useRef(null);

  const [draggingCard, setDraggingCard] = useState(null); // { year, id }
  const cardDragRef = useRef(null);
  const pagePaperRefs = useRef({});
  const pageBlockRefs = useRef({});

  // Fixed Fit-to-Width Stage Measurement (strictly locked outer frame, 0 horizontal overflow)
  const previewContainerRef = useRef(null);
  const [availWidth, setAvailWidth] = useState(1060);
  const pageViewportRefs = useRef({});
  const activeYearRef = useRef(activeYear);
  activeYearRef.current = activeYear;

  // Per-year Zoom (100% - 1000%) & Pan state: { [year]: { zoom, panX, panY } }
  const MIN_PREVIEW_ZOOM = 1.0;
  const MAX_PREVIEW_ZOOM = 10.0;
  const [viewByYear, setViewByYear] = useState({});
  const [panningYear, setPanningYear] = useState(null);
  const panDragRef = useRef(null);
  const pinchRef = useRef({ year: null, distance: 0, initialZoom: 1, initialPanX: 0, initialPanY: 0, midX: 0, midY: 0 });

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

  // Synchronize permanent callout positions from Neon PostgreSQL whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    dirtyLocalKeysRef.current.clear();

    const cached = getCachedCalloutPositions();
    if (cached && Object.keys(cached).length > 0) {
      setPositionsByYear((prev) => ({ ...cached, ...prev }));
    }

    api.getCalloutPositions().then((res) => {
      if (cancelled || !res?.data) return;
      const serverData = res.data;

      setPositionsByYear((prev) => {
        // Merge server Neon positions cleanly while preserving any local edit made while fetching
        const merged = {};
        Object.entries(serverData).forEach(([yKey, cards]) => {
          merged[yKey] = { ...(cards || {}) };
        });

        dirtyLocalKeysRef.current.forEach((compositeKey) => {
          const sep = compositeKey.indexOf('::');
          if (sep <= 0) return;
          const yKey = compositeKey.slice(0, sep);
          const targetId = compositeKey.slice(sep + 2);
          const localVal = prev?.[yKey]?.[targetId];
          if (localVal && Number.isFinite(localVal.x) && Number.isFinite(localVal.y)) {
            if (!merged[yKey]) merged[yKey] = {};
            merged[yKey][targetId] = localVal;
          }
        });

        saveCachedCalloutPositions(merged);
        return merged;
      });
    });

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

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

  // Measure clean inner width of right preview viewport via ResizeObserver for exact Fit-to-Width
  useEffect(() => {
    if (!isOpen) return;
    const el = previewContainerRef.current;
    if (!el) return;

    const measureInnerWidth = () => {
      const style = window.getComputedStyle(el);
      const padL = parseFloat(style.paddingLeft) || 0;
      const padR = parseFloat(style.paddingRight) || 0;
      // Deduct container padding + paper wrapper border/padding (2px border + 16..24px wrapper padding + 4px safety)
      const wrapperExtra = el.clientWidth < 640 ? 22 : 30;
      const cleanW = Math.max(220, Math.floor(el.clientWidth - padL - padR - wrapperExtra));
      setAvailWidth(cleanW);
      if (el.scrollLeft !== 0) el.scrollLeft = 0;
    };

    measureInnerWidth();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measureInnerWidth);
      ro.observe(el);
    }
    window.addEventListener('resize', measureInnerWidth);
    const timer = setTimeout(measureInnerWidth, 60);

    return () => {
      clearTimeout(timer);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', measureInnerWidth);
    };
  }, [isOpen]);

  // Fit-to-Width base scale: outer frame stays fixed at viewportW x viewportH with 0 horizontal overflow
  const fitScale = useMemo(() => availWidth / CANVAS_W, [availWidth, CANVAS_W]);
  const viewportW = useMemo(() => Math.floor(CANVAS_W * fitScale), [CANVAS_W, fitScale]);
  const viewportH = useMemo(() => Math.round(CANVAS_H * fitScale), [CANVAS_H, fitScale]);

  const clampPan = useCallback((panX, panY, zoom, vw, vh) => {
    if (zoom <= MIN_PREVIEW_ZOOM) return { panX: 0, panY: 0 };
    const minX = Math.min(0, vw * (1 - zoom));
    const minY = Math.min(0, vh * (1 - zoom));
    return {
      panX: Math.max(minX, Math.min(0, Math.round(panX))),
      panY: Math.max(minY, Math.min(0, Math.round(panY))),
    };
  }, [MIN_PREVIEW_ZOOM]);

  const getViewForYear = useCallback(
    (year) => viewByYear[year] || { zoom: MIN_PREVIEW_ZOOM, panX: 0, panY: 0 },
    [viewByYear, MIN_PREVIEW_ZOOM]
  );

  // Re-clamp all zoomed pan offsets whenever container resizes
  useEffect(() => {
    setViewByYear((prev) => {
      let changed = false;
      const next = {};
      Object.entries(prev).forEach(([yKey, v]) => {
        const clamped = clampPan(v.panX, v.panY, v.zoom, viewportW, viewportH);
        if (clamped.panX !== v.panX || clamped.panY !== v.panY) changed = true;
        next[yKey] = { zoom: v.zoom, ...clamped };
      });
      return changed ? next : prev;
    });
  }, [viewportW, viewportH, clampPan]);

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
  // and strictly lock horizontal scrollLeft = 0 at all times
  const handlePreviewScroll = useCallback(() => {
    const container = previewContainerRef.current;
    if (!container) return;

    if (container.scrollLeft !== 0) {
      container.scrollLeft = 0;
    }

    if (pagesData.length === 0) return;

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

  // Apply cursor-centered or frame-centered zoom for a specific year sheet
  const applyZoomForYear = useCallback(
    (year, computeNextZoom, focalX = viewportW / 2, focalY = viewportH / 2) => {
      if (!year) return;
      setViewByYear((prev) => {
        const cur = prev[year] || { zoom: MIN_PREVIEW_ZOOM, panX: 0, panY: 0 };
        const rawNext = typeof computeNextZoom === 'function' ? computeNextZoom(cur.zoom) : computeNextZoom;
        const nextZoom = Math.min(Math.max(parseFloat(Number(rawNext).toFixed(2)), MIN_PREVIEW_ZOOM), MAX_PREVIEW_ZOOM);
        if (nextZoom === cur.zoom && nextZoom > MIN_PREVIEW_ZOOM) return prev;

        if (nextZoom <= MIN_PREVIEW_ZOOM) {
          return {
            ...prev,
            [year]: { zoom: MIN_PREVIEW_ZOOM, panX: 0, panY: 0 },
          };
        }

        const ratio = nextZoom / cur.zoom;
        const rawPanX = focalX - (focalX - cur.panX) * ratio;
        const rawPanY = focalY - (focalY - cur.panY) * ratio;
        const clamped = clampPan(rawPanX, rawPanY, nextZoom, viewportW, viewportH);

        return {
          ...prev,
          [year]: { zoom: nextZoom, ...clamped },
        };
      });
    },
    [viewportW, viewportH, MIN_PREVIEW_ZOOM, MAX_PREVIEW_ZOOM, clampPan]
  );

  // Toolbar Zoom controls linked to the active year page
  const handleZoomIn = () => {
    const targetYear = activePage?.year;
    if (!targetYear) return;
    applyZoomForYear(targetYear, (z) => {
      const step = z >= 4.0 ? 1.0 : z >= 2.0 ? 0.5 : 0.25;
      return z + step;
    });
  };

  const handleZoomOut = () => {
    const targetYear = activePage?.year;
    if (!targetYear) return;
    applyZoomForYear(targetYear, (z) => {
      const step = z > 4.0 ? 1.0 : z > 2.0 ? 0.5 : 0.25;
      return z - step;
    });
  };

  const handleResetZoom = () => {
    const targetYear = activePage?.year;
    if (!targetYear) return;
    setViewByYear((prev) => ({
      ...prev,
      [targetYear]: { zoom: MIN_PREVIEW_ZOOM, panX: 0, panY: 0 },
    }));
  };

  // Block outer horizontal scroll & handle Ctrl+Scroll cursor-centered zoom inside hovered page viewport
  useEffect(() => {
    const container = previewContainerRef.current;
    if (!container || !isOpen) return;

    const handleWheel = (e) => {
      if (container.scrollLeft !== 0) {
        container.scrollLeft = 0;
      }

      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        e.stopPropagation();

        const vpEl = e.target.closest?.('[data-year-viewport]');
        const targetYear = vpEl?.getAttribute('data-year-viewport') || activeYearRef.current;
        if (!targetYear) return;

        setActiveYear(targetYear);
        const targetVp = vpEl || pageViewportRefs.current[targetYear];
        const rect = targetVp?.getBoundingClientRect();
        const focalX = rect ? e.clientX - rect.left : viewportW / 2;
        const focalY = rect ? e.clientY - rect.top : viewportH / 2;
        const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;

        applyZoomForYear(targetYear, (z) => z * factor, focalX, focalY);
        return;
      }

      if (e.shiftKey) {
        e.preventDefault();
        return;
      }
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 0) {
        e.preventDefault();
      }
    };

    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [isOpen, viewportW, viewportH, applyZoomForYear]);

  // ========================================================
  // UNIFIED POINTER EVENTS CALLOUT DRAG-AND-DROP (PER-YEAR ISOLATED)
  // ========================================================
  const handleCardPointerDown = (e, card, pageYear) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();

    setActiveYear(pageYear);

    const activeView = getViewForYear(pageYear);
    const rect = pagePaperRefs.current[pageYear]?.getBoundingClientRect();
    const actualScale = rect && rect.width > 0 ? rect.width / CANVAS_W : fitScale * activeView.zoom;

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
      latestX: card.x,
      latestY: card.y,
      hasMoved: false,
      cardW: card.w || VIRTUAL_CANVAS.CARD_W,
      cardH: card.h || VIRTUAL_CANVAS.CARD_H,
      actualScale: actualScale > 0 ? actualScale : 1,
      targetElement: target,
    };

    setDraggingCard({ year: pageYear, id: card.id });
  };

  useEffect(() => {
    if (!draggingCard) return;

    const persistDraggedPosition = (dragSnapshot) => {
      if (!dragSnapshot || !dragSnapshot.hasMoved) return;

      const yearKey = String(dragSnapshot.cardYear);
      const targetId = dragSnapshot.cardId;
      const finalX = dragSnapshot.latestX;
      const finalY = dragSnapshot.latestY;

      dirtyLocalKeysRef.current.add(`${yearKey}::${targetId}`);

      const nextMap = {
        ...(positionsByYearRef.current || {}),
        [yearKey]: {
          ...(positionsByYearRef.current?.[yearKey] || {}),
          [targetId]: { x: finalX, y: finalY },
        },
      };
      positionsByYearRef.current = nextMap;
      saveCachedCalloutPositions(nextMap);

      setPositionSaveStatus('saving');
      const saveTask = api
        .saveCalloutPositions({
          year: Number(yearKey),
          targetId,
          x: finalX,
          y: finalY,
        })
        .then(() => {
          setPositionSaveStatus('saved');
        })
        .catch(() => {
          setPositionSaveStatus('error');
        });

      pendingSavePromiseRef.current = saveTask;
    };

    const stopDragging = () => {
      const drag = cardDragRef.current;
      if (drag?.targetElement && drag.pointerId !== undefined) {
        try {
          drag.targetElement.releasePointerCapture(drag.pointerId);
        } catch {}
      }
      cardDragRef.current = null;
      setDraggingCard(null);
      if (drag) {
        persistDraggedPosition(drag);
      }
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

      drag.latestX = nextX;
      drag.latestY = nextY;
      if (nextX !== drag.startCardX || nextY !== drag.startCardY) {
        drag.hasMoved = true;
      }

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

  // ========================================================
  // PER-PAGE POINTER EVENTS MAP PANNING & PINCH-TO-ZOOM (when zoom > 100%)
  // ========================================================
  const handleViewportPointerDown = (e, pageYear) => {
    if (e.target.closest('[data-callout-card]')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    setActiveYear(pageYear);
    const view = getViewForYear(pageYear);
    if (view.zoom <= MIN_PREVIEW_ZOOM) return;

    e.preventDefault();
    e.stopPropagation();

    const target = e.currentTarget;
    try {
      target.setPointerCapture(e.pointerId);
    } catch {}

    panDragRef.current = {
      year: pageYear,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPanX: view.panX,
      startPanY: view.panY,
      zoom: view.zoom,
      targetElement: target,
    };
    setPanningYear(pageYear);
  };

  useEffect(() => {
    if (!panningYear) return;

    const stopPanning = () => {
      const pan = panDragRef.current;
      if (pan?.targetElement && pan.pointerId !== undefined) {
        try {
          pan.targetElement.releasePointerCapture(pan.pointerId);
        } catch {}
      }
      panDragRef.current = null;
      setPanningYear(null);
    };

    const handlePanMove = (e) => {
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        stopPanning();
        return;
      }
      const pan = panDragRef.current;
      if (!pan) return;
      e.preventDefault();

      const dx = e.clientX - pan.startClientX;
      const dy = e.clientY - pan.startClientY;
      const clamped = clampPan(pan.startPanX + dx, pan.startPanY + dy, pan.zoom, viewportW, viewportH);

      setViewByYear((prev) => ({
        ...prev,
        [pan.year]: { zoom: pan.zoom, ...clamped },
      }));
    };

    window.addEventListener('pointermove', handlePanMove, { passive: false });
    window.addEventListener('pointerup', stopPanning);
    window.addEventListener('pointercancel', stopPanning);
    window.addEventListener('blur', stopPanning);

    return () => {
      window.removeEventListener('pointermove', handlePanMove);
      window.removeEventListener('pointerup', stopPanning);
      window.removeEventListener('pointercancel', stopPanning);
      window.removeEventListener('blur', stopPanning);
    };
  }, [panningYear, viewportW, viewportH, clampPan]);

  const handleViewportTouchStart = (e, pageYear) => {
    if (e.touches.length !== 2) return;
    const dist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
    const view = getViewForYear(pageYear);
    pinchRef.current = {
      year: pageYear,
      distance: dist,
      initialZoom: view.zoom,
      initialPanX: view.panX,
      initialPanY: view.panY,
      midX: (e.touches[0].clientX + e.touches[1].clientX) / 2,
      midY: (e.touches[0].clientY + e.touches[1].clientY) / 2,
    };
  };

  const handleViewportTouchMove = (e, pageYear) => {
    if (draggingCard || e.touches.length !== 2 || pinchRef.current.distance <= 0 || pinchRef.current.year !== pageYear) {
      return;
    }
    e.preventDefault();
    const vpEl = pageViewportRefs.current[pageYear];
    const rect = vpEl?.getBoundingClientRect();
    if (!rect) return;

    const dist = Math.hypot(
      e.touches[0].clientX - e.touches[1].clientX,
      e.touches[0].clientY - e.touches[1].clientY
    );
    const nextZoom = Math.min(
      Math.max(parseFloat((pinchRef.current.initialZoom * (dist / pinchRef.current.distance)).toFixed(2)), MIN_PREVIEW_ZOOM),
      MAX_PREVIEW_ZOOM
    );
    const focalX = ((e.touches[0].clientX + e.touches[1].clientX) / 2) - rect.left;
    const focalY = ((e.touches[0].clientY + e.touches[1].clientY) / 2) - rect.top;
    const origFocalX = pinchRef.current.midX - rect.left;
    const origFocalY = pinchRef.current.midY - rect.top;
    const ratio = nextZoom / pinchRef.current.initialZoom;

    const clamped =
      nextZoom <= MIN_PREVIEW_ZOOM
        ? { panX: 0, panY: 0 }
        : clampPan(
            focalX - (origFocalX - pinchRef.current.initialPanX) * ratio,
            focalY - (origFocalY - pinchRef.current.initialPanY) * ratio,
            nextZoom,
            viewportW,
            viewportH
          );

    setViewByYear((prev) => ({
      ...prev,
      [pageYear]: { zoom: nextZoom, ...clamped },
    }));
  };

  const handleViewportTouchEnd = () => {
    pinchRef.current = { year: null, distance: 0, initialZoom: 1, initialPanX: 0, initialPanY: 0, midX: 0, midY: 0 };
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
      if (pendingSavePromiseRef.current) {
        await pendingSavePromiseRef.current.catch(() => {});
      }
      const latestPositions = positionsByYearRef.current || positionsByYear;
      const filename = await downloadMapPdf({
        pages: pagesData.map((p) => ({
          year: p.year,
          linesWithLogs: p.yearLines,
          customCardPositions: latestPositions[p.year] || {},
          locationCount: p.locationCount,
          jobCount: p.totalJobs,
        })),
        showCallouts,
        showRadar,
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
      if (pendingSavePromiseRef.current) {
        await pendingSavePromiseRef.current.catch(() => {});
      }
      const latestPositions = positionsByYearRef.current || positionsByYear;
      await printMapWindow({
        pages: pagesData.map((p) => ({
          year: p.year,
          linesWithLogs: p.yearLines,
          customCardPositions: latestPositions[p.year] || {},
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

  // Export Active Year PNG HD Handler (4x CAD Native = 13.100 x 7.340 px)
  const handleDownloadPng = async (targetPage = activePage) => {
    if (!targetPage) return;
    setIsExporting(true);
    setExportProgress({
      mode: 'png',
      currentPage: 1,
      totalPages: 1,
      year: targetPage.year,
      message: `Merender PNG Ultra-HD (13.100 × 7.340 px) — Tahun ${targetPage.year}...`,
    });

    try {
      if (pendingSavePromiseRef.current) {
        await pendingSavePromiseRef.current.catch(() => {});
      }
      const latestPositions = positionsByYearRef.current || positionsByYear;
      const result = await downloadMapPng({
        linesWithLogs: targetPage.yearLines,
        showCallouts,
        showRadar,
        customCardPositions: latestPositions[targetPage.year] || {},
        yearMeta: {
          year: targetPage.year,
          pageIndex: targetPage.pageIndex,
          totalPages: targetPage.totalPages,
          locationCount: targetPage.locationCount,
          jobCount: targetPage.totalJobs,
        },
        onProgress: (prog) => setExportProgress(prog),
      });
      const filename = typeof result === 'string' ? result : result.filename;
      const dimsLabel =
        result && result.width && result.height
          ? ` (${result.width.toLocaleString('id-ID')} × ${result.height.toLocaleString('id-ID')} px)`
          : '';
      setExportSuccessMsg(
        `Gambar Ultra HD Tahun ${targetPage.year}${dimsLabel} berhasil diunduh: ${filename}`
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-1.5 sm:p-3 bg-slate-950/85 backdrop-blur-md animate-in fade-in duration-200 overflow-x-hidden"
      style={{ overscrollBehaviorX: 'none', touchAction: 'pan-y' }}
    >
      <div
        className="bg-slate-900 border border-slate-700/80 rounded-2xl sm:rounded-3xl shadow-2xl flex flex-col w-full max-w-[1620px] h-[96vh] max-h-[1000px] overflow-hidden overflow-x-hidden text-slate-100"
        style={{ overscrollBehaviorX: 'none', touchAction: 'pan-y' }}
      >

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
              className="flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-500 text-white font-extrabold text-xs shadow-md shadow-red-900/30 transition cursor-pointer active:scale-95 disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
              title={
                noYearSelected
                  ? 'Pilih minimal 1 tahun terlebih dahulu untuk export PDF'
                  : `Download Dokumen PDF Ultra HD (${selectedYearsSorted.length} halaman kronologis)`
              }
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>Memproses...</span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span className="whitespace-nowrap">Download PDF</span>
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
                {exportProgress.mode === 'png' && exportProgress.message
                  ? exportProgress.message
                  : `Menyusun PDF: Halaman ${exportProgress.currentPage} dari ${exportProgress.totalPages} (Tahun ${exportProgress.year})...`}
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

            {positionSaveStatus && (
              <span
                data-position-save-status={positionSaveStatus}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold border transition-opacity ${
                  positionSaveStatus === 'saving'
                    ? 'bg-blue-500/10 text-blue-300 border-blue-500/30'
                    : positionSaveStatus === 'saved'
                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                    : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                }`}
              >
                {positionSaveStatus === 'saving' ? (
                  <>
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    <span>Menyimpan posisi...</span>
                  </>
                ) : positionSaveStatus === 'saved' ? (
                  <>
                    <CheckCircle2 className="w-3 h-3 shrink-0" />
                    <span>Posisi tersimpan</span>
                  </>
                ) : (
                  <>
                    <AlertCircle className="w-3 h-3 shrink-0" />
                    <span>Tersimpan lokal (offline)</span>
                  </>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 w-full md:w-auto">
            {(() => {
              const activeView = activePage ? getViewForYear(activePage.year) : { zoom: MIN_PREVIEW_ZOOM, panX: 0, panY: 0 };
              const isMinZoom = activeView.zoom <= MIN_PREVIEW_ZOOM;
              const isMaxZoom = activeView.zoom >= MAX_PREVIEW_ZOOM;
              const isDefaultView = isMinZoom && activeView.panX === 0 && activeView.panY === 0;

              return (
                <div
                  data-zoom-controls="true"
                  className="flex items-center space-x-0.5 sm:space-x-1 bg-slate-800/80 rounded-xl p-0.5 sm:p-1 border border-slate-700/80 shrink-0"
                >
                  <button
                    type="button"
                    data-zoom-out-btn="true"
                    onClick={handleZoomOut}
                    disabled={!activePage || isMinZoom}
                    className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    title="Perkecil Peta (-) [Min 100%]"
                  >
                    <ZoomOut className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  </button>
                  <span
                    data-zoom-percent="true"
                    className="text-[10px] sm:text-[11px] font-mono font-bold px-1.5 text-slate-200 min-w-11 text-center"
                  >
                    {Math.round(activeView.zoom * 100)}%
                  </span>
                  <button
                    type="button"
                    data-zoom-in-btn="true"
                    onClick={handleZoomIn}
                    disabled={!activePage || isMaxZoom}
                    className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    title="Perbesar Peta (+) [Maks 1000%]"
                  >
                    <ZoomIn className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  </button>
                  <button
                    type="button"
                    data-zoom-reset-btn="true"
                    onClick={handleResetZoom}
                    disabled={!activePage || isDefaultView}
                    className="p-1 rounded-lg hover:bg-slate-700 text-slate-300 hover:text-white transition disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    title="Reset Zoom & Posisi Peta (100%)"
                  >
                    <RotateCcw className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                  </button>
                </div>
              );
            })()}
          </div>
        </div>

        {/* ========================================================
            MAIN SPLIT BODY: LEFT SIDEBAR (URUTAN HALAMAN PDF) + RIGHT MULTI-PAGE PREVIEW
            ======================================================== */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row overflow-hidden">

          {/* LEFT SIDEBAR: URUTAN HALAMAN PDF (Scroll Vertikal Terkunci) */}
          <aside
            data-pdf-sidebar="true"
            className="w-full md:w-56 lg:w-64 bg-slate-900/95 border-b md:border-b-0 md:border-r border-slate-800 flex flex-col shrink-0 max-h-40 md:max-h-none overflow-hidden overflow-x-hidden"
            style={{ overscrollBehaviorX: 'none', touchAction: 'pan-y' }}
          >
            <div className="px-3 py-2 border-b border-slate-800/80 flex items-center justify-between shrink-0">
              <span className="text-[10.5px] font-black uppercase tracking-wider text-slate-300">
                URUTAN HALAMAN PDF
              </span>
              <span className="text-[10px] font-bold text-slate-400">
                {pagesData.length} Hal
              </span>
            </div>

            <div
              data-pdf-sidebar-scroll="true"
              className="flex-1 overflow-x-hidden overflow-y-auto p-2 grid grid-cols-2 sm:grid-cols-3 md:flex md:flex-col gap-2"
              style={{ overflowX: 'hidden', overflowY: 'auto', overscrollBehaviorX: 'none', touchAction: 'pan-y' }}
            >
              {pagesData.length === 0 ? (
                <div className="text-[11px] text-slate-500 text-center py-4 px-2 w-full col-span-full">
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
                      className={`group w-full min-w-0 text-left rounded-xl p-1.5 border transition cursor-pointer ${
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

          {/* RIGHT WORKSPACE: MULTI-PAGE VERTICAL-ONLY FIT-TO-WIDTH PREVIEW */}
          <div className="flex-1 min-w-0 min-h-0 relative bg-slate-950 flex flex-col overflow-x-hidden">
            <div
              ref={previewContainerRef}
              data-pdf-preview-scroll="true"
              onScroll={handlePreviewScroll}
              className="flex-1 overflow-y-auto overflow-x-hidden p-3 sm:p-5 select-none"
              style={{
                overflowX: 'hidden',
                overflowY: 'auto',
                overscrollBehaviorX: 'none',
                touchAction: 'pan-y',
                cursor: draggingCard ? 'grabbing' : 'default',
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
                <div className="w-full max-w-full flex flex-col items-center gap-6 pb-12">
                  {pagesData.map((page) => {
                    const isActive = activePage?.year === page.year;
                    const pageView = getViewForYear(page.year);
                    const totalPageScale = fitScale * pageView.zoom;
                    const stageW = Math.round(CANVAS_W * totalPageScale);
                    const stageH = Math.round(CANVAS_H * totalPageScale);
                    const isZoomed = pageView.zoom > MIN_PREVIEW_ZOOM;
                    const isPanningThis = panningYear === page.year;

                    return (
                      <section
                        key={`page-sheet-${page.year}`}
                        id={`pdf-preview-page-${page.year}`}
                        data-year-page={page.year}
                        ref={(el) => {
                          pageBlockRefs.current[page.year] = el;
                        }}
                        onClick={() => setActiveYear(page.year)}
                        className={`w-full max-w-full rounded-xl bg-slate-900/90 border transition-colors shadow-2xl overflow-hidden ${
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

                        {/* Fixed Outer Fit-to-Width Viewport Frame (Zoom & Pan happen strictly inside) */}
                        <div className="p-2 sm:p-3 bg-slate-950/60 flex justify-center">
                          <div
                            ref={(el) => {
                              pageViewportRefs.current[page.year] = el;
                            }}
                            data-year-viewport={page.year}
                            onPointerDown={(e) => handleViewportPointerDown(e, page.year)}
                            onTouchStart={(e) => handleViewportTouchStart(e, page.year)}
                            onTouchMove={(e) => handleViewportTouchMove(e, page.year)}
                            onTouchEnd={handleViewportTouchEnd}
                            onTouchCancel={handleViewportTouchEnd}
                            style={{
                              width: `${viewportW}px`,
                              height: `${viewportH}px`,
                              position: 'relative',
                              flexShrink: 0,
                              overflow: 'hidden',
                              touchAction: isZoomed ? 'none' : 'pan-y',
                              cursor: draggingCard
                                ? 'grabbing'
                                : isPanningThis
                                ? 'grabbing'
                                : isZoomed
                                ? 'grab'
                                : 'default',
                            }}
                            className="rounded-sm border border-slate-700/80 bg-white shadow-xl"
                          >
                            <div
                              ref={(el) => {
                                pagePaperRefs.current[page.year] = el;
                              }}
                              style={{
                                position: 'absolute',
                                left: `${pageView.panX}px`,
                                top: `${pageView.panY}px`,
                                width: `${stageW}px`,
                                height: `${stageH}px`,
                              }}
                              className="bg-white overflow-hidden"
                            >
                              {/* 1. Full 100% Base CAD Map rendered at native physical stageW x stageH (NO CSS scale() blur) */}
                              <img
                                src="/peta-laa-model5-hd.png?v=model5"
                                alt={`Peta Wilayah LAA Tahun ${page.year}`}
                                style={{
                                  position: 'absolute',
                                  left: 0,
                                  top: 0,
                                  width: `${stageW}px`,
                                  height: `${stageH}px`,
                                  objectFit: 'contain',
                                  pointerEvents: 'none',
                                  userSelect: 'none',
                                  imageRendering: 'auto',
                                }}
                                draggable={false}
                              />

                              {/* 2 & 3. Pure Vector SVG Layer (Radar Glow Beacons + Red Orthogonal Elbow Leader Lines) */}
                              {(showRadar || (showCallouts && page.cards.length > 0)) && (
                                <svg
                                  viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
                                  width={stageW}
                                  height={stageH}
                                  className="absolute inset-0 pointer-events-none"
                                  style={{ zIndex: 20 }}
                                >
                                  <defs>
                                    <radialGradient id={`radarHalo-${page.year}`} cx="50%" cy="50%" r="50%">
                                      <stop offset="0%" stopColor="#ef4444" stopOpacity="0.4" />
                                      <stop offset="60%" stopColor="#ef4444" stopOpacity="0.18" />
                                      <stop offset="100%" stopColor="#ef4444" stopOpacity="0" />
                                    </radialGradient>
                                  </defs>

                                  {/* Red Radar Dots (pure SVG vector crisp at 100%-1000%) */}
                                  {showRadar &&
                                    page.cards.map((card) => {
                                      const cx = card.radarX;
                                      const cy = card.radarY;
                                      const count = card.logs.length;
                                      return (
                                        <g key={`radar-${page.year}-${card.id}`} data-radar-dot="true">
                                          <circle cx={cx} cy={cy} r="22" fill={`url(#radarHalo-${page.year})`} />
                                          <circle
                                            cx={cx}
                                            cy={cy}
                                            r="14"
                                            fill="none"
                                            stroke="#ef4444"
                                            strokeOpacity="0.8"
                                            strokeWidth="2"
                                          />
                                          <circle
                                            cx={cx}
                                            cy={cy}
                                            r="7"
                                            fill="#dc2626"
                                            stroke="#ffffff"
                                            strokeWidth="2"
                                          />
                                          {count > 1 && (
                                            <g transform={`translate(${cx + 11}, ${cy - 11})`}>
                                              <circle cx="0" cy="0" r="7.5" fill="#b91c1c" stroke="#ffffff" strokeWidth="1.2" />
                                              <text
                                                x="0"
                                                y="0.5"
                                                textAnchor="middle"
                                                dominantBaseline="central"
                                                fill="#ffffff"
                                                fontSize="8.5"
                                                fontWeight="800"
                                                fontFamily="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif"
                                              >
                                                {count}
                                              </text>
                                            </g>
                                          )}
                                        </g>
                                      );
                                    })}

                                  {/* Slim Red Orthogonal Elbow Leader Lines */}
                                  {showCallouts &&
                                    page.cards.map((card) => {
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

                              {/* 4. Native-Font Draggable Callout Cards (0% CSS scale(), subpixel crisp at 100%-1000%) */}
                              {showCallouts &&
                                page.cards.map((card) => {
                                  const isDraggingThis =
                                    draggingCard?.year === page.year &&
                                    draggingCard?.id === card.id;
                                  const trackColor = card.line.color || '#334155';
                                  const s = totalPageScale;

                                  return (
                                    <div
                                      key={`card-${page.year}-${card.id}`}
                                      data-callout-card="true"
                                      data-callout-year={page.year}
                                      data-callout-id={card.id}
                                      data-cad-x={card.x}
                                      data-cad-y={card.y}
                                      onPointerDown={(e) => handleCardPointerDown(e, card, page.year)}
                                      draggable={false}
                                      style={{
                                        position: 'absolute',
                                        left: `${card.x * s}px`,
                                        top: `${card.y * s}px`,
                                        width: `${card.w * s}px`,
                                        height: `${card.h * s}px`,
                                        borderRadius: `${Math.max(2, 4 * s)}px`,
                                        borderWidth: `${Math.max(1, 0.85 * s)}px`,
                                        cursor: isDraggingThis ? 'grabbing' : 'grab',
                                        zIndex: isDraggingThis ? 50 : 30,
                                        touchAction: 'none',
                                        userSelect: 'none',
                                      }}
                                      className={`bg-white border-solid ${
                                        isDraggingThis
                                          ? 'ring-2 ring-blue-500 shadow-lg border-blue-500'
                                          : 'border-slate-300 shadow-md hover:shadow-lg hover:border-slate-400'
                                      } select-none overflow-hidden flex flex-col transition-shadow`}
                                    >
                                      <div
                                        className="absolute left-0 top-0 bottom-0"
                                        style={{
                                          width: `${Math.max(1.5, 2.5 * s)}px`,
                                          backgroundColor: trackColor,
                                        }}
                                      />

                                      <div
                                        className="bg-slate-50 border-b border-slate-200 flex items-center justify-between shrink-0"
                                        style={{
                                          minHeight: `${(card.headerH || 14) * s}px`,
                                          padding: `${2.5 * s}px ${5 * s}px ${2.5 * s}px ${7 * s}px`,
                                          gap: `${3 * s}px`,
                                        }}
                                      >
                                        <div
                                          className="flex items-center min-w-0 flex-1"
                                          style={{ gap: `${3 * s}px` }}
                                        >
                                          <span
                                            className="rounded-full shrink-0 border border-white"
                                            style={{
                                              width: `${Math.max(2, 5 * s)}px`,
                                              height: `${Math.max(2, 5 * s)}px`,
                                              backgroundColor: trackColor,
                                            }}
                                          />
                                          <span
                                            className="font-bold text-slate-900 whitespace-normal break-words"
                                            style={{
                                              fontSize: `${6.8 * s}px`,
                                              lineHeight: `${8.2 * s}px`,
                                            }}
                                            title={card.line.title || card.line.code}
                                          >
                                            {card.line.title || card.line.code}
                                          </span>
                                        </div>
                                        <GripVertical
                                          className="text-slate-400 shrink-0"
                                          style={{
                                            width: `${Math.max(5, 10 * s)}px`,
                                            height: `${Math.max(5, 10 * s)}px`,
                                          }}
                                        />
                                      </div>

                                      <div
                                        className="flex-1 flex flex-col justify-start bg-white overflow-hidden"
                                        style={{
                                          padding: `${3 * s}px ${5 * s}px ${3 * s}px ${7 * s}px`,
                                        }}
                                      >
                                        {card.displayLogs.map((log, idx) => {
                                          const { actionName, timeLabel, kilometer, description, hasDescription } =
                                            getCleanLogDetails(log, card.line);
                                          const itemCategories = detectLogCategories(log);

                                          return (
                                            <div
                                              key={idx}
                                              style={
                                                idx > 0
                                                  ? {
                                                      borderTop: `${Math.max(0.5, 0.7 * s)}px solid rgba(226, 232, 240, 0.85)`,
                                                      marginTop: `${2 * s}px`,
                                                      paddingTop: `${2 * s}px`,
                                                    }
                                                  : undefined
                                              }
                                            >
                                              <div
                                                className={
                                                  itemCategories.length > 0
                                                    ? 'flex items-start justify-between'
                                                    : ''
                                                }
                                                style={
                                                  itemCategories.length > 0
                                                    ? {
                                                        gap: `${3 * s}px`,
                                                        minHeight: `${10.5 * s}px`,
                                                      }
                                                    : undefined
                                                }
                                              >
                                                <div
                                                  className="font-bold text-slate-900 whitespace-normal break-words min-w-0 flex-1"
                                                  style={{
                                                    fontSize: `${6.4 * s}px`,
                                                    lineHeight: `${7.6 * s}px`,
                                                  }}
                                                  title={actionName}
                                                >
                                                  {actionName}
                                                </div>
                                                {itemCategories.length > 0 && (
                                                  <div
                                                    className="flex items-center shrink-0"
                                                    style={{ gap: `${1.5 * s}px` }}
                                                  >
                                                    {itemCategories.map((cat) => (
                                                      <CategoryBadgeIcon
                                                        key={cat.key}
                                                        category={cat}
                                                        size={Math.max(6, 10.5 * s)}
                                                      />
                                                    ))}
                                                  </div>
                                                )}
                                              </div>

                                              {kilometer && (
                                                <div
                                                  className="font-bold text-blue-600 whitespace-normal break-words"
                                                  style={{
                                                    fontSize: `${6.0 * s}px`,
                                                    lineHeight: `${7.2 * s}px`,
                                                    marginTop: `${1 * s}px`,
                                                  }}
                                                  title={kilometer}
                                                >
                                                  {kilometer}
                                                </div>
                                              )}

                                              {hasDescription && (
                                                <div
                                                  className="font-bold text-[#DC2626] whitespace-normal break-words"
                                                  style={{
                                                    fontSize: `${6.4 * s}px`,
                                                    lineHeight: `${7.6 * s}px`,
                                                    marginTop: `${1 * s}px`,
                                                  }}
                                                  title={description}
                                                >
                                                  {description}
                                                </div>
                                              )}

                                              {timeLabel && (
                                                <div
                                                  className="font-bold text-slate-900 whitespace-normal break-words"
                                                  style={{
                                                    fontSize: `${6.4 * s}px`,
                                                    lineHeight: `${7.6 * s}px`,
                                                    marginTop: `${1 * s}px`,
                                                  }}
                                                  title={timeLabel}
                                                >
                                                  {timeLabel}
                                                </div>
                                              )}
                                            </div>
                                          );
                                        })}

                                        {card.logs.length > 4 && (
                                          <div
                                            className="text-center font-semibold italic text-slate-400"
                                            style={{
                                              fontSize: `${5.5 * s}px`,
                                              lineHeight: `${7 * s}px`,
                                              borderTop: `${Math.max(0.5, 0.7 * s)}px solid rgba(226, 232, 240, 0.85)`,
                                              marginTop: `${2 * s}px`,
                                              paddingTop: `${1 * s}px`,
                                            }}
                                          >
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
                  Halaman aktif: <strong className="text-white">Tahun {activePage.year}</strong> ({activePage.locationCount} kotak / {activePage.totalJobs} pekerjaan) • Ctrl+Scroll / tombol Zoom (100–1000%) • Tarik peta saat zoom • Geser kotak callout tersimpan ke Neon.
                </span>
              </div>
            )}
          </div>
        </div>

      </div>
    </div>
  );
}
