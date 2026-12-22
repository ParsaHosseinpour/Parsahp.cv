import { useEffect, useRef } from 'preact/hooks';
import type { ApiTelemetryResponse } from '../../shared/protocol';

export interface TelemetryDrawerProps {
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onRefreshPing: () => void;
  refreshing: boolean;
  colo: string;
  country: string;
  rttMs: number | null;
  activeCount: number;
  todayPlays: number;
  telemetry: ApiTelemetryResponse | null;
}

export function TelemetryDrawer(props: TelemetryDrawerProps) {
  const {
    open,
    onToggle,
    onClose,
    onRefreshPing,
    refreshing,
    colo,
    country,
    rttMs,
    activeCount,
    todayPlays,
    telemetry,
  } = props;

  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const sheet = document.getElementById('telemetry-sheet');
    if (sheet) {
      if (open) {
        sheet.removeAttribute('inert');
      } else {
        sheet.setAttribute('inert', '');
      }
    }

    if (open && !wasOpenRef.current) {
      closeBtnRef.current?.focus({ preventScroll: true });
    } else if (!open && wasOpenRef.current) {
      triggerBtnRef.current?.focus({ preventScroll: true });
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const effectiveColo = telemetry?.colo || colo || 'EDGE';
  const effectiveCountry = telemetry?.country || country || '--';
  const effectiveActive = telemetry ? telemetry.activeCount : activeCount;
  const effectiveCompleted = telemetry ? telemetry.completedRunsCount : todayPlays;
  const archivePlays = telemetry?.archiveTotalPlays ?? 0;
  const archiveDays = telemetry?.archiveDaysCount ?? 0;

  return (
    <>
      {open && (
        <div
          class="telemetry-backdrop"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <section
        id="telemetry-sheet"
        class={open ? 'telemetry-sheet telemetry-sheet--open' : 'telemetry-sheet'}
        aria-label="Arcade Service Diagnostics"
        aria-hidden={!open}
      >
        <div class="telemetry-inner">
          <div class="telemetry-head">
            <div class="telemetry-title-group">
              <span class="led-pip led-pip--pass" aria-hidden="true" />
              <h2 class="telemetry-title">ARCADE SERVICE DIAGNOSTICS</h2>
            </div>
            <div class="telemetry-head-actions">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                onClick={onRefreshPing}
                disabled={refreshing}
              >
                {refreshing ? 'PINGING...' : 'TEST PING'}
              </button>
              <button
                ref={closeBtnRef}
                type="button"
                class="btn btn-gold btn-sm"
                onClick={onClose}
              >
                CLOSE
              </button>
            </div>
          </div>

          <div class="telemetry-grid">
            <div class="telemetry-metric">
              <span class="telemetry-metric-label">Edge PoP</span>
              <span class="telemetry-metric-val telemetry-metric-val--accent">
                {effectiveColo}
              </span>
            </div>
            <div class="telemetry-metric">
              <span class="telemetry-metric-label">Measured RTT</span>
              <span class="telemetry-metric-val telemetry-metric-val--emerald">
                {rttMs !== null ? `${rttMs} ms` : '--'}
              </span>
            </div>
            <div class="telemetry-metric">
              <span class="telemetry-metric-label">Live WebSockets</span>
              <span class="telemetry-metric-val telemetry-metric-val--gold">
                {effectiveActive}
              </span>
            </div>
            <div class="telemetry-metric">
              <span class="telemetry-metric-label">Today's Plays</span>
              <span class="telemetry-metric-val">{effectiveCompleted}</span>
            </div>
            <div class="telemetry-metric">
              <span class="telemetry-metric-label">D1 Archive</span>
              <span class="telemetry-metric-val">
                {archivePlays}
                {archiveDays > 0 ? ` / ${archiveDays}d` : ''}
              </span>
            </div>
          </div>

          <div class="telemetry-body">
            <div class="telemetry-spec">
              <h3 class="telemetry-section-title">Cabinet Hardware &amp; Stack</h3>
              <ul class="telemetry-spec-list">
                <li>
                  <span class="telemetry-spec-key">Runtime</span>
                  <span>Cloudflare Worker + Static Assets at parsahp.cv</span>
                </li>
                <li>
                  <span class="telemetry-spec-key">Live State</span>
                  <span>
                    SQLite Durable Object per UTC day (DailyChallengeDO) with WebSocket
                    Hibernation
                  </span>
                </li>
                <li>
                  <span class="telemetry-spec-key">Archive</span>
                  <span>
                    Cloudflare D1 high-score cards, daily rollups, and edge-rendered SVG
                    OpenGraph cards
                  </span>
                </li>
                <li>
                  <span class="telemetry-spec-key">Scoring</span>
                  <span>
                    Isomorphic TypeScript geometry engine (Sutherland-Hodgman, Shoelace,
                    centroid) verified server-side from raw coordinates
                  </span>
                </li>
              </ul>
            </div>

            <div class="telemetry-links">
              <h3 class="telemetry-section-title">Arcade by Parsa</h3>
              <p class="telemetry-note">
                Zero-login retro precision cabinet. Region {effectiveCountry}. Zero cookies
                or tracking scripts.
              </p>
              <div class="telemetry-link-row">
                <a
                  class="telemetry-link"
                  href="https://parsahp.cv"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  parsahp.cv
                </a>
                <a
                  class="telemetry-link"
                  href="https://github.com/ParsaHosseinpour"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  GitHub
                </a>
                <a
                  class="telemetry-link"
                  href="https://linkedin.com/in/parsahp"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  LinkedIn
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <footer class="telemetry-footer" role="contentinfo">
        <div class="footer-left">
          <span class="footer-item">
            <a class="footer-domain" href="https://parsahp.cv">
              parsahp.cv
            </a>
          </span>
          <span class="footer-item footer-credit">Arcade by Parsa</span>
        </div>

        <button
          ref={triggerBtnRef}
          type="button"
          class={open ? 'telemetry-trigger telemetry-trigger--open' : 'telemetry-trigger'}
          onClick={onToggle}
          aria-expanded={open}
          aria-controls="telemetry-sheet"
        >
          <span class="led-pip led-pip--pass telemetry-trigger-led" aria-hidden="true" />
          <span class="telemetry-trigger-seg mono">{effectiveColo}</span>
          <span class="telemetry-trigger-seg mono">
            {rttMs !== null ? `${rttMs}ms` : '--'}
          </span>
          <span class="telemetry-trigger-seg">SYSTEM</span>
        </button>
      </footer>
    </>
  );
}
