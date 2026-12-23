import React, { useCallback, useEffect, useState } from 'react';
import { Delete, Lock, ShieldCheck, X } from 'lucide-react';

interface AppLockOverlayProps {
  onVerifyPin: (pin: string) => boolean;
  onUnlocked: () => void;
}

export function AppLockOverlay({ onVerifyPin, onUnlocked }: AppLockOverlayProps) {
  const [digits, setDigits] = useState('');
  const [error, setError] = useState(false);
  const [attempts, setAttempts] = useState(0);

  const trySubmit = useCallback(
    (code: string) => {
      if (code.length < 4) return;
      if (onVerifyPin(code)) {
        setDigits('');
        setError(false);
        onUnlocked();
      } else {
        setError(true);
        setAttempts((a) => a + 1);
        setTimeout(() => {
          setDigits('');
        }, 280);
      }
    },
    [onVerifyPin, onUnlocked]
  );

  const pushDigit = useCallback(
    (d: string) => {
      setError(false);
      setDigits((prev) => {
        if (prev.length >= 4) return prev;
        const next = prev + d;
        if (next.length === 4) {
          setTimeout(() => trySubmit(next), 60);
        }
        return next;
      });
    },
    [trySubmit]
  );

  const popDigit = useCallback(() => {
    setError(false);
    setDigits((prev) => prev.slice(0, -1));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        pushDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        popDigit();
      } else if (e.key === 'Enter' && digits.length === 4) {
        e.preventDefault();
        trySubmit(digits);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pushDigit, popDigit, digits, trySubmit]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="App Lock"
      className="fixed inset-0 z-[1000] bg-[#04060E]/98 backdrop-blur-2xl flex flex-col items-center justify-center p-5 select-none"
    >
      <div className="w-full max-w-xs rounded-3xl bg-cv-surface/95 border border-cv-glass-border-strong p-6 shadow-2xl shadow-black/90 text-center space-y-5">
        <div className="mx-auto w-14 h-14 rounded-2xl bg-gradient-to-br from-[#DC2626] to-[#7F1D1D] border border-[#FCA5A5]/40 flex items-center justify-center shadow-lg shadow-red-950/60">
          <Lock className="w-7 h-7 text-white" />
        </div>

        <div className="space-y-1">
          <p className="font-mono text-[10px] font-bold uppercase tracking-widest text-cv-accent-red-light">
            MovieStream BD Security
          </p>
          <h1 className="font-display font-extrabold text-xl text-white">App Locked</h1>
          <p className="text-xs text-cv-text-muted">
            {error
              ? `Wrong PIN${attempts > 1 ? ` (${attempts})` : ''} — try again`
              : 'Enter your 4-digit PIN to continue'}
          </p>
        </div>

        {/* 4-dot PIN indicator */}
        <div className="flex items-center justify-center gap-3.5 py-1">
          {[0, 1, 2, 3].map((idx) => {
            const filled = idx < digits.length;
            return (
              <span
                key={idx}
                className={`w-3.5 h-3.5 rounded-full border transition-all duration-150 ${
                  error
                    ? 'bg-cv-accent-red border-cv-accent-red scale-110'
                    : filled
                      ? 'bg-white border-white scale-110 shadow-sm shadow-white/40'
                      : 'bg-white/5 border-white/25'
                }`}
              />
            );
          })}
        </div>

        {/* Numeric Keypad */}
        <div className="grid grid-cols-3 gap-2.5 pt-1">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => pushDigit(n)}
              className="h-12 rounded-2xl bg-cv-surface-elevated hover:bg-white/15 active:scale-95 border border-cv-glass-border font-display text-lg font-bold text-white transition-all cursor-pointer"
            >
              {n}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setError(false);
              setDigits('');
            }}
            className="h-12 rounded-2xl bg-cv-surface-elevated/60 hover:bg-white/10 border border-cv-glass-border font-mono text-[11px] font-bold text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            CLR
          </button>
          <button
            type="button"
            onClick={() => pushDigit('0')}
            className="h-12 rounded-2xl bg-cv-surface-elevated hover:bg-white/15 active:scale-95 border border-cv-glass-border font-display text-lg font-bold text-white transition-all cursor-pointer"
          >
            0
          </button>
          <button
            type="button"
            aria-label="Backspace"
            onClick={popDigit}
            className="h-12 rounded-2xl bg-cv-surface-elevated/60 hover:bg-white/10 border border-cv-glass-border flex items-center justify-center text-cv-text-muted hover:text-white transition-colors cursor-pointer"
          >
            <Delete className="w-5 h-5" />
          </button>
        </div>
      </div>
    </div>
  );
}

interface PinActionModalProps {
  mode: 'setup' | 'verify';
  title: string;
  subtitle: string;
  onVerifyPin?: (pin: string) => boolean;
  onConfirmPin: (pin: string) => void;
  onDismiss: () => void;
}

export function PinActionModal({
  mode,
  title,
  subtitle,
  onVerifyPin,
  onConfirmPin,
  onDismiss,
}: PinActionModalProps) {
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onDismiss]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = pin.trim();
    if (!/^\d{4}$/.test(clean)) {
      setErrMsg('Enter a 4-digit numeric PIN.');
      return;
    }
    if (mode === 'setup') {
      if (clean !== confirmPin.trim()) {
        setErrMsg('PINs do not match. Try again.');
        return;
      }
      onConfirmPin(clean);
      return;
    }
    if (onVerifyPin && !onVerifyPin(clean)) {
      setErrMsg('Incorrect PIN. Please try again.');
      return;
    }
    onConfirmPin(clean);
  };

  return (
    <div
      className="fixed inset-0 z-[1050] bg-black/80 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onDismiss}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        className="w-full max-w-sm rounded-2xl bg-cv-surface border border-cv-glass-border-strong p-5 space-y-4 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-cv-accent-red/20 border border-cv-accent-red/40 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4.5 h-4.5 text-cv-accent-red-light" />
            </span>
            <div>
              <h2 className="font-display font-bold text-base text-white">{title}</h2>
              <p className="text-xs text-cv-text-muted">{subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close dialog"
            className="w-8 h-8 rounded-full flex items-center justify-center text-cv-text-muted hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-cv-text-muted mb-1">
              {mode === 'setup' ? 'New 4-Digit PIN' : 'Enter 4-Digit PIN'}
            </label>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              maxLength={4}
              autoFocus
              value={pin}
              onChange={(e) => {
                setErrMsg('');
                setPin(e.target.value.replace(/\D/g, '').slice(0, 4));
              }}
              placeholder="••••"
              className="w-full h-11 px-3.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-center font-mono text-lg tracking-[0.4em] text-white"
            />
          </div>

          {mode === 'setup' && (
            <div>
              <label className="block text-xs font-medium text-cv-text-muted mb-1">
                Confirm 4-Digit PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={4}
                value={confirmPin}
                onChange={(e) => {
                  setErrMsg('');
                  setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 4));
                }}
                placeholder="••••"
                className="w-full h-11 px-3.5 rounded-xl bg-cv-surface-elevated border border-cv-glass-border focus:border-cv-accent-red focus:outline-none text-center font-mono text-lg tracking-[0.4em] text-white"
              />
            </div>
          )}

          {errMsg && (
            <p className="text-xs font-semibold text-cv-accent-red-light text-center">{errMsg}</p>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onDismiss}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-cv-text-muted hover:text-white cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="px-4 py-2 rounded-xl bg-cv-accent-red-deep hover:bg-red-600 text-white font-display text-xs font-bold cursor-pointer"
          >
            {mode === 'setup' ? 'Save PIN' : 'Confirm'}
          </button>
        </div>
      </form>
    </div>
  );
}
