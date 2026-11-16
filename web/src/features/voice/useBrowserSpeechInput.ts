import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Browser speech recognition for test deployments only.
 *
 * The normal voice path captures a WAV in the page and lets the API transcribe
 * it. That needs a speech model on the server. This hook instead uses the
 * browser's own SpeechRecognition (Chrome/Edge) and hands the resulting text to
 * the socket's existing `text` turn, so no server-side STT is required.
 *
 * It is opt-in via VITE_BROWSER_SPEECH=1. Audio goes to the browser vendor's
 * speech service, which is why it must not be used for a real deployment.
 */

type SpeechMode = "push_to_talk" | "hands_free";

type Alternative = { transcript: string };
type SpeechResult = { isFinal: boolean; length: number; [index: number]: Alternative };
type SpeechResultList = { length: number; [index: number]: SpeechResult };
type RecognitionEvent = { resultIndex: number; results: SpeechResultList };
type RecognitionError = { error: string };

type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: RecognitionError) => void) | null;
  onend: (() => void) | null;
};

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export type BrowserSpeechOptions = {
  onText: (text: string, mode: SpeechMode) => void;
  onInterim?: (text: string) => void;
  onSpeechStart?: () => void;
  onSpeechEnd?: () => void;
};

const MAX_TURN_CHARS = 4000;

export function useBrowserSpeechInput(options: BrowserSpeechOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const speechWindow = typeof window === "undefined" ? null : (window as SpeechWindow);
  const RecognitionCtor = speechWindow?.SpeechRecognition ?? speechWindow?.webkitSpeechRecognition;
  const supported = Boolean(RecognitionCtor);

  const recognitionRef = useRef<Recognition | null>(null);
  const activeRef = useRef(false);
  const pausedRef = useRef(false);
  const modeRef = useRef<SpeechMode>("push_to_talk");
  const finalRef = useRef("");
  const interimRef = useRef("");
  const restartRef = useRef(0);
  const announcedRef = useRef(false);

  const [listening, setListening] = useState(false);
  const [handsFree, setHandsFree] = useState(false);
  const [startingHandsFree, setStartingHandsFree] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [level, setLevel] = useState(0);

  const clearHandlers = useCallback((recognition: Recognition) => {
    recognition.onstart = null;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  }, []);

  const sendFinal = useCallback((mode: SpeechMode, includeInterim = false) => {
    // A tap can land before Chrome finalises the last phrase. The words on
    // screen are the words to send, so keep the unconfirmed tail for a manual
    // stop; hands-free only sends utterances Chrome has finished.
    const extra = includeInterim ? interimRef.current : "";
    const text = `${finalRef.current} ${extra}`.trim();
    if (!text) return false;
    finalRef.current = "";
    interimRef.current = "";
    optionsRef.current.onSpeechEnd?.();
    optionsRef.current.onText(text.slice(0, MAX_TURN_CHARS), mode);
    return true;
  }, []);

  const stop = useCallback(
    (abort = false) => {
      activeRef.current = false;
      window.clearTimeout(restartRef.current);
      setListening(false);
      setLevel(0);
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (!recognition) return;
      clearHandlers(recognition);
      try {
        if (abort) recognition.abort();
        else recognition.stop();
      } catch {
        /* Already stopped by the browser. */
      }
      if (!abort) sendFinal(modeRef.current, modeRef.current === "push_to_talk");
    },
    [clearHandlers, sendFinal],
  );

  const start = useCallback(
    (mode: SpeechMode) => {
      if (!RecognitionCtor) {
        setError("This browser does not support speech recognition. Try Chrome or Edge.");
        return;
      }
      if (recognitionRef.current) return;

      setError("");
      setNotice("Browser speech is on for testing — audio goes to your browser's speech service.");
      modeRef.current = mode;
      finalRef.current = "";
      interimRef.current = "";
      activeRef.current = true;
      announcedRef.current = false;

      const recognition = new RecognitionCtor();
      recognition.lang = "en-US";
      // Keep listening until the learner (or the room) stops it. With
      // continuous off, Chrome ends the turn during the pause before someone
      // starts speaking, which made the microphone look broken.
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        setListening(true);
        setLevel(0.6);
        // Chrome reopens the recogniser after each pause. That restart is not
        // a new turn, so it must not reset the words already on screen.
        if (announcedRef.current) return;
        announcedRef.current = true;
        optionsRef.current.onSpeechStart?.();
      };

      recognition.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const transcript = result[0]?.transcript ?? "";
          if (!transcript || !result.isFinal) continue;
          if (mode === "hands_free") {
            // Hands-free sends each finished utterance and keeps listening.
            finalRef.current = `${finalRef.current} ${transcript}`.trim();
            sendFinal("hands_free");
          } else {
            finalRef.current = `${finalRef.current} ${transcript}`.trim();
          }
        }
        // Read every result for the on-screen tail: an unchanged interim
        // result can sit before resultIndex and must stay visible.
        let interim = "";
        for (let index = 0; index < event.results.length; index += 1) {
          const result = event.results[index];
          if (result.isFinal) continue;
          interim = `${interim} ${result[0]?.transcript ?? ""}`.trim();
        }
        interimRef.current = interim;
        const visible = `${finalRef.current} ${interim}`.trim();
        if (visible) optionsRef.current.onInterim?.(visible);
      };

      recognition.onerror = (event) => {
        if (event.error === "no-speech" || event.error === "aborted") return;
        setError(`Browser speech: ${event.error}. Typed turns still work.`);
        activeRef.current = false;
        setListening(false);
        setLevel(0);
      };

      recognition.onend = () => {
        if (!activeRef.current || pausedRef.current) return;
        if (mode === "hands_free") {
          // Chrome ends recognition after a pause; reopen it while still active.
          restartRef.current = window.setTimeout(() => {
            if (!activeRef.current || !recognitionRef.current) return;
            try {
              recognitionRef.current.start();
            } catch {
              /* A start already in flight; the next onend will retry. */
            }
          }, 250);
          return;
        }
        // Chrome ends recognition during pauses even in continuous mode. For
        // push-to-talk that must not send the turn — only the second tap does.
        restartRef.current = window.setTimeout(() => {
          if (!activeRef.current || pausedRef.current) return;
          try {
            recognitionRef.current?.start();
          } catch {
            /* Already restarting. */
          }
        }, 150);
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch {
        activeRef.current = false;
        recognitionRef.current = null;
        setError("Could not start browser speech. Typed turns still work.");
      }
    },
    [RecognitionCtor, sendFinal],
  );

  const togglePushToTalk = useCallback(() => {
    if (recognitionRef.current) stop(false);
    else start("push_to_talk");
  }, [start, stop]);

  const startHandsFree = useCallback(async () => {
    setStartingHandsFree(true);
    // A tap-to-talk session may still be open. Hands-free must take over the
    // recogniser, or the toggle would show "on" while the old mode keeps running.
    if (recognitionRef.current) stop(true);
    setHandsFree(true);
    start("hands_free");
    setStartingHandsFree(false);
  }, [start, stop]);

  const stopHandsFree = useCallback(async () => {
    setHandsFree(false);
    stop(false);
  }, [stop]);

  /** Pause capture while the opponent speaks; drop any half-finished turn. */
  const pause = useCallback(() => {
    pausedRef.current = true;
    activeRef.current = false;
    finalRef.current = "";
    interimRef.current = "";
    const recognition = recognitionRef.current;
    if (recognition) {
      clearHandlers(recognition);
      try {
        recognition.abort();
      } catch {
        /* Already closed. */
      }
      recognitionRef.current = null;
    }
    setListening(false);
    setLevel(0);
  }, [clearHandlers]);

  const resume = useCallback(() => {
    if (!pausedRef.current) return;
    pausedRef.current = false;
    if (handsFree && !recognitionRef.current) start("hands_free");
  }, [handsFree, start]);

  const release = useCallback(() => {
    pausedRef.current = false;
    stop(true);
    setNotice("");
    setHandsFree(false);
  }, [stop]);

  useEffect(
    () => () => {
      activeRef.current = false;
      window.clearTimeout(restartRef.current);
      const recognition = recognitionRef.current;
      if (recognition) {
        clearHandlers(recognition);
        try {
          recognition.abort();
        } catch {
          /* Already closed. */
        }
      }
    },
    [clearHandlers],
  );

  return {
    supported,
    listening,
    handsFree,
    startingHandsFree,
    error,
    notice,
    level,
    togglePushToTalk,
    startHandsFree,
    stopHandsFree,
    pause,
    resume,
    release,
  };
}
