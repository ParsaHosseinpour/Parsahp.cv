import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnyRawRoundInput,
  ApiTelemetryResponse,
  ChallengeMode,
  ChallengeSpec,
  CompletedRoundSummary,
  CompletedRunSummary,
  RoundIndex,
  RoundRevealPayload,
} from '../shared/protocol';
import {
  generateDailyChallenge,
  generatePracticeChallenge,
  getTodayUTC,
  ROUND_NAMES,
} from '../shared/rounds';
import {
  computePercentile,
  evaluateRound,
  generateBaselineGhosts,
  generateBaselineTotalScores,
} from '../shared/scoring';
import { synth } from './audio/synth';
import { ReceiptSlip } from './components/ReceiptSlip';
import { StageShell } from './components/StageShell';
import { TelemetryDrawer } from './components/TelemetryDrawer';
import { TopBar, type TopBarRoundTab } from './components/TopBar';
import {
  ApiError,
  CalibrateSocket,
  completeDailyRun,
  fetchDailyState,
  fetchTelemetry,
  notifyRoundStart,
  submitDailyRound,
} from './state/api';
import {
  type CareerStats,
  computeCareerStats,
  loadDailyCache,
  recordCompletedDaily,
  saveDailyCache,
} from './state/storage';

const SHORT_ROUND_NAMES: readonly [string, string, string, string, string] = [
  'Bisect',
  'Angle',
  'Pin',
  'Time',
  'Iris',
];

const ALL_ROUND_INDICES: readonly RoundIndex[] = [0, 1, 2, 3, 4];

function createPracticeToken(): string {
  const bytes = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function firstIncompleteRound(
  rounds: Partial<Record<RoundIndex, RoundRevealPayload>>
): RoundIndex | null {
  for (const idx of ALL_ROUND_INDICES) {
    if (!rounds[idx]) return idx;
  }
  return null;
}

function hasAllFiveRounds(
  rounds: Partial<Record<RoundIndex, RoundRevealPayload>>
): boolean {
  return ALL_ROUND_INDICES.every((idx) => Boolean(rounds[idx]));
}

function toCompletedRoundSummaries(
  rounds: Partial<Record<RoundIndex, RoundRevealPayload>>
): CompletedRoundSummary[] {
  const out: CompletedRoundSummary[] = [];
  for (const idx of ALL_ROUND_INDICES) {
    const r = rounds[idx];
    if (r) {
      out.push({
        roundIdx: r.roundIdx,
        score: r.score,
        errorVal: r.errorVal,
        errorDisplay: r.errorDisplay,
        ghost: r.ghost,
        details: r.details,
      });
    }
  }
  return out;
}

export function App() {
  // Synchronous first-touch initialization: zero splash or blocking spinner
  const initialDateUTC = useMemo(() => getTodayUTC(), []);
  const initialSpec = useMemo(
    () => generateDailyChallenge(initialDateUTC),
    [initialDateUTC]
  );
  const initialCache = useMemo(
    () => loadDailyCache(initialDateUTC),
    [initialDateUTC]
  );

  const [dailySpec, setDailySpec] = useState<ChallengeSpec>(initialSpec);
  const [dailyRounds, setDailyRounds] = useState<
    Partial<Record<RoundIndex, RoundRevealPayload>>
  >(() => initialCache?.rounds ?? {});
  const [dailyRun, setDailyRun] = useState<CompletedRunSummary | null>(
    () => initialCache?.completedRun ?? null
  );

  const [mode, setMode] = useState<ChallengeMode>('daily');
  const [activeRoundIdx, setActiveRoundIdx] = useState<RoundIndex>(() => {
    const next = firstIncompleteRound(initialCache?.rounds ?? {});
    return next ?? 0;
  });
  const [showingSlip, setShowingSlip] = useState<boolean>(() =>
    hasAllFiveRounds(initialCache?.rounds ?? {})
  );

  // Free Bench (Practice) state
  const initialPracticeToken = useMemo(() => createPracticeToken(), []);
  const [practiceToken, setPracticeToken] = useState<string>(initialPracticeToken);
  const [practiceSpec, setPracticeSpec] = useState<ChallengeSpec>(() =>
    generatePracticeChallenge(initialPracticeToken, initialDateUTC)
  );
  const [practiceRounds, setPracticeRounds] = useState<
    Partial<Record<RoundIndex, RoundRevealPayload>>
  >({});

  // Request & UI state
  const [submitting, setSubmitting] = useState(false);
  const [completingDaily, setCompletingDaily] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const [muted, setMuted] = useState<boolean>(() => synth.isMuted());

  // Live presence & edge telemetry
  const [wsConnected, setWsConnected] = useState(false);
  const [activeCount, setActiveCount] = useState<number>(1);
  const [todayPlays, setTodayPlays] = useState<number>(0);
  const [pulseCountry, setPulseCountry] = useState<string | null>(null);
  const [pulseSeq, setPulseSeq] = useState<number>(0);
  const pulseTimerRef = useRef<number | null>(null);

  const [colo, setColo] = useState<string>('EDGE');
  const [country, setCountry] = useState<string>('--');
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [telemetryOpen, setTelemetryOpen] = useState(false);
  const [telemetryData, setTelemetryData] = useState<ApiTelemetryResponse | null>(
    null
  );
  const [refreshingPing, setRefreshingPing] = useState(false);

  const [careerStats, setCareerStats] = useState<CareerStats>(() =>
    computeCareerStats(initialDateUTC)
  );

  const dailyAllDone = hasAllFiveRounds(dailyRounds) || dailyRun !== null;
  const practiceAllDone = hasAllFiveRounds(practiceRounds);

  // Sync Daily state from Cloudflare Worker + DailyChallengeDO on mount
  useEffect(() => {
    let cancelled = false;

    const loadState = async () => {
      try {
        const { state, rttMs: measuredRtt } = await fetchDailyState();
        if (cancelled) return;

        setColo(state.colo || 'EDGE');
        setCountry(state.country || '--');
        setRttMs(measuredRtt);
        setActiveCount((prev) => Math.max(prev, state.activeCount));
        setTodayPlays(state.todayPlays);

        let targetSpec = initialSpec;
        if (state.dateUTC && state.dateUTC !== initialSpec.dateUTC) {
          targetSpec = generateDailyChallenge(state.dateUTC);
          setDailySpec(targetSpec);
        }

        const cachedForServerDay = loadDailyCache(targetSpec.dateUTC);
        const mergedRounds: Partial<Record<RoundIndex, RoundRevealPayload>> = {
          ...(cachedForServerDay?.rounds ?? {}),
          ...(state.completedRounds ?? {}),
        };
        const mergedRun = state.completedRun ?? cachedForServerDay?.completedRun ?? null;

        setDailyRounds(mergedRounds);
        setDailyRun(mergedRun);
        saveDailyCache({
          dateUTC: targetSpec.dateUTC,
          dayNumber: targetSpec.dayNumber,
          rounds: mergedRounds,
          completedRun: mergedRun,
        });

        if (mergedRun) {
          const stats = recordCompletedDaily({
            dateUTC: targetSpec.dateUTC,
            dayNumber: targetSpec.dayNumber,
            totalScore: mergedRun.totalScore,
            scores: mergedRun.scores,
          });
          setCareerStats(stats);
        } else {
          setCareerStats(computeCareerStats(targetSpec.dateUTC));
        }

        const nextIncomplete = firstIncompleteRound(mergedRounds);
        if (nextIncomplete === null) {
          setShowingSlip(true);
        } else {
          setActiveRoundIdx((curr) =>
            mergedRounds[curr] ? nextIncomplete : curr
          );
        }
      } catch {
        // Offline or local fallback: client stays fully interactive on deterministic spec
      }
    };

    void loadState();

    return () => {
      cancelled = true;
    };
  }, [initialSpec]);

  // Live WebSocket presence & round completion pulses
  useEffect(() => {
    const socket = new CalibrateSocket({
      onStatusChange: (connected) => {
        setWsConnected(connected);
      },
      onMessage: (msg) => {
        if (msg.type === 'init') {
          setActiveCount(msg.activeCount);
          setTodayPlays(msg.todayPlays);
        } else if (msg.type === 'presence') {
          setActiveCount(msg.activeCount);
        } else if (msg.type === 'pulse') {
          setActiveCount(msg.activeCount);
          if (msg.country && msg.country !== 'XX' && msg.country.length === 2) {
            setPulseCountry(msg.country);
            setPulseSeq((n) => n + 1);
            if (pulseTimerRef.current !== null) {
              window.clearTimeout(pulseTimerRef.current);
            }
            pulseTimerRef.current = window.setTimeout(() => {
              setPulseCountry(null);
              pulseTimerRef.current = null;
            }, 1850);
          }
        }
      },
    });

    socket.connect();
    return () => {
      socket.destroy();
      if (pulseTimerRef.current !== null) {
        window.clearTimeout(pulseTimerRef.current);
        pulseTimerRef.current = null;
      }
    };
  }, []);

  const refreshTelemetry = useCallback(async () => {
    setRefreshingPing(true);
    try {
      const { telemetry, rttMs: measuredRtt } = await fetchTelemetry();
      setTelemetryData(telemetry);
      setColo(telemetry.colo || 'EDGE');
      setCountry(telemetry.country || '--');
      setRttMs(measuredRtt);
      setActiveCount(telemetry.activeCount);
      setTodayPlays(telemetry.todayPlays);
    } catch {
      // Retain existing telemetry snapshot
    } finally {
      setRefreshingPing(false);
    }
  }, []);

  const handleToggleTelemetry = useCallback(() => {
    setTelemetryOpen((prev) => {
      const next = !prev;
      if (next) {
        void refreshTelemetry();
      }
      return next;
    });
  }, [refreshTelemetry]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = synth.toggleMute();
    setMuted(nextMuted);
  }, []);

  const startFreshPracticeBench = useCallback(
    (dateUTC: string) => {
      const token = createPracticeToken();
      const spec = generatePracticeChallenge(token, dateUTC);
      setPracticeToken(token);
      setPracticeSpec(spec);
      setPracticeRounds({});
      setMode('practice');
      setActiveRoundIdx(0);
      setShowingSlip(false);
      setSubmitError(null);
    },
    []
  );

  const handleSelectMode = useCallback(
    (nextMode: ChallengeMode) => {
      if (nextMode === mode) return;
      setSubmitError(null);
      if (nextMode === 'practice') {
        if (!dailyAllDone) return;
        setMode('practice');
        const nextIdx = firstIncompleteRound(practiceRounds);
        if (nextIdx === null) {
          setShowingSlip(true);
        } else {
          setShowingSlip(false);
          setActiveRoundIdx(nextIdx);
        }
      } else {
        setMode('daily');
        if (dailyAllDone) {
          setShowingSlip(true);
        } else {
          setShowingSlip(false);
          setActiveRoundIdx(firstIncompleteRound(dailyRounds) ?? 0);
        }
      }
    },
    [mode, dailyAllDone, practiceRounds, dailyRounds]
  );

  const triggerDailyCompletion = useCallback(
    async (
      spec: ChallengeSpec,
      roundsMap: Partial<Record<RoundIndex, RoundRevealPayload>>
    ) => {
      setCompletingDaily(true);
      try {
        const { result, rttMs: measuredRtt } = await completeDailyRun(
          spec.dateUTC
        );
        setRttMs(measuredRtt);
        setColo(result.colo || colo);

        const summary: CompletedRunSummary = {
          dateUTC: result.dateUTC,
          dayNumber: result.dayNumber,
          totalScore: result.totalScore,
          scores: result.scores,
          percentile: result.percentile,
          rounds: result.rounds,
          shareId: result.shareId,
          shareUrl: result.shareUrl,
          createdAt: Date.now(),
        };

        setDailyRun(summary);
        saveDailyCache({
          dateUTC: spec.dateUTC,
          dayNumber: spec.dayNumber,
          rounds: roundsMap,
          completedRun: summary,
        });

        const updatedStats = recordCompletedDaily({
          dateUTC: result.dateUTC,
          dayNumber: result.dayNumber,
          totalScore: result.totalScore,
          scores: result.scores,
        });
        setCareerStats(updatedStats);
      } catch {
        // Build resilient local summary if /api/complete is unreachable
        const summaries = toCompletedRoundSummaries(roundsMap);
        if (summaries.length === 5) {
          const scores = summaries.map((r) => r.score) as [
            number,
            number,
            number,
            number,
            number,
          ];
          const totalScore = scores.reduce((acc, s) => acc + s, 0);
          const baselineTotals = generateBaselineTotalScores(spec, 36);
          const pct = computePercentile(totalScore, [...baselineTotals, totalScore]);

          const fallbackRun: CompletedRunSummary = {
            dateUTC: spec.dateUTC,
            dayNumber: spec.dayNumber,
            totalScore,
            scores,
            percentile: pct,
            rounds: summaries,
            createdAt: Date.now(),
          };
          setDailyRun(fallbackRun);
          saveDailyCache({
            dateUTC: spec.dateUTC,
            dayNumber: spec.dayNumber,
            rounds: roundsMap,
            completedRun: fallbackRun,
          });
          setCareerStats(
            recordCompletedDaily({
              dateUTC: spec.dateUTC,
              dayNumber: spec.dayNumber,
              totalScore,
              scores,
            })
          );
        }
      } finally {
        setCompletingDaily(false);
      }
    },
    [colo]
  );

  const handleRoundStart = useCallback(() => {
    if (mode === 'daily') {
      void notifyRoundStart(activeRoundIdx, dailySpec.dateUTC);
    }
  }, [mode, activeRoundIdx, dailySpec.dateUTC]);

  const handleSubmitRound = useCallback(
    async (rawInput: AnyRawRoundInput) => {
      setSubmitError(null);

      if (mode === 'practice') {
        try {
          const evaluated = evaluateRound(practiceSpec, activeRoundIdx, rawInput);
          const ghosts = generateBaselineGhosts(practiceSpec, activeRoundIdx, 24);
          const distribution = [...ghosts.map((g) => g.score), evaluated.score];
          const percentile = computePercentile(evaluated.score, distribution);
          const revealPayload: RoundRevealPayload = {
            ...evaluated,
            percentile,
            ghosts,
            realCount: 0,
            totalCount: ghosts.length + 1,
          };

          setPracticeRounds((prev) => ({
            ...prev,
            [activeRoundIdx]: revealPayload,
          }));
        } catch (err) {
          setSubmitError(
            err instanceof Error ? err.message : 'Invalid calibration input'
          );
          setRetryNonce((n) => n + 1);
        }
        return;
      }

      // Daily official submission via Cloudflare Worker + DailyChallengeDO
      setSubmitting(true);
      try {
        const { result, rttMs: measuredRtt } = await submitDailyRound(
          activeRoundIdx,
          rawInput,
          dailySpec.dateUTC
        );
        setRttMs(measuredRtt);
        setColo(result.colo || colo);

        const nextRounds: Partial<Record<RoundIndex, RoundRevealPayload>> = {
          ...dailyRounds,
          [activeRoundIdx]: result,
        };
        setDailyRounds(nextRounds);
        saveDailyCache({
          dateUTC: dailySpec.dateUTC,
          dayNumber: dailySpec.dayNumber,
          rounds: nextRounds,
          completedRun: dailyRun,
        });

        if (hasAllFiveRounds(nextRounds) && !dailyRun) {
          void triggerDailyCompletion(dailySpec, nextRounds);
        }
      } catch (err) {
        if (err instanceof ApiError) {
          setSubmitError(err.message);
        } else {
          setSubmitError('Network error while verifying calibration. Try again.');
        }
        setRetryNonce((n) => n + 1);
      } finally {
        setSubmitting(false);
      }
    },
    [
      mode,
      practiceSpec,
      activeRoundIdx,
      dailySpec,
      dailyRounds,
      dailyRun,
      colo,
      triggerDailyCompletion,
    ]
  );

  const handleAdvance = useCallback(() => {
    setSubmitError(null);
    const activeRoundsMap = mode === 'daily' ? dailyRounds : practiceRounds;
    if (activeRoundIdx < 4) {
      setActiveRoundIdx((activeRoundIdx + 1) as RoundIndex);
    } else if (hasAllFiveRounds(activeRoundsMap)) {
      setShowingSlip(true);
      if (mode === 'daily' && !dailyRun && !completingDaily) {
        void triggerDailyCompletion(dailySpec, dailyRounds);
      }
    }
  }, [
    mode,
    activeRoundIdx,
    dailyRounds,
    practiceRounds,
    dailyRun,
    completingDaily,
    dailySpec,
    triggerDailyCompletion,
  ]);

  const activeSpec = mode === 'daily' ? dailySpec : practiceSpec;
  const activeRoundsMap = mode === 'daily' ? dailyRounds : practiceRounds;
  const activeCanShowSlip = mode === 'daily' ? dailyAllDone : practiceAllDone;

  // Determine furthest unlocked tab index for linear progression (0 -> 4)
  const nextPlayable = firstIncompleteRound(activeRoundsMap);
  const furthestUnlocked = nextPlayable === null ? 4 : nextPlayable;

  const tabs: TopBarRoundTab[] = ALL_ROUND_INDICES.map((idx) => {
    const res = activeRoundsMap[idx];
    return {
      roundIdx: idx,
      name: ROUND_NAMES[idx],
      shortName: SHORT_ROUND_NAMES[idx],
      score: res?.score,
      completed: Boolean(res),
      accessible: Boolean(res) || idx <= furthestUnlocked,
    };
  });

  // Compute slip summary for either Daily or Practice mode
  const slipSummary = useMemo(() => {
    if (mode === 'daily') {
      if (dailyRun) {
        return {
          totalScore: dailyRun.totalScore,
          percentile: dailyRun.percentile,
          rounds: dailyRun.rounds,
          shareId: dailyRun.shareId,
          shareUrl: dailyRun.shareUrl,
        };
      }
      const rounds = toCompletedRoundSummaries(dailyRounds);
      const totalScore = rounds.reduce((acc, r) => acc + r.score, 0);
      const baseline = generateBaselineTotalScores(dailySpec, 36);
      const percentile = computePercentile(totalScore, [...baseline, totalScore]);
      return {
        totalScore,
        percentile,
        rounds,
        shareId: undefined,
        shareUrl: undefined,
      };
    }

    const rounds = toCompletedRoundSummaries(practiceRounds);
    const totalScore = rounds.reduce((acc, r) => acc + r.score, 0);
    const baseline = generateBaselineTotalScores(practiceSpec, 36);
    const percentile = computePercentile(totalScore, [...baseline, totalScore]);
    return {
      totalScore,
      percentile,
      rounds,
      shareId: undefined,
      shareUrl: undefined,
    };
  }, [mode, dailyRun, dailyRounds, dailySpec, practiceRounds, practiceSpec]);

  return (
    <div class="bench-root">
      <span class="chassis-rivet chassis-rivet--tl" aria-hidden="true" />
      <span class="chassis-rivet chassis-rivet--tr" aria-hidden="true" />
      <span class="chassis-rivet chassis-rivet--bl" aria-hidden="true" />
      <span class="chassis-rivet chassis-rivet--br" aria-hidden="true" />

      <TopBar
        dayNumber={dailySpec.dayNumber}
        mode={mode}
        dailyCompleted={dailyAllDone}
        activeCount={activeCount}
        wsConnected={wsConnected}
        pulseCountry={pulseCountry}
        pulseSeq={pulseSeq}
        muted={muted}
        onToggleMute={handleToggleMute}
        onSelectMode={handleSelectMode}
        tabs={tabs}
        activeRoundIdx={activeRoundIdx}
        showingSlip={showingSlip}
        canShowSlip={activeCanShowSlip}
        onSelectRound={(idx) => {
          setShowingSlip(false);
          setActiveRoundIdx(idx);
          setSubmitError(null);
        }}
        onSelectSlip={() => {
          if (activeCanShowSlip) {
            setShowingSlip(true);
          }
        }}
      />

      <main class="workbench">
        {mode === 'practice' && !showingSlip && (
          <div class="practice-strip">
            <div class="practice-strip-left">
              <span class="practice-tag">FREE PLAY</span>
              <span class="practice-seed">SEED {practiceToken.slice(0, 8).toUpperCase()}</span>
            </div>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              onClick={() => startFreshPracticeBench(dailySpec.dateUTC)}
            >
              NEW RUN
            </button>
          </div>
        )}

        {showingSlip && activeCanShowSlip ? (
          <ReceiptSlip
            mode={mode}
            dayNumber={dailySpec.dayNumber}
            dateUTC={dailySpec.dateUTC}
            totalScore={slipSummary.totalScore}
            percentile={slipSummary.percentile}
            rounds={slipSummary.rounds}
            shareId={slipSummary.shareId}
            shareUrl={slipSummary.shareUrl}
            completing={mode === 'daily' && completingDaily}
            stats={careerStats}
            onInspectRound={(idx) => {
              setShowingSlip(false);
              setActiveRoundIdx(idx);
            }}
            onOpenFreeBench={() => startFreshPracticeBench(dailySpec.dateUTC)}
            onNewPracticeRun={() => startFreshPracticeBench(dailySpec.dateUTC)}
          />
        ) : (
          <StageShell
            spec={activeSpec.rounds[activeRoundIdx]}
            seedKey={activeSpec.seedKey}
            reveal={activeRoundsMap[activeRoundIdx] ?? null}
            submitting={submitting}
            errorMessage={submitError}
            retryNonce={retryNonce}
            isLastRound={activeRoundIdx === 4}
            mode={mode}
            onRoundStart={handleRoundStart}
            onSubmit={handleSubmitRound}
            onAdvance={handleAdvance}
          />
        )}
      </main>

      <TelemetryDrawer
        open={telemetryOpen}
        onToggle={handleToggleTelemetry}
        onClose={() => setTelemetryOpen(false)}
        onRefreshPing={refreshTelemetry}
        refreshing={refreshingPing}
        colo={colo}
        country={country}
        rttMs={rttMs}
        activeCount={activeCount}
        todayPlays={todayPlays}
        telemetry={telemetryData}
      />
    </div>
  );
}
