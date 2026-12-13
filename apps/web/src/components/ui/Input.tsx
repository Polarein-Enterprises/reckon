import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";
import { IconAtRisk } from "./icons";
import { cx } from "./cx";

/* Fields: canvas, 1 px border at 3:1 (WCAG 1.4.11) so the control is findable; no fill. */
export const fieldClass =
  "w-full rounded-sm border bg-transparent text-ink placeholder:text-ink-3 transition-colors hover:border-ink-3 focus-visible:outline-2 focus-visible:outline-offset-1 disabled:opacity-50 aria-invalid:border-off-track";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input(
  { className, ...rest },
  ref,
) {
  return <input ref={ref} className={cx(fieldClass, "border-line-input h-11 px-3 text-base min-[768px]:h-8 min-[768px]:px-2.5", className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, rows = 3, ...rest }, ref) {
    return (
      <textarea
        ref={ref}
        rows={rows}
        className={cx(fieldClass, "border-line-input min-h-20 px-2.5 py-1.5 text-base", className)}
        {...rest}
      />
    );
  },
);

/**
 * Label + control + hint/error. Passes id, aria-describedby and aria-invalid to the child via render prop.
 */
export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: true }) => ReactNode;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const describedBy = [errId, hintId].filter(Boolean).join(" ") || undefined;
  return (
    <div className={cx("flex flex-col gap-1.5", className)}>
      <label htmlFor={id} className="text-sm font-medium text-ink">
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": error ? true : undefined })}
      {error ? (
        <p id={errId} className="flex items-start gap-1.5 text-sm text-off-track-ink">
          <IconAtRisk size={15} className="mt-px shrink-0" />
          {error}
        </p>
      ) : null}
      {hint ? (
        <p id={hintId} className="text-sm text-ink-3">
          {hint}
        </p>
      ) : null}
    </div>
  );
}
