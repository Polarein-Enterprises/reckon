"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { authClient } from "@/lib/auth-client";

type Step = "email" | "code";

const RESEND_AFTER_S = 30;

interface AuthError {
  code?: string;
  message?: string;
  status?: number;
}

/** Plain-words messages for what Better Auth can answer. */
function messageFor(err: AuthError | null, during: "send" | "verify"): string {
  const code = err?.code ?? "";
  const text = (err?.message ?? "").toLowerCase();
  if (code === "OTP_EXPIRED" || text.includes("expired")) return "That code has expired. Send a new one.";
  if (code === "TOO_MANY_ATTEMPTS" || text.includes("too many attempts")) return "Too many wrong tries. Send a new code.";
  if (code === "INVALID_OTP" || text.includes("invalid otp")) return "That code isn’t right. Check it and try again.";
  if (err?.status === 429 || text.includes("too many requests")) return "Too many requests. Wait a minute and try again.";
  if (err?.status === 403 || text.includes("not allowed")) return "This email address isn’t allowed to sign in here. Ask the workspace owner to add it.";
  if (during === "send") return "We couldn’t send the code. Check the address and try again.";
  return "We couldn’t sign you in. Try again, or send a new code.";
}

/** Where to go after signing in: `?next=` when it is a same-site path, else the projects list. */
function nextPath(): string {
  const next = new URLSearchParams(window.location.search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") && !next.includes("\\") ? next : "/projects";
}

export function SignInForm() {
  const router = useRouter();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (cooldown <= 0) return;
    const id = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(id);
  }, [cooldown]);

  useEffect(() => {
    if (step === "code") codeRef.current?.focus();
  }, [step]);

  async function sendCode(e?: FormEvent) {
    e?.preventDefault();
    const address = email.trim().toLowerCase();
    if (!address) {
      setError("Enter your email address.");
      return;
    }
    setBusy(true);
    setError(null);
    const { error: err } = await authClient.emailOtp.sendVerificationOtp({ email: address, type: "sign-in" });
    setBusy(false);
    if (err) {
      setError(messageFor(err, "send"));
      return;
    }
    setEmail(address);
    setCode("");
    setCooldown(RESEND_AFTER_S);
    setStep("code");
  }

  async function verify(value: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const { error: err } = await authClient.signIn.emailOtp({ email, otp: value });
    if (err) {
      setBusy(false);
      setError(messageFor(err, "verify"));
      setCode("");
      codeRef.current?.focus();
      return;
    }
    router.replace(nextPath());
    router.refresh();
  }

  function onCodeChange(raw: string) {
    const digits = raw.replace(/\D/g, "").slice(0, 6);
    setCode(digits);
    if (error) setError(null);
    if (digits.length === 6) void verify(digits);
  }

  if (step === "email") {
    return (
      <form onSubmit={(e) => void sendCode(e)} noValidate className="flex flex-col gap-6">
        <div className="flex flex-col gap-2">
          <h1 className="text-headline text-[1.75rem] leading-8 tracking-[-0.026em] text-ink min-[640px]:text-[2rem] min-[640px]:leading-[2.375rem]">Sign in to Reckon</h1>
          <p className="text-base text-ink-2">We&rsquo;ll email you a 6-digit code.</p>
        </div>
        <div aria-live="polite">
          <Field label="Email address" error={error}>
            {(p) => (
              <Input
                {...p}
                type="email"
                name="email"
                autoComplete="email"
                inputMode="email"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (error) setError(null);
                }}
                placeholder="you@company.com"
                className="h-11"
              />
            )}
          </Field>
        </div>
        <Button type="submit" variant="primary" size="lg" disabled={busy} className="w-full">
          {busy ? "Sending…" : "Send code"}
        </Button>
      </form>
    );
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (code.length === 6) void verify(code);
        else setError("Enter all 6 digits.");
      }}
      noValidate
      className="flex flex-col gap-6"
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-headline text-[1.75rem] leading-8 tracking-[-0.026em] text-ink min-[640px]:text-[2rem] min-[640px]:leading-[2.375rem]">Check your email</h1>
        <p className="text-base text-ink-2">
          We sent a 6-digit code to <span className="font-semibold text-ink break-all">{email}</span>. It works for 10 minutes.
        </p>
      </div>
      <div aria-live="polite">
        <Field label="Code" error={error}>
          {(p) => (
            <Input
              {...p}
              ref={codeRef}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]*"
              maxLength={6}
              value={code}
              disabled={busy}
              onChange={(e) => onCodeChange(e.target.value)}
              placeholder="123456"
              className="num h-12 text-lg tracking-[0.35em]"
            />
          )}
        </Field>
      </div>
      <Button type="submit" variant="primary" size="lg" disabled={busy || code.length < 6} className="w-full">
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      <div className="flex flex-col items-start gap-1 text-sm">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy || cooldown > 0}
          onClick={() => void sendCode()}
          className="-ml-2.5 text-accent hover:text-accent-hover"
        >
          {cooldown > 0 ? `Send a new code in ${cooldown}s` : "Send a new code"}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setStep("email");
            setError(null);
            setCode("");
          }}
          className="-ml-2.5 text-accent hover:text-accent-hover"
        >
          Use a different email
        </Button>
        <p className="pt-1 text-ink-3">Nothing arrived? Check spam, and make sure this address is allowed for the workspace.</p>
      </div>
    </form>
  );
}

export function GoogleButton() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="secondary"
        size="lg"
        disabled={busy}
        className="w-full"
        icon={<GoogleMark />}
        onClick={() => {
          setBusy(true);
          setFailed(false);
          void authClient.signIn.social({ provider: "google", callbackURL: nextPath() }).then((r) => {
            if (r.error) {
              setBusy(false);
              setFailed(true);
            }
          });
        }}
      >
        Continue with Google
      </Button>
      {failed ? (
        <p role="alert" className="text-sm text-off-track-ink">
          Google sign-in didn&rsquo;t start. Try again, or use an email code.
        </p>
      ) : null}
    </div>
  );
}

/** The four-colour G is Google's brand mark; drawn single-colour here so it follows the theme. */
function GoogleMark() {
  return (
    <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M17.6 10.2c0-.6-.05-1.1-.15-1.6H10v3h4.3a3.7 3.7 0 0 1-1.6 2.4v2h2.6c1.5-1.4 2.3-3.4 2.3-5.8zM10 18c2.2 0 4-.7 5.3-2l-2.6-2c-.7.5-1.6.8-2.7.8-2.1 0-3.9-1.4-4.5-3.3H2.8v2.1A8 8 0 0 0 10 18zM5.5 11.5a4.8 4.8 0 0 1 0-3V6.4H2.8a8 8 0 0 0 0 7.2l2.7-2.1zM10 5.2c1.2 0 2.2.4 3 1.2l2.3-2.3A8 8 0 0 0 2.8 6.4l2.7 2.1C6.1 6.6 7.9 5.2 10 5.2z"
        fill="currentColor"
      />
    </svg>
  );
}
