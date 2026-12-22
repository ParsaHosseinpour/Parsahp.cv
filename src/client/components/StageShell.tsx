import { useEffect, useRef, useState } from 'preact/hooks';
import { getRoundVerdict } from '../../shared/certificate';
import type {
  AnyRawRoundInput,
  AnyRoundSpec,
  ChallengeMode,
  RoundIndex,
  RoundRevealPayload,
} from '../../shared/protocol';
import { formatTopPercent, MAX_ROUND_SCORE } from '../../shared/scoring';
import { createStageController } from '../canvas';
import type { StageController, StageDraftState } from '../canvas/types';

export interface StageShellProps {
  spec: AnyRoundSpec;
  seedKey: string;
  reveal: RoundRevealPayload | null;
  submitting: boolean;
  errorMessage: string | null;
  retryNonce: number;
  isLastRound: boolean;
  mode: ChallengeMode;
  onRoundStart: () => void;
  onSubmit: (rawInput: AnyRawRoundInput) => void;
  onAdvance: () => void;
}

const CONFIRM_LABELS: Record<RoundIndex, string> = {
  0: 'LOCK CUT',
  1: 'LOCK ANGLE',
  2: 'LOCK PIN',
  3: 'START',
  4: 'LOCK IRIS',
};

const IDLE_HINTS: Record<RoundIndex, string> = {
  0: 'Drag across the target to fire a laser cut.',
  1: 'Drag the cyan vector ray around the center turret.',
  2: 'Aim the crosshair and drop the balance pin on the core.',
  3: 'Tap START or press Space to launch the 1s beat.',
  4: 'Lock the target ring in memory, then slide the iris fader.',
};

const DRAFT_HINTS: Record<RoundIndex, string> = {
  0: 'Drag either emitter to fine-tune, or hit LOCK CUT.',
  1: 'Fine-tune your aim ray, or hit LOCK ANGLE.',
  2: 'Nudge the pin if needed, or hit LOCK PIN.',
  3: 'Lock into the rhythm, then tap STOP or Space on target!',
  4: 'Slide the fader to match, then hit LOCK IRIS.',
};

function useScoreOdometer(
  target: number | null,
  triggerKey: string,
  durationMs = 380
): number {
  const [display, setDisplay] = useState<number>(target ?? 0);

  useEffect(() => {
    if (target === null) {
      setDisplay(0);
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (reducedMotion || target <= 0) {
      setDisplay(target);
      return;
    }

    let rafId = 0;
    const start = performance.now();

    const tick = (now: number) => {
      const elapsed = now - start;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setDisplay(Math.round(target * eased));
      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setDisplay(target);
      }
    };

    setDisplay(0);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [target, triggerKey, durationMs]);

  return display;
}

function renderRevealReadouts(
  reveal: RoundRevealPayload,
  animatedScore: number,
  verdictKey: string
) {
  const { details, score, percentile, ghosts } = reveal;
  const rankText = formatTopPercent(percentile);
  const ghostCount = ghosts.length;
  const verdict = getRoundVerdict(score);

  const odometerCell = (
    <div class="readout-cell readout-cell--odometer">
      <span
        class="odometer-window"
        aria-label={`Score ${score} out of ${MAX_ROUND_SCORE}`}
      >
        <span>+{animatedScore}</span>
        <span class="odometer-denom">/ {MAX_ROUND_SCORE}</span>
      </span>
      <span
        key={verdictKey}
        class={`verdict-stamp verdict-stamp--${verdict.tone}`}
      >
        {verdict.label}
      </span>
    </div>
  );

  const trailingCells = (
    <>
      <div class="readout-cell">
        <span class="readout-val readout-val--operator">{rankText}</span>
      </div>
      <div class="readout-cell">
        <span class="readout-val readout-val--muted">{ghostCount} ghosts</span>
      </div>
    </>
  );

  switch (details.kind) {
    case 'bisect': {
      const highErr = reveal.errorVal > 1.5;
      return (
        <div class="readout-strip" aria-label="Stage result">
          {odometerCell}
          <div class="readout-cell">
            <span class="readout-key">Split</span>
            <span class="readout-val">
              {details.leftPct.toFixed(1)}% / {details.rightPct.toFixed(1)}%
            </span>
          </div>
          <div class="readout-cell">
            <span class="readout-key">Error</span>
            <span
              class={highErr ? 'readout-val readout-val--truth' : 'readout-val'}
            >
              {reveal.errorDisplay}
            </span>
          </div>
          {trailingCells}
        </div>
      );
    }

    case 'deflection': {
      const sign = details.signedDeltaDeg >= 0 ? '+' : '';
      const highErr = reveal.errorVal > 4;
      return (
        <div class="readout-strip" aria-label="Stage result">
          {odometerCell}
          <div class="readout-cell">
            <span class="readout-key">Aim</span>
            <span class="readout-val">{details.actualDeg.toFixed(1)}°</span>
          </div>
          <div class="readout-cell">
            <span class="readout-key">Delta</span>
            <span
              class={highErr ? 'readout-val readout-val--truth' : 'readout-val'}
            >
              {sign}
              {details.signedDeltaDeg.toFixed(1)}°
            </span>
          </div>
          {trailingCells}
        </div>
      );
    }

    case 'fulcrum': {
      return (
        <div class="readout-strip" aria-label="Stage result">
          {odometerCell}
          <div class="readout-cell">
            <span class="readout-key">Core</span>
            <span
              class={
                details.isLevel
                  ? 'readout-val readout-val--pass'
                  : 'readout-val readout-val--truth'
              }
            >
              {details.isLevel ? 'BALANCED' : 'TIPPED'}
            </span>
          </div>
          <div class="readout-cell">
            <span class="readout-key">Offset</span>
            <span class="readout-val">{reveal.errorDisplay}</span>
          </div>
          {trailingCells}
        </div>
      );
    }

    case 'chrono': {
      const sign = details.signedDeltaMs >= 0 ? '+' : '';
      const highErr = Math.abs(details.signedDeltaMs) > 220;
      return (
        <div class="readout-strip" aria-label="Stage result">
          {odometerCell}
          <div class="readout-cell">
            <span class="readout-key">Stopped</span>
            <span class="readout-val">
              {(details.actualMs / 1000).toFixed(2)} s
            </span>
          </div>
          <div class="readout-cell">
            <span class="readout-key">Delta</span>
            <span
              class={highErr ? 'readout-val readout-val--truth' : 'readout-val'}
            >
              {sign}
              {Math.round(details.signedDeltaMs)} ms
            </span>
          </div>
          {trailingCells}
        </div>
      );
    }

    case 'aperture': {
      const sign = details.signedDeltaPct >= 0 ? '+' : '';
      const highErr = reveal.errorVal > 4.5;
      return (
        <div class="readout-strip" aria-label="Stage result">
          {odometerCell}
          <div class="readout-cell">
            <span class="readout-key">Delta</span>
            <span
              class={highErr ? 'readout-val readout-val--truth' : 'readout-val'}
            >
              {sign}
              {details.signedDeltaPct.toFixed(1)}%
            </span>
          </div>
          <div class="readout-cell">
            <span class="readout-key">Error</span>
            <span class="readout-val">{reveal.errorDisplay}</span>
          </div>
          {trailingCells}
        </div>
      );
    }
  }
}

export function StageShell(props: StageShellProps) {
  const {
    spec,
    seedKey,
    reveal,
    submitting,
    errorMessage,
    retryNonce,
    isLastRound,
    onRoundStart,
    onSubmit,
    onAdvance,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<StageController | null>(null);
  const revealedForKeyRef = useRef<string | null>(null);

  const onRoundStartRef = useRef(onRoundStart);
  const onSubmitRef = useRef(onSubmit);
  const onAdvanceRef = useRef(onAdvance);
  onRoundStartRef.current = onRoundStart;
  onSubmitRef.current = onSubmit;
  onAdvanceRef.current = onAdvance;

  const [draftState, setDraftState] = useState<StageDraftState>({
    hasDraft: false,
    canConfirm: false,
    liveReadout: undefined,
    phase: spec.roundIdx === 3 ? 'idle' : 'ready',
  });

  const stageInstanceKey = `${seedKey}:${spec.roundIdx}`;
  const revealKey = reveal ? `${stageInstanceKey}:${reveal.score}` : stageInstanceKey;
  const animatedScore = useScoreOdometer(reveal ? reveal.score : null, revealKey, 280);

  // Mount fresh StageController whenever round index or seed changes
  useEffect(() => {
    const canvas = canvasRef.current;
    const frame = frameRef.current;
    if (!canvas || !frame) return;

    setDraftState({
      hasDraft: false,
      canConfirm: false,
      liveReadout: undefined,
      phase: reveal ? 'revealed' : spec.roundIdx === 3 ? 'idle' : 'ready',
    });

    const controller = createStageController(spec.roundIdx);
    controllerRef.current = controller;

    controller.mount(canvas, {
      onDraftState: (next) => {
        setDraftState(next);
      },
      onRoundStart: () => {
        onRoundStartRef.current();
      },
      onSubmit: (rawInput) => {
        onSubmitRef.current(rawInput);
      },
    });

    controller.setRound(spec, reveal);
    revealedForKeyRef.current = reveal ? stageInstanceKey : null;

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => {
        controller.resize();
      });
      observer.observe(frame);
    }

    const onWindowResize = () => controller.resize();
    window.addEventListener('resize', onWindowResize);

    return () => {
      window.removeEventListener('resize', onWindowResize);
      if (observer) observer.disconnect();
      controller.destroy();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [stageInstanceKey]);

  // Reset Chrono controller back to idle if server rejected a timed submission
  useEffect(() => {
    if (retryNonce === 0 || reveal) return;
    if (spec.roundIdx === 3 && controllerRef.current) {
      controllerRef.current.setRound(spec, null);
    }
  }, [retryNonce, reveal, spec]);

  // Trigger animated reveal when result arrives after user submission
  useEffect(() => {
    if (!reveal) return;
    if (revealedForKeyRef.current === stageInstanceKey) return;
    const controller = controllerRef.current;
    if (!controller) return;
    revealedForKeyRef.current = stageInstanceKey;
    controller.setReveal(reveal);
  }, [reveal, stageInstanceKey]);

  // Keyboard shortcuts: Enter to lock or advance, Escape to clear unsubmitted draft
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        return;
      }

      if (e.key === 'Enter') {
        if (tag === 'BUTTON' || tag === 'A') return;
        if (reveal) {
          e.preventDefault();
          onAdvanceRef.current();
        } else if (!submitting && draftState.canConfirm && spec.roundIdx !== 3) {
          e.preventDefault();
          controllerRef.current?.confirmDraft();
        }
      } else if (e.key === 'Escape' && !reveal && draftState.hasDraft) {
        e.preventDefault();
        controllerRef.current?.clearDraft();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [reveal, submitting, draftState.canConfirm, draftState.hasDraft, spec.roundIdx]);

  const handleConfirm = () => {
    if (submitting || reveal) return;
    controllerRef.current?.confirmDraft();
  };

  const handleClear = () => {
    if (submitting || reveal) return;
    controllerRef.current?.clearDraft();
  };

  const isChrono = spec.roundIdx === 3;
  const chronoRunning =
    isChrono &&
    (draftState.phase === 'running' ||
      draftState.phase === 'holding' ||
      draftState.phase === 'shuttered');

  const headerStatusText = reveal
    ? formatTopPercent(reveal.percentile).toUpperCase()
    : submitting
      ? 'CHECKING...'
      : draftState.liveReadout ||
        (draftState.phase === 'flashing'
          ? 'MEMORIZE!'
          : chronoRunning
            ? 'RUNNING'
            : draftState.hasDraft
              ? 'LOCK READY'
              : 'READY');

  const settledAnnouncement = reveal
    ? `Stage ${spec.roundIdx + 1} ${spec.name} locked: ${reveal.score} out of ${MAX_ROUND_SCORE}, ${formatTopPercent(reveal.percentile)}, error ${reveal.errorDisplay}.`
    : errorMessage
      ? errorMessage
      : '';

  const headerStatusClass = [
    'stage-live-readout',
    reveal
      ? 'stage-live-readout--revealed'
      : chronoRunning
        ? 'stage-live-readout--danger'
        : draftState.hasDraft || draftState.phase === 'flashing'
          ? 'stage-live-readout--active'
          : '',
  ]
    .filter(Boolean)
    .join(' ');

  const hintText = isChrono
    ? chronoRunning
      ? 'Lock into the rhythm, then tap STOP or Space on target!'
      : 'Tap START or press Space to launch the 1s beat.'
    : spec.roundIdx === 4 && draftState.phase === 'flashing'
      ? 'Memorize the flashing ring before the iris slams shut!'
      : draftState.hasDraft
        ? DRAFT_HINTS[spec.roundIdx]
        : IDLE_HINTS[spec.roundIdx];

  return (
    <section
      class="stage-shell"
      aria-label={`Stage ${spec.roundIdx + 1}: ${spec.name}`}
    >
      <div class="stage-header">
        <div class="stage-prompt-group">
          <span class="stage-badge">STG {spec.roundIdx + 1}</span>
          <h1 class="stage-prompt">{spec.prompt}</h1>
        </div>
        <span class={headerStatusClass}>
          {headerStatusText}
        </span>
        <span class="sr-only" role="status" aria-live="polite">
          {settledAnnouncement}
        </span>
      </div>

      <div class="stage-canvas-frame" ref={frameRef}>
        <canvas
          ref={canvasRef}
          class="stage-canvas"
          tabIndex={reveal || isChrono ? undefined : 0}
          aria-keyshortcuts={
            !reveal && (spec.roundIdx === 0 || spec.roundIdx === 2)
              ? 'ArrowUp ArrowDown ArrowLeft ArrowRight Enter'
              : undefined
          }
          aria-label={`${spec.name} interactive arcade CRT stage${
            spec.roundIdx === 0
              ? '. Drag or use arrow keys to aim cut, Enter to lock.'
              : spec.roundIdx === 2
                ? '. Tap, drag, or use arrow keys to position pin, Enter to lock.'
                : ''
          }`}
        />
        {errorMessage && (
          <div class="stage-error-banner" role="alert">
            {errorMessage}
          </div>
        )}
      </div>

      <div class="stage-control-bar">
        {reveal ? (
          <>
            {renderRevealReadouts(reveal, animatedScore, revealKey)}
            <div class="control-actions">
              <button
                type="button"
                class={isLastRound ? 'btn btn-gold' : 'btn btn-primary'}
                onClick={onAdvance}
              >
                {isLastRound ? 'VIEW RESULT' : 'NEXT STAGE'}
              </button>
            </div>
          </>
        ) : (
          <>
            <span class="control-hint">{hintText}</span>
            <div class="control-actions">
              {!isChrono && draftState.hasDraft && (
                <button
                  type="button"
                  class="btn btn-secondary"
                  onClick={handleClear}
                  disabled={submitting}
                >
                  RESET
                </button>
              )}
              {isChrono ? (
                <span
                  class={
                    chronoRunning
                      ? 'stage-live-readout stage-live-readout--danger'
                      : 'stage-live-readout stage-live-readout--active'
                  }
                >
                  {submitting
                    ? 'LOCKING...'
                    : chronoRunning
                      ? 'TAP STOP OR SPACE'
                      : 'TAP START OR SPACE'}
                </span>
              ) : (
                <button
                  type="button"
                  class="btn btn-primary"
                  onClick={handleConfirm}
                  disabled={!draftState.canConfirm || submitting}
                >
                  {submitting ? 'LOCKING...' : CONFIRM_LABELS[spec.roundIdx]}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
