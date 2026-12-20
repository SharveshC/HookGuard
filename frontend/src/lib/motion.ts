import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

const WATCHED_ENDPOINTS_KEY = "hookguard_watched_endpoints";

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (typeof window === "undefined" || !window.matchMedia) return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

function isFinePointer(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  return window.matchMedia("(pointer: fine)").matches;
}

/**
 * Subtle magnetic button translation clamped to ±3px on fine desktop pointers.
 */
export function useMagnetic<T extends HTMLElement>(maxOffset = 3) {
  const ref = useRef<T | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  const onPointerMove = useCallback(
    (event: React.PointerEvent<T>) => {
      if (reducedMotion || !isFinePointer()) return;
      const el = ref.current;
      if (!el || el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") {
        return;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const relX = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
      const relY = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
      const tx = Math.max(-maxOffset, Math.min(maxOffset, relX * maxOffset));
      const ty = Math.max(-maxOffset, Math.min(maxOffset, relY * maxOffset));
      el.style.transition = "transform 120ms cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0)`;
    },
    [maxOffset, reducedMotion],
  );

  const onPointerLeave = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.transition = reducedMotion
      ? "none"
      : "transform 260ms cubic-bezier(0.22, 1, 0.36, 1)";
    el.style.transform = "";
  }, [reducedMotion]);

  useEffect(() => {
    if (reducedMotion && ref.current) {
      ref.current.style.transform = "";
    }
  }, [reducedMotion]);

  return { ref, onPointerMove, onPointerLeave };
}

/**
 * Spring-damped velocity tilt clamped strictly to ±1.5deg.
 * Clears transform to `none` on settle so monospace text stays razor-sharp.
 */
export function useVelocityTilt<T extends HTMLElement>(maxDeg = 1.5) {
  const ref = useRef<T | null>(null);
  const reducedMotion = usePrefersReducedMotion();
  const stateRef = useRef({
    lastX: 0,
    lastY: 0,
    lastTime: 0,
    hasLast: false,
    targetRx: 0,
    targetRy: 0,
    rx: 0,
    ry: 0,
    vrx: 0,
    vry: 0,
    rafId: 0,
  });

  const stopRaf = useCallback(() => {
    if (stateRef.current.rafId) {
      window.cancelAnimationFrame(stateRef.current.rafId);
      stateRef.current.rafId = 0;
    }
  }, []);

  const tick = useCallback(() => {
    const el = ref.current;
    const s = stateRef.current;
    if (!el) {
      s.rafId = 0;
      return;
    }

    const stiffness = 0.22;
    const damping = 0.72;
    s.vrx = (s.vrx + (s.targetRx - s.rx) * stiffness) * damping;
    s.vry = (s.vry + (s.targetRy - s.ry) * stiffness) * damping;
    s.rx += s.vrx;
    s.ry += s.vry;

    // Gentle decay of velocity-driven target back to flat.
    s.targetRx *= 0.84;
    s.targetRy *= 0.84;

    const settled =
      Math.abs(s.rx) < 0.015 &&
      Math.abs(s.ry) < 0.015 &&
      Math.abs(s.vrx) < 0.015 &&
      Math.abs(s.vry) < 0.015 &&
      Math.abs(s.targetRx) < 0.015 &&
      Math.abs(s.targetRy) < 0.015;

    if (settled) {
      s.rx = 0;
      s.ry = 0;
      s.vrx = 0;
      s.vry = 0;
      s.targetRx = 0;
      s.targetRy = 0;
      s.rafId = 0;
      el.style.transform = "";
      return;
    }

    el.style.transform = `perspective(700px) rotateX(${s.rx.toFixed(3)}deg) rotateY(${s.ry.toFixed(3)}deg)`;
    s.rafId = window.requestAnimationFrame(tick);
  }, []);

  const onPointerMove = useCallback(
    (event: React.PointerEvent<T>) => {
      if (reducedMotion || !isFinePointer()) return;
      const s = stateRef.current;
      const now = performance.now();
      if (!s.hasLast) {
        s.lastX = event.clientX;
        s.lastY = event.clientY;
        s.lastTime = now;
        s.hasLast = true;
        return;
      }

      const dt = Math.max(8, now - s.lastTime);
      const vx = (event.clientX - s.lastX) / dt;
      const vy = (event.clientY - s.lastY) / dt;
      s.lastX = event.clientX;
      s.lastY = event.clientY;
      s.lastTime = now;

      s.targetRy = Math.max(-maxDeg, Math.min(maxDeg, vx * 1.1));
      s.targetRx = Math.max(-maxDeg, Math.min(maxDeg, -vy * 1.1));

      if (!s.rafId) {
        s.rafId = window.requestAnimationFrame(tick);
      }
    },
    [maxDeg, reducedMotion, tick],
  );

  const onPointerLeave = useCallback(() => {
    const s = stateRef.current;
    s.hasLast = false;
    s.targetRx = 0;
    s.targetRy = 0;
    if (!s.rafId && ref.current) {
      if (Math.abs(s.rx) > 0.01 || Math.abs(s.ry) > 0.01) {
        s.rafId = window.requestAnimationFrame(tick);
      } else {
        ref.current.style.transform = "";
      }
    }
  }, [tick]);

  useEffect(() => stopRaf, [stopRaf]);

  return { ref, onPointerMove, onPointerLeave };
}

export interface GlidingRect {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
  ready: boolean;
}

/**
 * Measures the active element inside `containerRef` and suppresses CSS
 * transitions on the first measurement so the indicator never flies from (0,0).
 */
export function useGlidingIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: string,
): GlidingRect {
  const [rect, setRect] = useState<GlidingRect>({
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    visible: false,
    ready: false,
  });
  const hasMeasuredRef = useRef(false);

  const measure = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;
    const target = container.querySelector<HTMLElement>(`[data-glide-key="${activeKey}"]`);
    if (!target) {
      setRect((prev) => ({ ...prev, visible: false }));
      return;
    }

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const x = targetRect.left - containerRect.left;
    const y = targetRect.top - containerRect.top;
    const wasReady = hasMeasuredRef.current;

    setRect({
      x,
      y,
      width: targetRect.width,
      height: targetRect.height,
      visible: targetRect.width > 0 && targetRect.height > 0,
      ready: wasReady,
    });

    if (!wasReady) {
      hasMeasuredRef.current = true;
      window.requestAnimationFrame(() => {
        setRect((prev) => (prev.ready ? prev : { ...prev, ready: true }));
      });
    }
  }, [activeKey, containerRef]);

  useLayoutEffect(() => {
    measure();
  }, [measure]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const ro = new ResizeObserver(measure);
    ro.observe(container);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [containerRef, measure]);

  return rect;
}

/**
 * Client-side localStorage persistence for watched/pinned endpoint IDs.
 */
export function useWatchedEndpoints() {
  const [watchedIds, setWatchedIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const raw = window.localStorage.getItem(WATCHED_ENDPOINTS_KEY);
      if (!raw) return [];
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  });

  const toggleWatched = useCallback((id: string) => {
    setWatchedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      try {
        window.localStorage.setItem(WATCHED_ENDPOINTS_KEY, JSON.stringify(next));
      } catch {
        /* ignore storage restrictions */
      }
      return next;
    });
  }, []);

  const isWatched = useCallback((id: string) => watchedIds.includes(id), [watchedIds]);

  return { watchedIds, isWatched, toggleWatched };
}
