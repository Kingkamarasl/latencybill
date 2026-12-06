import * as React from 'react'
import { cn } from '@/lib/utils'

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: 'default' | 'secondary' | 'destructive' | 'outline' | 'success' | 'warning'
  size?: 'sm' | 'md'
}

export const Badge = React.forwardRef<HTMLSpanElement, BadgeProps>(
  ({ className, variant = 'default', size = 'md', ...props }, ref) => {
    const variants = {
      default: 'bg-primary text-primary-foreground',
      secondary: 'bg-secondary text-secondary-foreground',
      destructive: 'bg-destructive text-destructive-foreground',
      outline: 'border border-input bg-transparent',
      success: 'bg-green-100 text-green-800',
      warning: 'bg-amber-100 text-amber-800'
    }

    const sizes = {
      sm: 'text-xs px-2 py-0.5',
      md: 'px-2.5 py-0.5 text-xs'
    }

    return (
      <span
        ref={ref}
        className={cn(
          'inline-flex items-center rounded-full font-semibold',
          variants[variant],
          sizes[size],
          className
        )}
      />
    )
  }
)
Badge.displayName = 'Badge'