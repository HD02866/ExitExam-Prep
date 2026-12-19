'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  assignConversationStaffAction,
  createConversationAction,
  getConversationDetailAction,
  replyToConversationAction,
  setConversationStatusAction,
} from '@/actions/messages';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import type {
  ConversationDetailDTO,
  ConversationSummaryDTO,
  MessagingWorkspaceData,
} from '@/lib/db/messages';
import type {
  ConversationCategory,
  ConversationRecipientType,
  UserRole,
} from '@/types/database.types';
import {
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Send,
  Unlock,
  UserCheck,
} from 'lucide-react';

interface MessagesWorkspaceClientProps {
  role: UserRole;
  initialWorkspace: MessagingWorkspaceData;
}

const CATEGORY_LABELS: Record<ConversationCategory, string> = {
  examination: 'Examination',
  technical_support: 'Technical Support',
  account: 'Account',
  general: 'General',
};

export function MessagesWorkspaceClient({
  role,
  initialWorkspace,
}: MessagesWorkspaceClientProps) {
  const router = useRouter();

  const [conversations, setConversations] = useState<ConversationSummaryDTO[]>(
    initialWorkspace.conversations
  );
  const [selectedDetail, setSelectedDetail] = useState<ConversationDetailDTO | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterTab, setFilterTab] = useState<'all' | 'open' | 'closed' | 'unread'>('all');

  const [isLoadingThread, setIsLoadingThread] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Compose modal state
  const [isComposeOpen, setIsComposeOpen] = useState(false);
  const [composeRecipientType, setComposeRecipientType] =
    useState<ConversationRecipientType>(role === 'student' ? 'instructor' : 'admin');
  const [composeCategory, setComposeCategory] =
    useState<ConversationCategory>('examination');
  const [composeExamId, setComposeExamId] = useState('');
  const [composeInstructorId, setComposeInstructorId] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');
  const [isSendingNew, setIsSendingNew] = useState(false);

  // Reply state
  const [replyText, setReplyText] = useState('');
  const [isSendingReply, setIsSendingReply] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // Admin assignment state
  const [assignRole, setAssignRole] = useState<'admin' | 'instructor'>('admin');
  const [assignTargetId, setAssignTargetId] = useState('');
  const [isAssigning, setIsAssigning] = useState(false);

  const unreadTotal = conversations.filter((c) => c.isUnread).length;

  const filteredConversations = conversations.filter((c) => {
    const q = searchQuery.trim().toLowerCase();
    const matchesSearch =
      !q ||
      c.subject.toLowerCase().includes(q) ||
      c.participantSummary.toLowerCase().includes(q) ||
      c.lastMessagePreview.toLowerCase().includes(q) ||
      (c.examTitle && c.examTitle.toLowerCase().includes(q));

    const matchesFilter =
      filterTab === 'all'
        ? true
        : filterTab === 'unread'
          ? c.isUnread
          : c.status === filterTab;

    return matchesSearch && matchesFilter;
  });

  async function openConversation(conversationId: string) {
    setIsLoadingThread(true);
    setActionError(null);
    const res = await getConversationDetailAction(conversationId);
    setIsLoadingThread(false);

    if (res.error || !res.data) {
      setActionError(res.error || 'Could not load conversation.');
      return;
    }

    setSelectedDetail(res.data);
    setConversations((prev) =>
      prev.map((item) =>
        item.id === conversationId ? { ...item, isUnread: false } : item
      )
    );
    if (res.data.departmentId && res.data.recipientType === 'instructor') {
      setAssignRole('instructor');
      setAssignTargetId(res.data.assignedInstructorId || '');
    } else {
      setAssignRole('admin');
      setAssignTargetId(res.data.assignedAdminId || '');
    }
  }

  async function handleComposeSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setIsSendingNew(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await createConversationAction({
      subject: composeSubject,
      category: composeCategory,
      recipientType: role === 'instructor' ? 'admin' : composeRecipientType,
      examId: composeExamId || null,
      assignedInstructorId:
        role === 'student' && composeRecipientType === 'instructor'
          ? composeInstructorId || null
          : null,
      message: composeBody,
    });

    setIsSendingNew(false);

    if (res.error || !res.conversationId) {
      setActionError(res.error || 'Could not start conversation.');
      return;
    }

    setIsComposeOpen(false);
    setComposeSubject('');
    setComposeBody('');
    setComposeExamId('');
    setComposeInstructorId('');
    setActionSuccess('Your message has been delivered.');
    router.refresh();
    await openConversation(res.conversationId);
  }

  async function handleReplySubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedDetail) return;

    setIsSendingReply(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await replyToConversationAction({
      conversationId: selectedDetail.id,
      message: replyText,
    });

    setIsSendingReply(false);

    if (res.error) {
      setActionError(res.error);
      return;
    }

    setReplyText('');
    await openConversation(selectedDetail.id);
    router.refresh();
  }

  async function handleToggleStatus() {
    if (!selectedDetail) return;
    setIsUpdatingStatus(true);
    setActionError(null);
    setActionSuccess(null);

    const nextStatus = selectedDetail.status === 'open' ? 'closed' : 'open';
    const res = await setConversationStatusAction({
      conversationId: selectedDetail.id,
      status: nextStatus,
    });

    setIsUpdatingStatus(false);

    if (res.error) {
      setActionError(res.error);
      return;
    }

    setActionSuccess(
      nextStatus === 'closed'
        ? 'Conversation closed cleanly.'
        : 'Conversation reopened.'
    );
    await openConversation(selectedDetail.id);
    setConversations((prev) =>
      prev.map((c) =>
        c.id === selectedDetail.id ? { ...c, status: nextStatus } : c
      )
    );
    router.refresh();
  }

  async function handleAdminAssign(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedDetail) return;

    setIsAssigning(true);
    setActionError(null);
    setActionSuccess(null);

    const res = await assignConversationStaffAction({
      conversationId: selectedDetail.id,
      assigneeRole: assignRole,
      assigneeId: assignTargetId || null,
    });

    setIsAssigning(false);
    if (res.error) {
      setActionError(res.error);
      return;
    }

    setActionSuccess('Conversation assignment updated.');
    await openConversation(selectedDetail.id);
    router.refresh();
  }

  const departmentInstructorsForCompose = initialWorkspace.instructorOptions.filter((inst) => {
    const selectedExam = initialWorkspace.examOptions.find((e) => e.id === composeExamId);
    if (selectedExam && inst.departmentIds.length > 0) {
      return inst.departmentIds.includes(selectedExam.departmentId);
    }
    return true;
  });

  const departmentInstructorsForDetail = selectedDetail?.departmentId
    ? initialWorkspace.instructorOptions.filter((inst) =>
        inst.departmentIds.includes(selectedDetail.departmentId!)
      )
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight flex items-center gap-2.5">
            <span>Internal Messages &amp; Support</span>
            {unreadTotal > 0 && (
              <Badge variant="info">{unreadTotal} unread</Badge>
            )}
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            {role === 'student'
              ? 'Communicate directly with your department instructors or university administrators.'
              : role === 'instructor'
                ? 'Respond to student examination questions in your assigned departments or contact administrators.'
                : 'Manage support conversations, staff routing, and communication audit history.'}
          </p>
        </div>

        {(role === 'student' || role === 'instructor') && (
          <Button
            type="button"
            variant="primary"
            size="md"
            onClick={() => {
              setActionError(null);
              setIsComposeOpen(true);
            }}
          >
            <Plus className="h-4 w-4 mr-1.5" />
            {role === 'student' ? 'Send Message' : 'Contact Admin'}
          </Button>
        )}
      </div>

      {actionError && <Alert type="error" message={actionError} />}
      {actionSuccess && <Alert type="success" message={actionSuccess} />}

      {/* Two-Column Inbox & Thread Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Conversation List */}
        <section
          aria-label="Conversation inbox"
          className={`lg:col-span-5 bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden ${
            selectedDetail ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="relative">
              <Search className="h-4 w-4 absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search subject, exam, or message..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-1.5 text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-[#1D4ED8]"
              />
            </div>

            <div className="grid grid-cols-4 gap-1 p-1 rounded-lg bg-slate-100 text-[11px] font-semibold">
              {(
                [
                  { id: 'all', label: `All (${conversations.length})` },
                  { id: 'unread', label: `Unread (${unreadTotal})` },
                  { id: 'open', label: 'Open' },
                  { id: 'closed', label: 'Closed' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilterTab(tab.id)}
                  className={`py-1.5 px-1 rounded-md transition-colors ${
                    filterTab === tab.id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {filteredConversations.length === 0 ? (
            <div className="p-6">
              <EmptyState
                icon={<MessageSquare className="h-6 w-6" />}
                title="No conversations yet"
                description={
                  role === 'student'
                    ? 'Start a conversation with a department instructor or administrator.'
                    : 'No authorized conversations match your current filter.'
                }
              />
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
              {filteredConversations.map((conv) => {
                const isSelected = selectedDetail?.id === conv.id;
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => openConversation(conv.id)}
                    className={`w-full text-left p-4 transition-colors hover:bg-slate-50 space-y-1.5 ${
                      isSelected ? 'bg-blue-50/70 border-l-4 border-l-[#1D4ED8]' : ''
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {conv.isUnread && (
                          <span
                            aria-label="Unread conversation"
                            className="h-2.5 w-2.5 rounded-full bg-[#1D4ED8] shrink-0"
                          />
                        )}
                        <span className="text-sm font-bold text-slate-900 truncate">
                          {conv.subject}
                        </span>
                      </div>
                      <Badge variant={conv.status === 'open' ? 'success' : 'default'}>
                        {conv.status}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                      <span className="font-semibold text-slate-700">
                        {conv.participantSummary}
                      </span>
                      <span>• {CATEGORY_LABELS[conv.category]}</span>
                      {conv.hasStaffReply && role === 'student' && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-700 font-semibold">
                          <CheckCircle2 className="h-3 w-3" /> Replied
                        </span>
                      )}
                    </div>

                    {conv.examTitle && (
                      <div className="text-[11px] font-medium text-blue-700 bg-blue-50 inline-block px-2 py-0.5 rounded">
                        Exam: {conv.examTitle}
                      </div>
                    )}

                    <p className="text-xs text-slate-600 line-clamp-2 leading-relaxed">
                      {conv.lastMessagePreview}
                    </p>

                    <div className="text-[10px] font-mono text-slate-400">
                      {new Date(conv.lastMessageAt).toLocaleString()}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* Thread Detail Pane */}
        <section
          aria-label="Conversation thread"
          className={`lg:col-span-7 bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden ${
            selectedDetail ? 'block' : 'hidden lg:block'
          }`}
        >
          {isLoadingThread ? (
            <div className="p-12 text-center text-sm text-slate-500">
              Loading conversation...
            </div>
          ) : !selectedDetail ? (
            <div className="p-12 text-center space-y-2">
              <MessageSquare className="h-8 w-8 text-slate-300 mx-auto" />
              <h2 className="text-sm font-bold text-slate-800">Select a Conversation</h2>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Choose a thread from the list to view message history or send a reply.
              </p>
            </div>
          ) : (
            <div className="flex flex-col min-h-[540px]">
              {/* Thread Header */}
              <div className="p-5 border-b border-slate-100 space-y-3 bg-slate-50/50">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedDetail(null)}
                      className="lg:hidden inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 mr-1"
                    >
                      <ArrowLeft className="h-4 w-4" />
                      Inbox
                    </button>
                    <h2 className="text-base font-bold text-slate-900">
                      {selectedDetail.subject}
                    </h2>
                  </div>

                  <div className="flex items-center gap-2">
                    <Badge variant={selectedDetail.status === 'open' ? 'success' : 'default'}>
                      {selectedDetail.status === 'open' ? 'Open' : 'Closed'}
                    </Badge>
                    {(role === 'admin' || role === 'instructor') && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        isLoading={isUpdatingStatus}
                        onClick={handleToggleStatus}
                      >
                        {selectedDetail.status === 'open' ? (
                          <>
                            <Lock className="h-3.5 w-3.5 mr-1.5" /> Close
                          </>
                        ) : (
                          <>
                            <Unlock className="h-3.5 w-3.5 mr-1.5" /> Reopen
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                  <span>{selectedDetail.participantSummary}</span>
                  <span>• Category: {CATEGORY_LABELS[selectedDetail.category]}</span>
                  {selectedDetail.departmentCode && (
                    <span>• Dept: {selectedDetail.departmentCode}</span>
                  )}
                  {selectedDetail.examTitle && (
                    <span className="font-medium text-[#1D4ED8]">
                      • Exam: {selectedDetail.examTitle}
                    </span>
                  )}
                </div>

                {/* Admin Assignment Bar */}
                {role === 'admin' && (
                  <form
                    onSubmit={handleAdminAssign}
                    className="pt-2 border-t border-slate-200/70 flex flex-wrap items-center gap-2 text-xs"
                  >
                    <span className="font-semibold text-slate-700 inline-flex items-center gap-1">
                      <UserCheck className="h-3.5 w-3.5 text-[#1D4ED8]" />
                      Assign Staff:
                    </span>
                    <select
                      value={assignRole}
                      onChange={(e) => {
                        setAssignRole(e.target.value as 'admin' | 'instructor');
                        setAssignTargetId('');
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="admin">Administrator</option>
                      {selectedDetail.departmentId && (
                        <option value="instructor">Dept Instructor</option>
                      )}
                    </select>
                    <select
                      value={assignTargetId}
                      onChange={(e) => setAssignTargetId(e.target.value)}
                      className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs max-w-[200px]"
                    >
                      <option value="">Unassigned</option>
                      {(assignRole === 'admin'
                        ? initialWorkspace.adminOptions
                        : departmentInstructorsForDetail
                      ).map((staff) => (
                        <option key={staff.id} value={staff.id}>
                          {staff.fullName}
                        </option>
                      ))}
                    </select>
                    <Button type="submit" size="sm" variant="outline" isLoading={isAssigning}>
                      Save Assignment
                    </Button>
                  </form>
                )}
              </div>

              {/* Chronological Messages */}
              <div className="flex-1 p-5 space-y-4 max-h-[420px] overflow-y-auto">
                {selectedDetail.messages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-xl border p-4 space-y-2 ${
                      msg.isOwnMessage
                        ? 'bg-blue-50/70 border-blue-200 ml-4 sm:ml-10'
                        : 'bg-slate-50 border-slate-200 mr-4 sm:mr-10'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900">{msg.senderName}</span>
                        <Badge role={msg.senderRole} size="sm" />
                      </div>
                      <span className="text-[11px] font-mono text-slate-400">
                        {new Date(msg.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed break-words">
                      {msg.body}
                    </p>
                  </div>
                ))}
              </div>

              {/* Reply Composer */}
              <div className="p-4 border-t border-slate-100 bg-slate-50/40">
                {selectedDetail.status === 'closed' ? (
                  <div className="p-3 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-600 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Lock className="h-4 w-4 text-slate-500" />
                      This conversation is closed. No further replies can be posted while closed.
                    </span>
                  </div>
                ) : (
                  <form onSubmit={handleReplySubmit} className="space-y-3">
                    <textarea
                      rows={3}
                      required
                      maxLength={2000}
                      placeholder="Write a plain-text reply..."
                      value={replyText}
                      onChange={(e) => setReplyText(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-400">
                        Plain text only ({replyText.length}/2000)
                      </span>
                      <Button type="submit" size="sm" variant="primary" isLoading={isSendingReply}>
                        <Send className="h-3.5 w-3.5 mr-1.5" />
                        Send Reply
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Admin Communication Audit Trail */}
      {role === 'admin' && initialWorkspace.auditLogs.length > 0 && (
        <section className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs space-y-3">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ClipboardList className="h-4 w-4 text-[#1D4ED8]" />
            Communication Governance Audit History
          </h2>
          <div className="divide-y divide-slate-100 text-xs">
            {initialWorkspace.auditLogs.slice(0, 12).map((log) => (
              <div
                key={log.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1"
              >
                <div>
                  <span className="font-semibold text-slate-800">{log.adminName}</span>{' '}
                  <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                    {log.actionType}
                  </span>{' '}
                  {typeof log.details?.subject === 'string' && (
                    <span className="text-slate-600">— {log.details.subject}</span>
                  )}
                </div>
                <span className="text-[11px] font-mono text-slate-400">
                  {new Date(log.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* New Message Modal */}
      <Modal
        isOpen={isComposeOpen}
        onClose={() => !isSendingNew && setIsComposeOpen(false)}
        title={role === 'student' ? 'Send Internal Message' : 'Contact Administration'}
        description={
          role === 'student'
            ? 'Send an academic question to a department instructor or technical support inquiry to an administrator.'
            : 'Send an academic or platform support inquiry directly to university administrators.'
        }
        maxWidth="md"
      >
        <form onSubmit={handleComposeSubmit} className="space-y-4">
          {role === 'student' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Recipient
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setComposeRecipientType('instructor')}
                  className={`py-2 px-3 rounded-lg border text-xs font-semibold transition-all ${
                    composeRecipientType === 'instructor'
                      ? 'border-[#1D4ED8] bg-blue-50 text-[#142B4D]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Department Instructor
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setComposeRecipientType('admin');
                    setComposeInstructorId('');
                  }}
                  className={`py-2 px-3 rounded-lg border text-xs font-semibold transition-all ${
                    composeRecipientType === 'admin'
                      ? 'border-[#1D4ED8] bg-blue-50 text-[#142B4D]'
                      : 'border-slate-200 bg-white text-slate-600'
                  }`}
                >
                  Administrator Support
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Category
              </label>
              <select
                value={composeCategory}
                onChange={(e) =>
                  setComposeCategory(e.target.value as ConversationCategory)
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
              >
                <option value="examination">Examination</option>
                <option value="technical_support">Technical Support</option>
                <option value="account">Account</option>
                <option value="general">General</option>
              </select>
            </div>

            {initialWorkspace.examOptions.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Related Examination (Optional)
                </label>
                <select
                  value={composeExamId}
                  onChange={(e) => setComposeExamId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  <option value="">General / No specific exam</option>
                  {initialWorkspace.examOptions.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      [{ex.departmentCode}] {ex.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {role === 'student' &&
            composeRecipientType === 'instructor' &&
            departmentInstructorsForCompose.length > 0 && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Specific Instructor (Optional)
                </label>
                <select
                  value={composeInstructorId}
                  onChange={(e) => setComposeInstructorId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-800"
                >
                  <option value="">Any Assigned Department Instructor</option>
                  {departmentInstructorsForCompose.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.fullName}
                    </option>
                  ))}
                </select>
              </div>
            )}

          <Input
            label="Subject"
            required
            maxLength={200}
            value={composeSubject}
            onChange={(e) => setComposeSubject(e.target.value)}
            placeholder="Brief topic of your message or inquiry"
          />

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Message <span className="text-rose-500">*</span>
            </label>
            <textarea
              rows={4}
              required
              maxLength={2000}
              value={composeBody}
              onChange={(e) => setComposeBody(e.target.value)}
              placeholder="Write your question, comment, or feedback clearly..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-blue-100"
            />
            <span className="block text-[11px] text-slate-400 mt-1">
              Plain text only ({composeBody.length}/2000)
            </span>
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <Button
              type="button"
              variant="outline"
              disabled={isSendingNew}
              onClick={() => setIsComposeOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" isLoading={isSendingNew}>
              <Send className="h-3.5 w-3.5 mr-1.5" />
              Send Message
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
