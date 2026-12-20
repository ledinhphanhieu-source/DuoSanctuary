import { useCallback, useEffect, useState } from 'react';
import { Delete, Lock, RotateCcw } from 'lucide-react';

interface PinUnlockScreenProps {
  isUnlocking: boolean;
  errorMessage: string | null;
  onSubmitPin: (pin: string) => void;
  onResetPairing: () => void;
}

const KEYPAD_DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

export function PinUnlockScreen({
  isUnlocking,
  errorMessage,
  onSubmitPin,
  onResetPairing,
}: PinUnlockScreenProps) {
  const [pin, setPin] = useState('');

  const pushDigit = useCallback(
    (digit: string) => {
      if (isUnlocking) {
        return;
      }
      setPin((prev) => {
        if (prev.length >= 4) {
          return prev;
        }
        const next = prev + digit;
        if (next.length === 4) {
          window.setTimeout(() => onSubmitPin(next), 60);
        }
        return next;
      });
    },
    [isUnlocking, onSubmitPin]
  );

  const backspace = useCallback(() => {
    if (isUnlocking) {
      return;
    }
    setPin((prev) => prev.slice(0, -1));
  }, [isUnlocking]);

  useEffect(() => {
    if (errorMessage) {
      setPin('');
    }
  }, [errorMessage]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (/^[0-9]$/.test(event.key)) {
        pushDigit(event.key);
      } else if (event.key === 'Backspace') {
        backspace();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [backspace, pushDigit]);

  return (
    <main className="gate-shell">
      <section className="gate-card pin-card" aria-labelledby="pin-title">
        <div className="pin-header">
          <div className="partner-avatar" style={{ width: 52, height: 52, borderRadius: '50%' }}>
            <Lock size={22} aria-hidden="true" />
          </div>
          <h1 id="pin-title">Nhập PIN mở nhanh</h1>
          <p>Mở khóa không gian riêng tư của hai người</p>
        </div>

        <div className="pin-dots" role="status" aria-label={`Đã nhập ${pin.length} trên 4 số`}>
          {[0, 1, 2, 3].map((idx) => (
            <span
              key={idx}
              className={`pin-dot ${idx < pin.length ? 'filled' : ''}`}
              aria-hidden="true"
            />
          ))}
        </div>

        {errorMessage && (
          <div className="alert-banner alert-error" role="alert" style={{ marginBottom: '1rem' }}>
            <span>{errorMessage}</span>
          </div>
        )}

        <div className="pin-keypad" role="group" aria-label="Bàn phím số PIN">
          {KEYPAD_DIGITS.map((digit) => (
            <button
              key={digit}
              type="button"
              className="pin-key"
              disabled={isUnlocking}
              onClick={() => pushDigit(digit)}
            >
              {digit}
            </button>
          ))}
          <button
            type="button"
            className="pin-key pin-key-ghost"
            onClick={onResetPairing}
            aria-label="Quên PIN và ghép đôi lại"
            title="Quên PIN / Ghép đôi lại"
          >
            <RotateCcw size={18} />
          </button>
          <button
            type="button"
            className="pin-key"
            disabled={isUnlocking}
            onClick={() => pushDigit('0')}
          >
            0
          </button>
          <button
            type="button"
            className="pin-key pin-key-ghost"
            disabled={isUnlocking || pin.length === 0}
            onClick={backspace}
            aria-label="Xóa một số"
          >
            <Delete size={20} />
          </button>
        </div>

        <button
          type="button"
          className="btn btn-secondary btn-block"
          style={{ marginTop: '1rem', fontSize: '0.8rem' }}
          onClick={onResetPairing}
        >
          Quên PIN / Xóa & ghép đôi lại
        </button>
      </section>
    </main>
  );
}
