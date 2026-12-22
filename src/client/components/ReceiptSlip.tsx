import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  computeBellCurveGeometry,
  computeRadarPolygon,
  diagnoseOperatorProfile,
  formatCertificateSerial,
  generateBarcodeBars,
  getCalibrationGrade,
  parseSignedGaugeOffset,
  type RoundSummaryLike,
} from '../../shared/certificate';
import type {
  ChallengeMode,
  CompletedRoundSummary,
  RoundIndex,
} from '../../shared/protocol';
import { formatDayNumber, ROUND_NAMES } from '../../shared/rounds';
import {
  formatReceiptText,
  formatTopPercent,
  MAX_ROUND_SCORE,
  MAX_TOTAL_SCORE,
} from '../../shared/scoring';
import type { CareerStats } from '../state/storage';
import { shareOrDownloadSlipPng } from './ShareSlipCanvas';

export interface ReceiptSlipProps {
  mode: ChallengeMode;
  dayNumber: number;
  dateUTC: string;
  totalScore: number;
  percentile: number;
  rounds: CompletedRoundSummary[];
  shareUrl?: string;
  shareId?: string;
  completing: boolean;
  stats: CareerStats;
  onInspectRound: (roundIdx: RoundIndex) => void;
  onOpenFreeBench: () => void;
  onNewPracticeRun: () => void;
}

function useIndexOdometer(target: number, durationMs = 520): number {
  const [value, setValue] = useState<number>(target);

  useEffect(() => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion || target <= 0) {
      setValue(target);
      return;
    }

    let rafId = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setValue(Math.round(target * eased));
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setValue(target);
      }
    };

    setValue(0);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [target, durationMs]);

  return value;
}

function formatSignedRowError(round: CompletedRoundSummary): string {
  const d = round.details;
  if (d) {
    switch (d.kind) {
      case 'chrono': {
        const ms = Math.round(d.signedDeltaMs);
        if (ms === 0) return '0ms';
        return `${ms > 0 ? '+' : ''}${ms}ms`;
      }
      case 'deflection': {
        const deg = d.signedDeltaDeg;
        if (Math.abs(deg) < 0.05) return '0.0°';
        return `${deg > 0 ? '+' : ''}${deg.toFixed(1)}°`;
      }
      case 'aperture': {
        const pct = d.signedDeltaPct;
        if (Math.abs(pct) < 0.05) return '0.0%';
        return `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
      }
      default:
        break;
    }
  }
  return round.errorDisplay;
}

/** Build a crisp 4-point arcade star polygon string centered at (cx, cy). */
function starPoints(cx: number, cy: number, outerR: number, innerR: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 8; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerR : innerR;
    pts.push(`${(cx + Math.cos(angle) * r).toFixed(2)},${(cy + Math.sin(angle) * r).toFixed(2)}`);
  }
  return pts.join(' ');
}

async function copyText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

function formatNextDailyCountdown(): string {
  const now = new Date();
  const nextUtcMidnight = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  const totalSec = Math.max(0, Math.floor((nextUtcMidnight - now.getTime()) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function ReceiptSlip(props: ReceiptSlipProps) {
  const {
    mode,
    dayNumber,
    dateUTC,
    totalScore,
    percentile,
    rounds,
    shareUrl,
    shareId,
    completing,
    stats,
    onInspectRound,
    onOpenFreeBench,
    onNewPracticeRun,
  } = props;

  const [feedback, setFeedback] = useState<string | null>(null);
  const [renderingPng, setRenderingPng] = useState(false);
  const [countdown, setCountdown] = useState<string>(() => formatNextDailyCountdown());
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      setCountdown(formatNextDailyCountdown());
    }, 1000);
    return () => {
      window.clearInterval(id);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const sortedRounds = useMemo(
    () => [...rounds].sort((a, b) => a.roundIdx - b.roundIdx),
    [rounds]
  );

  const grade = useMemo(() => getCalibrationGrade(totalScore), [totalScore]);
  const profile = useMemo(
    () => diagnoseOperatorProfile(sortedRounds as RoundSummaryLike[]),
    [sortedRounds]
  );
  const serial = useMemo(
    () =>
      formatCertificateSerial(
        dayNumber,
        totalScore,
        mode === 'daily' ? shareId : undefined
      ),
    [dayNumber, totalScore, mode, shareId]
  );
  const radar = useMemo(() => computeRadarPolygon(sortedRounds), [sortedRounds]);
  const bell = useMemo(() => computeBellCurveGeometry(percentile), [percentile]);
  const barcodeBars = useMemo(() => generateBarcodeBars(serial), [serial]);

  const animatedIndex = useIndexOdometer(totalScore, 340);

  const resolvedShareUrl =
    shareUrl ||
    (shareId && typeof window !== 'undefined'
      ? `${window.location.origin}/s/${shareId}`
      : 'https://parsahp.cv');

  const showNotice = (msg: string) => {
    setFeedback(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setFeedback((prev) => (prev === msg ? null : prev));
      noticeTimerRef.current = null;
    }, 2600);
  };

  const handleCopySlip = async () => {
    const text = formatReceiptText({
      dayNumber,
      dateUTC,
      totalScore,
      percentile,
      rounds: sortedRounds,
      shareUrl: mode === 'daily' ? resolvedShareUrl : 'https://parsahp.cv',
    });
    const ok = await copyText(text);
    showNotice(ok ? 'HIGH-SCORE SLIP COPIED!' : 'Clipboard copy unavailable');
  };

  const handleCopyLink = async () => {
    const ok = await copyText(resolvedShareUrl);
    showNotice(ok ? `COPIED ${resolvedShareUrl}` : 'Clipboard copy unavailable');
  };

  const handleShareCard = async () => {
    if (renderingPng) return;
    setRenderingPng(true);
    try {
      const outcome = await shareOrDownloadSlipPng({
        dayNumber,
        dateUTC,
        totalScore,
        percentile,
        rounds: sortedRounds,
        shareId: mode === 'daily' ? shareId : undefined,
        shareUrl: mode === 'daily' ? resolvedShareUrl : 'https://parsahp.cv',
        mode,
        streak: stats.currentStreak,
      });
      showNotice(
        outcome === 'shared'
          ? 'ARCADE HIGH-SCORE CARD READY!'
          : 'DOWNLOADED HIGH-SCORE CARD PNG!'
      );
    } catch {
      showNotice('Could not generate High-Score Card PNG');
    } finally {
      setRenderingPng(false);
    }
  };

  const marqueeHeading =
    mode === 'daily'
      ? `CALIBRATE #${formatDayNumber(dayNumber)}`
      : 'CALIBRATE FREE PLAY';

  // Radar SVG geometry constants
  const radarR = 76;
  const radarPolygonPoints = radar.vertices
    .map((v) => `${(v.x * radarR).toFixed(2)},${(v.y * radarR).toFixed(2)}`)
    .join(' ');

  // Bell curve SVG path constants (viewBox 0 0 220 50)
  const bellW = 204;
  const bellH = 36;
  const bellPadX = 8;
  const bellBaseY = 44;
  const bellLinePath = bell.curvePoints
    .map((pt, idx) => {
      const x = (bellPadX + pt.x * bellW).toFixed(2);
      const y = (bellBaseY - pt.y * bellH).toFixed(2);
      return `${idx === 0 ? 'M' : 'L'}${x},${y}`;
    })
    .join(' ');
  const bellAreaPath = `${bellLinePath} L${(bellPadX + bellW).toFixed(2)},${bellBaseY} L${bellPadX},${bellBaseY} Z`;
  const bellMarkerX = bellPadX + bell.markerX * bellW;
  const bellMarkerY = bellBaseY - bell.markerY * bellH;

  const personalBestDisplay = Math.max(
    stats.personalBest,
    mode === 'daily' ? totalScore : 0
  );

  const rankBadgeText = completing
    ? 'SAVING SCORE...'
    : mode === 'daily'
      ? `${formatTopPercent(percentile).toUpperCase()} WORLDWIDE`
      : `${formatTopPercent(percentile).toUpperCase()} FREE PLAY`;

  const shortTitleUpper = grade.shortTitle.toUpperCase();

  return (
    <div class="receipt-viewport">
      <article
        class="receipt-card"
        aria-label="Retro Arcade High-Score Result Card"
      >
        <span class="card-bolt card-bolt--bl" aria-hidden="true" />
        <span class="card-bolt card-bolt--br" aria-hidden="true" />

        {/* Gold Arcade Marquee Top Stripe */}
        <header class="receipt-marquee">
          <div class="receipt-marquee-left">
            <h1 class="receipt-marquee-title">{marqueeHeading}</h1>
            <span class="receipt-marquee-meta">{dateUTC}</span>
          </div>
          <span class="receipt-serial-pill">{serial}</span>
        </header>

        <div class="cert-columns">
          {/* LEFT SPECIMEN COLUMN: Rank Stamp + 5-Axis Vector Radar + Operator Archetype */}
          <div class="cert-col-left">
            <div class="cert-left-top">
              <div class="cert-mode-cluster">
                <span class="cert-mode-tag">
                  {mode === 'daily' ? 'OFFICIAL DAILY' : 'FREE PLAY RUN'}
                </span>
                <span class="cert-grade-title">{grade.title}</span>
              </div>

              {/* Rotated -7deg Glowing Arcade Rank Stamp */}
              <div
                class="cert-seal-wrap"
                title={`${grade.stampLabel}: ${grade.title}`}
              >
                <svg
                  class="cert-seal-svg"
                  viewBox="0 0 110 110"
                  aria-label={`${grade.stampLabel} ${grade.title}`}
                >
                  <circle
                    cx="55"
                    cy="55"
                    r="51"
                    fill="#0B0E1D"
                    stroke={grade.ringHex}
                    stroke-width="3.2"
                  />
                  <circle
                    cx="55"
                    cy="55"
                    r="44.5"
                    fill="none"
                    stroke={grade.ringHex}
                    stroke-opacity="0.72"
                    stroke-width="1.3"
                  />
                  <line
                    x1="17"
                    y1="42"
                    x2="93"
                    y2="42"
                    stroke={grade.ringHex}
                    stroke-opacity="0.45"
                    stroke-width="1.2"
                  />
                  <line
                    x1="17"
                    y1="68"
                    x2="93"
                    y2="68"
                    stroke={grade.ringHex}
                    stroke-opacity="0.45"
                    stroke-width="1.2"
                  />
                  <text
                    x="55"
                    y="35"
                    text-anchor="middle"
                    fill={grade.ringHex}
                    font-family="'Press Start 2P', monospace"
                    font-size={grade.stampLabel.length >= 8 ? '7.4' : '8.4'}
                  >
                    {grade.stampLabel}
                  </text>
                  <text
                    x="55"
                    y="59.5"
                    text-anchor="middle"
                    fill={grade.accentHex}
                    font-family="'Space Grotesk', sans-serif"
                    font-size={shortTitleUpper.length >= 9 ? '9.8' : '11.5'}
                    font-weight="700"
                    letter-spacing="0.04em"
                  >
                    {shortTitleUpper}
                  </text>
                  <text
                    x="55"
                    y="82"
                    text-anchor="middle"
                    fill="#93A1CC"
                    font-family="'JetBrains Mono', monospace"
                    font-size="9.5"
                    font-weight="700"
                  >
                    #{formatDayNumber(dayNumber)}
                  </text>
                </svg>
              </div>
            </div>

            {/* 5-Axis Vector Arcade Stat Radar */}
            <div class="cert-radar-stage">
              <svg
                class="cert-radar-svg"
                viewBox="-162 -118 324 236"
                role="img"
                aria-label="5-axis arcade stat radar"
              >
                {/* Concentric glowing indigo/cyan radar rings */}
                {[0.25, 0.5, 0.75, 1.0].map((frac) => (
                  <circle
                    key={frac}
                    cx="0"
                    cy="0"
                    r={(radarR * frac).toFixed(2)}
                    fill="none"
                    stroke={frac === 1 ? '#00F0FF' : '#2C3A73'}
                    stroke-opacity={frac === 1 ? '0.55' : '0.9'}
                    stroke-width={frac === 1 ? '1.5' : '1'}
                    stroke-dasharray={frac < 1 ? '3 3' : undefined}
                  />
                ))}

                {/* 5 spoke axes */}
                {radar.axes.map((axis) => (
                  <line
                    key={`spoke-${axis.roundIdx}`}
                    x1="0"
                    y1="0"
                    x2={(axis.unitX * radarR).toFixed(2)}
                    y2={(axis.unitY * radarR).toFixed(2)}
                    stroke="#2B3970"
                    stroke-width="1"
                  />
                ))}

                {/* Electric cyan translucent radar polygon */}
                <polygon
                  points={radarPolygonPoints}
                  fill="rgba(0, 240, 255, 0.20)"
                  stroke="#00F0FF"
                  stroke-width="2.4"
                  stroke-linejoin="round"
                />

                {/* Hot cherry center bullseye */}
                <circle cx="0" cy="0" r="3.4" fill="#FF2A6D" />
                <circle cx="0" cy="0" r="1.3" fill="#FFFFFF" />

                {/* Interactive gold vertex stars + axis labels */}
                {radar.axes.map((axis) => {
                  const vx = axis.x * radarR;
                  const vy = axis.y * radarR;
                  const lx = axis.labelX * (radarR + 5);
                  const ly = axis.labelY * (radarR + 5);
                  const isStrongest = axis.roundIdx === profile.strongestIdx;
                  const nameYOffset =
                    axis.roundIdx === 0
                      ? -8
                      : axis.roundIdx === 2 || axis.roundIdx === 3
                        ? 4
                        : -4;

                  return (
                    <g
                      key={axis.roundIdx}
                      class="cert-radar-axis-hit"
                      role="button"
                      tabIndex={0}
                      aria-label={`Inspect ${axis.name} (${axis.score} of 200)`}
                      onClick={() => onInspectRound(axis.roundIdx)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onInspectRound(axis.roundIdx);
                        }
                      }}
                    >
                      <title>{`Inspect ${axis.name}: ${axis.score}/200`}</title>
                      <circle
                        cx={vx.toFixed(2)}
                        cy={vy.toFixed(2)}
                        r="12"
                        fill="transparent"
                      />
                      <circle
                        class="cert-radar-focus-ring"
                        cx={vx.toFixed(2)}
                        cy={vy.toFixed(2)}
                        r="11.5"
                        fill="none"
                        stroke="#FFBE0B"
                        stroke-width="2"
                      />
                      <polygon
                        points={starPoints(
                          vx,
                          vy,
                          isStrongest ? 7.2 : 5.6,
                          isStrongest ? 3.1 : 2.4
                        )}
                        fill="#FFBE0B"
                        stroke="#050711"
                        stroke-width="1.2"
                      />
                      <circle
                        class="cert-radar-vertex"
                        cx={vx.toFixed(2)}
                        cy={vy.toFixed(2)}
                        r="1.8"
                        fill="#FFFFFF"
                      />
                      <text
                        class="cert-radar-label"
                        x={lx.toFixed(2)}
                        y={(ly + nameYOffset).toFixed(2)}
                        text-anchor={axis.textAnchor}
                      >
                        {axis.name}
                      </text>
                      <text
                        class="cert-radar-score-tag"
                        x={lx.toFixed(2)}
                        y={(ly + nameYOffset + 13).toFixed(2)}
                        text-anchor={axis.textAnchor}
                      >
                        {axis.score}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Operator Archetype Card */}
            <div class="cert-diagnosis">
              <span class="cert-diagnosis-kicker">OPERATOR ARCHETYPE</span>
              <h2 class="cert-diagnosis-headline">{profile.headline}</h2>
              <p class="cert-diagnosis-note">{profile.note}</p>
            </div>
          </div>

          {/* RIGHT HIGH-SCORE LEDGER COLUMN: Odometer + Vector Bell Curve + 5 Stage Rows */}
          <div class="cert-col-right">
            <div class="cert-index-band">
              <div class="cert-index-readout">
                <div class="cert-index-number-row">
                  <span
                    class="cert-index-score"
                    aria-label={`Total score ${totalScore} out of ${MAX_TOTAL_SCORE}`}
                  >
                    {animatedIndex}
                  </span>
                  <span class="cert-index-denom">/ {MAX_TOTAL_SCORE}</span>
                </div>
                <span class="cert-rank-badge">{rankBadgeText}</span>
              </div>

              {/* Inline Glowing Vector Global Bell Curve */}
              <div class="cert-bell-panel">
                <div class="cert-bell-header">
                  <span>GLOBAL CURVE</span>
                  <span class="mono cert-bell-pct">P{percentile.toFixed(1)}</span>
                </div>
                <svg
                  class="cert-bell-svg"
                  viewBox="0 0 220 50"
                  role="img"
                  aria-label={`Global distribution bell curve at ${formatTopPercent(percentile)}`}
                >
                  <path d={bellAreaPath} fill="rgba(0, 240, 255, 0.16)" />
                  <path
                    d={bellLinePath}
                    fill="none"
                    stroke="#00F0FF"
                    stroke-width="1.8"
                  />
                  <line
                    x1={bellPadX}
                    y1={bellBaseY}
                    x2={bellPadX + bellW}
                    y2={bellBaseY}
                    stroke="#2B3970"
                    stroke-width="1.2"
                  />
                  <line
                    x1={bellMarkerX.toFixed(2)}
                    y1={bellBaseY}
                    x2={bellMarkerX.toFixed(2)}
                    y2="5"
                    stroke="#FF2A6D"
                    stroke-width="2.2"
                  />
                  <circle
                    cx={bellMarkerX.toFixed(2)}
                    cy={bellMarkerY.toFixed(2)}
                    r="3.8"
                    fill="#FF2A6D"
                    stroke="#FFFFFF"
                    stroke-width="1.4"
                  />
                </svg>
              </div>
            </div>

            {/* 5-Round Arcade Stage Breakdown */}
            <div class="cert-ledger" aria-label="Five-stage score breakdown">
              <div class="cert-ledger-head" aria-hidden="true">
                <span>Stage</span>
                <span class="cert-ledger-head-err">Error</span>
                <span class="cert-ledger-head-gauge">Tolerance</span>
                <span class="cert-ledger-head-score">Score</span>
              </div>

              {sortedRounds.map((r) => {
                const gauge = parseSignedGaugeOffset(r);
                const errLabel = formatSignedRowError(r);
                const offsetPct = gauge.signedOffset * 44; // -44%..+44% from center
                const pipLeft = 50 + offsetPct;
                const fillLeft = Math.min(50, pipLeft);
                const fillWidth = Math.abs(offsetPct);
                const tierSuffix =
                  r.score >= 170 ? 'pass' : r.score >= 110 ? '' : 'recal';
                const scoreColorClass =
                  r.score >= 170
                    ? 'cert-row-score--pass'
                    : r.score >= 110
                      ? 'cert-row-score--mid'
                      : 'cert-row-score--recal';

                return (
                  <button
                    key={r.roundIdx}
                    type="button"
                    class="cert-row"
                    onClick={() => onInspectRound(r.roundIdx)}
                    title={`Inspect ${ROUND_NAMES[r.roundIdx]} stage replay`}
                  >
                    <span class="cert-row-name">
                      <span class="cert-row-num">{r.roundIdx + 1}.</span>
                      <span>{ROUND_NAMES[r.roundIdx]}</span>
                    </span>
                    <span class="cert-row-err">{errLabel}</span>
                    <span
                      class="tol-gauge"
                      aria-hidden="true"
                      title={
                        gauge.isDirectional
                          ? `Signed deviation: ${errLabel}`
                          : `Radial error: ${errLabel}`
                      }
                    >
                      <span class="tol-gauge-tick tol-gauge-tick--q1" />
                      <span class="tol-gauge-tick tol-gauge-tick--q3" />
                      {fillWidth > 0.6 && (
                        <span
                          class={[
                            'tol-gauge-fill',
                            tierSuffix ? `tol-gauge-fill--${tierSuffix}` : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          style={{
                            left: `${fillLeft.toFixed(2)}%`,
                            width: `${fillWidth.toFixed(2)}%`,
                          }}
                        />
                      )}
                      <span class="tol-gauge-zero" />
                      <span
                        class={[
                          'tol-gauge-pip',
                          tierSuffix ? `tol-gauge-pip--${tierSuffix}` : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        style={{ left: `${pipLeft.toFixed(2)}%` }}
                      />
                    </span>
                    <span class={`cert-row-score ${scoreColorClass}`}>
                      <span>
                        {r.score}
                        <span class="cert-row-max">/{MAX_ROUND_SCORE}</span>
                      </span>
                      <svg
                        class="cert-row-chevron"
                        viewBox="0 0 8 12"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M1.5 1.5L6 6L1.5 10.5"
                          stroke="currentColor"
                          stroke-width="1.8"
                          stroke-linecap="round"
                          stroke-linejoin="round"
                        />
                      </svg>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Perforated Arcade Ticket Tear-Off Footer */}
        <div class="cert-perforation" aria-hidden="true">
          <span class="cert-notch cert-notch--left" />
          <span class="cert-notch cert-notch--right" />
        </div>

        <footer class="cert-footer">
          <div class="cert-barcode-cluster">
            <div class="cert-barcode-box">
              <svg
                class="cert-barcode-svg"
                viewBox="0 0 136 24"
                preserveAspectRatio="none"
                role="img"
                aria-label={`Cartridge barcode ${serial}`}
              >
                {barcodeBars.map((bar, idx) => (
                  <rect
                    key={idx}
                    x={(bar.x * 136).toFixed(2)}
                    y="0"
                    width={Math.max(0.9, bar.w * 136).toFixed(2)}
                    height="24"
                    fill="#070914"
                  />
                ))}
              </svg>
              <span class="cert-barcode-text">{serial}</span>
            </div>

            <div class="cert-career-stats">
              <div class="cert-stat">
                <span class="cert-stat-label">STREAK</span>
                <span class="cert-stat-val">
                  {stats.currentStreak} {stats.currentStreak === 1 ? 'DAY' : 'DAYS'}
                </span>
              </div>
              <div class="cert-stat">
                <span class="cert-stat-label">HI-SCORE</span>
                <span class="cert-stat-val">{personalBestDisplay}</span>
              </div>
              <div class="cert-stat">
                <span class="cert-stat-label">NEXT DAILY</span>
                <span class="cert-stat-val cert-stat-val--cyan">{countdown}</span>
              </div>
            </div>
          </div>

          <div class="cert-actions">
            <button
              type="button"
              class="btn btn-gold"
              onClick={handleShareCard}
              disabled={renderingPng}
            >
              {renderingPng ? 'RENDERING...' : 'SHARE CARD'}
            </button>
            <button
              type="button"
              class="btn btn-secondary"
              onClick={handleCopySlip}
            >
              COPY SLIP
            </button>
            {mode === 'daily' && shareId && (
              <button
                type="button"
                class="btn btn-secondary"
                onClick={handleCopyLink}
              >
                COPY LINK
              </button>
            )}
            {mode === 'daily' ? (
              <button
                type="button"
                class="btn btn-primary"
                onClick={onOpenFreeBench}
              >
                FREE PLAY
              </button>
            ) : (
              <button
                type="button"
                class="btn btn-primary"
                onClick={onNewPracticeRun}
              >
                PLAY AGAIN
              </button>
            )}
          </div>
        </footer>

        {feedback && (
          <div class="cert-feedback" role="status" aria-live="polite">
            {feedback}
          </div>
        )}
      </article>
    </div>
  );
}
