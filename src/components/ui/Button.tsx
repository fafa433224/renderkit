import { forwardRef, type ButtonHTMLAttributes, type AnchorHTMLAttributes, type ReactNode } from "react";
import { Loader2, type LucideIcon } from "lucide-react";
import { cn } from "../../lib/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export type ButtonSize = "xs" | "sm" | "md" | "lg" | "icon" | "icon-sm" | "icon-xs";

export const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-accent text-zinc-950 hover:bg-accent-hi shadow-[0_8px_24px_-14px_rgba(242,183,5,0.7)]",
  secondary: "bg-surface-3 text-ink border border-line-2 hover:bg-surface-4 hover:border-zinc-600",
  outline: "bg-transparent text-ink-2 border border-line-2 hover:bg-surface-3 hover:text-ink",
  ghost: "bg-transparent text-ink-2 hover:bg-surface-3 hover:text-ink",
  danger: "bg-err/10 text-err border border-err/30 hover:bg-err/15",
};
export const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: "h-7 gap-1.5 rounded-md px-2.5 text-xs",
  sm: "h-8 gap-2 rounded-lg px-3 text-xs",
  md: "h-9 gap-2 rounded-lg px-4 text-sm",
  lg: "h-11 gap-2 rounded-xl px-5 text-sm",
  icon: "h-8 w-8 rounded-lg",
  "icon-sm": "h-7 w-7 rounded-md",
  "icon-xs": "h-6 w-6 rounded",
};
export const BUTTON_BASE =
  "inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap font-semibold transition-[background-color,border-color,color,transform,box-shadow] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  loading?: boolean;
  block?: boolean;
}
export interface ButtonLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: LucideIcon;
  iconRight?: LucideIcon;
  block?: boolean;
  children: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "sm", icon: Icon, iconRight: IconRight, loading, block, className, children, disabled, type = "button", ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], block && "w-full", className)}
      {...rest}
    >
      {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : Icon ? <Icon className={size.startsWith("icon") ? "size-4" : "size-3.5"} strokeWidth={2} aria-hidden /> : null}
      {children}
      {IconRight && <IconRight className="size-3.5" aria-hidden />}
    </button>
  );
});

export function ButtonLink({ variant = "secondary", size = "sm", icon: Icon, iconRight: IconRight, block, className, children, ...rest }: ButtonLinkProps) {
  return (
    <a className={cn(BUTTON_BASE, BUTTON_VARIANTS[variant], BUTTON_SIZES[size], block && "w-full", className)} {...rest}>
      {Icon && <Icon className="size-3.5" aria-hidden />}
      {children}
      {IconRight && <IconRight className="size-3.5" aria-hidden />}
    </a>
  );
}
