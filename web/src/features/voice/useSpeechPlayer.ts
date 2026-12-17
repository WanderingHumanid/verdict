import { useCallback, useEffect, useRef, useState } from "react";

/**
 * WebAudio playback for the opponent's sentences.
 *
 * Clips are decoded and scheduled back to back so the reply sounds continuous,
 * and `stop()` cuts every source immediately: that is the barge-in guarantee.
 * Every clip reports when it actually starts, so a caption is only lit while
 * its audio is in the learner's ears.
 */
export type PlayerState = {
  playing: boolean;
  activeIndex: number | null;
  /** Captions the browser has started playing, for the interrupt report. */
  playedCaptions: number;
};

type PlaybackMeta = { index: number | null; onStart?: () => void };
type ReadyClip = { buffer: AudioBuffer; meta: PlaybackMeta };

// Give the next decoded sentence a chance to arrive before starting a reply.
// This is deliberately small: it removes decode/network seams without making
// the learner wait for the whole answer.
const PREBUFFER_MS = 180;
const PREBUFFER_CLIPS = 2;
const START_LEAD_SEC = 0.03;

/**
 * Browser voices are not named consistently across Windows, macOS, Chrome and
 * Edge. These hints pick the most natural English voice each persona can get,
 * and prefer a different voice for each opponent when the platform has one.
 */
const PERSONA_VOICE_HINTS: Record<string, string[]> = {
  strategist: ["guy", "ryan", "christopher", "alex", "daniel", "arthur", "male"],
  skeptic: ["aria", "jenny", "ava", "samantha", "zira", "female"],
  diplomat: ["sonia", "libby", "serena", "moira", "kate", "female"],
  moderator: ["christopher", "guy", "alex", "male"],
};
const NOVELTY_VOICE =
  /(espeak|festival|pico|compact|novelty|albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox)/i;
const NATURAL_VOICE = /(natural|neural|online|premium|enhanced)/i;

function voiceScore(
  voice: SpeechSynthesisVoice,
  persona: string,
  used: Set<string>,
): number {
  const name = voice.name.toLowerCase();
  const lang = voice.lang.toLowerCase().replace("_", "-");
  if (!lang.startsWith("en") || NOVELTY_VOICE.test(name)) return -1000;
  let score = 0;
  for (const hint of PERSONA_VOICE_HINTS[persona] ?? []) {
    if (name.includes(hint)) score += 30;
  }
  if (NATURAL_VOICE.test(name)) score += 25;
  if (name.includes("google")) score += 15;
  if (!voice.localService) score += 12;
  if (voice.default) score += 3;
  if (persona === "diplomat" && lang.startsWith("en-gb")) score += 10;
  if (persona !== "diplomat" && lang.startsWith("en-us")) score += 6;
  // Keep the three opponents separable when the platform offers enough voices.
  if (used.has(voice.name)) score -= 20;
  return score;
}

function assignVoices(voices: SpeechSynthesisVoice[]): Record<string, SpeechSynthesisVoice> {
  const assigned: Record<string, SpeechSynthesisVoice> = {};
  const used = new Set<string>();
  for (const persona of ["strategist", "skeptic", "diplomat", "moderator"]) {
    let best: SpeechSynthesisVoice | null = null;
    let bestScore = -1000;
    for (const voice of voices) {
      const score = voiceScore(voice, persona, used);
      if (score > bestScore) {
        best = voice;
        bestScore = score;
      }
    }
    if (best && bestScore > 0) {
      assigned[persona] = best;
      used.add(best.name);
    }
  }
  return assigned;
}

export function useSpeechPlayer() {
  const contextRef = useRef<AudioContext | null>(null);
  const sourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextTimeRef = useRef(0);
  const pendingRef = useRef(0);
  const playedRef = useRef(0);
  const generationRef = useRef(0);
  const readyRef = useRef<ReadyClip[]>([]);
  const startTimerRef = useRef(0);
  const startTimersRef = useRef<number[]>([]);
  const voicesRef = useRef<SpeechSynthesisVoice[]>([]);
  const voiceByPersonaRef = useRef<Record<string, SpeechSynthesisVoice>>({});
  const [state, setState] = useState<PlayerState>({ playing: false, activeIndex: null, playedCaptions: 0 });

  const context = useCallback(() => {
    if (!contextRef.current) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error("Web Audio is unavailable in this browser.");
      contextRef.current = new Ctor();
    }
    return contextRef.current;
  }, []);

  /** Called from a user gesture so autoplay policy never mutes the opponent. */
  const unlock = useCallback(() => {
    try {
      const ctx = context();
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      return ctx.state === "running";
    } catch {
      return false;
    }
  }, [context]);

  const clear = useCallback(() => {
    generationRef.current += 1;
    for (const source of sourcesRef.current) {
      try {
        source.stop();
      } catch {
        /* already stopped */
      }
    }
    sourcesRef.current = [];
    readyRef.current = [];
    window.clearTimeout(startTimerRef.current);
    startTimerRef.current = 0;
    for (const timer of startTimersRef.current) window.clearTimeout(timer);
    startTimersRef.current = [];
    nextTimeRef.current = 0;
    pendingRef.current = 0;
    window.speechSynthesis?.cancel();
    setState((current) => ({ ...current, playing: false, activeIndex: null }));
  }, []);

  // Unmount only: stop playback and release the hardware context. Chrome caps
  // live AudioContexts per page, so a context kept alive after the room closes
  // would silence the opponent after a handful of visits. `clear()` alone is
  // not enough — it runs between turns too, while the context must survive.
  useEffect(() => () => {
    clear();
    const ctx = contextRef.current;
    contextRef.current = null;
    if (ctx && ctx.state !== "closed") void ctx.close().catch(() => {});
  }, [clear]);

  // `getVoices()` is often empty on the first render. Load once now and again
  // whenever the platform reports its voices, so a reply never races the list.
  useEffect(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    const load = () => {
      const voices = synth.getVoices();
      if (voices.length === 0) return;
      voicesRef.current = voices;
      voiceByPersonaRef.current = assignVoices(voices);
    };
    load();
    if (typeof synth.addEventListener === "function") {
      synth.addEventListener("voiceschanged", load);
      return () => synth.removeEventListener("voiceschanged", load);
    }
    synth.onvoiceschanged = load;
    return () => {
      if (synth.onvoiceschanged === load) synth.onvoiceschanged = null;
    };
  }, []);

  const scheduleReady = useCallback((prebufferExpired = false) => {
    const ctx = contextRef.current;
    const ready = readyRef.current;
    if (!ctx || ready.length === 0) return;

    // An opener or moderator line should start immediately. A reply waits only
    // long enough either for a second sentence to be decoded or for the short
    // prebuffer window to expire, so the first sentence is not delayed.
    const firstIsSpeech = ready[0].meta.index !== null;
    if (!prebufferExpired && nextTimeRef.current === 0 && firstIsSpeech && ready.length < PREBUFFER_CLIPS) {
      if (startTimerRef.current !== 0) return;
      startTimerRef.current = window.setTimeout(() => {
        startTimerRef.current = 0;
        // Hosted TTS often returns the entire reply in a single WAV.
        scheduleReady(true);
      }, PREBUFFER_MS);
      return;
    }
    if (startTimerRef.current !== 0) {
      window.clearTimeout(startTimerRef.current);
      startTimerRef.current = 0;
    }

    let cursor = nextTimeRef.current > 0
      ? Math.max(ctx.currentTime + START_LEAD_SEC, nextTimeRef.current)
      : ctx.currentTime + START_LEAD_SEC;
    const generation = generationRef.current;
    for (const { buffer, meta } of ready) {
      const startAt = Math.max(ctx.currentTime + 0.01, cursor);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        if (generation !== generationRef.current) return;
        sourcesRef.current = sourcesRef.current.filter((current) => current !== source);
        pendingRef.current = Math.max(0, pendingRef.current - 1);
        if (pendingRef.current === 0) {
          nextTimeRef.current = 0;
          setState((current) => ({ ...current, playing: false, activeIndex: null }));
        }
      };
      pendingRef.current += 1;
      source.start(startAt);
      sourcesRef.current.push(source);
      cursor = startAt + buffer.duration;

      const timer = window.setTimeout(
        () => {
          startTimersRef.current = startTimersRef.current.filter((current) => current !== timer);
          if (generation !== generationRef.current) return;
          if (meta.onStart) meta.onStart();
          if (meta.index !== null) playedRef.current = Math.max(playedRef.current, meta.index + 1);
          setState((current) => ({ ...current, activeIndex: meta.index, playedCaptions: playedRef.current }));
        },
        Math.max(0, (startAt - ctx.currentTime) * 1000),
      );
      startTimersRef.current.push(timer);
    }
    readyRef.current = [];
    nextTimeRef.current = cursor;
    setState({ playing: true, activeIndex: null, playedCaptions: playedRef.current });
  }, []);

  const enqueue = useCallback(
    async (audio: Blob, meta: PlaybackMeta) => {
      const generation = generationRef.current;
      let ctx: AudioContext;
      let buffer: AudioBuffer;
      try {
        ctx = context();
        if (ctx.state === "suspended") void ctx.resume().catch(() => {});
        buffer = await ctx.decodeAudioData(await audio.arrayBuffer());
      } catch {
        return false;
      }
      if (generation !== generationRef.current) return;
      readyRef.current.push({ buffer, meta });
      scheduleReady();
      return true;
    },
    [context, scheduleReady],
  );

  /** The no-TTS path: the browser's own voice, at the persona's pace. */
  const speak = useCallback(
    (
      sentences: string[],
      rate: number,
      persona: string,
      onIndex?: (index: number) => void,
      onDone?: () => void,
      onUnavailable?: (message: string) => void,
    ) => {
      const synth = window.speechSynthesis;
      if (!synth || sentences.length === 0 || typeof SpeechSynthesisUtterance === "undefined") {
        return false;
      }
      clear();
      const generation = generationRef.current;

      const start = (voices: SpeechSynthesisVoice[]) => {
        if (generation !== generationRef.current) return;
        const chosen =
          voiceByPersonaRef.current[persona] ?? assignVoices(voices)[persona] ?? null;
        let done = false;
        let failed = false;
        const finish = () => {
          if (done) return;
          done = true;
          setState((current) => ({ ...current, playing: false, activeIndex: null }));
          onDone?.();
        };

        setState((current) => ({
          ...current,
          playing: true,
          activeIndex: null,
          playedCaptions: playedRef.current,
        }));

        // Calling cancel() and speak() in the same task is the long-standing
        // Chrome bug that leaves the queue silent. Resume, yield one frame, then
        // queue; clear() has already cancelled the previous reply.
        synth.resume();
        window.setTimeout(() => {
          if (generation !== generationRef.current) return;
          synth.resume();
          sentences.forEach((sentence, index) => {
            const utterance = new SpeechSynthesisUtterance(sentence);
            utterance.rate = rate;
            utterance.pitch = 1;
            utterance.volume = 1;
            utterance.voice = chosen;
            utterance.lang = chosen?.lang ?? "en-US";
            utterance.onstart = () => {
              if (generation !== generationRef.current) return;
              playedRef.current = Math.max(playedRef.current, index + 1);
              onIndex?.(index);
              setState((current) => ({
                ...current,
                playing: true,
                activeIndex: index,
                playedCaptions: playedRef.current,
              }));
            };
            utterance.onend = () => {
              if (generation !== generationRef.current) return;
              if (index === sentences.length - 1) finish();
            };
            utterance.onerror = (event) => {
              if (generation !== generationRef.current) return;
              if (event.error === "interrupted" || event.error === "canceled") return;
              if (failed) return;
              failed = true;
              finish();
              onUnavailable?.(
                event.error === "not-allowed"
                  ? "The browser blocked speech. Tap the microphone once, then try again."
                  : "The browser's voice could not speak this reply.",
              );
            };
            synth.speak(utterance);
          });
        }, 40);
      };

      if (voicesRef.current.length > 0) {
        start(voicesRef.current);
        return true;
      }
      // Some platforms populate the voice list only after the first call. Give
      // them a moment, then say plainly when there is no voice to use.
      const immediate = synth.getVoices();
      if (immediate.length > 0) {
        voicesRef.current = immediate;
        voiceByPersonaRef.current = assignVoices(immediate);
        start(immediate);
        return true;
      }
      window.setTimeout(() => {
        if (generation !== generationRef.current) return;
        const loaded = synth.getVoices();
        if (loaded.length === 0) {
          onUnavailable?.(
            "This browser has no speech voices installed. Read the opponent's reply in the exchange.",
          );
          return;
        }
        voicesRef.current = loaded;
        voiceByPersonaRef.current = assignVoices(loaded);
        start(loaded);
      }, 800);
      return true;
    },
    [clear],
  );

  /** A debate bell, synthesised here so there is no audio asset or licence. */
  const bell = useCallback(() => {
    try {
      const ctx = context();
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      const strike = (when: number, frequency: number) => {
        const oscillator = ctx.createOscillator();
        const gain = ctx.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, ctx.currentTime + when);
        gain.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + when + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + when + 0.9);
        oscillator.connect(gain).connect(ctx.destination);
        oscillator.start(ctx.currentTime + when);
        oscillator.stop(ctx.currentTime + when + 1.1);
      };
      strike(0, 1046.5);
      strike(0.18, 1568);
    } catch {
      // The debate remains readable when Web Audio is unavailable.
    }
  }, [context]);

  const resetPlayed = useCallback(() => {
    playedRef.current = 0;
    setState((current) => ({ ...current, playedCaptions: 0 }));
  }, []);

  return { enqueue, speak, bell, stop: clear, unlock, resetPlayed, ...state };
}
