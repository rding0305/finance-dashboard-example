/**
 * Small shared building blocks. Shape encodes hierarchy: buttons are 8 px round, grouped lists
 * 12 px; nothing has a shadow. Every control is at least 44 px tall.
 */
import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { AlertIcon } from './icons';

type ButtonKind = 'primary' | 'quiet' | 'subtle' | 'danger';

const BUTTON: Record<ButtonKind, string> = {
  primary: 'bg-cobalt text-on-cobalt font-semibold px-4',
  quiet: 'text-cobalt font-semibold px-2',
  /** For secondary actions that shouldn't draw the eye, like removing a bank. */
  subtle: 'text-ink-2 underline underline-offset-4 px-2',
  danger: 'bg-mulberry text-surface font-semibold px-4',
};

export function Button({
  kind = 'primary',
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ButtonKind; ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      {...props}
      className={`min-h-11 rounded-lg text-body disabled:opacity-60 ${BUTTON[kind]} ${className}`}
    />
  );
}

/**
 * A page: one heading and its content, in the single 640 px column. `actions` sit on the title
 * row (e.g. month switching); `status` sits right under it (when the data was updated).
 */
export function Page({
  title,
  actions,
  status,
  children,
}: {
  title: string;
  actions?: ReactNode;
  status?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-160 px-4 pt-6 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h1 className="text-title font-semibold">{title}</h1>
        {actions}
      </div>
      {status && <div className="mt-1">{status}</div>}
      <div className="mt-6 flex flex-col gap-10">{children}</div>
    </div>
  );
}

export function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-lead font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Rows on one surface, separated by hairlines: a list, not a stack of cards. */
export function GroupedList({
  label,
  ordered = false,
  children,
}: {
  label: string;
  /** A ranking, where the order means something: an <ol>. */
  ordered?: boolean;
  children: ReactNode;
}) {
  const List = ordered ? 'ol' : 'ul';
  return (
    <List aria-label={label} className="divide-y divide-hairline rounded-xl bg-surface">
      {children}
    </List>
  );
}

/** A message that needs attention, always with an icon so it doesn't rely on color. */
export function Problem({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-mulberry">
      <AlertIcon className="mt-1 size-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
