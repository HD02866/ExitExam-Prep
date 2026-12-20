import React from 'react';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger' | 'outline' | 'ghost' | 'success';
  size?: 'sm' | 'md' | 'lg';
  isLoading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className = '',
      variant = 'primary',
      size = 'md',
      isLoading = false,
      children,
      disabled,
      ...props
    },
    ref
  ) => {
    const baseStyles =
      'inline-flex items-center justify-center font-semibold rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:opacity-55 disabled:cursor-not-allowed';

    const variants = {
      primary: 'btn-corner-glow btn-primary-glow focus-visible:ring-[#1D4ED8]',
      secondary: 'btn-corner-glow btn-secondary-glow focus-visible:ring-[#142B4D]',
      success: 'btn-corner-glow btn-success-glow focus-visible:ring-[#15803D]',
      danger: 'btn-corner-glow btn-danger-glow focus-visible:ring-rose-600',
      outline: 'btn-corner-glow btn-outline-glow focus-visible:ring-[#1D4ED8]',
      ghost:
        'bg-transparent text-slate-700 hover:bg-slate-100 hover:text-[#1D4ED8] focus-visible:ring-slate-500 transition-colors',
    };

    const sizes = {
      sm: 'text-xs px-3 py-1.5 gap-1.5',
      md: 'text-sm px-4 py-2 gap-2',
      lg: 'text-[15px] px-5 py-2.5 gap-2.5',
    };

    return (
      <button
        ref={ref}
        disabled={disabled || isLoading}
        aria-busy={isLoading || undefined}
        className={`${baseStyles} ${variants[variant]} ${sizes[size]} ${className}`}
        {...props}
      >
        {isLoading && (
          <svg
            className="animate-spin -ml-0.5 mr-1.5 h-4 w-4 text-current"
            fill="none"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <circle
              className="opacity-25"
              cx="12"
              cy="12"
              r="10"
              stroke="currentColor"
              strokeWidth="4"
            />
            <path
              className="opacity-75"
              fill="currentColor"
              d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"
            />
          </svg>
        )}
        <span className="relative z-[1] inline-flex items-center justify-center gap-[inherit]">
          {children}
        </span>
      </button>
    );
  }
);

Button.displayName = 'Button';
