import React from 'react';
import { FolderX } from 'lucide-react';
import { Button } from './Button';

interface EmptyStateProps {
  title: string;
  description: string;
  icon?: React.ReactNode;
  actionText?: string;
  onAction?: () => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  title,
  description,
  icon,
  actionText,
  onAction,
}) => {
  return (
    <div className="text-center py-12 px-4 rounded-xl border border-dashed border-slate-300 bg-white">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-[#1D4ED8] border border-blue-200/70 mb-4">
        {icon || <FolderX className="h-6 w-6" />}
      </div>
      <h3 className="text-sm font-semibold text-[#142B4D]">{title}</h3>
      <p className="mt-1 text-sm text-slate-600 max-w-sm mx-auto leading-relaxed">{description}</p>
      {actionText && onAction && (
        <div className="mt-6">
          <Button size="sm" onClick={onAction}>
            {actionText}
          </Button>
        </div>
      )}
    </div>
  );
};
