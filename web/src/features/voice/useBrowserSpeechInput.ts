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
  const restartRef = useRef(0);
  const startedAtRef = useRef(0);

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

  const sendFinal = useCallback((mode: SpeechMode) => {
    const text = finalRef.current.trim();
    if (!text) return false;
    finalRef.current = "";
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
      if (!abort) sendFinal(modeRef.current);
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
      activeRef.current = true;
      startedAtRef.current = Date.now();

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
        optionsRef.current.onSpeechStart?.();
      };

      recognition.onresult = (event) => {
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const transcript = result[0]?.transcript ?? "";
          if (!transcript) continue;
          if (!result.isFinal) continue;
          if (mode === "hands_free") {
            // Hands-free sends each finished utterance and keeps listening.
            finalRef.current = `${finalRef.current} ${transcript}`.trim();
            sendFinal("hands_free");
          } else {
            finalRef.current = `${finalRef.current} ${transcript}`.trim();
          }
        }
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
        if (!sendFinal("push_to_talk")) {
          // Chrome can fire onend during the gap between the tap and the first
          // word. Reopen briefly instead of ending an empty turn.
          if (Date.now() - startedAtRef.current < 1500) {
            restartRef.current = window.setTimeout(() => {
              if (!activeRef.current || pausedRef.current) return;
              try {
                recognitionRef.current?.start();
              } catch {
                /* Already restarting. */
              }
            }, 150);
            return;
          }
          activeRef.current = false;
          setListening(false);
          setLevel(0);
          setNotice("I didn't catch that. Tap the microphone and try again.");
          return;
        }
        activeRef.current = false;
        setListening(false);
        setLevel(0);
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
    setHandsFree(true);
    start("hands_free");
    setStartingHandsFree(false);
  }, [start]);

  const stopHandsFree = useCallback(async () => {
    setHandsFree(false);
    stop(false);
  }, [stop]);

  /** Pause capture while the opponent speaks; drop any half-finished turn. */
  const pause = useCallback(() => {
    pausedRef.current = true;
    activeRef.current = false;
    finalRef.current = "";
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
