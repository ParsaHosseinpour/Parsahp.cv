import { useEffect, useRef, useState } from 'preact/hooks';
import type { ChallengeMode, RoundIndex } from '../../shared/protocol';

export interface TopBarRoundTab {
  roundIdx: RoundIndex;
  name: string;
  shortName: string;
  score?: number;
  completed: boolean;
  accessible: boolean;
}

export interface TopBarProps {
  dayNumber: number;
  mode: ChallengeMode;
  dailyCompleted: boolean;
  activeCount: number;
  wsConnected: boolean;
  pulseCountry: string | null;
  pulseSeq: number;
  muted: boolean;
  onToggleMute: () => void;
  onSelectMode: (mode: ChallengeMode) => void;
  tabs: TopBarRoundTab[];
  activeRoundIdx: RoundIndex;
  showingSlip: boolean;
  canShowSlip: boolean;
  onSelectRound: (roundIdx: RoundIndex) => void;
  onSelectSlip: () => void;
}

function formatSerial(dayNumber: number): string {
  return `#${String(Math.max(1, dayNumber)).padStart(3, '0')}`;
}

function getScorePipTier(score?: number): string {
  if (score === undefined) return '';
  if (score >= 170) return 'led-pip--pass';
  if (score >= 110) return 'led-pip--operator';
  return 'led-pip--truth';
}

export function TopBar(props: TopBarProps) {
  const {
    dayNumber,
    mode,
    dailyCompleted,
    activeCount,
    wsConnected,
    pulseCountry,
    pulseSeq,
    muted,
    onToggleMute,
    onSelectMode,
    tabs,
    activeRoundIdx,
    showingSlip,
    canShowSlip,
    onSelectRound,
    onSelectSlip,
  } = props;

  const freePlayUnlocked = dailyCompleted;
  const displayLiveCount = Math.max(wsConnected ? 1 : 0, activeCount);
  const [lockNotice, setLockNotice] = useState(false);
  const lockTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (lockTimerRef.current !== null) {
        window.clearTimeout(lockTimerRef.current);
      }
    };
  }, []);

  const triggerLockNotice = () => {
    setLockNotice(true);
    if (lockTimerRef.current !== null) {
      window.clearTimeout(lockTimerRef.current);
    }
    lockTimerRef.current = window.setTimeout(() => {
      setLockNotice(false);
      lockTimerRef.current = null;
    }, 2600);
  };

  return (
    <>
      <header class="topbar" role="banner">
        <div class="topbar-brand">
          <svg
            class="brand-mark"
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
          >
            <rect
              x="1.5"
              y="1.5"
              width="21"
              height="21"
              rx="3"
              fill="#0B0E1D"
              stroke="#FFBE0B"
              stroke-width="2"
            />
            <circle cx="12" cy="12" r="6" stroke="#00F0FF" stroke-width="1.8" />
            <line x1="12" y1="3.5" x2="12" y2="7.5" stroke="#FFBE0B" stroke-width="1.8" />
            <line x1="12" y1="16.5" x2="12" y2="20.5" stroke="#FFBE0B" stroke-width="1.8" />
            <line x1="3.5" y1="12" x2="7.5" y2="12" stroke="#FFBE0B" stroke-width="1.8" />
            <line x1="16.5" y1="12" x2="20.5" y2="12" stroke="#FFBE0B" stroke-width="1.8" />
            <circle cx="12" cy="12" r="2.2" fill="#FF2A6D" />
          </svg>
          <span class="brand-title">CALIBRATE</span>
          <span
            class={
              mode === 'practice'
                ? 'brand-serial brand-serial--practice'
                : 'brand-serial'
            }
          >
            {mode === 'daily' ? formatSerial(dayNumber) : 'FREE PLAY'}
          </span>
        </div>

        <div class="topbar-controls">
          <div class="topbar-cell">
            <div
              class="presence-pill"
              title={
                wsConnected
                  ? `${displayLiveCount} players live on today's cabinet`
                  : 'Connecting to live edge cabinet'
              }
            >
              <span
                class={[
                  'led-pip',
                  wsConnected
                    ? pulseCountry
                      ? 'led-pip--pulse'
                      : 'led-pip--pass'
                    : 'led-pip--idle',
                ].join(' ')}
                aria-hidden="true"
              />
              <span class="presence-count">{displayLiveCount}</span>
              <span class="presence-label">LIVE</span>
              {pulseCountry && (
                <span key={pulseSeq} class="presence-country">
                  {pulseCountry}
                </span>
              )}
            </div>
          </div>

          <div class="topbar-cell">
            <button
              type="button"
              class={muted ? 'sound-btn sound-btn--muted' : 'sound-btn'}
              onClick={onToggleMute}
              aria-pressed={!muted}
              title={muted ? 'Enable arcade SFX' : 'Mute arcade SFX'}
            >
              {muted ? (
                <svg class="sound-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 6.2H5.2L8.5 3.3V12.7L5.2 9.8H2.5V6.2Z"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linejoin="round"
                  />
                  <path
                    d="M11 6L14 10M14 6L11 10"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                </svg>
              ) : (
                <svg class="sound-icon" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 6.2H5.2L8.5 3.3V12.7L5.2 9.8H2.5V6.2Z"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linejoin="round"
                  />
                  <path
                    d="M11 5.6C11.9 6.3 12.4 7.1 12.4 8C12.4 8.9 11.9 9.7 11 10.4"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                  <path
                    d="M12.7 3.8C14 4.9 14.7 6.4 14.7 8C14.7 9.6 14 11.1 12.7 12.2"
                    stroke="currentColor"
                    stroke-width="1.5"
                    stroke-linecap="round"
                  />
                </svg>
              )}
              <span class="sound-label">{muted ? 'MUTE' : 'SFX'}</span>
            </button>
          </div>

          <div class="topbar-cell topbar-cell--mode">
            <div class="mode-switch" role="group" aria-label="Arcade mode">
              <button
                type="button"
                class={[
                  'mode-switch-btn',
                  mode === 'daily' ? 'mode-switch-btn--active' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => onSelectMode('daily')}
                aria-pressed={mode === 'daily'}
              >
                <span
                  class={[
                    'rocker-led',
                    mode === 'daily' ? 'rocker-led--pass' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  aria-hidden="true"
                />
                <span>DAILY</span>
              </button>
              <button
                type="button"
                class={[
                  'mode-switch-btn',
                  mode === 'practice' ? 'mode-switch-btn--active-practice' : '',
                  !freePlayUnlocked ? 'mode-switch-btn--locked' : '',
                  freePlayUnlocked && mode === 'daily'
                    ? 'mode-switch-btn--highlight'
                    : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                aria-disabled={!freePlayUnlocked}
                aria-describedby={!freePlayUnlocked ? 'freeplay-lock-hint' : undefined}
                onClick={() => {
                  if (freePlayUnlocked) {
                    setLockNotice(false);
                    onSelectMode('practice');
                  } else {
                    triggerLockNotice();
                  }
                }}
                aria-pressed={mode === 'practice'}
                title={
                  freePlayUnlocked
                    ? 'Open Free Play for unlimited practice runs'
                    : "Complete today's 5 stages to unlock Free Play"
                }
              >
                {!freePlayUnlocked ? (
                  <svg class="lock-glyph" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                    <rect
                      x="2.2"
                      y="5.3"
                      width="7.6"
                      height="5.2"
                      rx="1"
                      stroke="currentColor"
                      stroke-width="1.3"
                    />
                    <path
                      d="M3.8 5.3V3.8C3.8 2.6 4.8 1.6 6 1.6C7.2 1.6 8.2 2.6 8.2 3.8V5.3"
                      stroke="currentColor"
                      stroke-width="1.3"
                    />
                  </svg>
                ) : (
                  <span
                    class={[
                      'rocker-led',
                      mode === 'practice' ? 'rocker-led--operator' : 'rocker-led--ready',
                    ].join(' ')}
                    aria-hidden="true"
                  />
                )}
                <span class="round-tab-full">FREE PLAY</span>
                <span class="round-tab-short">FREE</span>
              </button>
            </div>
            {!freePlayUnlocked && (
              <span id="freeplay-lock-hint" class="sr-only">
                Complete today's 5 stages to unlock Free Play.
              </span>
            )}
            {lockNotice && !freePlayUnlocked && (
              <span class="topbar-lock-toast" role="status" aria-live="polite">
                Clear all 5 daily stages to unlock Free Play
              </span>
            )}
          </div>
        </div>
      </header>

      <nav
        class={canShowSlip ? 'round-rail round-rail--with-slip' : 'round-rail'}
        aria-label="Arcade stages"
      >
        {tabs.map((tab) => {
          const isActive = !showingSlip && activeRoundIdx === tab.roundIdx;
          const className = [
            'round-tab',
            isActive ? 'round-tab--active' : '',
            tab.completed ? 'round-tab--done' : '',
            !tab.accessible ? 'round-tab--future' : '',
          ]
            .filter(Boolean)
            .join(' ');

          const pipClass = [
            'led-pip',
            'round-tab-pip',
            isActive
              ? 'led-pip--active'
              : tab.completed
                ? getScorePipTier(tab.score)
                : 'led-pip--hollow',
          ]
            .filter(Boolean)
            .join(' ');

          return (
            <button
              key={tab.roundIdx}
              type="button"
              class={className}
              disabled={!tab.accessible}
              onClick={() => onSelectRound(tab.roundIdx)}
              aria-current={isActive ? 'step' : undefined}
              title={`${tab.roundIdx + 1}. ${tab.name}${
                tab.completed && tab.score !== undefined ? ` (${tab.score}/200)` : ''
              }`}
            >
              <span class="round-tab-label">
                <span class={pipClass} aria-hidden="true" />
                <span class="round-tab-idx">{tab.roundIdx + 1}.</span>
                <span class="round-tab-name round-tab-full">{tab.name}</span>
                <span class="round-tab-name round-tab-short">{tab.shortName}</span>
              </span>
              {tab.completed && tab.score !== undefined && (
                <span class="round-tab-score">{tab.score}</span>
              )}
            </button>
          );
        })}

        {canShowSlip && (
          <button
            type="button"
            class={[
              'round-tab round-tab--slip',
              showingSlip ? 'round-tab--active' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            onClick={onSelectSlip}
            aria-current={showingSlip ? 'page' : undefined}
            title="View High-Score Result Card"
          >
            <span
              class={[
                'led-pip',
                'round-tab-pip',
                showingSlip ? 'led-pip--active' : 'led-pip--gold',
              ].join(' ')}
              aria-hidden="true"
            />
            <span class="round-tab-full">Result</span>
            <span class="round-tab-short">Result</span>
          </button>
        )}
      </nav>
    </>
  );
}
