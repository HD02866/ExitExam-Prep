'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  getSafeExamRoomSession,
  recordActiveExamViolation,
  saveActiveExamAnswer,
  submitActiveExam,
  toggleActiveExamFlag,
} from '@/actions/attempts';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import {
  ExamBrandMark,
  ExamThemeToggleButton,
  useExamTheme,
} from '@/components/exams/ExamRoomTheme';
import { SessionActivityMonitor } from '@/components/layout/SessionActivityMonitor';
import type { OptionKey, SafeExamRoomSession, ViolationEventType } from '@/types/database.types';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flag,
  Maximize2,
  Minimize2,
  Send,
  ShieldAlert,
} from 'lucide-react';

interface ExamRunnerClientProps {
  examId: string;
  session: SafeExamRoomSession;
}

type NavFilter = 'all' | 'flagged' | 'unanswered';

function formatDurationSeconds(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

function createClientEventId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 32);
  }
  return `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function ExamRunnerClient({ examId, session }: ExamRunnerClientProps) {
  const router = useRouter();
  const { isDark, toggleTheme } = useExamTheme();

  const targetEndMsRef = useRef<number>(Date.now() + Math.max(0, session.remainingMs));
  const saveSeqRef = useRef<Record<number, number>>({});
  const autoExpiredTriggeredRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const wasFullscreenRef = useRef(false);
  const lastViolationAtRef = useRef<number>(0);

  const computeRemainingSeconds = useCallback(() => {
    return Math.max(0, Math.floor((targetEndMsRef.current - Date.now()) / 1000));
  }, []);

  const [secondsLeft, setSecondsLeft] = useState<number>(() => computeRemainingSeconds());
  const [currentIdx, setCurrentIdx] = useState(0);
  const [navFilter, setNavFilter] = useState<NavFilter>('all');
  const [answers, setAnswers] = useState<Record<number, OptionKey>>(session.initialAnswers);
  const [flaggedOrders, setFlaggedOrders] = useState<number[]>(session.initialFlaggedOrders);
  const [flagBusyOrder, setFlagBusyOrder] = useState<number | null>(null);

  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [lastSavedTime, setLastSavedTime] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [warningLevel, setWarningLevel] = useState<'none' | 'warning_1' | 'final_warning_2'>(
    session.warningLevel
  );
  const [integrityNotice, setIntegrityNotice] = useState<string | null>(null);
  const [terminatedReason, setTerminatedReason] = useState<string | null>(null);

  const [isConfirmModalOpen, setIsConfirmModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const questions = session.questions;
  const flaggedSet = useMemo(() => new Set(flaggedOrders), [flaggedOrders]);
  const currentQuestion = questions[currentIdx];
  const answeredCount = questions.filter((q) => Boolean(answers[q.order])).length;
  const unansweredCount = questions.length - answeredCount;
  const flaggedCount = flaggedOrders.length;

  const filteredIndices = useMemo(() => {
    return questions
      .map((q, idx) => ({ q, idx }))
      .filter(({ q }) => {
        if (navFilter === 'flagged') return flaggedSet.has(q.order);
        if (navFilter === 'unanswered') return !answers[q.order];
        return true;
      });
  }, [questions, navFilter, flaggedSet, answers]);

  const finalizeAndRedirect = useCallback(async () => {
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    const res = await submitActiveExam(examId);
    if (res.error && !res.redirectTo) {
      isSubmittingRef.current = false;
      setErrorMsg(res.error);
      setIsSubmitting(false);
      return;
    }
    if (document.fullscreenElement && document.exitFullscreen) {
      await document.exitFullscreen().catch(() => {});
    }
    router.replace(res.redirectTo || '/student/results');
  }, [examId, router]);

  const handleTermination = useCallback(
    async (reason: string, redirectTo?: string) => {
      autoExpiredTriggeredRef.current = true;
      isSubmittingRef.current = true;
      setIsConfirmModalOpen(false);
      setTerminatedReason(reason);
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen().catch(() => {});
      }
      setTimeout(() => {
        router.replace(redirectTo || '/student/results');
      }, 1500);
    },
    [router]
  );

  const reportIntegrityEvent = useCallback(
    async (eventType: ViolationEventType, details: string, fallbackNotice: string) => {
      if (isSubmittingRef.current || autoExpiredTriggeredRef.current || terminatedReason) {
        return;
      }

      const now = Date.now();
      if (now - lastViolationAtRef.current < 1500) {
        setIntegrityNotice(fallbackNotice);
        return;
      }
      lastViolationAtRef.current = now;
      setIntegrityNotice(fallbackNotice);

      const res = await recordActiveExamViolation(
        examId,
        eventType,
        createClientEventId(),
        details
      );

      if (res.terminated) {
        await handleTermination(
          res.terminationReason ||
            res.error ||
            'Your examination attempt has been terminated due to repeated integrity violations.',
          res.redirectTo
        );
        return;
      }

      if (res.expired && res.redirectTo) {
        autoExpiredTriggeredRef.current = true;
        router.replace(res.redirectTo);
        return;
      }

      if (res.warningLevel === 'warning_1' || res.warningLevel === 'final_warning_2') {
        setWarningLevel(res.warningLevel);
      }
      if (res.warningMessage) {
        setIntegrityNotice(res.warningMessage);
      }
    },
    [examId, handleTermination, router, terminatedReason]
  );

  const requestFullscreen = useCallback(async () => {
    try {
      if (document.documentElement?.requestFullscreen && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      void reportIntegrityEvent(
        'fullscreen_denied',
        'Student browser declined fullscreen activation.',
        'Please stay focused inside this examination window.'
      );
    }
  }, [reportIntegrityEvent]);

  const toggleFullscreen = useCallback(async () => {
    if (document.fullscreenElement && document.exitFullscreen) {
      await document.exitFullscreen().catch(() => {});
    } else {
      await requestFullscreen();
    }
  }, [requestFullscreen]);

  // Countdown tick synchronized to server remaining duration
  useEffect(() => {
    const timer = setInterval(() => {
      const rem = computeRemainingSeconds();
      setSecondsLeft(rem);
      if (rem <= 0 && !autoExpiredTriggeredRef.current) {
        autoExpiredTriggeredRef.current = true;
        void finalizeAndRedirect();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [computeRemainingSeconds, finalizeAndRedirect]);

  // Browser integrity listeners and accidental navigation guard
  useEffect(() => {
    wasFullscreenRef.current = Boolean(document.fullscreenElement);
    setIsFullscreen(Boolean(document.fullscreenElement));

    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsFullscreen(active);
      if (wasFullscreenRef.current && !active) {
        void reportIntegrityEvent(
          'fullscreen_exit',
          'Exited fullscreen mode during active examination.',
          'Fullscreen mode was exited. Please return to fullscreen.'
        );
      }
      wasFullscreenRef.current = active;
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void reportIntegrityEvent(
          'tab_hidden',
          'Examination tab lost visibility.',
          'Tab switch or window minimization was detected.'
        );
      }
    };

    const onWindowBlur = () => {
      if (document.visibilityState === 'visible') {
        void reportIntegrityEvent(
          'window_blur',
          'Examination window lost focus.',
          'Keep this examination window focused until submission.'
        );
      }
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isSubmittingRef.current || autoExpiredTriggeredRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };

    const onPopState = () => {
      if (isSubmittingRef.current || autoExpiredTriggeredRef.current) return;
      window.history.pushState({ examLock: true }, '', window.location.href);
      void reportIntegrityEvent(
        'navigation_attempt',
        'Blocked back navigation attempt during examination.',
        'Back navigation is disabled during an active examination.'
      );
    };

    window.history.pushState({ examLock: true }, '', window.location.href);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('popstate', onPopState);

    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('popstate', onPopState);
    };
  }, [reportIntegrityEvent]);

  // Reconcile server remaining time, saved responses, and flags on reconnect
  useEffect(() => {
    const resyncWithServer = async () => {
      const res = await getSafeExamRoomSession(examId);
      if (res.terminated) {
        await handleTermination(
          res.terminationReason ||
            'This examination attempt was terminated due to integrity violations.',
          res.redirectTo
        );
        return;
      }
      if (res.redirectTo) {
        autoExpiredTriggeredRef.current = true;
        router.replace(res.redirectTo);
        return;
      }
      if (res.session) {
        targetEndMsRef.current = Date.now() + Math.max(0, res.session.remainingMs);
        setSecondsLeft(computeRemainingSeconds());
        setAnswers((prev) => ({ ...res.session!.initialAnswers, ...prev }));
        setFlaggedOrders(res.session.initialFlaggedOrders);
        setWarningLevel(res.session.warningLevel);
      }
    };

    const onReconnect = () => void resyncWithServer();
    window.addEventListener('online', onReconnect);
    window.addEventListener('focus', onReconnect);
    return () => {
      window.removeEventListener('online', onReconnect);
      window.removeEventListener('focus', onReconnect);
    };
  }, [computeRemainingSeconds, examId, handleTermination, router]);

  async function handleSelectOption(questionOrder: number, optionKey: OptionKey) {
    if (isSubmitting || autoExpiredTriggeredRef.current || secondsLeft <= 0) {
      return;
    }

    const nextSeq = (saveSeqRef.current[questionOrder] || 0) + 1;
    saveSeqRef.current[questionOrder] = nextSeq;

    setAnswers((prev) => ({ ...prev, [questionOrder]: optionKey }));
    setSaveState('saving');
    setErrorMsg(null);

    const res = await saveActiveExamAnswer(examId, questionOrder, optionKey);

    if (saveSeqRef.current[questionOrder] !== nextSeq) {
      return;
    }

    if (res.terminated) {
      await handleTermination(
        res.error || 'This examination attempt was terminated.',
        res.redirectTo
      );
      return;
    }

    if (res.expired && res.redirectTo) {
      autoExpiredTriggeredRef.current = true;
      router.replace(res.redirectTo);
      return;
    }

    if (res.error) {
      setSaveState('error');
      setErrorMsg(res.error);
      return;
    }

    setSaveState('saved');
    setLastSavedTime(new Date().toLocaleTimeString());
  }

  async function handleToggleFlag(questionOrder: number) {
    if (isSubmitting || autoExpiredTriggeredRef.current || secondsLeft <= 0) {
      return;
    }

    const nextFlagged = !flaggedSet.has(questionOrder);
    const prevFlags = flaggedOrders;
    setFlagBusyOrder(questionOrder);
    setErrorMsg(null);

    setFlaggedOrders((curr) =>
      nextFlagged
        ? Array.from(new Set([...curr, questionOrder]))
        : curr.filter((order) => order !== questionOrder)
    );

    const res = await toggleActiveExamFlag(examId, questionOrder, nextFlagged);
    setFlagBusyOrder(null);

    if (res.terminated) {
      await handleTermination(
        res.error || 'This examination attempt was terminated.',
        res.redirectTo
      );
      return;
    }

    if (res.expired && res.redirectTo) {
      autoExpiredTriggeredRef.current = true;
      router.replace(res.redirectTo);
      return;
    }

    if (res.error) {
      setFlaggedOrders(prevFlags);
      setErrorMsg(res.error);
    }
  }

  const progressPct =
    questions.length > 0 ? Math.round((answeredCount / questions.length) * 100) : 0;

  useEffect(() => {
    const onKeyNav = (e: KeyboardEvent) => {
      if (isConfirmModalOpen || terminatedReason) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.key === 'ArrowLeft') {
        setCurrentIdx((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        setCurrentIdx((i) => Math.min(questions.length - 1, i + 1));
      }
    };
    window.addEventListener('keydown', onKeyNav);
    return () => window.removeEventListener('keydown', onKeyNav);
  }, [isConfirmModalOpen, terminatedReason, questions.length]);

  function jumpToFirstMatching(predicate: (qOrder: number) => boolean, filterMode?: NavFilter) {
    const idx = questions.findIndex((q) => predicate(q.order));
    if (idx >= 0) {
      setCurrentIdx(idx);
      if (filterMode) setNavFilter(filterMode);
      setIsConfirmModalOpen(false);
    }
  }

  const timerUrgencyClass =
    secondsLeft <= 60
      ? isDark
        ? 'bg-rose-950/90 text-rose-100 border-rose-500'
        : 'bg-rose-50 text-rose-800 border-rose-400'
      : secondsLeft <= 300
        ? isDark
          ? 'bg-amber-950/80 text-amber-100 border-amber-500'
          : 'bg-amber-50 text-amber-900 border-amber-400'
        : isDark
          ? 'bg-[#142B4D] text-white border-[#3B82F6]/60'
          : 'bg-blue-50 text-[#142B4D] border-blue-300';

  if (terminatedReason) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="max-w-lg w-full rounded-2xl border border-rose-700 bg-slate-900 p-6 sm:p-8 space-y-5 shadow-xl">
          <div className="flex items-center gap-3 text-rose-400">
            <ShieldAlert className="h-8 w-8 shrink-0" />
            <div>
              <span className="text-[11px] uppercase tracking-wider font-bold block">
                Examination Integrity Enforcement
              </span>
              <h1 className="text-xl font-bold text-white">Examination Attempt Terminated</h1>
            </div>
          </div>
          <p className="text-sm text-slate-200 leading-relaxed">{terminatedReason}</p>
          <p className="text-xs text-slate-400 leading-relaxed">
            Further answers, flag changes, and submission actions are disabled. Contact your Instructor or Administrator if you need to request an authorized retake.
          </p>
          <Button
            type="button"
            variant="primary"
            className="w-full"
            onClick={() => router.replace('/student/results')}
          >
            View Examination History
          </Button>
        </div>
      </div>
    );
  }

  if (!currentQuestion) {
    return (
      <div className="max-w-2xl mx-auto py-12 px-4">
        <Alert
          type="error"
          title="No Questions Loaded"
          message="This examination session contains no displayable questions."
        />
      </div>
    );
  }

  const isCurrentFlagged = flaggedSet.has(currentQuestion.order);

  return (
    <div
      data-portal-theme={isDark ? 'dark' : 'light'}
      className={`min-h-screen transition-colors ${
        isDark ? 'portal-dark bg-[#0B1220] text-slate-100' : 'bg-[#F8FAFC] text-slate-900'
      }`}
    >
      <SessionActivityMonitor role="student" />
      {/* Distraction-Free Institutional Exam Header */}
      <header
        className={`sticky top-0 z-20 border-b backdrop-blur-sm ${
          isDark
            ? 'bg-[#111C30]/95 border-[#26354D]'
            : 'bg-white/95 border-slate-200 shadow-xs'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start sm:items-center gap-4">
            <ExamBrandMark dark={isDark} />
            <div className={`h-8 w-px hidden sm:block ${isDark ? 'bg-slate-800' : 'bg-slate-200'}`} />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="info">{session.examTypeLabel}</Badge>
                {session.courseLabel ? (
                  <span
                    className={`font-mono text-[11px] font-semibold px-2 py-0.5 rounded ${
                      isDark ? 'bg-slate-800 text-slate-200' : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {session.courseLabel}
                  </span>
                ) : (
                  <span className={`text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                    {session.departmentLabel}
                  </span>
                )}
                <Badge variant="success">In Progress</Badge>
                <span className={`text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                  Attempt #{session.attemptNumber}
                </span>
              </div>
              <h1 className="text-sm sm:text-base font-bold mt-0.5 line-clamp-1">
                {session.examTitle}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                isDark
                  ? 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
              }`}
            >
              {isFullscreen ? (
                <>
                  <Minimize2 className="h-3.5 w-3.5 text-emerald-500" />
                  <span className="hidden sm:inline">Fullscreen</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5 text-amber-500" />
                  <span className="hidden sm:inline">Fullscreen</span>
                </>
              )}
            </button>

            <ExamThemeToggleButton isDark={isDark} onToggle={toggleTheme} />

            <div
              role="timer"
              aria-live="polite"
              aria-label="Remaining time"
              className={`px-4 py-1.5 rounded-xl border-2 font-mono text-base font-extrabold tabular-nums flex items-center gap-2 ${timerUrgencyClass}`}
            >
              <Clock className="h-4 w-4 shrink-0" />
              <span>{formatDurationSeconds(secondsLeft)}</span>
            </div>

            <Button
              variant="primary"
              size="sm"
              onClick={() => setIsConfirmModalOpen(true)}
              disabled={isSubmitting}
            >
              <Send className="h-3.5 w-3.5 mr-1.5" aria-hidden="true" />
              Submit Examination
            </Button>
          </div>
        </div>

        {/* Live Progress Strip */}
        <div
          className={`border-t text-[11px] ${
            isDark
              ? 'border-slate-800 bg-slate-950/60 text-slate-300'
              : 'border-slate-100 bg-slate-50/90 text-slate-600'
          }`}
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-1.5 flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 flex-1 min-w-0">
              <span className="font-semibold whitespace-nowrap tabular-nums">
                Progress: {answeredCount}/{questions.length} answered ({progressPct}%)
              </span>
              <div
                aria-hidden="true"
                className={`flex-1 max-w-xs h-1.5 rounded-full overflow-hidden ${
                  isDark ? 'bg-slate-800' : 'bg-slate-200'
                }`}
              >
                <div
                  className="h-full bg-[#1D4ED8] transition-all duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
            <div className="hidden sm:flex items-center gap-3 font-medium whitespace-nowrap tabular-nums">
              <span className="text-amber-500">Flagged: {flaggedCount}</span>
              <span>Unanswered: {unansweredCount}</span>
            </div>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-4">
        {!isFullscreen && (
          <div
            className={`rounded-xl border px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
              isDark
                ? 'bg-amber-950/40 border-amber-800 text-amber-200'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <Maximize2 className="h-4 w-4 shrink-0 text-amber-500" />
              <span>
                Fullscreen mode is recommended while completing your examination.
              </span>
            </div>
            <button
              type="button"
              onClick={requestFullscreen}
              className="font-bold underline text-left sm:text-right shrink-0"
            >
              Activate Fullscreen
            </button>
          </div>
        )}

        {integrityNotice && (
          <div
            role="alert"
            className={`rounded-xl border px-4 py-3 flex items-start justify-between gap-3 text-xs ${
              warningLevel === 'final_warning_2'
                ? isDark
                  ? 'bg-rose-950/60 border-rose-700 text-rose-200'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
                : isDark
                  ? 'bg-amber-950/60 border-amber-700 text-amber-200'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-bold">
                  {warningLevel === 'final_warning_2'
                    ? 'Final Examination Warning'
                    : 'Examination Window Notice'}
                </p>
                <p>{integrityNotice}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIntegrityNotice(null)}
              className="font-semibold underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {errorMsg && <Alert type="error" message={errorMsg} />}

        {/* Compact Mobile/Tablet Quick-Jump Question Strip */}
        <div
          className={`lg:hidden rounded-xl border p-3 space-y-2 ${
            isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200 shadow-xs'
          }`}
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-semibold">
            <span className={isDark ? 'text-slate-300' : 'text-slate-700'}>
              Quick Jump ({questions.length} Questions)
            </span>
            <div className="flex items-center gap-1">
              {(['all', 'flagged', 'unanswered'] as const).map((tabId) => (
                <button
                  key={tabId}
                  type="button"
                  onClick={() => setNavFilter(tabId)}
                  className={`px-2 py-0.5 rounded text-[11px] capitalize ${
                    navFilter === tabId
                      ? 'bg-[#1D4ED8] text-white'
                      : isDark
                        ? 'bg-slate-800 text-slate-300'
                        : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {tabId === 'unanswered' ? 'Left' : tabId}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {filteredIndices.map(({ q, idx }) => {
              const isAnswered = Boolean(answers[q.order]);
              const isFlagged = flaggedSet.has(q.order);
              const isCurrent = idx === currentIdx;
              return (
                <button
                  key={q.order}
                  type="button"
                  onClick={() => setCurrentIdx(idx)}
                  aria-label={`Jump to Question ${idx + 1}`}
                  className={`relative h-8 min-w-[2rem] px-2 rounded-lg text-xs font-bold shrink-0 border transition-colors ${
                    isCurrent
                      ? 'bg-[#1D4ED8] border-[#1D4ED8] text-white'
                      : isAnswered
                        ? isDark
                          ? 'bg-emerald-950/70 border-emerald-700 text-emerald-200'
                          : 'bg-emerald-100 border-emerald-300 text-emerald-900'
                        : isDark
                          ? 'bg-slate-800 border-slate-700 text-slate-300'
                          : 'bg-white border-slate-200 text-slate-700'
                  }`}
                >
                  {idx + 1}
                  {isFlagged && (
                    <span
                      aria-hidden="true"
                      className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-400"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Split Workspace */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Question Stage */}
          <div
            className={`lg:col-span-2 min-w-0 rounded-2xl border p-5 sm:p-7 shadow-xs flex flex-col justify-between space-y-6 ${
              isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            <div className="space-y-5 min-w-0">
              <div
                className={`flex flex-wrap items-center justify-between gap-3 border-b pb-3.5 ${
                  isDark ? 'border-slate-800' : 'border-slate-100'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`text-xs sm:text-[13px] font-bold uppercase tracking-wider px-3 py-1 rounded-lg ${
                      isDark
                        ? 'bg-[#142B4D] text-blue-100 border border-[#3B82F6]/50'
                        : 'bg-blue-50 text-[#142B4D] border border-blue-200'
                    }`}
                  >
                    Question {currentIdx + 1} of {questions.length}
                  </span>
                  <span
                    className={`text-xs font-semibold ${
                      isDark ? 'text-slate-300' : 'text-slate-600'
                    }`}
                  >
                    {currentQuestion.points} mark{currentQuestion.points === 1 ? '' : 's'}
                  </span>
                  {isCurrentFlagged && (
                    <span
                      className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                        isDark
                          ? 'bg-amber-950 text-amber-300 border border-amber-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      <Flag className="h-3 w-3 fill-current" />
                      Flagged
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-xs">
                    {saveState === 'saving' && (
                      <span className="text-amber-500 font-medium">Saving...</span>
                    )}
                    {saveState === 'saved' && lastSavedTime && (
                      <span className="text-emerald-500 font-medium inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Saved ({lastSavedTime})
                      </span>
                    )}
                    {saveState === 'error' && (
                      <span className="text-rose-500 font-medium">Save failed</span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleFlag(currentQuestion.order)}
                    disabled={
                      flagBusyOrder === currentQuestion.order || isSubmitting || secondsLeft <= 0
                    }
                    aria-pressed={isCurrentFlagged}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      isCurrentFlagged
                        ? isDark
                          ? 'bg-amber-500/20 border-amber-500/60 text-amber-300 hover:bg-amber-500/30'
                          : 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100'
                        : isDark
                          ? 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Flag className={`h-3.5 w-3.5 ${isCurrentFlagged ? 'fill-current' : ''}`} />
                    {isCurrentFlagged ? 'Flagged for Review' : 'Flag for Review'}
                  </button>
                </div>
              </div>

              <div
                className={`exam-question-text min-w-0 max-w-full max-h-[55vh] overflow-y-auto overflow-x-hidden whitespace-pre-wrap rounded-xl border p-4 sm:p-5 ${
                  isDark
                    ? 'bg-[#0F172A]/80 border-[#26354D] text-slate-50'
                    : 'bg-slate-50/75 border-slate-200 text-slate-900'
                }`}
              >
                {currentQuestion.text}
              </div>

              <div role="radiogroup" aria-label="Answer Options" className="space-y-3 pt-1 min-w-0">
                {currentQuestion.options.map((opt) => {
                  const isSelected = answers[currentQuestion.order] === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      onClick={() => handleSelectOption(currentQuestion.order, opt.key)}
                      disabled={isSubmitting || secondsLeft <= 0}
                      className={`w-full min-w-0 max-w-full text-left p-4 rounded-xl border-2 transition-colors flex items-start gap-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#1D4ED8] ${
                        isSelected
                          ? isDark
                            ? 'border-[#3B82F6] bg-[#142B4D] shadow-xs'
                            : 'border-[#1D4ED8] bg-blue-50/90 shadow-xs'
                          : isDark
                            ? 'border-slate-700 bg-slate-900 hover:bg-slate-800 hover:border-blue-400/60'
                            : 'border-slate-200 bg-white hover:bg-blue-50/35 hover:border-blue-400'
                      }`}
                    >
                      <span
                        className={`exam-option-label h-8 w-8 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                          isSelected
                            ? 'bg-[#1D4ED8] text-white'
                            : isDark
                              ? 'bg-slate-800 text-slate-200 border border-slate-700'
                              : 'bg-slate-100 text-slate-800 border border-slate-200'
                        }`}
                      >
                        {opt.key}
                      </span>
                      <span
                        className={`exam-option-text flex-1 min-w-0 pt-0.5 whitespace-pre-wrap ${
                          isSelected
                            ? isDark
                              ? 'text-white'
                              : 'text-[#142B4D]'
                            : isDark
                              ? 'text-slate-100'
                              : 'text-slate-800'
                        }`}
                      >
                        {opt.text}
                      </span>
                      {isSelected && (
                        <CheckCircle2
                          aria-hidden="true"
                          className={`h-5 w-5 shrink-0 mt-1 ${
                            isDark ? 'text-blue-300' : 'text-[#1D4ED8]'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Bottom Navigation */}
            <div
              className={`pt-4 border-t flex items-center justify-between gap-2 ${
                isDark ? 'border-slate-800' : 'border-slate-100'
              }`}
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={currentIdx === 0}
                onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
              >
                <ChevronLeft className="h-4 w-4 mr-1" />
                Previous
              </Button>

              <div className="flex items-center gap-2">
                {flaggedCount > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      jumpToFirstMatching((order) => flaggedSet.has(order), 'flagged')
                    }
                  >
                    <Flag className="h-3.5 w-3.5 mr-1.5 text-amber-500 fill-current" />
                    Review Flagged ({flaggedCount})
                  </Button>
                )}

                {currentIdx < questions.length - 1 ? (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() =>
                      setCurrentIdx((i) => Math.min(questions.length - 1, i + 1))
                    }
                  >
                    Next
                    <ChevronRight className="h-4 w-4 ml-1" />
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={() => setIsConfirmModalOpen(true)}
                    disabled={isSubmitting}
                  >
                    Review &amp; Submit
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* Question Navigator Panel */}
          <aside
            aria-label="Question navigator"
            className={`rounded-2xl border p-5 shadow-xs space-y-4 h-fit lg:sticky lg:top-28 ${
              isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-slate-200'
            }`}
          >
            <div>
              <h2 className="text-sm font-bold">Question Navigator</h2>
              <p className={`text-xs mt-0.5 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                Select a question number or filter by status
              </p>
            </div>

            <div
              className={`grid grid-cols-3 gap-1 p-1 rounded-lg text-[11px] font-semibold ${
                isDark ? 'bg-slate-800' : 'bg-slate-100'
              }`}
            >
              {(
                [
                  { id: 'all', label: `All (${questions.length})` },
                  { id: 'flagged', label: `Flagged (${flaggedCount})` },
                  { id: 'unanswered', label: `Left (${unansweredCount})` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setNavFilter(tab.id)}
                  className={`py-1.5 px-2 rounded-md transition-colors ${
                    navFilter === tab.id
                      ? isDark
                        ? 'bg-slate-900 text-white shadow-xs'
                        : 'bg-white text-slate-900 shadow-xs'
                      : isDark
                        ? 'text-slate-400 hover:text-white'
                        : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {filteredIndices.length === 0 ? (
              <div
                className={`py-6 text-center text-xs rounded-xl border border-dashed ${
                  isDark
                    ? 'border-slate-700 text-slate-400'
                    : 'border-slate-200 text-slate-500'
                }`}
              >
                {navFilter === 'flagged'
                  ? 'No questions flagged for review.'
                  : 'All questions have a saved answer.'}
              </div>
            ) : (
              <div className="grid grid-cols-5 sm:grid-cols-6 lg:grid-cols-5 gap-2">
                {filteredIndices.map(({ q, idx }) => {
                  const isAnswered = Boolean(answers[q.order]);
                  const isFlagged = flaggedSet.has(q.order);
                  const isCurrent = idx === currentIdx;
                  return (
                    <button
                      key={q.order}
                      type="button"
                      onClick={() => setCurrentIdx(idx)}
                      aria-label={`Question ${idx + 1}${isAnswered ? ', answered' : ', unanswered'}${isFlagged ? ', flagged for review' : ''}`}
                      className={`relative h-9 rounded-lg text-xs font-bold transition-all border ${
                        isCurrent
                          ? isDark
                            ? 'ring-2 ring-sky-400 border-sky-400 bg-[#1D4ED8] text-white'
                            : 'ring-2 ring-[#142B4D] border-[#142B4D] bg-[#1D4ED8] text-white'
                          : isAnswered
                            ? isDark
                              ? 'bg-emerald-950/70 text-emerald-200 border-emerald-700 hover:bg-emerald-900/80'
                              : 'bg-emerald-100 text-emerald-900 border-emerald-300 hover:bg-emerald-200'
                            : isDark
                              ? 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                              : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {idx + 1}
                      {isFlagged && (
                        <span
                          aria-hidden="true"
                          className={`absolute -top-1 -right-1 h-3 w-3 rounded-full bg-amber-400 border-2 ${
                            isDark ? 'border-slate-900' : 'border-white'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <div
              className={`pt-3 border-t space-y-2 text-xs ${
                isDark ? 'border-slate-800 text-slate-300' : 'border-slate-100 text-slate-600'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded bg-emerald-500 inline-block" />
                  Answered
                </span>
                <span className="font-bold">{answeredCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <span
                    className={`h-3 w-3 rounded border inline-block ${
                      isDark ? 'bg-slate-800 border-slate-600' : 'bg-white border-slate-300'
                    }`}
                  />
                  Unanswered
                </span>
                <span className="font-bold">{unansweredCount}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <span className="h-3 w-3 rounded-full bg-amber-400 inline-block" />
                  Flagged for Review
                </span>
                <span className="font-bold text-amber-500">{flaggedCount}</span>
              </div>
            </div>
          </aside>
        </div>
      </main>

      {/* Final Submission Confirmation Modal */}
      <Modal
        isOpen={isConfirmModalOpen}
        onClose={() => !isSubmitting && setIsConfirmModalOpen(false)}
        title="Confirm Final Examination Submission"
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-full bg-amber-50 text-amber-600 shrink-0">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="text-xs text-slate-600 leading-relaxed space-y-2 w-full">
              <p>
                Submitting this examination is <strong>final</strong>. You will not be able to reopen or modify answers after submission.
              </p>
              <div className="grid grid-cols-3 gap-2 pt-1">
                <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-100">
                  <span className="block text-[10px] uppercase text-emerald-700 font-semibold">
                    Answered
                  </span>
                  <span className="text-base font-bold text-emerald-900">
                    {answeredCount}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="block text-[10px] uppercase text-slate-500 font-semibold">
                    Unanswered
                  </span>
                  <span className="text-base font-bold text-slate-900">
                    {unansweredCount}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200">
                  <span className="block text-[10px] uppercase text-amber-700 font-semibold">
                    Flagged
                  </span>
                  <span className="text-base font-bold text-amber-900">
                    {flaggedCount}
                  </span>
                </div>
              </div>

              {(unansweredCount > 0 || flaggedCount > 0) && (
                <div className="flex flex-wrap gap-2 pt-1">
                  {unansweredCount > 0 && (
                    <button
                      type="button"
                      onClick={() => jumpToFirstMatching((order) => !answers[order], 'unanswered')}
                      className="text-[11px] font-semibold text-[#1D4ED8] underline"
                    >
                      Jump to First Unanswered
                    </button>
                  )}
                  {flaggedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => jumpToFirstMatching((order) => flaggedSet.has(order), 'flagged')}
                      className="text-[11px] font-semibold text-amber-700 underline"
                    >
                      Review Flagged Questions
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isSubmitting}
              onClick={() => setIsConfirmModalOpen(false)}
            >
              Return to Exam
            </Button>
            <Button
              type="button"
              variant="success"
              size="sm"
              isLoading={isSubmitting}
              onClick={finalizeAndRedirect}
            >
              Confirm Final Submit
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
