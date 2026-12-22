'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateExamResultReviewMode } from '@/actions/exams';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  RESULT_REVIEW_MODE_LIST,
  getResultReviewModeMeta,
} from '@/lib/result-review';
import type { ResultReviewMode } from '@/types/database.types';
import { Eye, EyeOff, Lock, Save, ShieldCheck } from 'lucide-react';

interface ResultReviewSettingsCardProps {
  examId: string;
  initialMode: ResultReviewMode;
  initialUpdatedAt: string;
}

export function ResultReviewSettingsCard({
  examId,
  initialMode,
  initialUpdatedAt,
}: ResultReviewSettingsCardProps) {
  const router = useRouter();
  const [savedMode, setSavedMode] = useState<ResultReviewMode>(initialMode);
  const [selectedMode, setSelectedMode] = useState<ResultReviewMode>(initialMode);
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState<string>(initialUpdatedAt);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const hasChanges = selectedMode !== savedMode;
  const savedMeta = getResultReviewModeMeta(savedMode);

  async function handleSave() {
    setIsSaving(true);
    setError(null);
    setSuccess(null);

    const res = await updateExamResultReviewMode(examId, selectedMode, expectedUpdatedAt);
    setIsSaving(false);

    if (res.error) {
      setError(res.error);
      return;
    }

    const updatedMode = res.resultReviewMode ?? selectedMode;
    setSavedMode(updatedMode);
    setSelectedMode(updatedMode);
    if (res.updatedAt) {
      setExpectedUpdatedAt(res.updatedAt);
    }
    setSuccess(
      `Result review policy updated to "${getResultReviewModeMeta(updatedMode).label}".`
    );
    router.refresh();
  }

  const getModeIcon = (mode: ResultReviewMode) => {
    switch (mode) {
      case 'no_review':
        return <EyeOff className="h-4 w-4 text-slate-500 shrink-0" />;
      case 'review_without_answers':
        return <ShieldCheck className="h-4 w-4 text-[#1D4ED8] shrink-0" />;
      case 'review_with_answers':
        return <Eye className="h-4 w-4 text-emerald-600 shrink-0" />;
    }
  };

  return (
    <section
      aria-labelledby="result-review-policy-heading"
      className="bg-white rounded-xl border border-slate-200 p-6 shadow-xs space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <div>
          <h2
            id="result-review-policy-heading"
            className="text-base font-bold text-slate-900 flex items-center gap-2"
          >
            <Lock className="h-4 w-4 text-[#1D4ED8]" />
            Post-Submission Result Review Policy
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Control what students may inspect on completed exam results. Enforced server-side across all student endpoints. Can be updated even after student attempts exist.
          </p>
        </div>

        <Badge
          variant={
            savedMode === 'review_with_answers'
              ? 'success'
              : savedMode === 'review_without_answers'
                ? 'info'
                : 'default'
          }
        >
          Current: {savedMeta.shortLabel}
        </Badge>
      </div>

      {error && <Alert type="error" message={error} />}
      {success && <Alert type="success" message={success} />}

      <div
        role="radiogroup"
        aria-label="Post-submission result review mode"
        className="grid grid-cols-1 md:grid-cols-3 gap-3"
      >
        {RESULT_REVIEW_MODE_LIST.map((option) => {
          const isSelected = selectedMode === option.value;
          const isCurrentSaved = savedMode === option.value;
          return (
            <label
              key={option.value}
              className={`cursor-pointer rounded-xl border p-4 transition-all space-y-2 ${
                isSelected
                  ? 'border-[#1D4ED8] bg-blue-50/70 ring-2 ring-blue-100'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="examResultReviewMode"
                    value={option.value}
                    checked={isSelected}
                    onChange={() => {
                      setSelectedMode(option.value);
                      setError(null);
                      setSuccess(null);
                    }}
                    className="h-4 w-4 border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                  {getModeIcon(option.value)}
                  <span className="text-xs font-bold text-slate-900">
                    {option.label}
                  </span>
                </div>
                {isCurrentSaved && (
                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                    Saved
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed pl-6">
                {option.description}
              </p>
            </label>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
        <span className="text-xs text-slate-500">
          {hasChanges
            ? `Pending change: "${savedMeta.label}" → "${getResultReviewModeMeta(selectedMode).label}"`
            : 'All changes saved.'}
        </span>

        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={!hasChanges || isSaving}
          isLoading={isSaving}
          onClick={handleSave}
        >
          <Save className="h-4 w-4 mr-1.5" />
          Save Review Policy
        </Button>
      </div>
    </section>
  );
}
