"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type TimerState = "ready" | "running" | "paused" | "complete";

const DEFAULT_SECONDS = 15;
const MIN_SECONDS = 5;
const MAX_SECONDS = 60;

function clamp(value: number) {
  return Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, value));
}

function playCompletionSound() {
  try {
    const AudioContextClass =
      window.AudioContext ??
      (window as typeof window & { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioContextClass) return;

    const context = new AudioContextClass();
    const master = context.createGain();
    master.gain.setValueAtTime(0.0001, context.currentTime);
    master.gain.exponentialRampToValueAtTime(0.32, context.currentTime + 0.03);
    master.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.8);
    master.connect(context.destination);

    [392, 523.25, 659.25].forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      oscillator.connect(master);
      oscillator.start(context.currentTime + index * 0.11);
      oscillator.stop(context.currentTime + 0.85);
    });

    window.setTimeout(() => void context.close(), 1100);
  } catch {
    // Audio is an enhancement; the visual completion state remains available.
  }
}

function vibrateCompletion() {
  if ("vibrate" in navigator) navigator.vibrate([160, 70, 240]);
}

function createBackgroundTrack(seconds: number) {
  const sampleRate = 8000;
  const frameCount = Math.max(1, Math.ceil(seconds * sampleRate));
  const headerSize = 44;
  const buffer = new ArrayBuffer(headerSize + frameCount * 2);
  const view = new DataView(buffer);
  const writeText = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + frameCount * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, frameCount * 2, true);

  const chimes = [
    { beforeEnd: 0.95, frequency: 523.25 },
    { beforeEnd: 0.58, frequency: 659.25 },
    { beforeEnd: 0.21, frequency: 783.99 }
  ];

  for (let index = 0; index < frameCount; index += 1) {
    const time = index / sampleRate;
    let sample = Math.sin(2 * Math.PI * 180 * time) * 0.0007;

    if (time < 0.07) {
      sample += Math.sin(2 * Math.PI * 440 * time) * 0.055 * (1 - time / 0.07);
    }

    chimes.forEach(({ beforeEnd, frequency }) => {
      const chimeStart = seconds - beforeEnd;
      const localTime = time - chimeStart;
      if (localTime >= 0 && localTime < 0.22) {
        const envelope = Math.sin((localTime / 0.22) * Math.PI);
        sample += Math.sin(2 * Math.PI * frequency * localTime) * 0.3 * envelope;
      }
    });

    view.setInt16(headerSize + index * 2, Math.round(sample * 32767), true);
  }

  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

export default function Home() {
  const [duration, setDuration] = useState(DEFAULT_SECONDS);
  const [remaining, setRemaining] = useState(DEFAULT_SECONDS);
  const [timerState, setTimerState] = useState<TimerState>("ready");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [keepAwake, setKeepAwake] = useState(true);
  const [todayCount, setTodayCount] = useState(0);
  const [showInstallTip, setShowInstallTip] = useState(false);
  const endAtRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const completionHandledRef = useRef(false);
  const backgroundAudioRef = useRef<HTMLAudioElement | null>(null);
  const backgroundAudioUrlRef = useRef<string | null>(null);
  const backgroundAudioActiveRef = useRef(false);

  const progress = duration === 0 ? 0 : remaining / duration;
  const circumference = 2 * Math.PI * 132;
  const dashOffset = circumference * (1 - progress);

  const releaseWakeLock = useCallback(async () => {
    try {
      await wakeLockRef.current?.release();
    } catch {
      // The browser may already have released it on visibility change.
    } finally {
      wakeLockRef.current = null;
    }
  }, []);

  const stopBackgroundAudio = useCallback(() => {
    backgroundAudioRef.current?.pause();
    backgroundAudioRef.current = null;
    backgroundAudioActiveRef.current = false;
    if (backgroundAudioUrlRef.current) {
      URL.revokeObjectURL(backgroundAudioUrlRef.current);
      backgroundAudioUrlRef.current = null;
    }
  }, []);

  const startBackgroundAudio = useCallback(
    (seconds: number) => {
      stopBackgroundAudio();
      if (!soundEnabled) return;

      const url = createBackgroundTrack(seconds);
      const audio = new Audio(url);
      audio.preload = "auto";
      audio.setAttribute("playsinline", "");
      backgroundAudioUrlRef.current = url;
      backgroundAudioRef.current = audio;
      backgroundAudioActiveRef.current = true;
      audio.addEventListener(
        "ended",
        () => {
          backgroundAudioActiveRef.current = false;
        },
        { once: true }
      );
      void audio.play().catch(() => {
        backgroundAudioActiveRef.current = false;
      });
    },
    [soundEnabled, stopBackgroundAudio]
  );

  const requestWakeLock = useCallback(async () => {
    if (!keepAwake || !("wakeLock" in navigator)) return;
    try {
      wakeLockRef.current = await navigator.wakeLock.request("screen");
    } catch {
      // Low power mode and browser policy can reject this request.
    }
  }, [keepAwake]);

  const finish = useCallback(() => {
    if (completionHandledRef.current) return;
    completionHandledRef.current = true;
    endAtRef.current = null;
    setRemaining(0);
    setTimerState("complete");
    setTodayCount((count) => {
      const next = count + 1;
      const dayKey = new Date().toLocaleDateString("zh-CN");
      localStorage.setItem("ninja-timer-count", JSON.stringify({ dayKey, count: next }));
      return next;
    });
    if (soundEnabled && !backgroundAudioActiveRef.current) playCompletionSound();
    vibrateCompletion();
    void releaseWakeLock();
  }, [releaseWakeLock, soundEnabled]);

  useEffect(() => {
    const stored = localStorage.getItem("ninja-timer-count");
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as { dayKey: string; count: number };
        if (parsed.dayKey === new Date().toLocaleDateString("zh-CN")) {
          setTodayCount(parsed.count);
        }
      } catch {
        localStorage.removeItem("ninja-timer-count");
      }
    }

    if ("serviceWorker" in navigator) {
      const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
      void navigator.serviceWorker.register(`${basePath}/sw.js`);
    }

    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      ("standalone" in navigator &&
        Boolean((navigator as Navigator & { standalone?: boolean }).standalone));
    setShowInstallTip(!isStandalone);
  }, []);

  useEffect(() => stopBackgroundAudio, [stopBackgroundAudio]);

  useEffect(() => {
    if (timerState !== "running") return;

    const update = () => {
      if (!endAtRef.current) return;
      const next = Math.max(0, (endAtRef.current - Date.now()) / 1000);
      setRemaining(next);
      if (next <= 0) finish();
    };

    update();
    const interval = window.setInterval(update, 50);
    return () => window.clearInterval(interval);
  }, [finish, timerState]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible" && timerState === "running") {
        if (endAtRef.current && endAtRef.current <= Date.now()) finish();
        else void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, [finish, requestWakeLock, timerState]);

  useEffect(() => {
    if (!keepAwake) void releaseWakeLock();
  }, [keepAwake, releaseWakeLock]);

  const start = () => {
    completionHandledRef.current = false;
    const startFrom = timerState === "paused" ? remaining : duration;
    setRemaining(startFrom);
    endAtRef.current = Date.now() + startFrom * 1000;
    setTimerState("running");
    startBackgroundAudio(startFrom);
    void requestWakeLock();
  };

  const pause = () => {
    if (!endAtRef.current) return;
    setRemaining(Math.max(0, (endAtRef.current - Date.now()) / 1000));
    endAtRef.current = null;
    setTimerState("paused");
    stopBackgroundAudio();
    void releaseWakeLock();
  };

  const reset = () => {
    completionHandledRef.current = false;
    endAtRef.current = null;
    setRemaining(duration);
    setTimerState("ready");
    stopBackgroundAudio();
    void releaseWakeLock();
  };

  const changeDuration = (delta: number) => {
    const next = clamp(duration + delta);
    setDuration(next);
    setRemaining(next);
    setTimerState("ready");
  };

  const secondsText = Math.ceil(remaining).toString().padStart(2, "0");
  const stateLabel = {
    ready: "结印待命",
    running: "冷却中",
    paused: "已暂停",
    complete: "替身就绪"
  }[timerState];

  return (
    <main className={`app-shell state-${timerState}`}>
      <div className="grain" aria-hidden="true" />
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            忍
          </span>
          <div>
            <p>忍术训练辅助</p>
            <h1>替身计时器</h1>
          </div>
        </div>
        <div className="count-chip" aria-label={`今日完成 ${todayCount} 次`}>
          <span>今日</span>
          <strong>{todayCount}</strong>
        </div>
      </header>

      <section className="timer-stage" aria-live="polite">
        <div className="seal seal-left" aria-hidden="true">身</div>
        <div className="seal seal-right" aria-hidden="true">替</div>
        <div className="timer-ring">
          <svg viewBox="0 0 300 300" role="img" aria-label={`剩余 ${secondsText} 秒`}>
            <circle className="ring-track" cx="150" cy="150" r="132" />
            <circle
              className="ring-progress"
              cx="150"
              cy="150"
              r="132"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <div className="timer-content">
            <div className="status-row">
              <i aria-hidden="true" />
              <span>{stateLabel}</span>
              <i aria-hidden="true" />
            </div>
            <div className="time">
              {secondsText}
              <small>秒</small>
            </div>
            <p>
              {timerState === "complete"
                ? "可以再次使用替身术"
                : `本轮冷却 ${duration} 秒`}
            </p>
          </div>
          <div className="log-figure" aria-hidden="true">
            <span className="knot knot-one" />
            <span className="knot knot-two" />
            <span className="cut cut-one" />
            <span className="cut cut-two" />
          </div>
        </div>
      </section>

      <section className="controls" aria-label="计时控制">
        {timerState === "ready" || timerState === "complete" ? (
          <button className="primary-button" onClick={start}>
            <span className="button-icon" aria-hidden="true">▶</span>
            {timerState === "complete" ? "再次结印" : "开始冷却"}
          </button>
        ) : timerState === "running" ? (
          <button className="primary-button" onClick={pause}>
            <span className="button-icon pause-icon" aria-hidden="true">Ⅱ</span>
            暂停计时
          </button>
        ) : (
          <button className="primary-button" onClick={start}>
            <span className="button-icon" aria-hidden="true">▶</span>
            继续计时
          </button>
        )}
        <button className="secondary-button" onClick={reset} aria-label="重置计时器">
          ↻
        </button>
      </section>
      <p className="game-hint">
        <span aria-hidden="true">●</span>
        开始后可切回游戏，结束会响三声
      </p>

      <section className="settings-card">
        <div className="setting-row duration-row">
          <div>
            <span className="eyebrow">冷却时长</span>
            <strong>{duration} 秒</strong>
          </div>
          <div className="stepper">
            <button
              onClick={() => changeDuration(-5)}
              disabled={timerState === "running" || duration <= MIN_SECONDS}
              aria-label="减少五秒"
            >
              −
            </button>
            <span>5s</span>
            <button
              onClick={() => changeDuration(5)}
              disabled={timerState === "running" || duration >= MAX_SECONDS}
              aria-label="增加五秒"
            >
              ＋
            </button>
          </div>
        </div>

        <div className="divider" />

        <label className="setting-row toggle-row">
          <span>
            <span className="setting-icon" aria-hidden="true">♪</span>
            完成音效
          </span>
          <input
            type="checkbox"
            checked={soundEnabled}
            onChange={(event) => setSoundEnabled(event.target.checked)}
          />
          <i aria-hidden="true" />
        </label>

        <label className="setting-row toggle-row">
          <span>
            <span className="setting-icon moon-icon" aria-hidden="true">◐</span>
            计时保持亮屏
          </span>
          <input
            type="checkbox"
            checked={keepAwake}
            onChange={(event) => setKeepAwake(event.target.checked)}
          />
          <i aria-hidden="true" />
        </label>
      </section>

      {showInstallTip && (
        <aside className="install-tip">
          <div className="share-symbol" aria-hidden="true">↑</div>
          <div>
            <strong>装到 iPhone 主屏幕</strong>
            <p>Safari 点“分享”，再选“添加到主屏幕”</p>
          </div>
          <button onClick={() => setShowInstallTip(false)} aria-label="关闭安装提示">
            ×
          </button>
        </aside>
      )}

      <footer>
        <span />
        <p>专注对局 · 掌握节奏</p>
        <span />
      </footer>
    </main>
  );
}
