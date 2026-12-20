'use client';

import React, { useMemo, useState } from 'react';
import {
  Mail,
  Search,
  Trash2,
  CheckCircle2,
  Clock,
  Archive,
  RefreshCw,
} from 'lucide-react';
import {
  deleteContactSubmissionAction,
  listContactSubmissionsAction,
  updateContactSubmissionStatusAction,
  type ContactSubmissionDTO,
} from '@/actions/contact';
import type { ContactSubmissionStatus } from '@/db/schema/mysql/contact';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';

interface ContactSubmissionsClientProps {
  initialSubmissions: ContactSubmissionDTO[];
}

const STATUS_META: Record<
  ContactSubmissionStatus,
  { label: string; variant: 'info' | 'warning' | 'success' | 'default' }
> = {
  new: { label: 'New', variant: 'info' },
  in_review: { label: 'In Review', variant: 'warning' },
  resolved: { label: 'Resolved', variant: 'success' },
  archived: { label: 'Archived', variant: 'default' },
};

const FILTER_TABS: Array<{ key: ContactSubmissionStatus | 'all'; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'new', label: 'New' },
  { key: 'in_review', label: 'In Review' },
  { key: 'resolved', label: 'Resolved' },
  { key: 'archived', label: 'Archived' },
];

const SAFE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ContactSubmissionsClient({
  initialSubmissions,
}: ContactSubmissionsClientProps) {
  const [submissions, setSubmissions] = useState<ContactSubmissionDTO[]>(initialSubmissions);
  const [statusFilter, setStatusFilter] = useState<ContactSubmissionStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(
    initialSubmissions[0]?.id ?? null
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ContactSubmissionDTO | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const counts = useMemo(() => {
    const map: Record<ContactSubmissionStatus | 'all', number> = {
      all: submissions.length,
      new: 0,
      in_review: 0,
      resolved: 0,
      archived: 0,
    };
    for (const s of submissions) {
      map[s.status] = (map[s.status] || 0) + 1;
    }
    return map;
  }, [submissions]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return submissions.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.fullName.toLowerCase().includes(q) ||
        item.email.toLowerCase().includes(q) ||
        item.subject.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q)
      );
    });
  }, [submissions, statusFilter, searchQuery]);

  const selected = useMemo(() => {
    if (!filtered.length) return null;
    return filtered.find((s) => s.id === selectedId) ?? filtered[0];
  }, [filtered, selectedId]);

  async function handleRefresh() {
    setIsRefreshing(true);
    setFeedback(null);
    const res = await listContactSubmissionsAction('all');
    setIsRefreshing(false);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }
    if (res.submissions) {
      setSubmissions(res.submissions);
    }
  }

  async function handleStatusChange(id: string, nextStatus: ContactSubmissionStatus) {
    setIsUpdating(true);
    setFeedback(null);
    const res = await updateContactSubmissionStatusAction({ id, status: nextStatus });
    setIsUpdating(false);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }
    if (res.submission) {
      setSubmissions((prev) =>
        prev.map((item) => (item.id === id ? res.submission! : item))
      );
      setFeedback({
        type: 'success',
        text: `Submission marked as ${STATUS_META[nextStatus].label}.`,
      });
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setIsDeleting(true);
    setFeedback(null);
    const res = await deleteContactSubmissionAction(deleteTarget.id);
    setIsDeleting(false);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }
    setSubmissions((prev) => prev.filter((item) => item.id !== deleteTarget.id));
    if (selectedId === deleteTarget.id) setSelectedId(null);
    setDeleteTarget(null);
    setFeedback({ type: 'success', text: 'Contact submission deleted.' });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#142B4D]">Contact Inquiries</h1>
          <p className="text-sm text-slate-600 mt-1">
            Review and manage public submissions received from the homepage Contact Us form.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleRefresh}
          isLoading={isRefreshing}
          className="self-start sm:self-auto"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          Refresh
        </Button>
      </div>

      {feedback && (
        <Alert type={feedback.type} message={feedback.text} />
      )}

      {/* Filter Tabs & Search */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-4 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by status">
            {FILTER_TABS.map((tab) => {
              const active = statusFilter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {tab.label}{' '}
                  <span className={active ? 'text-blue-100' : 'text-slate-400'}>
                    ({counts[tab.key]})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="relative w-full lg:w-72">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search name, email, subject..."
              aria-label="Search contact submissions"
              className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-1.5 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-100 focus:border-[#1D4ED8]"
            />
          </div>
        </div>
      </div>

      {/* Main Split View */}
      {filtered.length === 0 ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-8">
          <EmptyState
            icon={<Mail className="h-6 w-6" />}
            title="No contact inquiries found"
            description={
              submissions.length === 0
                ? 'Public messages submitted through the homepage Contact Us form will appear here.'
                : 'No submissions match your current filter or search query.'
            }
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* List column */}
          <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs divide-y divide-slate-100 overflow-hidden">
            {filtered.map((item) => {
              const isSelected = selected?.id === item.id;
              const meta = STATUS_META[item.status];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedId(item.id)}
                  className={`w-full text-left p-4 transition-colors hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1D4ED8] ${
                    isSelected ? 'bg-blue-50/70' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 mb-1">
                    <span className="font-semibold text-sm text-[#142B4D] truncate">
                      {item.subject}
                    </span>
                    <Badge variant={meta.variant}>{meta.label}</Badge>
                  </div>
                  <p className="text-xs text-slate-600 truncate">
                    {item.fullName} &middot; {item.email}
                  </p>
                  <p className="text-xs text-slate-500 line-clamp-2 mt-1">
                    {item.message}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1.5">
                    {formatDateTime(item.createdAt)}
                  </p>
                </button>
              );
            })}
          </div>

          {/* Detail column */}
          {selected && (
            <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-slate-100">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-1.5">
                    <Badge variant={STATUS_META[selected.status].variant}>
                      {STATUS_META[selected.status].label}
                    </Badge>
                    <span className="text-xs text-slate-500">
                      {formatDateTime(selected.createdAt)}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold text-[#142B4D] break-words">
                    {selected.subject}
                  </h2>
                  <p className="text-sm text-slate-600 mt-1 break-all">
                    <strong className="font-medium text-slate-800">{selected.fullName}</strong>{' '}
                    &lt;{selected.email}&gt;
                  </p>
                </div>

                {SAFE_EMAIL_RE.test(selected.email) && (
                  <a
                    href={`mailto:${encodeURIComponent(selected.email)}?subject=${encodeURIComponent(`Re: ${selected.subject}`)}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0 self-start"
                  >
                    <Mail className="h-3.5 w-3.5" aria-hidden="true" />
                    Reply via Email
                  </a>
                )}
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 p-4">
                <p className="text-sm text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                  {selected.message}
                </p>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  {selected.status !== 'in_review' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isUpdating}
                      onClick={() => handleStatusChange(selected.id, 'in_review')}
                    >
                      <Clock className="h-3.5 w-3.5" aria-hidden="true" />
                      Mark In Review
                    </Button>
                  )}
                  {selected.status !== 'resolved' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      disabled={isUpdating}
                      onClick={() => handleStatusChange(selected.id, 'resolved')}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Mark Resolved
                    </Button>
                  )}
                  {selected.status !== 'archived' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isUpdating}
                      onClick={() => handleStatusChange(selected.id, 'archived')}
                    >
                      <Archive className="h-3.5 w-3.5" aria-hidden="true" />
                      Archive
                    </Button>
                  )}
                  {selected.status !== 'new' && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isUpdating}
                      onClick={() => handleStatusChange(selected.id, 'new')}
                    >
                      Reopen as New
                    </Button>
                  )}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  disabled={isUpdating}
                  onClick={() => setDeleteTarget(selected)}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Delete
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete Contact Submission"
        message={
          deleteTarget
            ? `Are you sure you want to permanently delete "${deleteTarget.subject}" from ${deleteTarget.fullName}? This action is recorded in the admin activity log.`
            : ''
        }
        confirmText="Delete Submission"
        isDestructive
        isLoading={isDeleting}
      />
    </div>
  );
}
