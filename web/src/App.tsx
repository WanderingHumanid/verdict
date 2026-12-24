import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpenText,
  Check,
  Clock3,
  CornerDownLeft,
  LoaderCircle,
  Mic,
  Send,
  Sparkles,
  Swords,
  TimerReset,
  X,
} from "lucide-react";
import { Component, Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  streamOpponentReply,
  streamAnalysis,
  analyzeDebate,
  loadModelStatus,
  warmModel,
  requestChallenge,
  requestJudge,
  UnauthorizedError,
  type AnalysisReport,
  type DebateMessage,
  type DebateOptions,
  type JudgeVerdict,
  type ModelStatus,
  type TurnDiagnostics,
} from "./services/debate-api";
import { createDebateRecord, finishDebateRecord, loadDebateAnalysisEntry, loadDebateRecord, loadDebateVerdict, loadDebateVerdictRank, resumeDebateRecord, saveDebateAnalysis, saveDebateTurn, saveDebateVerdict, supersedeDebateAnalysis, type DebateRecord, type DebateRecordTurn, type VerdictRank } from "./services/debate-records";
import { generateAndSaveLearningPlan, loadSessionDigests } from "./services/plan-records";
import type { SessionDigest } from "./services/plan-api";
import { addBankTopic, listBankTopics, type BankTopic } from "./services/topics";
import { loadProfile } from "./services/profiles";
import { PENDING_SETTINGS_KEY, cacheApplicationSettings, loadApplicationSettings, normalizeApplicationSettings, type ApplicationSettings } from "./services/app-settings";
import { loadLocalModels } from "./services/local-models";
import { difficultyFor, difficultyOptions, personaFor, personas, starterTopics, type DifficultyKey, type PersonaKey } from "./features/debate-catalog";
import { buildRecommendation, emptyPrefs, hydratePrefs, isOnboardingDone, loadPrefs, mergedMotionTitles, preferencesFor } from "./services/learner-prefs";
import type { OnboardingResult } from "./features/onboarding/OnboardingFlow";
import { useAuth } from "./features/auth/AuthProvider";
import { supabaseConfigured } from "./features/auth/supabase";
import { arrivedFromAuthLink, arrivedFromRecovery, authCallback, callbackErrorMessage, isRecoveryLinkFailure } from "./features/auth/auth-callback";
import { OpponentEmblem } from "./components/OpponentEmblem";
import { EmptyCueArt } from "./components/CueArt";
import { MarkdownText } from "./components/Markdown";
import type { PresentationResult } from "./services/presentation-api";
import { loadPresentationFeedbackForSession, reviewDeliveryTake, type DeliveryTake } from "./services/presentation-records";
import { stripControlMarkers } from "./utils/text";
import { useCommittedAnnouncement } from "./utils/announcement";
import { usePrintableDetails } from "./utils/print";
import { useCalmMessageMotion, useCalmMotion } from "./utils/motion";
import { formatOrdinal } from "./utils/practice";
import { PracticeHeader, PracticeHome, PublicWelcome } from "./features/home/PracticeHome";
import "./features/voice/voice.css";

const AccountView = lazy(() => import("./features/auth/AccountView").then((m) => ({ default: m.AccountView })));
const AuthView = lazy(() => import("./features/auth/AuthView").then((m) => ({ default: m.AuthView })));
const OnboardingFlow = lazy(() => import("./features/onboarding/OnboardingFlow").then((m) => ({ default: m.OnboardingFlow })));
const DashboardView = lazy(() => import("./features/dashboard/DashboardView").then((m) => ({ default: m.DashboardView })));
const PresentationRoom = lazy(() => import("./features/presentation/PresentationRoom").then((m) => ({ default: m.PresentationRoom })));
const VoiceRoom = lazy(() => import("./features/voice/VoiceRoom").then((m) => ({ default: m.VoiceRoom })));
const ClosingTake = lazy(() => import("./features/closing/ClosingTake").then((m) => ({ default: m.ClosingTake })));
const SettingsView = lazy(() => import("./features/settings/SettingsView").then((m) => ({ default: m.SettingsView })));

/**
 * The voice room is a separate chunk that opens a socket and touches audio
 * devices. If it throws while mounting, the arena must stay usable: without
 * this boundary the whole page goes blank.
 */
class VoiceRoomBoundary extends Component<{ onClose: () => void; children: ReactNode }, { failed: boolean }> {
  state: { failed: boolean } = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error("Voice room failed to start", error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="inline-notice" role="alert">
        The voice room could not start on this device. Typed turns still work.{" "}
        <button className="dash-text-link" type="button" onClick={this.props.onClose}>Close</button>
      </div>
    );
  }
}

type View = "landing" | "setup" | "arena" | "verdict" | "auth" | "account" | "settings" | "present" | "onboarding" | "home";


function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function diagnosticsLabel(diagnostics: TurnDiagnostics) {
  if (diagnostics.redirect_reason === "guard") return "ON MOTION";
  if (diagnostics.redirect_reason === "review" || (!diagnostics.verified && diagnostics.fallback)) {
    return "RECOVERED";
  }
  return "CHECKED";
}

function diagnosticsTitle(diagnostics: TurnDiagnostics) {
  if (diagnostics.redirect_reason === "guard") {
    return "This turn asked for something outside the debate, so the opponent stayed in character and returned to the motion.";
  }
  if (diagnostics.redirect_reason === "review" || (!diagnostics.verified && diagnostics.fallback)) {
    return "The drafted reply did not pass review, so the opponent answered with a short question on the motion instead.";
  }
  return "This turn passed the deterministic form checks: length, private-context leakage, engagement with your latest point, and a closing question. It is not a fact-check.";
}

function diagnosticsTime(milliseconds: number) {
  return milliseconds < 1000 ? "<1S" : `${Math.round(milliseconds / 1000)}S`;
}

function turnNumberFor(messages: DebateMessage[], index: number) {
  const learnerTurns = messages
    .slice(0, index + 1)
    .filter((message) => message.speaker === "learner").length;
  return Math.max(1, learnerTurns);
}

function turnErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message.trim() : "";
  if (
    !message ||
    /failed to fetch|load failed|network|aborted|ended before the final response|returned an empty reply|streaming is not available/i.test(
      message,
    )
  ) {
    return "That turn didn't come through. Check your connection and try again.";
  }
  return message;
}

function Header({
  onHome,
  onStart,
  onAccount,
  onSettings,
  accountLabel,
  showCta = true,
}: {
  onHome: () => void;
  onStart: () => void;
  onAccount: () => void;
  onSettings: () => void;
  accountLabel: string;
  showCta?: boolean;
}) {
  // Every practice screen is signed in, so this header carries only real
  // destinations. The public overview keeps its own marketing navigation.
  return (
    <header className="site-header">
      <div className="site-header-inner">
        <button className="brand" onClick={onHome} aria-label="Verdict home">
          <span className="brand-mark"><BookOpenText size={17} strokeWidth={2} /></span>
          <span>VERDICT<span className="brand-period">.</span></span>
        </button>
        <div className="header-actions">
          <button className="header-account-link" onClick={onSettings}>Settings</button>
          <button className="header-account-link" onClick={onAccount}>{accountLabel}</button>
          {showCta && (
            <button className="header-cta" onClick={onStart}>
              <span className="cta-full">Start a rehearsal</span>
              <span className="cta-short">Start</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}

const HASH_VIEWS: View[] = ["landing", "setup", "present", "auth", "account", "settings", "onboarding", "home", "arena", "verdict"];
const BASE_DOCUMENT_TITLE = "Verdict | Debate practice, with a point of view";
const VIEW_TITLES: Record<View, string> = {
  landing: BASE_DOCUMENT_TITLE,
  auth: "Sign in | Verdict",
  onboarding: "Set up your practice | Verdict",
  home: "Your practice | Verdict",
  setup: "Set up a round | Verdict",
  arena: "Live round | Verdict",
  verdict: "Your result | Verdict",
  present: "Delivery practice | Verdict",
  account: "Your archive | Verdict",
  settings: "Settings | Verdict",
};
const PROTECTED_VIEWS = new Set<View>(["setup", "arena", "verdict", "present", "account", "settings", "onboarding", "home"]);
const SETTINGS_SECTION_IDS = new Set([
  "settings-profile",
  "settings-practice",
  "settings-coach",
  "settings-model",
  "settings-byok",
  "settings-appearance",
  "settings-security",
  "settings-data",
]);

const SNAPSHOT_KEY = "verdict-arena-snapshot";
const RECENTS_KEY = "verdict-recent-motions";
const SCORE_DIMENSION_ORDER = ["argument", "evidence", "logical", "rebuttal", "communication"] as const;
const SCORE_DIMENSION_LABELS = {
  argument: "ARGUMENT QUALITY",
  evidence: "EVIDENCE & SUPPORT",
  logical: "LOGIC",
  rebuttal: "REBUTTAL",
  communication: "DELIVERY",
} as const;
type ScoreKey = (typeof SCORE_DIMENSION_ORDER)[number];
type SetupMode = "fresh" | "recommended" | "focused" | "rematch";
type PracticeFocus = {
  key: ScoreKey;
  label: string;
  reason: string;
  persona: PersonaKey;
  difficulty: DifficultyKey;
  duration: number;
};

const PRACTICE_FOCUS: Record<ScoreKey, Omit<PracticeFocus, "reason">> = {
  argument: { key: "argument", label: "argument quality", persona: "strategist", difficulty: "challenge", duration: 5 },
  evidence: { key: "evidence", label: "evidence", persona: "skeptic", difficulty: "cross-examination", duration: 4 },
  logical: { key: "logical", label: "logic", persona: "skeptic", difficulty: "cross-examination", duration: 4 },
  rebuttal: { key: "rebuttal", label: "rebuttal", persona: "strategist", difficulty: "cross-examination", duration: 4 },
  communication: { key: "communication", label: "delivery", persona: "diplomat", difficulty: "challenge", duration: 4 },
};

const RATING_TO_SCORE: Record<string, ScoreKey> = {
  clarity: "argument",
  relevance: "argument",
  evidence_strength: "evidence",
  logical_consistency: "logical",
  persuasiveness: "communication",
};

function focusFromScores(
  scores: Partial<Record<ScoreKey, number>>,
  nextStep?: string,
): PracticeFocus | null {
  const ranked = SCORE_DIMENSION_ORDER.map((key) => ({ key, score: scores[key] })).filter(
    (entry): entry is { key: ScoreKey; score: number } => typeof entry.score === "number",
  );
  if (ranked.length === 0) return null;
  const weakest = ranked.reduce((current, entry) => (entry.score < current.score ? entry : current));
  const base = PRACTICE_FOCUS[weakest.key];
  return {
    ...base,
    reason: `Your lowest score in this review was ${base.label} (${Math.round(weakest.score * 20)}/100). This round keeps the same motion and side so you can work on it directly.${nextStep ? ` The review's next step: ${nextStep}` : ""}`,
  };
}

type ArenaSnapshot = {
  messages: DebateMessage[];
  draft: string;
  secondsLeft: number;
  duration: number;
  topicChoice: string;
  customTopic: string;
  position: "for" | "against";
  persona: PersonaKey;
  difficulty: DebateOptions["difficulty"];
  sessionId: number;
  startedAt: number;
  recordId: string | null;
  continuation?: boolean;
  continuedHistoryCount?: number;
  // Who the transcript belongs to. A shared browser can outlive a sign-out, and
  // practice is personal: a resume banner must never offer one learner's round
  // to the next learner who signs in on the same tab.
  ownerId: string | null;
  savedAt: number;
};

function loadRecentMotions(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

/** The room terms the learner used last, so the setup opens where they left off. */
export type LastRoom = {
  position: "for" | "against";
  persona: PersonaKey;
  difficulty: DebateOptions["difficulty"];
  duration: number;
};

const LAST_ROOM_KEY = "verdict-last-room-v1";

function loadLastRoom(): LastRoom | null {
  try {
    const raw = window.localStorage.getItem(LAST_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastRoom>;
    if (parsed.position !== "for" && parsed.position !== "against") return null;
    if (!personas.some((person) => person.key === parsed.persona)) return null;
    if (!difficultyOptions.some((option) => option.value === parsed.difficulty)) return null;
    if (typeof parsed.duration !== "number" || parsed.duration < 2 || parsed.duration > 10) return null;
    return {
      position: parsed.position,
      persona: parsed.persona as PersonaKey,
      difficulty: parsed.difficulty as DebateOptions["difficulty"],
      duration: parsed.duration,
    };
  } catch {
    return null;
  }
}

function saveLastRoom(room: LastRoom) {
  try {
    window.localStorage.setItem(LAST_ROOM_KEY, JSON.stringify(room));
  } catch {
    /* A convenience — the session starts either way. */
  }
}

/**
 * The route in the address bar.
 *
 * `#/verdict/<id>` is a result the learner can reload or bookmark: the id is
 * the archived session, so the scorecard can be rebuilt from the account
 * rather than relying on state that a refresh throws away.
 */
function parseHash(): { view: View | null; recordId: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, "");
  if (!raw) return { view: "landing", recordId: null };
  const [name, id] = raw.split("/");
  if (SETTINGS_SECTION_IDS.has(name)) return { view: "settings", recordId: null };
  if (!(HASH_VIEWS as string[]).includes(name)) return { view: null, recordId: null };
  return { view: name as View, recordId: name === "verdict" && id ? id : null };
}

function viewFromHash(): View {
  return parseHash().view ?? "landing";
}

/**
 * The view a hash change asks for, or null when the hash names no route.
 *
 * An unreadable hash must not throw a signed-in learner back onto the public
 * overview: a stale bookmark such as `#how-it-works` keeps the current screen.
 */
function routeFromHash(): View | null {
  return parseHash().view;
}

function recordIdFromHash(): string | null {
  return parseHash().recordId;
}

// The callback is read once, before supabase-js initialises and clears the URL.
// Reading `window.location` here instead would always return nothing: by the
// first React render the token and `type=recovery` are already gone.
function isPasswordRecoveryCallback() {
  return arrivedFromRecovery();
}

function isSupabaseAuthCallback() {
  return arrivedFromAuthLink();
}

function requiresAccount(view: View) {
  return PROTECTED_VIEWS.has(view);
}

function readPendingAuthDestination(): View | null {
  try {
    // `?next=` is captured at startup with the rest of the callback: the
    // provider's redirect target is where the learner asked to land, and it
    // survives longer than the tokens do.
    const destination = authCallback.next
      ?? window.sessionStorage.getItem("verdict-auth-destination");
    return destination && PROTECTED_VIEWS.has(destination as View) ? destination as View : null;
  } catch {
    return null;
  }
}

function VerdictScoreSkeleton() {
  return (
    <div className="score-summary verdict-skeleton-score" aria-hidden="true">
      <div className="score-figure"><span>WEIGHTED SCORE</span><i className="verdict-skeleton-value" /><i className="verdict-skeleton-copy" /></div>
      <div className="score-bars">
        {["ARGUMENT QUALITY", "EVIDENCE & SUPPORT", "LOGIC", "REBUTTAL", "DELIVERY"].map((label) => (
          <div className="score-bar" key={label}><span>{label}</span><i className="verdict-skeleton-track" /><i className="verdict-skeleton-number" /></div>
        ))}
      </div>
    </div>
  );
}

function VerdictScorePaused() {
  return (
    <div className="score-summary verdict-score-unavailable">
      <div className="score-figure"><span>WEIGHTED SCORE</span><b>—<small> / 100</small></b><p>Scoring is paused. Resume it above to finish the weighted score.</p></div>
      <div className="score-bars">
        {["ARGUMENT QUALITY", "EVIDENCE & SUPPORT", "LOGIC", "REBUTTAL", "DELIVERY"].map((label) => (
          <div className="score-bar is-unrated" key={label}><span>{label}</span><div className="score-track is-unrated" /><b>—</b></div>
        ))}
      </div>
    </div>
  );
}

function VerdictScoreUnavailable() {
  return (
    <div className="score-summary verdict-score-unavailable">
      <div className="score-figure"><span>WEIGHTED SCORE</span><b>—<small> / 100</small></b><p>A weighted score is not available for this review.</p></div>
      <div className="score-bars">
        {["ARGUMENT QUALITY", "EVIDENCE & SUPPORT", "LOGIC", "REBUTTAL", "DELIVERY"].map((label) => (
          <div className="score-bar is-unrated" key={`unavailable-${label}`}><span>{label}</span><div className="score-track is-unrated" /><b>—</b></div>
        ))}
      </div>
    </div>
  );
}

function VerdictLoadingPreview() {
  return (
    <div className="verdict-loading-preview" aria-hidden="true">
      <div className="verdict-review-columns">
        <VerdictScoreSkeleton />
        <div className="analysis-coaching-grid">
          {["WHAT WORKED WELL", "TOP AREAS TO IMPROVE"].map((label) => (
            <section className="analysis-coaching-card verdict-skeleton-card" key={label}>
              <span>{label}</span><i /><i /><i />
            </section>
          ))}
        </div>
      </div>
      <div className="verdict-skeleton-disclosures">
        {["Argument scores", "Logic watch", "Counterpoints", "Score weights", "Transcript", "Delivery review"].map((label) => (
          <div className="verdict-skeleton-disclosure" key={label}><span>{label}</span><i /></div>
        ))}
      </div>
    </div>
  );
}

export default function App() {
  const { session, user, signOut, loading: authLoading } = useAuth();
  // A printed report opens its own collapsed sections.
  usePrintableDetails();
  // The page and message transitions, gated on the learner's motion setting.
  const pageMotion = useCalmMotion();
  const messageMotion = useCalmMessageMotion();
  const [appSettings, setAppSettings] = useState<ApplicationSettings>(() => loadApplicationSettings(PENDING_SETTINGS_KEY));
  const [authCallbackPending, setAuthCallbackPending] = useState(() => isSupabaseAuthCallback());
  const [authRecoveryFlow, setAuthRecoveryFlow] = useState(() => isPasswordRecoveryCallback());
  // A provider link that failed arrives with the reason in the URL. It is read
  // once, shown on the sign-in screen, and then dismissed like any notice.
  const [authLinkError, setAuthLinkError] = useState(() => callbackErrorMessage());
  const [view, setView] = useState<View>(() => isPasswordRecoveryCallback() ? "auth" : viewFromHash());
  // The address bar is not the source of truth for the screen, but Back and
  // Forward move through it: each change here asks the router to look again.
  const [hashRoute, setHashRoute] = useState(() => window.location.hash);
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [authDestination, setAuthDestination] = useState<View | null>(() => {
    const initial = viewFromHash();
    return requiresAccount(initial) ? initial : readPendingAuthDestination();
  });
  const theme = appSettings.theme;
  const [topicChoice, setTopicChoice] = useState(starterTopics[0]);
  const [setupStep, setSetupStep] = useState<1 | 2 | 3 | 4>(1);
  const [customTopic, setCustomTopic] = useState("");
  const [bankTopics, setBankTopics] = useState<BankTopic[]>([]);
  const [bankNotice, setBankNotice] = useState("");
  const [position, setPosition] = useState<"for" | "against">("for");
  const [persona, setPersona] = useState<PersonaKey>("skeptic");
  const [difficulty, setDifficulty] = useState<DebateOptions["difficulty"]>("challenge");
  const [duration, setDuration] = useState(5);
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [messages, setMessages] = useState<DebateMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [turnError, setTurnError] = useState("");
  const [authExpired, setAuthExpired] = useState(false);
  const [sessionId, setSessionId] = useState(0);
  const [startedAt, setStartedAt] = useState(0);
  // How long the round ran. It is frozen the moment the round closes, so the
  // closing take's recording time is never billed to the debate it closes.
  // The end timestamp lives in a ref because the archive write that records
  // it happens in the same tick as the freeze.
  const [roundElapsedSeconds, setRoundElapsedSeconds] = useState(0);
  const roundEndedAtRef = useRef(0);
  const [cueSequence, setCueSequence] = useState(0);
  const [cueVisible, setCueVisible] = useState(false);
  const [recordId, setRecordId] = useState<string | null>(null);
  const [accountFocusId, setAccountFocusId] = useState<string | null>(null);
  const [accountStartSection, setAccountStartSection] = useState<"analysis" | "plan" | "archive">("analysis");
  // Header items must land on their section even when it is the section that
  // was already requested: bumping this makes AccountView switch tabs again.
  const [accountSectionRequest, setAccountSectionRequest] = useState(0);
  const [continuation, setContinuation] = useState(false);
  const [continuedHistoryCount, setContinuedHistoryCount] = useState(0);
  const [recordNotice, setRecordNotice] = useState("");
  const [startingSession, setStartingSession] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  // One last point after the clock, chosen by the learner when a draft exists.
  const [graceTurn, setGraceTurn] = useState(false);
  const graceOfferedRef = useRef(false);
  const [setupMode, setSetupMode] = useState<SetupMode>("fresh");
  const [setupFocus, setSetupFocus] = useState<PracticeFocus | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState<ArenaSnapshot | null>(null);
  // A new round waiting on the learner's answer about the unfinished one.
  const [pendingStart, setPendingStart] = useState<{
    prefill?: {
      topic: string;
      position: "for" | "against";
      persona: PersonaKey;
      difficulty: DebateOptions["difficulty"];
      duration: number;
    };
    openVoiceAfterStart: boolean;
  } | null>(null);
  const [recentMotions, setRecentMotions] = useState<string[]>(() => loadRecentMotions());
  const [learnerName, setLearnerName] = useState<string | null>(null);
  const [authPurpose, setAuthPurpose] = useState<"voice" | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisReport | null>(null);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [reviewElapsed, setReviewElapsed] = useState(0);
  const [analysisComplete, setAnalysisComplete] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  const [analysisSaved, setAnalysisSaved] = useState(false);
  const [planUpdateStatus, setPlanUpdateStatus] = useState<"idle" | "updating" | "updated" | "failed">("idle");
  const [planUpdateError, setPlanUpdateError] = useState("");
  const [deliveryResult, setDeliveryResult] = useState<PresentationResult | null>(null);
  // The standalone Delivery Room holds a take (recorded, uploaded or already
  // reviewed). From then on the only offered next step is another take — not
  // the arena or the home page.
  const [deliveryRoomHasTake, setDeliveryRoomHasTake] = useState(false);
  const [deliveryLoading, setDeliveryLoading] = useState(false);
  const [deliveryError, setDeliveryError] = useState("");
  const [judge, setJudge] = useState<JudgeVerdict | null>(null);
  const [judgeLoading, setJudgeLoading] = useState(false);
  const [judgeError, setJudgeError] = useState("");
  const [verdictRank, setVerdictRank] = useState<VerdictRank | null>(null);
  const [verdictRankLoading, setVerdictRankLoading] = useState(false);
  const [pendingArchiveVerdict, setPendingArchiveVerdict] = useState<{ record: DebateRecord; turns: DebateMessage[]; analysis: AnalysisReport | null; verdict: JudgeVerdict | null; delivery: PresentationResult | null } | null>(null);
  // Whether the verdict on screen was opened from the archive, so it can offer
  // a way back. The pending payload is consumed as soon as it is handled.
  const [verdictFromArchive, setVerdictFromArchive] = useState(false);
  const [challenging, setChallenging] = useState(false);
  const [challengeError, setChallengeError] = useState("");
  const [challengeDone, setChallengeDone] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  // A spoken round ends inside the room; this hands the closing take to it.
  const [voiceRoundOver, setVoiceRoundOver] = useState(false);
  // The closing-take gate sits between the arena and the verdict page.
  const [closingGate, setClosingGate] = useState(false);
  const [scoringStopped, setScoringStopped] = useState(false);
  // The room's own toggle: a session choice seeded from the permanent setting.
  const [streamReplies, setStreamReplies] = useState(() => loadApplicationSettings(PENDING_SETTINGS_KEY).streamReplies);
  const [modelStatus, setModelStatus] = useState<ModelStatus>({ status: "unknown" });
  const [modelChecking, setModelChecking] = useState(false);
  // Whether the health check has run at least once, whatever its answer was.
  const [modelChecked, setModelChecked] = useState(false);
  const clockPausedRef = useRef(false);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const reviewAbortRef = useRef<AbortController | null>(null);
  const deliveryAbortRef = useRef<AbortController | null>(null);
  const reviewStartedRef = useRef(0);
  const stickToBottomRef = useRef(true);
  const lastTurnRef = useRef<{ history: DebateMessage[]; latest: string | null } | null>(null);
  const pendingResumeRef = useRef<string | null>(null);
  const reviewInFlightRef = useRef(false);
  const deliveryInFlightRef = useRef(false);
  const closingTakeRef = useRef<DeliveryTake | null>(null);
  // The closing transcript already included in the current analysis report.
  // An empty string means the report was scored without closing words; null
  // means we cannot know (for example, an archived report).
  const analysisClosingRef = useRef<string | null>(null);
  const judgeSeqRef = useRef(0);
  const planUpdateInFlightRef = useRef(false);
  const savedTurnIds = useRef(new Set<string>());
  const routedForRef = useRef<string | null>(null);
  // Whether the next view change adds a history entry or replaces the current
  // one. Redirects (sign-in, sign-out, a restored deep link) replace, so Back
  // never bounces the learner through a screen they were not on.
  const historyIntentRef = useRef<"push" | "replace">("replace");
  const lastHashViewRef = useRef<View | null>(null);
  // Whether the account's onboarding answer is authoritative. A failed
  // profile read is not a new learner, so it must not force the sheet.
  const onboardingVerifiedRef = useRef(false);
  // Fresh/recommended/focused setup writes the form; only a cold load needs it.
  const setupSeededRef = useRef(false);
  // A live room owns its state; a room hash with no live room restores or leaves.
  const arenaLiveRef = useRef(false);
  const verdictLoadRef = useRef<string | null>(null);
  const pendingVoiceStartRef = useRef<"resume" | null>(null);
  // Set when an auth callback is being resolved: the token consumption fires a
  // single hashchange to the landing route that must not override that screen.
  const ignoreNextBlankHashRef = useRef(arrivedFromAuthLink() || arrivedFromRecovery());
  const warmedModelRef = useRef("");
  const warmEpochRef = useRef(0);
  const [prefsReady, setPrefsReady] = useState(false);
  // Whether the one-time setup sheet is already behind this account.
  const onboardingDoneRef = useRef(false);
  // The learner whose profile has actually been loaded. The routing decision
  // waits for this, so a signed-in learner is never sent through the setup
  // sheet on the strength of an answer that has not arrived yet.
  const profileResolvedForRef = useRef("");
  // Digests the memory agent turns into the opponent's private brief.
  const memoryRef = useRef<SessionDigest[]>([]);
  const memoryLoadedRef = useRef(false);

  function rememberAuthDestination(destination: View | null) {
    setAuthDestination(destination);
    try {
      if (destination) window.sessionStorage.setItem("verdict-auth-destination", destination);
      else window.sessionStorage.removeItem("verdict-auth-destination");
    } catch {
      // The in-memory destination remains available when storage is blocked.
    }
  }

  const activePersona = useMemo(
    () => personas.find((candidate) => candidate.key === persona) ?? personas[0],
    [persona],
  );
  const activeTopic = customTopic.trim() || topicChoice;
  // The saved bank and the curated starter motions are one list, in one order:
  // a learner who has saved a motion must not lose every built-in topic from
  // setup, and the order must match the home page and the dashboard.
  const motionTitles = useMemo(
    () => mergedMotionTitles(bankTopics.map((topic) => topic.title), starterTopics, user ? loadPrefs(user.id) : emptyPrefs()),
    [bankTopics, user],
  );
  const learnerTurns = messages.filter((message) => message.speaker === "learner");
  const totalWords = learnerTurns.reduce(
    (count, message) => count + message.content.trim().split(/\s+/).filter(Boolean).length,
    0,
  );
  const lastLearnerMessage = [...messages].reverse().find((message) => message.speaker === "learner" && message.content.trim());
  // A screen reader is told once per finished turn, not once per streamed
  // fragment: the announcement holds the committed text and is replaced only
  // when a new turn completes.
  const announcement = useCommittedAnnouncement(messages, streaming || challenging);
  // Disabled buttons never fire hover, so the reason a control is locked has
  // to be visible text rather than a tooltip.
  const challengeHint = challenging || streaming || secondsLeft === 0
    ? ""
    : learnerTurns.length === 0
      ? "Follow-ups unlock after your opening turn."
      : challengeDepth() >= 2
        ? "Two follow-ups is the limit for this turn. Make your next case."
        : challengeDone
          ? "The coach has no further question on this turn."
          : "";
  const nextPracticeFocus = useMemo(() => {
    const scores: Partial<Record<ScoreKey, number>> = {};
    if (judge) {
      for (const dimension of judge.dimensions) {
        if ((SCORE_DIMENSION_ORDER as readonly string[]).includes(dimension.key)) {
          scores[dimension.key as ScoreKey] = dimension.score;
        }
      }
    } else if (analysis?.ratings) {
      for (const [rating, value] of Object.entries(analysis.ratings)) {
        const key = RATING_TO_SCORE[rating];
        if (key && typeof value?.score === "number") scores[key] = value.score;
      }
    }
    return focusFromScores(scores, analysis?.next_steps?.[0]);
  }, [judge, analysis]);
  const unavailableJudgeDimensions = judge
    ? SCORE_DIMENSION_ORDER.filter((key) => !judge.dimensions.some((dimension) => dimension.key === key)).map((key) => SCORE_DIMENSION_LABELS[key].toLowerCase())
    : [];
  // The rank only compares rounds that scored the same dimensions: a round
  // without a delivery take and without a rebuttal exchange is scored on a
  // rescaled subset of the weights, so its number is not on the same scale.
  const verdictRankTitle = verdictRank
    ? verdictRank.full
      ? "Your weighted overall score compared with every full round saved to your account. Ties share a rank."
      : `Your weighted overall score compared with the saved rounds that scored the same ${verdictRank.scored.length} dimensions (${verdictRank.missing.join(" and ")} not scored here). Rounds with a different coverage are not comparable, so they are left out. Ties share a rank.`
    : "Your weighted overall score compared with the saved rounds that scored the same dimensions. Ties share a rank.";
  const verdictComputing = analysisLoading || deliveryLoading || judgeLoading;
  useEffect(() => {
    if (!analysisLoading) {
      setReviewElapsed(0);
      return;
    }
    const started = reviewStartedRef.current || Date.now();
    const timer = window.setInterval(
      () => setReviewElapsed(Math.floor((Date.now() - started) / 1000)),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [analysisLoading]);
  useEffect(() => () => {
    reviewAbortRef.current?.abort();
    deliveryAbortRef.current?.abort();
  }, []);
  useEffect(() => {
    // The hash is a starting hint, not a second source of truth. An auth link
    // blanks it while supabase-js consumes the token, so re-reading it on
    // mount would replace the recovery screen with the public landing page.
    if (!arrivedFromAuthLink()) {
      const initial = viewFromHash();
      if (initial !== view) setView(initial);
    }
    const onHash = () => {
      const next = routeFromHash();
      if (next === null) return;
      // supabase-js blanks the fragment when it consumes the tokens, which
      // fires one hashchange to the public landing route. That is not the
      // learner navigating, and honouring it would undo the screen the callback
      // was just resolved to. Only that first one is ignored.
      if (ignoreNextBlankHashRef.current && !window.location.hash.replace(/^#\/?/, "")) {
        ignoreNextBlankHashRef.current = false;
        return;
      }
      ignoreNextBlankHashRef.current = false;
      // A result's id can change without the view changing, so the address
      // bar change is recorded even when the screen stays the same.
      setHashRoute(window.location.hash);
      setView((current) => (current === next ? current : next));
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme === "new" ? "light" : "dark";
  }, [theme]);

  useEffect(() => {
    setAppSettings(loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY));
  }, [user?.id]);

  // The permanent settings switch is the default; the room toggle lasts a session.
  useEffect(() => {
    setStreamReplies(appSettings.streamReplies);
  }, [appSettings.streamReplies]);

  useEffect(() => {
    if (!user || !supabaseConfigured) {
      setBankTopics([]);
      setPrefsReady(true);
      onboardingDoneRef.current = false;
      onboardingVerifiedRef.current = false;
      // No account to wait for: the routing decision can proceed.
      profileResolvedForRef.current = user?.id ?? "";
      return;
    }
    let active = true;
    setPrefsReady(false);
    onboardingVerifiedRef.current = false;
    // The routing decision must not run on a half-loaded account, so the
    // profile is marked as unresolved for this learner until it lands.
    profileResolvedForRef.current = "";
    void listBankTopics()
      .then((data) => {
        if (!active) return;
        setBankTopics(data);
        if (data.length > 0) setTopicChoice((current) => current || data[0].title);
      })
      .catch(() => {});
    void loadProfile(user.id)
      .then((profile) => {
        if (!active) return;
        hydratePrefs(user.id, profile ?? null);
        // The account records that the one-time setup sheet is done, so a
        // learner who onboarded on another device is not asked again. The
        // ref is set before the ready flag, so the routing decision below
        // never reads a half-loaded answer.
        onboardingDoneRef.current = isOnboardingDone(user.id, profile?.onboarding_done === true);
        onboardingVerifiedRef.current = true;
        if (profile?.app_settings) {
          const nextSettings = normalizeApplicationSettings(profile.app_settings);
          cacheApplicationSettings(user.id, nextSettings);
          setAppSettings(nextSettings);
        }
        if (profile?.display_name) setLearnerName(profile.display_name);
      })
      .catch(() => {
        // Offline or unmigrated: the cached answers still stand in.
        onboardingDoneRef.current = isOnboardingDone(user.id);
      })
      .finally(() => {
        if (!active) return;
        profileResolvedForRef.current = user.id;
        setPrefsReady(true);
      });
    return () => { active = false; };
  }, [user]);

  // After auth resolves, land in the requested protected screen or the learner's home.
  useEffect(() => {
    if (authLoading || authRecoveryFlow || !user || !supabaseConfigured || !prefsReady) return;
    // The account must be fully loaded before the learner is routed: the
    // setup sheet is skipped only when the account says it is done.
    if (profileResolvedForRef.current !== user.id) return;
    if (pendingVoiceStartRef.current === "resume") {
      pendingVoiceStartRef.current = null;
      routedForRef.current = user.id;
      setAuthPurpose(null);
      historyIntentRef.current = "replace";
      setView("arena");
      setVoiceOpen(true);
      return;
    }
    if (routedForRef.current === user.id) return;
    routedForRef.current = user.id;
    // The one-time sheet comes before any destination. The landing CTA also
    // signs up with `setup` as its destination, and treating that as an
    // override skipped the answers every later recommendation is built on.
    // The destination stays remembered, so finishing or skipping the sheet
    // still lands where the learner was going.
    if (!onboardingDoneRef.current && onboardingVerifiedRef.current) {
      historyIntentRef.current = "replace";
      setView("onboarding");
      return;
    }
    // A completed learner who kept the onboarding link does not get the sheet
    // again: it has no state to edit and would only ask the same questions.
    if (view === "onboarding") {
      historyIntentRef.current = "replace";
      setView("home");
      return;
    }
    if (authDestination) {
      historyIntentRef.current = "replace";
      setView(authDestination);
      rememberAuthDestination(null);
    } else if (view === "landing" || view === "auth") {
      historyIntentRef.current = "replace";
      setView("home");
    }
  }, [authLoading, authRecoveryFlow, user, prefsReady, view, authDestination]);

  // A signed-out learner on a protected link is asking to sign in, not to read
  // the marketing page. Opening the form here also keeps the destination, so
  // the account, settings, delivery practice or round they named opens after.
  useEffect(() => {
    if (authLoading || user || !requiresAccount(view)) return;
    historyIntentRef.current = "replace";
    openAuth("sign-in", view);
  }, [authLoading, user, view]);

  // The routing decision runs once per sign-in; a session that ends (expired,
  // signed out) has to be able to route again after the next one.
  useEffect(() => {
    if (!user) routedForRef.current = null;
  }, [user]);

  function updateApplicationSettings(next: ApplicationSettings) {
    const normalized = normalizeApplicationSettings(next);
    cacheApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY, normalized);
    setAppSettings(normalized);
  }

  function rememberStreamReplies(value: boolean) {
    updateApplicationSettings({ ...appSettings, streamReplies: value });
  }

  async function saveMotionToBank() {
    const title = customTopic.trim();
    if (!user || title.length < 3) return;
    setBankNotice("");
    try {
      const saved = await addBankTopic(user.id, title.slice(0, 240));
      setBankTopics((current) => [...current, saved]);
      setCustomTopic("");
      setTopicChoice(saved.title);
      setBankNotice("Motion saved to your bank.");
    } catch {
      setBankNotice("Could not save this motion. Check your connection and try again.");
    }
  }

  async function checkModel() {
    if (modelChecking) return;
    setModelChecking(true);
    try {
      setModelStatus(await loadModelStatus(appSettings.model));
    } finally {
      // The wait ends even when the check could not reach the API: a failed
      // check must not disable the room for good.
      setModelChecked(true);
      setModelChecking(false);
    }
  }

  // The setup and arena paths tell the learner when the model is simply not running.
  useEffect(() => {
    if (view === "setup" || view === "arena") {
      // A new model needs a new answer before the composer opens.
      setModelChecked(false);
      void checkModel();
    }
  }, [view, appSettings.model]);

  // Put the selected model in memory at app load and immediately after a
  // switch. Warm-up is best-effort and must never block navigation or a turn:
  // a cold model still answers, just more slowly.
  useEffect(() => {
    // Practice is signed-in, so do not send an unauthenticated warm request on
    // the public landing page. Wait for the saved model choice to hydrate too.
    if (authLoading || !user || !prefsReady) return;
    const key = `${appSettings.model}:${session?.access_token ?? "no-session"}`;
    if (warmedModelRef.current === key) return;
    warmedModelRef.current = key;
    const epoch = ++warmEpochRef.current;
    void warmModel(appSettings.model, session?.access_token).then((status) => {
      if (epoch !== warmEpochRef.current) return;
      if (status.status === "unknown") {
        warmedModelRef.current = "";
        return;
      }
      setModelStatus(status);
    });
  }, [appSettings.model, authLoading, prefsReady, session?.access_token, user]);

  // The stored model may no longer be pulled on this machine (a new laptop, a
  // reset Ollama store). Ask the API what it has and move to its default
  // rather than leaving every room stuck on a model that cannot answer.
  useEffect(() => {
    if (authLoading || !user || !prefsReady) return;
    let active = true;
    void loadLocalModels().then((status) => {
      if (!active || !status.local || status.models.length === 0) return;
      if (status.models.some((model) => model.id === appSettings.model)) return;
      if (!status.models.some((model) => model.id === status.defaultModel)) return;
      updateApplicationSettings({ ...appSettings, model: status.defaultModel });
    });
    return () => { active = false; };
  }, [appSettings.model, authLoading, prefsReady, user]);

  // The clock measures the learner's speaking time, so drafting time is not charged.
  useEffect(() => {
    clockPausedRef.current = streaming || challenging;
  }, [streaming, challenging]);

  useEffect(() => {
    if (authCallbackPending) return;
    const sectionHash = window.location.hash.replace(/^#/, "");
    if (view === "settings" && SETTINGS_SECTION_IDS.has(sectionHash)) {
      window.requestAnimationFrame(() => document.getElementById(sectionHash)?.scrollIntoView({ block: "start" }));
      return;
    }
    // The result id belongs in the route so a reload can rebuild the scorecard.
    // A cold load has the id in the address bar before the archive has filled
    // `recordId`; keeping it here is what lets the restore effect read it.
    const resultId = recordId ?? recordIdFromHash();
    const hash = view === "landing"
      ? "#/"
      : view === "verdict" && resultId
        ? `#/verdict/${resultId}`
        : `#/${view}`;
    const viewChanged = lastHashViewRef.current !== view;
    if (window.location.hash !== hash) {
      // A new screen a learner asked for adds an entry, so Back returns to the
      // screen before it. A redirect, or an id landing on the same screen,
      // replaces: Back must not walk through intermediate states.
      if (historyIntentRef.current === "push" && viewChanged) {
        window.history.pushState(null, "", hash);
      } else {
        window.history.replaceState(null, "", hash);
      }
    }
    historyIntentRef.current = "push";
    if (viewChanged) {
      lastHashViewRef.current = view;
      window.scrollTo(0, 0);
    }
  }, [view, authCallbackPending, recordId]);

  // A single-page screen still needs a title and a place for the reading
  // cursor. The heading is focused after the view transition, but never over
  // a control the learner has already reached (the composer, an input).
  useEffect(() => {
    document.title = VIEW_TITLES[view];
    let observer: MutationObserver | undefined;
    const focusHeading = () => {
      const active = document.activeElement;
      if (active && active !== document.body) {
        observer?.disconnect();
        return;
      }
      const heading = [...document.querySelectorAll<HTMLElement>("h1")]
        .find((element) => element.getClientRects().length > 0);
      if (!heading) return;
      observer?.disconnect();
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    };
    const timer = window.setTimeout(() => {
      // Auth and lazy screens may still be showing a fallback after the transition.
      observer = new MutationObserver(focusHeading);
      observer.observe(document.body, { childList: true, subtree: true });
      focusHeading();
    }, 260);
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [view]);

  useEffect(() => {
    if (authLoading || !authCallbackPending) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("code");
    url.searchParams.delete("next");
    // A failed link leaves its reason in the URL. It has been captured and put
    // on screen, so it must not sit in the address bar as a stale reminder.
    for (const key of ["error", "error_code", "error_description"]) url.searchParams.delete(key);
    const route = view === "landing" ? "#/" : `#/${view}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${route}`);
    setAuthCallbackPending(false);
  }, [authLoading, authCallbackPending, view]);

  // A failed link leaves its reason in the URL. It has been captured and is
  // about to be shown, so it must not stay in the address bar — or in the
  // browser's history — as a stale reminder of something already handled.
  useEffect(() => {
    if (!authLinkError) return;
    const url = new URL(window.location.href);
    if (!["error", "error_code", "error_description"].some((key) => url.searchParams.has(key))) return;
    for (const key of ["error", "error_code", "error_description"]) url.searchParams.delete(key);
    const route = view === "landing" ? "#/" : `#/${view}`;
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash || route}`);
  }, [authLinkError, view]);

  // A link that failed to open is the one case where the learner lands on the
  // public page with something to say. Show the sign-in form and the reason in
  // it, instead of a marketing page that pretends nothing happened.
  useEffect(() => {
    if (authLoading || !authLinkError) return;
    if (view !== "landing" || user) return;
    setAuthMode("sign-in");
    historyIntentRef.current = "replace";
    openAuth("sign-in");
  }, [authLoading, authLinkError, view, user]);

  // The learner's own answers, read fresh so a change in Learner space applies to the next turn.
  function learnerAim() {
    if (!user || !supabaseConfigured) return null;
    return preferencesFor(loadPrefs(user.id));
  }

  async function requestOpponentReply(
    history: DebateMessage[],
    learnerArgument: string | null,
  ) {
    const applicationSettings = loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY);
    if (applicationSettings.usePracticeHistory && user && supabaseConfigured && !memoryLoadedRef.current) {
      try {
        memoryRef.current = await loadSessionDigests(12);
      } catch {
        memoryRef.current = [];
      }
      memoryLoadedRef.current = true;
    }
    const options: DebateOptions = {
      topic: activeTopic,
      learner_position: position,
      persona,
      difficulty,
      preferences: learnerAim(),
      adaptive_tactics: applicationSettings.adaptiveTactics,
      reply_length: applicationSettings.replyLength,
      model: applicationSettings.model,
    };
    const replyId = crypto.randomUUID();
    lastTurnRef.current = { history, latest: learnerArgument };
    stickToBottomRef.current = true;
    setCueSequence((current) => current + 1);
    setCueVisible(true);
    const controller = new AbortController();
    abortRef.current = controller;
    setTurnError("");
    setAuthExpired(false);
    setStreaming(true);
    setMessages((current) => [
      ...current,
      { id: replyId, speaker: "opponent", content: "", pending: true },
    ]);

    let bufferedDiagnostics: DebateMessage["diagnostics"];
    try {
      const reply = await streamOpponentReply(
        options,
        history,
        learnerArgument,
        session?.access_token,
        (delta) => {
          // Skip mode still reads the whole stream; it just commits once at the end.
          if (!streamReplies) return;
          setMessages((current) =>
            current.map((message) =>
              message.id === replyId
                ? { ...message, content: message.content + delta }
                : message,
            ),
          );
        },
        controller.signal,
        applicationSettings.usePracticeHistory ? memoryRef.current : [],
        (diagnostics) => {
          // Skip mode commits the reply and its checks together at the end.
          if (!streamReplies) {
            bufferedDiagnostics = diagnostics;
            return;
          }
          setMessages((current) =>
            current.map((message) =>
              message.id === replyId ? { ...message, diagnostics } : message,
            ),
          );
        },
      );
      if (!streamReplies) {
        setMessages((current) =>
          current.map((message) =>
            message.id === replyId
              ? { ...message, content: reply, ...(bufferedDiagnostics ? { diagnostics: bufferedDiagnostics } : {}) }
              : message,
          ),
        );
      }
      lastTurnRef.current = null;
      setMessages((current) =>
        current.map((message) =>
          message.id === replyId ? { ...message, pending: false } : message,
        ),
      );
      setTurnError("");
    } catch (error) {
      setMessages((current) => current.filter((message) => message.id !== replyId));
      if (controller.signal.aborted) return;
      if (error instanceof UnauthorizedError) {
        setAuthExpired(true);
        setTurnError("Your session expired. Sign in again to keep this round.");
      } else {
        setTurnError(turnErrorMessage(error));
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  async function reauthenticate() {
    setAuthExpired(false);
    // Ending the session locally keeps the round in this tab. The protected
    // room then opens the sign-in form, and signing back in returns to the
    // same transcript with the new session.
    try {
      await signOut();
    } catch {
      /* The token is already unusable; the guard still opens sign-in. */
    }
  }

  function retryLastTurn() {
    const lastTurn = lastTurnRef.current;
    if (!lastTurn || streaming) return;
    stickToBottomRef.current = true;
    void requestOpponentReply(lastTurn.history, lastTurn.latest);
  }

  useEffect(() => {
    if (!cueVisible) return;
    const cueTimer = window.setTimeout(() => setCueVisible(false), 1050);
    return () => window.clearTimeout(cueTimer);
  }, [cueSequence, cueVisible]);

  useEffect(() => {
    // The affirmative (For) side opens. When the learner chose Against, the
    // opponent is For and makes the opening statement; otherwise the learner
    // gets the first turn. With the voice room open the socket owns that
    // opening — firing the typed one too would commit two opening statements.
    if (
      view === "arena" && sessionId > 0 && messages.length === 0
      && position === "against" && !voiceOpen
    ) {
      void requestOpponentReply([], null);
    }
  }, [view, sessionId, position, voiceOpen]);

  // A restored transcript can end on the learner's turn when the tab closed
  // mid-reply. Ask the opponent to finish that turn once, instead of leaving it
  // hanging or pretending a partial stream was a full answer.
  useEffect(() => {
    const latest = pendingResumeRef.current;
    if (view !== "arena" || !latest || streaming) return;
    const completed = messages.filter((message) => !message.pending);
    const last = completed[completed.length - 1];
    if (!last || last.speaker !== "learner" || last.content !== latest) return;
    pendingResumeRef.current = null;
    void requestOpponentReply(completed.slice(0, -1), latest);
  }, [view, sessionId, streaming, messages]);

  useEffect(() => {
    if (view !== "arena" || secondsLeft <= 0) return;
    const timer = window.setInterval(() => {
      if (clockPausedRef.current) return;
      setSecondsLeft((current) => Math.max(0, current - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [view]);

  useEffect(() => {
    if (view !== "arena") {
      setGraceTurn(false);
      graceOfferedRef.current = false;
    }
  }, [view]);

  useEffect(() => {
    if (view !== "arena" || secondsLeft > 0 || streaming || voiceRoundOver) return;
    // If a point is already in the composer, offer one grace turn instead of
    // cutting the learner off mid-sentence. The clock stays at zero.
    if (!graceOfferedRef.current && draft.trim() && learnerTurns.length > 0) {
      graceOfferedRef.current = true;
      setGraceTurn(true);
      setRecordNotice("Time — one last point. Send it, or review now.");
      return;
    }
    if (graceTurn) return;
    setRecordNotice("Time — wrapping up with the reply on screen.");
    finishSession();
  }, [view, secondsLeft, streaming, draft, graceTurn, learnerTurns.length, voiceRoundOver]);

  function handleTranscriptScroll() {
    const element = transcriptRef.current;
    if (!element) return;
    const nearBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight < 72;
    stickToBottomRef.current = nearBottom;
    if (nearBottom) setShowJumpToLatest(false);
    else if (messages.length > 0) setShowJumpToLatest(true);
  }

  function jumpToLatest() {
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }

  function buildArenaSnapshot(): ArenaSnapshot | null {
    // A partial stream must never be restored later as if it were a full turn.
    const completed = messages.filter(
      (message) => !message.pending && message.content.trim(),
    );
    if (!completed.some((message) => message.speaker === "learner")) return null;
    return {
      messages: completed, draft, secondsLeft, duration, topicChoice, customTopic,
      position, persona, difficulty, sessionId, startedAt, recordId, continuation, continuedHistoryCount,
      ownerId: user?.id ?? null,
      savedAt: Date.now(),
    };
  }

  function persistArenaSnapshot() {
    if (view !== "arena") return null;
    const snapshot = buildArenaSnapshot();
    if (!snapshot) return null;
    try {
      window.sessionStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot));
    } catch {
      /* Private browsing or quota — the live session is unaffected. */
    }
    return snapshot;
  }

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    bottomRef.current?.scrollIntoView({
      behavior: streaming ? "auto" : "smooth",
      block: "end",
    });
  }, [messages, streaming]);

  useEffect(() => {
    persistArenaSnapshot();
  }, [view, messages, draft, secondsLeft, duration, topicChoice, customTopic, position, persona, difficulty, sessionId, startedAt, recordId, continuation, continuedHistoryCount]);

  useEffect(() => {
    // Browser Back leaves the room without going through “Save & leave”. Keep
    // the round, so starting another one is offered as a resume instead of
    // quietly replacing the learner's work.
    if (view !== "setup" && view !== "home") return;
    if (roundEndedAtRef.current !== 0) return;
    const snapshot = buildArenaSnapshot();
    if (snapshot) setSavedSnapshot(snapshot);
  }, [view]);

  useEffect(() => {
    // Wait for the account before judging the snapshot's owner: the first
    // render has no user yet, and treating that as a mismatch would delete the
    // learner's own unfinished round on every reload.
    if (!user?.id) return;
    try {
      const raw = window.sessionStorage.getItem(SNAPSHOT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<ArenaSnapshot>;
      const messages = Array.isArray(parsed.messages)
        ? parsed.messages.filter((message) => !message.pending && message.content.trim())
        : [];
      if (!messages.some((message) => message.speaker === "learner")) return;
      // A snapshot written by another account, or by no account at all, is not
      // this learner's to resume. Drop it rather than offer it.
      if ((parsed.ownerId ?? null) !== (user?.id ?? null)) {
        window.sessionStorage.removeItem(SNAPSHOT_KEY);
        return;
      }
      setSavedSnapshot({ ...(parsed as ArenaSnapshot), messages });
    } catch {
      /* A corrupt snapshot is the same as no snapshot. */
    }
  }, [user?.id]);

  // A room hash is a real screen now. A cold load restores the round this
  // learner left in this tab; with nothing to restore it goes to the account
  // home, which offers the same resume banner.
  useEffect(() => {
    if (view !== "arena" || arenaLiveRef.current || !user) return;
    if (messages.length > 0) {
      arenaLiveRef.current = true;
      return;
    }
    if (savedSnapshot) {
      resumeSnapshot(savedSnapshot);
      return;
    }
    if (authLoading || !prefsReady) return;
    historyIntentRef.current = "replace";
    setView("home");
  }, [view, user, authLoading, prefsReady, messages.length, savedSnapshot]);

  // A direct load of the setup screen starts the wizard with the room the
  // learner used last, not with the catalog's first row. Entering setup in the
  // app already seeded it, so this only fills a cold screen.
  useEffect(() => {
    if (view !== "setup" || setupSeededRef.current || authLoading || !user || !prefsReady) return;
    seedSetup("fresh");
  }, [view, user, authLoading, prefsReady]);

  // The result in the URL is an archived session. Rebuild it from the account
  // so Back, a bookmark, or a reload shows the scorecard instead of an empty
  // screen; fall back to the archive when it cannot be read.
  useEffect(() => {
    if (view !== "verdict" || !user || pendingArchiveVerdict) return;
    const requested = recordIdFromHash();
    if (!requested) {
      if (!analysis && !judge && !judgeLoading && messages.length === 0) {
        historyIntentRef.current = "replace";
        setView("home");
      }
      return;
    }
    if (requested === recordId || verdictLoadRef.current === requested) return;
    verdictLoadRef.current = requested;
    let active = true;
    let opened = false;
    void (async () => {
      try {
        const [loaded, entry, savedVerdict, delivery] = await Promise.all([
          loadDebateRecord(requested),
          loadDebateAnalysisEntry(requested),
          loadDebateVerdict(requested),
          loadPresentationFeedbackForSession(requested),
        ]);
        if (!active) return;
        opened = true;
        openArchivedVerdict(loaded.session, loaded.turns, entry.report, savedVerdict, delivery);
      } catch {
        if (!active) return;
        historyIntentRef.current = "replace";
        setAccountFocusId(requested);
        setAccountStartSection("analysis");
        setView("account");
      }
    })();
    return () => {
      active = false;
      if (!opened) verdictLoadRef.current = null;
    };
  }, [view, user, pendingArchiveVerdict, hashRoute, recordId, analysis, judge, judgeLoading, messages.length]);

  useEffect(() => {
    if (view !== "arena" || learnerTurns.length === 0) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [view, learnerTurns.length]);

  useEffect(() => {
    if (!confirmEnd) return;
    const timer = window.setTimeout(() => setConfirmEnd(false), 5000);
    return () => window.clearTimeout(timer);
  }, [confirmEnd]);

  useEffect(() => {
    if (view !== "arena") return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    composerRef.current?.focus({ preventScroll: true });
  }, [view, sessionId]);

  useEffect(() => {
    // Only a live arena writes turns. Opening a saved verdict restores the same
    // transcript, and re-posting it would only collide with the stored rows.
    if (view !== "arena" || !recordId) return;
    messages.forEach((message, index) => {
      if (message.pending || !message.content.trim() || savedTurnIds.current.has(message.id)) return;
      savedTurnIds.current.add(message.id);
      void saveDebateTurn(recordId, { ...message, turn_index: index })
        .catch(() => {
          savedTurnIds.current.delete(message.id);
          setRecordNotice("This turn is still on screen, but it did not sync to your account. Check the connection before ending the rehearsal.");
        });
    });
  }, [view, messages, recordId]);

  function startSession(prefill?: {
    topic: string;
    position: "for" | "against";
    persona: PersonaKey;
    difficulty: DebateOptions["difficulty"];
    duration: number;
  }, openVoiceAfterStart = false) {
    if (startingSession) return;
    // An unfinished round is the learner's own work. Starting a new one must
    // not throw it away without asking.
    if (savedSnapshot && savedSnapshot.messages.some((message) => message.speaker === "learner")) {
      setPendingStart({ prefill, openVoiceAfterStart });
      return;
    }
    beginSession(prefill, openVoiceAfterStart);
  }

  function beginSession(prefill?: {
    topic: string;
    position: "for" | "against";
    persona: PersonaKey;
    difficulty: DebateOptions["difficulty"];
    duration: number;
  }, openVoiceAfterStart = false) {
    const chosenTopic = (prefill?.topic ?? activeTopic).trim();
    const chosenDuration = prefill?.duration ?? duration;
    if (!chosenTopic) return;
    abortRef.current?.abort();
    reviewAbortRef.current?.abort();
    deliveryAbortRef.current?.abort();
    clearSnapshot();
    setVoiceOpen(false);
    setVoiceRoundOver(false);
    setClosingGate(false);
    setScoringStopped(false);
    lastTurnRef.current = null;
    pendingResumeRef.current = null;
    setStartingSession(true);
    setTurnError("");
    setChallengeError("");
    setChallengeDone(false);
    setShowJumpToLatest(false);
    setCueVisible(false);
    setRecordNotice("");
    setAnalysis(null);
    analysisClosingRef.current = null;
    setAnalysisComplete(false);
    setAnalysisError("");
    setAnalysisSaved(false);
    setPlanUpdateStatus("idle");
    setPlanUpdateError("");
    setDeliveryResult(null);
    setDeliveryLoading(false);
    setDeliveryError("");
    closingTakeRef.current = null;
    setJudge(null);
    setVerdictRank(null);
    setVerdictRankLoading(false);
    setJudgeError("");
    setMessages([]);
    setRecordId(null);
    setContinuation(false);
    setContinuedHistoryCount(0);
    setDraft("");
    if (prefill) {
      setPosition(prefill.position);
      setPersona(prefill.persona);
      setDifficulty(prefill.difficulty);
      setDuration(prefill.duration);
      if (motionTitles.includes(prefill.topic)) {
        setTopicChoice(prefill.topic);
        setCustomTopic("");
      } else {
        setTopicChoice("");
        setCustomTopic(prefill.topic);
      }
    }
    setSecondsLeft(chosenDuration * 60);
    setStartedAt(Date.now());
    // A new round starts a new clock: the previous round's frozen time must
    // not carry over.
    setRoundElapsedSeconds(0);
    roundEndedAtRef.current = 0;
    savedTurnIds.current = new Set();
    memoryRef.current = [];
    memoryLoadedRef.current = false;
    if (user && supabaseConfigured) {
      const recordInput = {
          topic: chosenTopic,
          learner_position: prefill?.position ?? position,
          persona: prefill?.persona ?? persona,
          difficulty: prefill?.difficulty ?? difficulty,
        };
      // The room opens immediately. The archive row and the practice history
      // are written in the background: a learner reading the motion should
      // never wait on a network round trip, and a typed round is no slower
      // to enter than a spoken one.
      void createDebateRecord(recordInput, chosenDuration)
        .then((id) => setRecordId(id))
        .catch(() => {
          setRecordNotice("The debate can continue, but this session could not be saved to your account. Check your Supabase setup.");
        });
      if (loadApplicationSettings(user.id).usePracticeHistory) {
        void loadSessionDigests(12)
          .then((digests) => {
            memoryRef.current = digests;
            memoryLoadedRef.current = true;
          })
          .catch(() => {
            memoryRef.current = [];
            memoryLoadedRef.current = true;
          });
      } else {
        memoryLoadedRef.current = true;
      }
    }
    setSessionId((current) => current + 1);
    // Remember the room terms, so the next setup opens where this one left off.
    saveLastRoom({
      position: prefill?.position ?? position,
      persona: prefill?.persona ?? persona,
      difficulty: prefill?.difficulty ?? difficulty,
      duration: chosenDuration,
    });
    const recent = chosenTopic.slice(0, 240);
    if (recent) {
      setRecentMotions((current) => {
        const next = [recent, ...current.filter((item) => item !== recent)].slice(0, 3);
        try {
          window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next));
        } catch {
          /* Recents are a convenience — the session starts regardless. */
        }
        return next;
      });
    }
    arenaLiveRef.current = true;
    setView("arena");
    setVoiceOpen(openVoiceAfterStart);
    setStartingSession(false);
  }

  const sampleMotion = "Should public transit be free for everyone?";

  function openAuth(mode: "sign-in" | "sign-up", destination?: View | null) {
    setAuthMode(mode);
    if (destination !== undefined) rememberAuthDestination(destination);
    routedForRef.current = null;
    setAuthPurpose(null);
    pendingVoiceStartRef.current = null;
    setView("auth");
  }

  function seedSetup(mode: SetupMode) {
    if (!user) return;
    setupSeededRef.current = true;
    const learnerPrefs = loadPrefs(user.id);
    const recommendation = buildRecommendation(learnerPrefs.experience, learnerPrefs);
    // The same list the learner sees, so the motion the room opens with is
    // the first one on the setup screen.
    const orderedTopics = mergedMotionTitles(bankTopics.map((topic) => topic.title), starterTopics, learnerPrefs);
    // The room terms the learner used last, so setting up again is one click
    // rather than four choices. A focused or rematch round overrides them.
    const lastRoom = mode === "fresh" ? loadLastRoom() : null;
    pendingVoiceStartRef.current = null;
    setAuthPurpose(null);
    setTopicChoice(orderedTopics[0] ?? starterTopics[0]);
    setCustomTopic("");
    setPosition(lastRoom?.position ?? "for");
    setPersona(lastRoom?.persona ?? recommendation.persona);
    setDifficulty(lastRoom?.difficulty ?? recommendation.difficulty);
    setDuration(lastRoom?.duration ?? recommendation.duration);
    setSecondsLeft((lastRoom?.duration ?? recommendation.duration) * 60);
    setSetupStep(1);
    setSetupMode(mode);
    setSetupFocus(null);
    setView("setup");
  }

  function openPracticeDebate() {
    if (!user) {
      openAuth("sign-up", "setup");
      return;
    }
    seedSetup("fresh");
  }

  // The verdict's one recommendation: keep the motion and side, change the
  // opponent and pressure so the weakest score is what the round tests.
  function openFocusedRound() {
    if (!nextPracticeFocus) {
      openRematch();
      return;
    }
    applyRecentMotion(activeTopic);
    setPosition(position);
    setPersona(nextPracticeFocus.persona);
    setDifficulty(nextPracticeFocus.difficulty);
    setDuration(nextPracticeFocus.duration);
    setSecondsLeft(nextPracticeFocus.duration * 60);
    setSetupFocus(nextPracticeFocus);
    setSetupMode("focused");
    setupSeededRef.current = true;
    setSetupStep(1);
    setView("setup");
    window.scrollTo(0, 0);
  }

  function openRematch() {
    applyRecentMotion(activeTopic);
    setSecondsLeft(duration * 60);
    setSetupFocus(null);
    setSetupMode("rematch");
    setupSeededRef.current = true;
    setSetupStep(1);
    setView("setup");
    window.scrollTo(0, 0);
  }

  function clearSetupCarry() {
    seedSetup("fresh");
    window.scrollTo(0, 0);
  }

  function openAnalysis() {
    if (!user) {
      setAccountStartSection("analysis");
      openAuth("sign-up", "account");
      return;
    }
    pendingVoiceStartRef.current = null;
    setAuthPurpose(null);
    setAccountFocusId(null);
    setAccountStartSection("analysis");
    setAccountSectionRequest((request) => request + 1);
    setView("account");
  }

  function openPlan() {
    if (!user) {
      setAccountStartSection("plan");
      openAuth("sign-up", "account");
      return;
    }
    pendingVoiceStartRef.current = null;
    setAuthPurpose(null);
    setAccountFocusId(null);
    setAccountStartSection("plan");
    setAccountSectionRequest((request) => request + 1);
    setView("account");
  }

  async function updatePlanFromSavedWork() {
    if (!user || !recordId || planUpdateInFlightRef.current) return;
    planUpdateInFlightRef.current = true;
    setPlanUpdateStatus("updating");
    setPlanUpdateError("");
    try {
      const profile = await loadProfile(user.id).catch(() => null);
      const currentPrefs = loadPrefs(user.id);
      await generateAndSaveLearningPlan(user.id, {
        goals: profile?.goals ?? null,
        experience: profile?.experience ?? currentPrefs.experience,
        preferences: preferencesFor(currentPrefs),
      }, session?.access_token, loadApplicationSettings(user.id).model);
      setPlanUpdateStatus("updated");
    } catch (error) {
      setPlanUpdateStatus("failed");
      setPlanUpdateError(error instanceof Error ? error.message : "The practice plan could not be updated.");
    } finally {
      planUpdateInFlightRef.current = false;
    }
  }

  /**
   * Review the closing take without blocking the argument review on coaching.
   *
   * Transcription resolves first and is handed to the transcript review, which
   * includes the closing words in its one analysis pass. Delivery coaching and
   * archiving continue separately; a failed take still leaves the argument
   * verdict usable because the judge simply runs without Delivery.
   */
  function startDeliveryReview(take: DeliveryTake) {
    closingTakeRef.current = take;
    deliveryAbortRef.current?.abort();
    const controller = new AbortController();
    deliveryAbortRef.current = controller;
    deliveryInFlightRef.current = true;
    setDeliveryLoading(true);
    setDeliveryError("");
    setDeliveryResult(null);
    const debateContext = messages
      .filter((message) => !message.pending && message.content.trim())
      .map((message) => `${message.speaker === "learner" ? "Learner" : "Opponent"}: ${message.content.trim()}`)
      .join("\n")
      .slice(-6000);
    const review = reviewDeliveryTake({
      file: take.file,
      retain: take.retain,
      topic: activeTopic,
      context: debateContext || undefined,
      sessionId: recordId,
      accessToken: session?.access_token,
      model: loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY).model,
      userId: user?.id ?? null,
      save: Boolean(session && user),
      signal: controller.signal,
    });
    const result = review.result
      .then((next) => {
        if (controller.signal.aborted) return null;
        setDeliveryResult(next);
        return next;
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setDeliveryError(error instanceof Error ? error.message : "The closing take could not be reviewed.");
        }
        return null;
      })
      .finally(() => {
        if (deliveryAbortRef.current === controller) {
          deliveryAbortRef.current = null;
          deliveryInFlightRef.current = false;
          setDeliveryLoading(false);
        }
      });
    // Storage resolves after the score, so the verdict learns the recording was
    // kept (and where) without making the scorecard wait for the upload.
    void review.saved.then(({ retained, audioPath }) => {
      if (controller.signal.aborted || !retained || !audioPath) return;
      setDeliveryResult((current) => (current ? { ...current, retained: true, audioPath } : current));
    });
    return { transcript: review.transcript, result };
  }

  /** Leave Act V: score the take and the transcript as one verdict pass. */
  function startVerdictReview(take: DeliveryTake | null) {
    if (take) {
      const review = startDeliveryReview(take);
      if (user && learnerTurns.length > 0) {
        void reviewDebate(null, review.result, review.transcript);
      }
      return;
    }
    closingTakeRef.current = null;
    setDeliveryResult(null);
    setDeliveryLoading(false);
    setDeliveryError("");
    if (user && learnerTurns.length > 0) void reviewDebate(null);
  }

  function retryDeliveryReview() {
    const take = closingTakeRef.current;
    if (!take || deliveryInFlightRef.current) return;
    const review = startDeliveryReview(take);
    if (analysis?.ratings && analysisComplete) {
      // A failed retry still leaves a usable argument-only score.
      void review.result.then((delivery) => void runJudge(analysis, delivery));
    } else if (user && learnerTurns.length > 0) {
      void reviewDebate(null, review.result, review.transcript);
    }
  }

  async function reviewDebate(
    delivery: PresentationResult | null = deliveryResult,
    pendingDelivery?: Promise<PresentationResult | null>,
    closingTranscript?: Promise<string | null>,
  ) {
    if (analysisLoading || reviewInFlightRef.current || learnerTurns.length === 0) return;
    reviewAbortRef.current?.abort();
    setScoringStopped(false);
    const controller = new AbortController();
    reviewAbortRef.current = controller;
    reviewStartedRef.current = Date.now();
    setReviewElapsed(0);
    reviewInFlightRef.current = true;
    setAnalysisLoading(true);
    setAnalysisComplete(false);
    setAnalysisError("");
    setAnalysisSaved(false);
    setAnalysis(null);
    setJudge(null);
    setVerdictRank(null);
    setVerdictRankLoading(false);
    setJudgeError("");
    try {
      // The closing words only need speech recognition, not delivery coaching.
      // Waiting for them here means the transcript is analyzed once, with the
      // closing included, instead of running a second full analysis later.
      let closing = delivery?.transcript.trim() ?? "";
      if (closingTranscript) {
        closing = ((await closingTranscript) ?? closing).trim();
        if (controller.signal.aborted) return;
      }
      // Score as soon as the score-ready review streams in (ratings +
      // fallacies merged), instead of waiting for the counterpoints branch
      // and the archive save. The complete report still lands below and
      // replaces this one in the UI; the judge does not read counterpoints.
      let scoringStarted = false;
      const scoreScoredReport = (scoredReport: AnalysisReport) => {
        if (scoringStarted || !scoredReport.ratings || controller.signal.aborted) return;
        scoringStarted = true;
        analysisClosingRef.current = closing;
        void (async () => {
          let finalDelivery = delivery;
          if (pendingDelivery) {
            finalDelivery = await pendingDelivery;
            if (controller.signal.aborted) return;
          }
          if (controller.signal.aborted) return;
          void runJudge(scoredReport, finalDelivery);
        })();
      };
      const report = await streamAnalysis({
        topic: activeTopic,
        learner_position: position,
        persona,
        difficulty,
        model: loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY).model,
      }, messages, session?.access_token, (partial) => {
        if (!controller.signal.aborted) setAnalysis(partial);
      }, controller.signal, closing || undefined, (scored) => {
        scoreScoredReport(scored);
      });
      if (controller.signal.aborted) return;
      analysisClosingRef.current = closing;
      setAnalysis(report);
      setAnalysisComplete(true);
      let reviewSaved = false;
      if (recordId) {
        try {
          await saveDebateAnalysis(recordId, report);
          if (controller.signal.aborted) return;
          reviewSaved = true;
          setAnalysisSaved(true);
        } catch {
          setAnalysisError("The review is ready, but could not be saved to your learner archive.");
        }
      }
      if (controller.signal.aborted) return;
      // Fallback for a stream that never fired the score-ready callback.
      if (report.ratings) scoreScoredReport(report);
      if (user && recordId && reviewSaved) {
        void updatePlanFromSavedWork();
      } else if (user && recordId) {
        setPlanUpdateStatus("failed");
        setPlanUpdateError("The review could not be saved, so the practice plan was not updated.");
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setAnalysisError(error instanceof Error ? error.message : "The coach could not review this transcript.");
    } finally {
      if (reviewAbortRef.current === controller) reviewAbortRef.current = null;
      reviewInFlightRef.current = false;
      setAnalysisLoading(false);
    }
  }

  /** Stop the score run. The transcript is saved; only the running pass ends. */
  function stopScoring() {
    setScoringStopped(true);
    if (reviewInFlightRef.current) {
      reviewAbortRef.current?.abort();
      setAnalysisError("");
      setAnalysisLoading(false);
    }
    if (deliveryInFlightRef.current) {
      deliveryAbortRef.current?.abort();
      setDeliveryError("");
      setDeliveryLoading(false);
    }
    if (judgeLoading) {
      // The score request has no abort path, so ignore whatever it returns.
      judgeSeqRef.current += 1;
      setJudgeLoading(false);
      setVerdictRankLoading(false);
    }
  }

  function resumeScoring() {
    setScoringStopped(false);
    if (closingTakeRef.current && !deliveryResult) {
      const review = startDeliveryReview(closingTakeRef.current);
      if (analysis?.ratings && analysisComplete) {
        void review.result.then((delivery) => void runJudge(analysis, delivery));
      } else {
        void reviewDebate(null, review.result, review.transcript);
      }
      return;
    }
    if (analysis?.ratings && analysisComplete) void runJudge(analysis, deliveryResult);
    else void reviewDebate();
  }

  async function runJudge(report: AnalysisReport | null, delivery: PresentationResult | null, debateTurns = messages, targetRecordId = recordId) {
    if (!report?.ratings) return;
    const sequence = ++judgeSeqRef.current;
    setJudgeLoading(true);
    setJudgeError("");
    setScoringStopped(false);
    // Keep any existing verdict on screen while a re-score runs; the rank
    // (which depends on the scored dimension count) is refreshed below.
    if (targetRecordId) {
      setVerdictRank(null);
      setVerdictRankLoading(true);
    }
    try {
      let scoredReport = report;
      const closing = delivery?.transcript.trim() ?? "";
      // The auto-review already analyzed the closing words in its one pass.
      // Re-analyze only when this delivery's transcript was not part of the
      // report already, such as a take added later or a retake.
      if (closing && closing !== analysisClosingRef.current) {
        scoredReport = await analyzeDebate({
          topic: activeTopic,
          learner_position: position,
          persona,
          difficulty,
          model: loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY).model,
        }, debateTurns, session?.access_token, closing);
        // A stopped run must not write its late result over the paused page.
        if (sequence !== judgeSeqRef.current) return;
        analysisClosingRef.current = closing;
        setAnalysis(scoredReport);
        setAnalysisComplete(true);
        if (targetRecordId) {
          try {
            await saveDebateAnalysis(targetRecordId, scoredReport);
            setAnalysisSaved(true);
          } catch {
            setAnalysisError("The closing take was scored, but the updated review could not be saved to your archive.");
          }
        }
      }
      const verdict = await requestJudge(
        scoredReport,
        delivery,
        debateTurns,
        activeTopic,
        position,
        session?.access_token,
        loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY).model,
      );
      if (sequence !== judgeSeqRef.current) return;
      setJudge(verdict);
      if (targetRecordId) {
        let verdictSaved = false;
        setVerdictRankLoading(true);
        try {
          await saveDebateVerdict(targetRecordId, verdict);
          verdictSaved = true;
        } catch {
          setJudgeError("The score is ready, but could not be saved to your archive. Try scoring it again.");
        }
        if (verdictSaved) {
          try {
            const rank = await loadDebateVerdictRank(targetRecordId);
            if (sequence === judgeSeqRef.current) setVerdictRank(rank);
          } catch {
            if (sequence === judgeSeqRef.current) setVerdictRank(null);
          }
        }
        if (sequence === judgeSeqRef.current) setVerdictRankLoading(false);
      }
    } catch (error) {
      if (sequence !== judgeSeqRef.current) return;
      setJudgeError(error instanceof Error ? error.message : "The judge could not score this rehearsal. Try again.");
    } finally {
      if (sequence === judgeSeqRef.current) {
        setJudgeLoading(false);
        setVerdictRankLoading(false);
      }
    }
  }

  function openArchivedVerdict(record: DebateRecord, turns: DebateRecordTurn[], report: AnalysisReport | null, savedVerdict: JudgeVerdict | null, delivery: PresentationResult | null) {
    deliveryAbortRef.current?.abort();
    const debateTurns: DebateMessage[] = turns.map((turn) => ({
      id: turn.id,
      speaker: turn.speaker,
      content: turn.content,
      kind: turn.kind,
      challengeDepth: turn.challenge_depth ?? undefined,
      challengeTarget: turn.challenge_target ?? undefined,
    }));
    applyRecentMotion(record.topic);
    setPosition(record.learner_position);
    setPersona(record.persona);
    setDifficulty(record.difficulty);
    setDuration(record.duration_minutes);
    setSecondsLeft(record.duration_minutes * 60);
    setMessages(debateTurns);
    setRecordId(record.id);
    setStartedAt(new Date(record.started_at).getTime());
    setAnalysis(report);
    setAnalysisComplete(Boolean(report));
    setAnalysisSaved(Boolean(report));
    setAnalysisLoading(false);
    setAnalysisError("");
    setJudge(savedVerdict);
    setVerdictRank(null);
    setVerdictRankLoading(Boolean(savedVerdict));
    if (savedVerdict) {
      void loadDebateVerdictRank(record.id)
        .then(setVerdictRank)
        .catch(() => setVerdictRank(null))
        .finally(() => setVerdictRankLoading(false));
    }
    setJudgeLoading(false);
    setJudgeError("");
    setPlanUpdateStatus("idle");
    setPlanUpdateError("");
    setVoiceRoundOver(false);
    setClosingGate(false);
    setScoringStopped(false);
    setDeliveryResult(delivery);
    setDeliveryLoading(false);
    setDeliveryError("");
    closingTakeRef.current = null;
    // A saved verdict was already scored from this archived report and its
    // delivery, so re-scoring does not need another argument pass. Without a
    // saved verdict the report's closing coverage is unknown.
    analysisClosingRef.current = savedVerdict
      ? (delivery?.transcript.trim() ?? "")
      : null;
    setPendingArchiveVerdict({ record, turns: debateTurns, analysis: report, verdict: savedVerdict, delivery });
    setVerdictFromArchive(true);
    setView("verdict");
  }

  useEffect(() => {
    if (!pendingArchiveVerdict || view !== "verdict") return;
    const pending = pendingArchiveVerdict;
    setPendingArchiveVerdict(null);
    if (pending.analysis) {
      if (!pending.verdict && pending.analysis.ratings) {
        void runJudge(pending.analysis, pending.delivery, pending.turns, pending.record.id);
      }
    } else if (pending.turns.some((turn) => turn.speaker === "learner")) {
      void reviewDebate(
        pending.delivery,
        undefined,
        pending.delivery ? Promise.resolve(pending.delivery.transcript) : undefined,
      );
    }
  }, [pendingArchiveVerdict, view]);

  function clearSnapshot() {
    try {
      window.sessionStorage.removeItem(SNAPSHOT_KEY);
    } catch {
      /* Nothing to clear. */
    }
    setSavedSnapshot(null);
  }

  function requestEndSession() {
    if (learnerTurns.length === 0 || confirmEnd) {
      setConfirmEnd(false);
      finishSession();
      return;
    }
    setConfirmEnd(true);
  }

  function finishSession(options?: { closingHandled?: boolean; take?: DeliveryTake | null }) {
    // A spoken round ends inside the voice room, not by dropping the learner
    // back into the typed arena: the room offers the closing take itself.
    const askInRoom = Boolean(voiceOpen) && !options?.closingHandled && learnerTurns.length > 0;
    // The round ends once, here, before the closing take is offered. The
    // closing take is a review of the round, not part of it, so its own
    // recording time must not be billed to the debate.
    if (roundEndedAtRef.current === 0) {
      roundEndedAtRef.current = Date.now();
      setRoundElapsedSeconds(Math.max(0, duration * 60 - secondsLeft));
    }
    abortRef.current?.abort();
    reviewAbortRef.current?.abort();
    deliveryAbortRef.current?.abort();
    setStreaming(false);
    setConfirmEnd(false);
    setGraceTurn(false);
    graceOfferedRef.current = false;
    setChallengeDone(false);
    setShowJumpToLatest(false);
    lastTurnRef.current = null;
    pendingResumeRef.current = null;
    clearSnapshot();
    if (recordId) {
      void finishDebateRecord(recordId, roundEndedAtRef.current || Date.now()).catch(() => {
        setRecordNotice("The transcript is saved, but the rehearsal could not be marked complete. It will remain in your archive.");
      });
    }
    if (askInRoom) {
      setVoiceRoundOver(true);
      return;
    }
    setVoiceRoundOver(false);
    setVoiceOpen(false);
    arenaLiveRef.current = false;
    historyIntentRef.current = "replace";
    setView("verdict");
    if (options?.closingHandled) {
      // The room already asked for the take; go straight to the scorecard and
      // review the take with the transcript.
      setClosingGate(false);
      startVerdictReview(options.take ?? null);
      return;
    }
    // Ask for the closing take before the scorecard is written: it is the only
    // input that scores Delivery, so both outcomes belong on one screen.
    if (user && learnerTurns.length > 0) {
      setScoringStopped(false);
      setClosingGate(true);
      return;
    }
    if (user && recordId && learnerTurns.length > 0) void reviewDebate();
  }

  function finishVoiceRound(take: DeliveryTake | null) {
    setVoiceOpen(false);
    finishSession({ closingHandled: true, take });
  }

  function enterVerdictFromClosing(take: DeliveryTake | null) {
    setClosingGate(false);
    startVerdictReview(take);
  }

  async function submitArgument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const argument = draft.trim();
    if (!argument || streaming || (secondsLeft === 0 && !graceTurn)) return;
    const learnerMessage: DebateMessage = {
      id: crypto.randomUUID(),
      speaker: "learner",
      content: argument,
    };
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
    setChallengeDone(false);
    setMessages((current) => [...current, learnerMessage]);
    setDraft("");
    setChallengeError("");
    await requestOpponentReply(messages, argument);
    if (graceTurn) {
      // Let the render with the grace turn land before the verdict reads the
      // transcript, so the last point is part of the review.
      setGraceTurn(false);
    }
  }

  function challengeDepth(current: DebateMessage[] = messages) {
    let depth = 0;
    for (let i = current.length - 1; i >= 0; i--) {
      if (current[i].kind === "challenge") depth += 1;
      else break;
    }
    return depth;
  }

  async function requestFollowUp() {
    const latestLearner = [...messages].reverse().find((m) => m.speaker === "learner" && !m.pending);
    const depth = challengeDepth();
    if (challengeDone || challenging || streaming || !latestLearner || depth >= 2 || secondsLeft === 0) return;
    setChallenging(true);
    setChallengeError("");
    try {
      const options: DebateOptions = {
        topic: activeTopic,
        learner_position: position,
        persona,
        difficulty,
        preferences: learnerAim(),
        model: loadApplicationSettings(user?.id ?? PENDING_SETTINGS_KEY).model,
      };
      const result = await requestChallenge(options, messages, latestLearner.content, depth, session?.access_token);
      if (result.done || !result.follow_up) {
        setChallengeDone(true);
        setChallengeError("The coach has no further follow-ups on this turn. Make your next case.");
        return;
      }
      setMessages((current) => [...current, {
        id: crypto.randomUUID(),
        speaker: "opponent",
        content: result.follow_up as string,
        kind: "challenge",
        challengeDepth: result.depth,
        challengeTarget: result.target_sentence ?? undefined,
      }]);
    } catch (error) {
      setChallengeError(error instanceof Error ? error.message : "The coach could not ask a follow-up.");
    } finally {
      setChallenging(false);
    }
  }

  function resumeSnapshot(snapshot: ArenaSnapshot) {
    const remaining = Math.max(0, snapshot.secondsLeft - Math.floor((Date.now() - snapshot.savedAt) / 1000));
    const restored = snapshot.messages.filter(
      (message) => !message.pending && message.content.trim(),
    );
    if (remaining <= 0 || !restored.some((message) => message.speaker === "learner")) {
      clearSnapshot();
      return;
    }
    setTopicChoice(snapshot.topicChoice);
    setCustomTopic(snapshot.customTopic);
    setPosition(snapshot.position);
    setPersona(snapshot.persona);
    setDifficulty(snapshot.difficulty);
    setDuration(snapshot.duration);
    setSecondsLeft(remaining);
    setMessages(
      restored.map((message) => ({
        ...message,
        content: stripControlMarkers(message.content),
        pending: false,
      })),
    );
    const last = restored[restored.length - 1];
    pendingResumeRef.current = last.speaker === "learner" ? last.content : null;
    savedTurnIds.current = new Set(restored.map((message) => message.id));
    setDraft(snapshot.draft);
    setSessionId(snapshot.sessionId);
    setStartedAt(snapshot.startedAt);
    setRecordId(snapshot.recordId);
    setContinuation(snapshot.continuation ?? false);
    setContinuedHistoryCount(Math.min(snapshot.continuedHistoryCount ?? 0, restored.length));
    setStreaming(false);
    setCueVisible(false);
    setTurnError("");
    setChallengeError("");
    setChallengeDone(false);
    setShowJumpToLatest(false);
    setRecordNotice("");
    setSavedSnapshot(null);
    stickToBottomRef.current = true;
    arenaLiveRef.current = true;
    setView("arena");
  }

  function applyRecentMotion(title: string) {
    if (motionTitles.includes(title)) {
      setTopicChoice(title);
      setCustomTopic("");
    } else {
      setTopicChoice("");
      setCustomTopic(title);
    }
  }

  /** Return to the archive a verdict was opened from. */
  function returnToArchive() {
    setPendingArchiveVerdict(null);
    setVerdictFromArchive(false);
    setAccountFocusId(null);
    setAccountStartSection("archive");
    setView("account");
  }

  function returnHome() {
    pendingVoiceStartRef.current = null;
    setAuthPurpose(null);
    const snapshot = persistArenaSnapshot();
    abortRef.current?.abort();
    reviewAbortRef.current?.abort();
    setStreaming(false);
    setConfirmEnd(false);
    setGraceTurn(false);
    graceOfferedRef.current = false;
    lastTurnRef.current = null;
    pendingResumeRef.current = null;
    if (snapshot) setSavedSnapshot(snapshot);
    setTurnError("");
    setChallengeError("");
    setChallengeDone(false);
    setShowJumpToLatest(false);
    setAccountFocusId(null);
    setVerdictFromArchive(false);
    arenaLiveRef.current = false;
    historyIntentRef.current = "replace";
    setView(user ? "home" : "landing");
    setMessages([]);
    setSessionId(0);
    setRecordId(null);
    setContinuation(false);
    setContinuedHistoryCount(0);
    setRecordNotice("");
  }

  function openAccount() {
    if (authLoading) return;
    setAccountFocusId(null);
    if (user) setView("account");
    else openAuth("sign-in", "account");
  }

  function openSettings(section?: string) {
    if (!user) {
      openAuth("sign-in", "settings");
      return;
    }
    if (section) window.location.hash = `#${section}`;
    setView("settings");
  }

  function openDeliveryPractice() {
    if (!user) {
      openAuth("sign-up", "present");
      return;
    }
    // A delivery room visit starts fresh: the room is about one take at a time.
    setDeliveryRoomHasTake(false);
    setView("present");
  }

  async function handleSignOut() {
    await signOut();
    // Anything scoped to the learner leaves with them: the unfinished round in
    // this tab, the pending destination, and the round on screen. Signing out is
    // how a shared device gets handed over, so nothing personal may outlive it.
    clearSnapshot();
    rememberAuthDestination(null);
    pendingVoiceStartRef.current = null;
    setMessages([]);
    setDraft("");
    setRecordId(null);
    setAccountFocusId(null);
    routedForRef.current = null;
    setPrefsReady(false);
    setLearnerName(null);
    arenaLiveRef.current = false;
    setupSeededRef.current = false;
    historyIntentRef.current = "replace";
    setView("landing");
  }

  function completeOnboarding(result: OnboardingResult) {
    onboardingDoneRef.current = true;
    if (result.profile.display_name) setLearnerName(result.profile.display_name);
    const destination = authDestination;
    rememberAuthDestination(null);
    historyIntentRef.current = "replace";
    if (result.destination === "delivery") {
      setView("present");
      return;
    }
    // A destination from before the sheet — the landing CTA asks for setup —
    // is honoured once the sheet is done.
    if (destination && destination !== "setup" && destination !== "onboarding") {
      setView(destination);
      return;
    }
    // The onboarding answers just picked a room; open it ready to start rather
    // than sending the learner to a dashboard to find the same setup again.
    seedSetup("recommended");
  }

  function skipOnboarding() {
    onboardingDoneRef.current = true;
    const destination = authDestination;
    rememberAuthDestination(null);
    historyIntentRef.current = "replace";
    if (destination === "setup") {
      seedSetup("fresh");
      return;
    }
    if (destination && destination !== "onboarding") {
      setView(destination);
      return;
    }
    setView(user ? "home" : "landing");
  }

  async function continueSavedDebate(record: DebateRecord, turns: DebateRecordTurn[]) {
    if (startingSession) return;
    setStartingSession(true);
    abortRef.current?.abort();
    clearSnapshot();
    const restoredMessages: DebateMessage[] = turns.map((turn) => ({
      id: turn.id,
      speaker: turn.speaker,
      content: stripControlMarkers(turn.content),
      kind: turn.kind === "challenge" ? "challenge" : undefined,
      challengeDepth: turn.challenge_depth ?? undefined,
      challengeTarget: turn.challenge_target ?? undefined,
    }));
    setTopicChoice(motionTitles.includes(record.topic) ? record.topic : "");
    setCustomTopic(motionTitles.includes(record.topic) ? "" : record.topic);
    setPosition(record.learner_position);
    setPersona(record.persona);
    setDifficulty(record.difficulty);
    setDuration(record.duration_minutes);
    setSecondsLeft(record.duration_minutes * 60);
    setStartedAt(Date.now());
    setRoundElapsedSeconds(0);
    roundEndedAtRef.current = 0;
    setMessages(restoredMessages);
    setDraft("");
    setAnalysis(null);
    setAnalysisComplete(false);
    setAnalysisError("");
    setAnalysisSaved(false);
    setPlanUpdateStatus("idle");
    setPlanUpdateError("");
    setDeliveryResult(null);
    setDeliveryLoading(false);
    setDeliveryError("");
    closingTakeRef.current = null;
    setJudge(null);
    setVerdictRank(null);
    setVerdictRankLoading(false);
    setJudgeError("");
    setConfirmEnd(false);
    setStreaming(false);
    setCueVisible(false);
    setTurnError("");
    setChallengeError("");
    setChallengeDone(false);
    setShowJumpToLatest(false);
    lastTurnRef.current = null;
    pendingResumeRef.current = null;
    stickToBottomRef.current = true;
    setContinuation(true);
    setContinuedHistoryCount(restoredMessages.length);
    setRecordId(record.id);
    savedTurnIds.current = new Set(restoredMessages.map((message) => message.id));
    memoryRef.current = [];
    memoryLoadedRef.current = false;
    if (user && supabaseConfigured && loadApplicationSettings(user.id).usePracticeHistory) {
      try {
        memoryRef.current = await loadSessionDigests(12);
      } catch {
        memoryRef.current = [];
      }
      memoryLoadedRef.current = true;
    }
    let notice = "";
    try {
      await resumeDebateRecord(record.id);
    } catch {
      notice = "The conversation is loaded, but its archive status could not be updated.";
    }
    try {
      // The earlier review is marked, not deleted: the learner can still read
      // it while the round is open, and the archive says plainly that it
      // covers the earlier turns.
      await supersedeDebateAnalysis(record.id);
    } catch {
      notice = "The conversation is loaded, but its earlier case review could not be marked as out of date. Review again when you finish.";
    }
    setRecordNotice(notice);
    setSessionId((current) => current + 1);
    setView("arena");
    setStartingSession(false);
  }

  const modelOffline = modelStatus.status === "model_unavailable";
  // The health check runs when the room opens. Until it answers, the send
  // button waits rather than letting the learner discover an offline model
  // after a 30-second failed turn. A check that could not reach the API is
  // not the same as a model that is missing, so the wait ends either way.
  const modelUnchecked = modelStatus.status === "unknown" && !modelChecked;

  if (requiresAccount(view) && (authLoading || !user)) {
    // The guard is about to open the sign-in form for this link. Showing the
    // marketing page first would look as if the link had been ignored.
    return (
      <div className="protected-route-loading" role="status">
        {authLoading ? "Checking your sign-in…" : "Opening sign-in…"}
      </div>
    );
  }

  return (
    <div className={`app-shell ${view === "setup" ? "app-shell-setup" : ""} ${view === "arena" || view === "verdict" || view === "present" ? "app-shell-room" : ""}`}>
      {view !== "arena" && view !== "verdict" && view !== "onboarding" && view !== "landing" && view !== "auth" && (
        theme === "new" ? (
          <PracticeHeader
            active={view === "settings" ? "settings" : view === "present" ? "delivery" : view === "account" ? (accountStartSection === "plan" ? "plan" : "analysis") : "debate"}
            onHome={returnHome}
            onDebate={openPracticeDebate}
            onAnalysis={openAnalysis}
            onPlan={openPlan}
            onDelivery={openDeliveryPractice}
            onSettings={openSettings}
          />
        ) : (
          <Header
            onHome={returnHome}
            onStart={openPracticeDebate}
            onAccount={view === "account" ? returnHome : openAccount}
            onSettings={openSettings}
            accountLabel={view === "account" ? "Dashboard" : authLoading ? "…" : user ? (learnerName ? learnerName.split(/\s+/)[0] : "Learner space") : "Sign in"}
            showCta={view !== "setup"}
          />
        )
      )}

      <AnimatePresence mode="wait">
        {view === "auth" && (
          <motion.div key="auth" className="app-auth-view" {...pageMotion}>
            <Suspense fallback={<div className="inline-notice" role="status">Loading account access…</div>}>
              <AuthView
                purpose={authPurpose}
                initialMode={authMode}
                initialRecovering={authRecoveryFlow}
                initialLinkError={authLinkError}
                initialLinkKind={isRecoveryLinkFailure() ? "recovery" : "verification"}
                redirectTo={authDestination ? `${window.location.origin}/?next=${encodeURIComponent(authDestination)}` : window.location.origin}
                onRecoveryChange={setAuthRecoveryFlow}
                onBack={() => {
                  rememberAuthDestination(null);
                  pendingVoiceStartRef.current = null;
                  setAuthRecoveryFlow(false);
                  setAuthLinkError(null);
                  setAuthPurpose(null);
                  historyIntentRef.current = "replace";
                  setView("landing");
                }}
              />
            </Suspense>
          </motion.div>
        )}

        {view === "onboarding" && (
          <motion.div key="onboarding" className="app-onboarding-view" {...pageMotion}>
            <Suspense fallback={<div className="inline-notice" role="status">Setting up your room…</div>}>
              {authLoading
                ? <div className="inline-notice" role="status">Checking your sign-in…</div>
                : user
                  ? <OnboardingFlow userId={user.id} onComplete={completeOnboarding} onSkip={skipOnboarding} />
                  : null}
            </Suspense>
          </motion.div>
        )}

        {view === "home" && theme === "new" && (
          <motion.div key="home-new" className="app-shell-room" {...pageMotion}>
            <PracticeHome
              userId={user?.id ?? null}
              authLoading={authLoading}
              resume={savedSnapshot && savedSnapshot.messages.length > 0 ? {
                turns: savedSnapshot.messages.filter((message) => message.speaker === "learner").length,
                topic: savedSnapshot.customTopic.trim() || savedSnapshot.topicChoice,
                onResume: () => resumeSnapshot(savedSnapshot),
                onDiscard: clearSnapshot,
              } : null}
              onDebate={openPracticeDebate}
              onAnalysis={openAnalysis}
              onPlan={openPlan}
              onDelivery={openDeliveryPractice}
              onArchive={openAnalysis}
              onOpenRecord={(recordIdToOpen) => {
                setAccountFocusId(recordIdToOpen);
                setAccountStartSection("analysis");
                setView("account");
              }}
            />
          </motion.div>
        )}

        {view === "home" && theme === "classic" && (
          <motion.div key="home" className="app-shell-room" {...pageMotion}>
            <Suspense fallback={<div className="inline-notice" role="status">Loading your dashboard…</div>}>
              {authLoading
                ? <div className="inline-notice" role="status">Checking your sign-in…</div>
                : user
                  ? (
                    <DashboardView
                      userId={user.id}
                      accessToken={session?.access_token}
                      displayName={learnerName}
                      resume={savedSnapshot && savedSnapshot.messages.length > 0 ? {
                        turns: savedSnapshot.messages.filter((message) => message.speaker === "learner").length,
                        topic: savedSnapshot.customTopic.trim() || savedSnapshot.topicChoice,
                        onResume: () => resumeSnapshot(savedSnapshot),
                        onDiscard: clearSnapshot,
                      } : null}
                      onLaunch={(prefill) => startSession(prefill)}
                      onNavigate={(next) => {
                        if (next === "account") setAccountFocusId(null);
                        setView(next);
                      }}
                      onOpenRecord={(recordIdToOpen) => {
                        setAccountFocusId(recordIdToOpen);
                        setView("account");
                      }}
                    />
                  )
                  : null}
            </Suspense>
          </motion.div>
        )}

        {view === "settings" && (
          <motion.div key="settings" className="app-shell-room" {...pageMotion}>
            <Suspense fallback={<div className="inline-notice" role="status">Loading settings…</div>}>
              <SettingsView settings={appSettings} onChange={updateApplicationSettings} onSignOut={handleSignOut} />
            </Suspense>
          </motion.div>
        )}

        {view === "account" && (
          <motion.div key="account" className="app-shell-room" {...pageMotion}>
            <Suspense fallback={<div className="inline-notice" role="status">Loading your archive…</div>}>
              {authLoading
                ? <div className="inline-notice" role="status">Checking your sign-in…</div>
                : (
                  <AccountView
                    onStart={openPracticeDebate}
                    onDelivery={openDeliveryPractice}
                    onContinue={(record, turns) => void continueSavedDebate(record, turns)}
                    onViewVerdict={openArchivedVerdict}
                    onSignOut={handleSignOut}
                    focusRecordId={accountFocusId}
                    onFocusConsumed={() => setAccountFocusId(null)}
                    theme={theme}
                    initialSection={accountStartSection === "plan" ? "plan" : accountStartSection === "archive" ? "archive" : "progress"}
                    onApplicationSettingsChange={updateApplicationSettings}
                    onOpenSettings={openSettings}
                    sectionRequest={accountSectionRequest}
                  />
                )}
            </Suspense>
          </motion.div>
        )}

        {view === "landing" && (
          <motion.div key="landing" {...pageMotion}>
            <PublicWelcome
              onSignIn={() => openAuth("sign-in")}
              onRegister={() => openAuth("sign-up")}
              onStart={() => openAuth("sign-up", "setup")}
              accountAvailable={supabaseConfigured}
            />
          </motion.div>
        )}

        {view === "setup" && (
          <motion.main key="setup" className="setup-page fixture-page" {...pageMotion}>
            <div className="setup-heading">
              <h1>{learnerName ? `Set up your debate, ${learnerName.split(/\s+/)[0]}.` : "Set up your debate."}</h1>
              <p>{learnerName ? "Chosen for your level. Adjust any detail before you step in." : "Choose a motion, side and opponent, then set the pace. Change anything before you begin."}</p>
              {setupMode !== "fresh" && (
                <div className={`setup-carry is-${setupMode}`} role="status">
                  <div className="setup-carry-copy">
                    <span>{setupMode === "focused" ? "FOCUSED ROUND" : setupMode === "rematch" ? "REMATCH" : "YOUR ROOM IS SET"}</span>
                    <p>
                      {setupMode === "focused"
                        ? setupFocus?.reason ?? "The round keeps your last motion and side."
                        : setupMode === "rematch"
                          ? "Same motion, side, opponent, and pressure as the round you just finished."
                          : "Built from your onboarding answers. Change any detail below before you start."}
                    </p>
                  </div>
                  <div className="setup-carry-terms" aria-label="Current room">
                    <b>{personaFor(persona).name}</b>
                    <small>{difficultyFor(difficulty).label} · {duration} min</small>
                  </div>
                  <button type="button" className="setup-carry-clear" onClick={clearSetupCarry}>
                    {setupMode === "focused" ? "Clear focus" : setupMode === "rematch" ? "Start fresh" : "Adjust from scratch"}
                  </button>
                </div>
              )}
              <nav className="fixture-steps" aria-label="Debate setup steps">
                {(["Motion", "Side", "Opponent", "Round"] as const).map((label, index) => {
                  const step = (index + 1) as 1 | 2 | 3 | 4;
                  // A step can be opened only once it has been reached: the
                  // motion has to exist before the side, the opponent, and the
                  // round length mean anything.
                  const reachable = step <= setupStep;
                  return (
                    <Fragment key={label}>
                      {index > 0 && <span className="fixture-connector" aria-hidden="true" />}
                      <button
                        type="button"
                        className={setupStep === step ? "current" : setupStep > step ? "complete" : "upcoming"}
                        aria-current={setupStep === step ? "step" : undefined}
                        aria-label={`Go to step ${index + 1}: ${label}`}
                        disabled={!reachable}
                        title={reachable ? undefined : "Finish the earlier steps first."}
                        onClick={() => {
                          setSetupStep(step);
                          window.scrollTo(0, 0);
                        }}
                      >
                        <i aria-hidden="true">{index + 1}</i>
                        <span>{label}</span>
                      </button>
                    </Fragment>
                  );
                })}
                <span className="fixture-step-count" aria-live="polite">STEP {setupStep} OF 4</span>
              </nav>
              {modelOffline && (
                <div className="inline-notice" role="status">
                  <span>Before you start: {modelStatus.hint ?? "The practice model is not running."} Nothing is wrong with your setup — the room simply cannot open a case yet.</span>
                  <button type="button" onClick={() => void checkModel()} disabled={modelChecking}>{modelChecking ? "Checking…" : "Check again"}</button>
                </div>
              )}
            </div>

            <div className={`setup-layout fixture-layout step-${setupStep}`}>
              {setupStep === 1 && <>
              <section className="setup-panel motion-panel">
                <div className="panel-heading"><span className="panel-count">1</span><div><h2>Your motion</h2><p>Pick a topic, or write your own.</p></div></div>
                {recentMotions.length > 0 && (
                  <div className="recent-motions">
                    <span>RECENT</span>
                    {recentMotions.map((recent) => (
                      <button key={recent} type="button" onClick={() => applyRecentMotion(recent)} title={recent}>
                        {recent.length > 48 ? `${recent.slice(0, 48)}…` : recent}
                      </button>
                    ))}
                  </div>
                )}
                <div className="topic-list" role="radiogroup" aria-label="Choose a motion">
                  {motionTitles.map((topic, index) => (
                    <button
                      key={topic}
                      role="radio"
                      aria-checked={topicChoice === topic && !customTopic}
                      className={`topic-option ${topicChoice === topic && !customTopic ? "selected" : ""}`}
                      onClick={() => { setTopicChoice(topic); setCustomTopic(""); }}
                    >
                      <span className="topic-number">{(index + 1).toString().padStart(2, "0")}</span><span>{topic}</span>
                      {topicChoice === topic && !customTopic ? <Check size={16} /> : <ArrowUpRight size={14} />}
                    </button>
                  ))}
                </div>
                <label className="custom-topic-label" htmlFor="custom-topic">OR WRITE YOUR OWN</label>
                <input
                  id="custom-topic"
                  className="custom-topic-input"
                  value={customTopic}
                  onChange={(event) => {
                    const value = event.target.value;
                    setCustomTopic(value);
                    if (value.trim()) setTopicChoice("");
                  }}
                  maxLength={240}
                  placeholder={sampleMotion}
                />
                {user && customTopic.trim().length >= 3 && (
                  <button className="bank-save-link" type="button" onClick={() => void saveMotionToBank()}>
                    Save this motion to my bank
                  </button>
                )}
                {bankNotice && <p className="setup-hint" role="status">{bankNotice}</p>}
              </section>
              </>}
              {setupStep === 2 && <section className="setup-panel motion-panel">
                <div className="panel-heading"><span className="panel-count">2</span><div><h2>Choose your side.</h2><p>Argue for or against the motion.</p></div></div>
                <div className="fixture-side-options" role="group" aria-label="Your side">
                  <button className={position === "for" ? "selected" : ""} aria-pressed={position === "for"} onClick={() => setPosition("for")}><b>For</b><span>Defend the motion and build the affirmative case.</span></button>
                  <button className={position === "against" ? "selected" : ""} aria-pressed={position === "against"} onClick={() => setPosition("against")}><b>Against</b><span>Challenge the motion and argue the opposition.</span></button>
                </div>
              </section>}
              {setupStep === 3 && <>
              <section className="setup-panel opponent-panel" id="setup-opponent">
                <div className="panel-heading"><span className="panel-count">3</span><div><h2>Your opponent</h2><p>Each one attacks a case differently.</p></div></div>
                <div className="persona-list" role="radiogroup" aria-label="Choose your opponent">
                  {personas.map((person) => (
                    <button
                      key={person.key}
                      role="radio"
                      aria-checked={persona === person.key}
                      className={`persona-option tone-${person.color} ${persona === person.key ? "selected" : ""}`}
                      onClick={() => setPersona(person.key)}
                    >
                      <span className="persona-sigil"><OpponentEmblem persona={person.key} label={`${person.name} emblem`} /></span>
                      <span className="persona-copy"><b>{person.name} <em>· {person.title}</em></b><small>{person.line}</small></span>
                      <span className="persona-radio">{persona === person.key && <i />}</span>
                    </button>
                  ))}
                </div>

              </section>
              </>}
              {setupStep === 4 && <section className="setup-panel opponent-panel round-panel">
                <div className="panel-heading"><span className="panel-count">4</span><div><h2>Set the round.</h2><p>Choose how hard and how long to practise.</p></div></div>
                <div className="setting-block">
                  <div className="setting-line"><span className="setting-label">DIFFICULTY</span></div>
                  <div className="difficulty-options" role="radiogroup" aria-label="Rehearsal pressure">
                    {difficultyOptions.map((option, index) => (
                      <button
                        role="radio"
                        aria-checked={difficulty === option.value}
                        title={option.label}
                        className={difficulty === option.value ? "selected" : ""} key={option.value} onClick={() => setDifficulty(option.value)}>
                        <span>0{index + 1}</span><b>{option.label}</b><small>{option.detail}</small>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="setting-block duration-setting">
                  <div className="setting-line"><span className="setting-label">LENGTH</span><span className="setting-value"><Clock3 size={14} /> {duration} MIN</span></div>
                  <input type="range" min="2" max="10" step="1" value={duration} onChange={(event) => setDuration(Number(event.target.value))} aria-label="Debate duration in minutes" />
                  <div className="range-labels"><span>2 MIN</span><span>10 MIN</span></div>
                </div>
              </section>}
              <aside className="fixture-summary" aria-label="Your match summary"><h2>Your match</h2><dl><div><dt>Side</dt><dd>{position === "for" ? "For" : "Against"}</dd></div><div><dt>Opponent</dt><dd>{activePersona.name}</dd></div><div><dt>Pressure</dt><dd>{difficultyOptions.find((option) => option.value === difficulty)?.label}</dd></div><div><dt>Length</dt><dd>{duration} minutes</dd></div></dl></aside>
            </div>

            <div className="setup-bottom">
              {setupStep === 1 && <button className="fixture-back" type="button" onClick={returnHome}><ArrowLeft size={18} />Back</button>}
              {setupStep > 1 && <button className="fixture-back" type="button" onClick={() => { setSetupStep((step) => (step - 1) as 1 | 2 | 3 | 4); window.scrollTo(0, 0); }}><ArrowLeft size={18} />Back</button>}
              {setupStep < 4 && <button className="button button-dark setup-submit" type="button" disabled={setupStep === 1 && !activeTopic.trim()} onClick={() => { setSetupStep((step) => (step + 1) as 1 | 2 | 3 | 4); window.scrollTo(0, 0); }}>Continue <ArrowRight size={17} /></button>}
              {setupStep === 4 && <div className="setup-submit-actions">
                <button className="button button-light setup-submit setup-submit-voice" type="button" onClick={() => startSession(undefined, true)} disabled={!activeTopic.trim() || startingSession}>
                  {startingSession ? "Setting up..." : "Start with voice"} {!startingSession && <Mic size={16} />}
                </button>
                <button className="button button-dark setup-submit" type="button" onClick={() => startSession()} disabled={!activeTopic.trim() || startingSession}>
                  {startingSession ? "Setting up..." : "Start rehearsal"} {!startingSession && <ArrowRight size={17} />}
                </button>
              </div>}
            </div>
            {pendingStart && (
              <div className="setup-conflict" role="alertdialog" aria-labelledby="setup-conflict-title" aria-describedby="setup-conflict-text">
                <h2 id="setup-conflict-title">You have an unfinished round.</h2>
                <p id="setup-conflict-text">
                  {savedSnapshot
                    ? `${savedSnapshot.messages.filter((message) => message.speaker === "learner").length} of your turns on “${(savedSnapshot.customTopic.trim() || savedSnapshot.topicChoice).slice(0, 80)}” are still here.`
                    : "An unfinished round is still here."}{" "}
                  Starting a new one discards it.
                </p>
                <div className="setup-conflict-actions">
                  <button className="button button-dark" type="button" onClick={() => {
                    const pending = pendingStart;
                    setPendingStart(null);
                    if (savedSnapshot) resumeSnapshot(savedSnapshot);
                    else beginSession(pending?.prefill, pending?.openVoiceAfterStart);
                  }}>
                    Resume the unfinished round
                  </button>
                  <button className="button button-light" type="button" onClick={() => {
                    const pending = pendingStart;
                    setPendingStart(null);
                    clearSnapshot();
                    beginSession(pending?.prefill, pending?.openVoiceAfterStart);
                  }}>
                    Discard it and start this one
                  </button>
                  <button className="text-link" type="button" onClick={() => setPendingStart(null)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}
            {setupStep < 4 && <div className="fixture-next-cue"><span>NEXT</span><b>{["", "Choose your side.", "Meet your opponent.", "Set the round."][setupStep]}</b><small>{["", "Argue for or against the motion.", "Choose the voice that will challenge your case.", "Set the pressure and length of your rehearsal."][setupStep]}</small></div>}
            {!activeTopic.trim() && (
              <p className="setup-hint" role="status">Choose a motion above, or write your own, to begin.</p>
            )}
          </motion.main>
        )}

        {view === "arena" && (
          <motion.main key="arena" className="arena-page" {...pageMotion}>
            <header className="arena-header">
              <button className="arena-brand" onClick={returnHome} aria-label="Return home"><span className="brand-mark"><BookOpenText size={16} /></span><span>VERDICT<span className="brand-period">.</span></span></button>
              <div className="arena-session"><span>{continuation ? "CONTINUED REHEARSAL" : "LIVE REHEARSAL"}</span><i /> <span>ACT / {String(sessionId).slice(-4).padStart(4, "0")}</span></div>
              <div className="arena-header-actions"><button className="voice-open-button" onClick={() => setVoiceOpen(true)} disabled={streaming} title={streaming ? "Wait for the reply to finish, then open voice." : "Open voice debate"} aria-label="Open voice debate" aria-haspopup="dialog"><Mic size={14} /> Voice</button><button className="pause-button" type="button" onClick={returnHome} title="Save this round and return home. Resume it from your dashboard.">Save &amp; leave</button><button className={`end-button${confirmEnd ? " armed" : ""}`} onClick={requestEndSession}>{confirmEnd ? "Tap again to finish" : "Finish & review"} <X size={15} /></button></div>
            </header>

            {voiceOpen && (
              <VoiceRoomBoundary onClose={() => setVoiceOpen(false)}>
                <Suspense fallback={<div className="inline-notice" role="status">Opening the voice room…</div>}>
                  <VoiceRoom
                    topic={activeTopic}
                    position={position}
                    persona={persona}
                    difficulty={difficulty}
                    preferences={learnerAim()}
                    model={appSettings.model}
                    adaptiveTactics={appSettings.adaptiveTactics}
                    replyLength={appSettings.replyLength}
                    streamReplies={streamReplies}
                    streamRepliesDefault={appSettings.streamReplies}
                    onStreamRepliesChange={setStreamReplies}
                    onRememberStreamReplies={() => rememberStreamReplies(streamReplies)}
                    onTypeInstead={() => {
                      setVoiceOpen(false);
                      window.setTimeout(() => composerRef.current?.focus(), 80);
                    }}
                    accessToken={session?.access_token}
                    history={messages
                      .filter((message) => !message.pending && message.content.trim())
                      .slice(-200)
                      .map(({ speaker, content }) => ({ speaker, content }))}
                    onTurn={(speaker, content) =>
                      setMessages((current) => [...current, { id: crypto.randomUUID(), speaker, content }])
                    }
                    secondsLeft={secondsLeft}
                    roundSeconds={duration * 60}
                    roundOver={voiceRoundOver}
                    onFinishRound={finishVoiceRound}
                    onClose={() => {
                      setVoiceOpen(false);
                      setVoiceRoundOver(false);
                    }}
                    onSignIn={() => {
                      setVoiceOpen(false);
                      routedForRef.current = null;
                      pendingVoiceStartRef.current = "resume";
                      setAuthPurpose("voice");
                      setView("auth");
                    }}
                  />
                </Suspense>
              </VoiceRoomBoundary>
            )}

            <div className="arena-statusbar" role="status" aria-label="Session status">
              <span className="statusbar-motion">{activeTopic}</span>
              <span className="statusbar-side">{position === "for" ? "FOR" : "AGAINST"}</span>
              <span className="statusbar-turn">TURN {Math.max(1, learnerTurns.length).toString().padStart(2, "0")}</span>
              <span className={`statusbar-clock ${secondsLeft < 60 ? "clock-urgent" : ""}`}><i aria-hidden="true" />{formatTime(secondsLeft)}</span>
            </div>

            {continuation && <div className="continuation-banner" role="status"><b>CONTINUATION</b><span>Earlier turns are loaded below. This round has a fresh clock, and new turns will join the same archive.</span></div>}

            <div className="arena-casebar">
              <div>
                <span className="casebar-label">MOTION</span><h1>{activeTopic}</h1>
                {(streaming || challenging) && <p className="casebar-pause">Clock paused while your opponent works</p>}
              </div>
              <div className={`arena-clock ${secondsLeft < 60 ? "clock-urgent" : ""}`}><TimerReset size={17} /><span>{formatTime(secondsLeft)}</span>{secondsLeft < 60 && secondsLeft > 0 && <span className="clock-warning">Final minute</span>}</div>
            </div>

            <div className="arena-grid">
              <aside className="arena-identity">
                <div className="identity-card">
                  <div className={`identity-portrait tone-${activePersona.color}`}>
                    <span className="portrait-shape"><OpponentEmblem persona={persona} label={`${activePersona.name} emblem`} /></span>
                  </div>
                  <div className="identity-copy"><span>ACROSS THE TABLE</span><h2>{activePersona.name}</h2><p>{activePersona.line}</p></div>
                  <div className="identity-trait"><span>DEBATE STYLE</span><b>{persona === "skeptic" ? "EVIDENCE FIRST" : persona === "strategist" ? "LONG GAME" : "WIDER LENS"}</b></div>
                </div>
                <div className="arena-side-note"><span>YOUR SIDE</span><b>{position === "for" ? "FOR" : "AGAINST"}</b><p>Stay with your case. Change your mind only when an argument earns it.</p></div>
                <div className="arena-tip"><Swords size={14} /><p>One claim at a time, with a reason attached. Your opponent answers the point you just made.</p></div>
              </aside>

              <section className="transcript-panel" role="region" aria-label="Live debate transcript">
                {/* One announcement per finished turn, never per fragment. */}
                <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
                <div className="transcript-heading"><div><h2>The debate</h2>{continuation && <p>Earlier turns from your archive are part of this conversation.</p>}</div><div className="transcript-heading-actions"><button type="button" className={`stream-toggle${streamReplies ? " is-on" : ""}`} aria-pressed={streamReplies} onClick={() => setStreamReplies((value) => !value)} title="This session only: reveal the reply progressively once it has been checked. Turn off to wait for the full, checked reply.">{streamReplies ? "Reveal reply" : "Full reply"}</button>{streamReplies !== appSettings.streamReplies && <button type="button" className="stream-save" onClick={() => rememberStreamReplies(streamReplies)} title="Save this as your default for future rounds">Remember</button>}<span className="round-counter"><span>TURN</span> {Math.max(1, learnerTurns.length).toString().padStart(2, "0")}</span></div></div>
                <AnimatePresence initial={false}>
                  {cueVisible && (
                    <motion.div
                      key={cueSequence}
                      className="scene-transition"
                      role="status"
                      initial={{ opacity: 0, clipPath: "inset(0 100% 0 0)" }}
                      animate={{ opacity: 1, clipPath: "inset(0 0 0 0)" }}
                      exit={{ opacity: 0, y: -5 }}
                      transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
                    >
                      <span aria-hidden="true">RESPONSE {cueSequence.toString().padStart(2, "0")}</span>
                      <strong aria-hidden="true">{activePersona.name} is answering</strong>
                      <i aria-hidden="true">WRITING A REPLY</i>
                    </motion.div>
                  )}
                </AnimatePresence>
                {modelOffline && (
                  <div className="inline-notice" role="status">
                    <span>The practice model is not running, so your opponent cannot reply. {modelStatus.hint}</span>
                    <button type="button" onClick={() => void checkModel()} disabled={modelChecking}>{modelChecking ? "Checking…" : "Check again"}</button>
                  </div>
                )}
                {turnError && (
                  <div className="inline-notice" role="alert">
                    <span>{turnError}</span>
                    {authExpired && (
                      <button type="button" onClick={() => void reauthenticate()}>Sign in again</button>
                    )}
                    {lastTurnRef.current && !streaming && (
                      <button type="button" onClick={retryLastTurn}>Retry turn</button>
                    )}
                  </div>
                )}
                {recordNotice && <div className="inline-notice" role="status">{recordNotice}</div>}
                <div
                  ref={transcriptRef}
                  onScroll={handleTranscriptScroll}
                  className="transcript-scroll"
                  role="log"
                  // The transcript itself is browsed, not announced: a live
                  // region here would read every streamed fragment aloud.
                  // The announcement below speaks once per committed turn.
                  aria-live="off"
                  aria-busy={streaming || challenging}
                >
                  {messages.length === 0 && (
                    <div className="empty-transcript"><span className="empty-marker"><EmptyCueArt label={modelOffline ? "Waiting for the model" : position === "against" ? "Opponent preparing an opening statement" : "Your opening statement"} /></span><p>{modelOffline ? "The model is not running, so there is no opening statement yet. Start it using the message above, then retry the turn." : position === "against" ? "Your opponent opens from the For side. You will respond when they finish." : "You open from the For side. Make your opening case when you’re ready."}</p></div>
                  )}
                  {messages.map((message, index) => (
                    <motion.article
                      key={message.id}
                      className={`message-card ${message.speaker === "learner" ? "message-learner" : "message-opponent"} ${message.kind === "challenge" ? "message-challenge" : ""} ${continuation && index < continuedHistoryCount ? "message-history" : ""}`}
                      {...messageMotion}
                    >
                      <div className="message-meta">
                        <span className={`message-speaker ${message.speaker}`}>
                          {message.speaker === "opponent" && (
                            <span className={`message-emblem tone-${activePersona.color}`} aria-hidden="true">
                              <OpponentEmblem persona={persona} label={`${activePersona.name} emblem`} />
                            </span>
                          )}
                          {message.kind === "challenge"
                            ? `FOLLOW-UP ${message.challengeDepth ?? 1} OF 2`
                            : message.speaker === "learner" ? "YOUR CASE" : activePersona.name.toUpperCase()}
                        </span>
                        <span>TURN {turnNumberFor(messages, index).toString().padStart(2, "0")}</span>
                        {continuation && index === 0 && <span className="history-marker">{continuedHistoryCount > 0 ? "SAVED TRANSCRIPT" : "NEW ROUND"}</span>}
                        {continuation && continuedHistoryCount > 0 && index === continuedHistoryCount && <span className="history-marker">NEW ROUND</span>}
                      </div>
                      {message.challengeTarget && <blockquote className="challenge-target">“{message.challengeTarget}”</blockquote>}
                      <div className="message-body"><MarkdownText text={message.content} />{message.pending && <span className="stream-cursor" />}</div>
                      {message.pending && !message.content && <div className="thinking-label"><LoaderCircle size={14} /> DRAFTING, THEN CHECKING</div>}
                      {message.diagnostics && (
                        <div className="message-diagnostics" title={diagnosticsTitle(message.diagnostics)}>
                          <span>{diagnosticsLabel(message.diagnostics)}</span>
                          <span>{message.diagnostics.reply_words} WORDS</span>
                          {message.diagnostics.tactic && <span>{message.diagnostics.tactic.replaceAll("_", " ").toUpperCase()}</span>}
                          {message.diagnostics.redirect_reason !== "guard" && (
                            <span>{diagnosticsTime(message.diagnostics.model_ms)} DRAFT + REVIEW</span>
                          )}
                          {message.diagnostics.context_turns > 0 && <span>{message.diagnostics.context_turns} TURNS IN CONTEXT</span>}
                          {message.diagnostics.summarized_turns > 0 && <span>{message.diagnostics.summarized_turns} EARLIER TURNS CONDENSED</span>}
                        </div>
                      )}
                    </motion.article>
                  ))}
                  {continuation && continuedHistoryCount === messages.length && <div className="history-boundary">NEW ROUND · CONTINUE BELOW</div>}
                  <div ref={bottomRef} />
                </div>
                {showJumpToLatest && (
                  <button type="button" className="jump-to-latest" onClick={jumpToLatest}>
                    <ArrowDownRight size={14} aria-hidden="true" /> Jump to newest
                  </button>
                )}
                {secondsLeft <= 60 && secondsLeft > 0 && !streaming && (
                  <div className="final-minute" role="status">
                    <span><Clock3 size={14} aria-hidden="true" /> Final minute — finish when your point is made.</span>
                    <button type="button" onClick={requestEndSession}>{confirmEnd ? "Tap again to finish" : "Finish & review"}</button>
                  </div>
                )}
                {graceTurn && secondsLeft === 0 && (
                  <div className="final-minute is-time-up" role="status">
                    <span><Clock3 size={14} aria-hidden="true" /> Time — send your final point, or review now.</span>
                    <button type="button" onClick={() => finishSession()}>Review now</button>
                  </div>
                )}
                <form className="argument-composer" onSubmit={(event) => void submitArgument(event)}>
                  <div className="composer-topline"><span><CornerDownLeft size={13} /> YOUR TURN</span><span>{draft.length} / 1000 · ENTER TO SEND</span></div>
                  <textarea
                    ref={composerRef}
                    value={draft}
                    onChange={(event) => setDraft(event.target.value.slice(0, 1000))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        event.currentTarget.closest("form")?.requestSubmit();
                      }
                    }}
                    placeholder={learnerTurns.length === 0 ? "State your opening case..." : "Answer the point. Make it count."}
                    aria-label="Your argument. Press Enter to send, Shift plus Enter for a new line."
                    rows={3}
                    disabled={streaming || (secondsLeft === 0 && !graceTurn)}
                  />
                  {challengeError && <div className="inline-notice" role="status">{challengeError}</div>}
                  {challengeHint && <p className="composer-hint" id="composer-challenge-hint" role="status">{challengeHint}</p>}
                  {modelOffline && <p className="composer-hint is-blocking" id="composer-model-hint" role="status">{modelStatus.hint ?? "The practice model is not running."} Nothing is lost — start the model, then make your case.</p>}
                  <div className="composer-bottom">
                    <span>One claim at a time — aim for 1–2 sentences. Enter sends · Shift + Enter adds a line.</span>
                    <button
                      className="challenge-button"
                      type="button"
                      onClick={() => void requestFollowUp()}
                      disabled={
                        challenging ||
                        streaming ||
                        learnerTurns.length === 0 ||
                        challengeDepth() >= 2 ||
                        challengeDone ||
                        secondsLeft === 0
                      }
                      // The reason a control is locked is visible text, and the
                      // button points at it so a screen reader reads it too.
                      aria-describedby={challengeHint ? "composer-challenge-hint" : undefined}
                      title={challengeHint ?? "Ask the coach to press your latest point"}
                    >
                      {challenging ? <LoaderCircle size={15} className="spin" /> : <Sparkles size={14} />}
                      <span>
                        {challengeDepth() >= 2
                          ? "Follow-ups done"
                          : challengeDone
                            ? "No follow-up here"
                            : learnerTurns.length === 0
                              ? "Make a case first"
                              : "Ask a follow-up"}
                      </span>
                    </button>
                    <button
                      className="send-button"
                      disabled={!draft.trim() || streaming || modelOffline || modelUnchecked || (secondsLeft === 0 && !graceTurn)}
                      type="submit"
                      aria-describedby={modelOffline ? "composer-model-hint" : undefined}
                    >
                      {streaming || modelUnchecked ? <LoaderCircle size={16} className="spin" /> : <Send size={15} />}
                      <span>{streaming ? "Drafting and reviewing" : modelOffline ? "Model offline" : modelUnchecked ? "Checking the model" : "Make your case"}</span>
                    </button>
                  </div>
                </form>
              </section>

              <aside className="room-notes">
                <div className={`room-opponent tone-${activePersona.color}`}>
                  <span className="room-opponent-mark" aria-hidden="true"><OpponentEmblem persona={persona} label={`${activePersona.name} emblem`} /></span>
                  <span className="room-opponent-copy"><b>{activePersona.name}</b><small>{activePersona.title}</small></span>
                </div>
                <div className="record-card"><div className="record-number">{learnerTurns.length.toString().padStart(2, "0")}</div><span>YOUR TURNS</span></div>
                <div className="record-card"><div className="record-number">{totalWords.toString().padStart(2, "0")}</div><span>YOUR WORDS</span></div>
              </aside>
            </div>
            <div className="arena-bottomline"><span>VERDICT / PRACTICE ROOM</span><span>AI RESPONSE / FINAL AFTER REVIEW</span><span>SESSION LENGTH {duration} MIN</span></div>
          </motion.main>
        )}

        {view === "verdict" && closingGate && (
          <motion.main key="closing-take" className="verdict-page closing-page" {...pageMotion}>
            <Suspense
              fallback={
                <div className="closing-loading" role="status">
                  <LoaderCircle className="spin" size={16} /> Preparing the closing take…
                </div>
              }
            >
              <ClosingTake
                topic={activeTopic}
                onContinue={enterVerdictFromClosing}
              />
            </Suspense>
          </motion.main>
        )}

        {view === "verdict" && !closingGate && (
          <motion.main key="verdict" className="verdict-page" {...pageMotion}>
            <header className={`verdict-header verdict-header-review${verdictComputing ? " is-computing" : ""}`}>
              <button className="arena-brand" type="button" onClick={returnHome} aria-label="Verdict home"><span className="brand-mark"><BookOpenText size={16} /></span><span>VERDICT<span className="brand-period">.</span></span></button>
              <span className="verdict-header-title">DEBATE REVIEW <i aria-hidden="true">—</i> {verdictComputing ? "IN PROGRESS" : "COMPLETED"}</span>
              {verdictFromArchive && (
                // A verdict opened from the archive must be able to go back to
                // it: today only the brand leaves, and the archive is the
                // learner's record of every round.
                <button className="verdict-back-to-archive" type="button" onClick={returnToArchive}>
                  <ArrowLeft size={15} aria-hidden="true" /> Back to archive
                </button>
              )}
            </header>
            <section className="verdict-content verdict-content-review">
              <div className="verdict-heading-row">
                <h1>YOUR REHEARSAL<br /><span>IS IN THE BOOK</span><i className="verdict-heading-period">.</i></h1>
                <span className="verdict-heading-note">{verdictComputing ? <>REVIEW<br />IN PROGRESS</> : <>COMPLETED DEBATE<br />REVIEW</>}</span>
              </div>
              <p className="verdict-summary"><b>Motion:</b> {activeTopic}<span className="verdict-summary-divider" aria-hidden="true" /> <b>Your side:</b> {position === "for" ? "For" : "Against"}<span className="verdict-summary-divider" aria-hidden="true" /> <b>Opponent:</b> {activePersona.name}</p>
              {verdictComputing && (
                <div className="verdict-context" role="status">
                  <span>REVIEWING THIS ROUND</span>
                  <p><b>{activeTopic}</b> · {position === "for" ? "For" : "Against"} · {activePersona.name} · {learnerTurns.length} {learnerTurns.length === 1 ? "turn" : "turns"}</p>
                  {lastLearnerMessage && <blockquote>“{lastLearnerMessage.content.slice(0, 180)}”</blockquote>}
                </div>
              )}
              <div className="verdict-stats">
                <div><span>OVERALL SCORE</span>{judge ? <b>{Math.round(judge.overall * 20)}<small> / 100</small></b> : verdictComputing ? <i className="verdict-stat-skeleton" aria-hidden="true" /> : <b>—</b>}</div>
                <div title={verdictRankTitle}><span>WEIGHTED RANK</span>{verdictRank ? <b aria-label={`${formatOrdinal(verdictRank.rank)} out of ${verdictRank.total} among the saved rounds that scored the same ${verdictRank.scored.length} dimensions`}>{formatOrdinal(verdictRank.rank)}<small> of {verdictRank.total}</small></b> : verdictRankLoading || verdictComputing ? <i className="verdict-stat-skeleton" aria-hidden="true" /> : <b>—</b>}{verdictRank && !verdictRank.full && <small className="verdict-rank-scope">{verdictRank.scored.length} of 5 dimensions</small>}</div>
                <div title="The round clock you watched. It pauses while the opponent answers, so it is your time in the room, not the review's."><span>TIME IN ROOM</span><b>{formatTime(roundElapsedSeconds || Math.max(0, Math.min(duration * 60 - secondsLeft, duration * 60)))}</b></div>
              </div>
              {verdictComputing && (
                <div className="scoring-run" role="status" aria-live="polite">
                  <span className="scoring-run-title">{analysisLoading && !analysisComplete ? "SCORING THE REVIEW" : deliveryLoading ? "REVIEWING THE CLOSING TAKE" : "WEIGHING THE FINAL SCORE"}</span>
                  <small>{analysisLoading && !analysisComplete ? `Reading your case · ${reviewElapsed}s` : deliveryLoading ? "Listening for pace, fillers, and pauses." : "Delivery and the weighted total."}</small>
                  <button type="button" onClick={stopScoring}>Stop scoring</button>
                </div>
              )}
              {!verdictComputing && scoringStopped && learnerTurns.length > 0 && (
                <div className="scoring-run is-stopped" role="status" aria-live="polite">
                  <span className="scoring-run-title">SCORING STOPPED</span>
                  <small>Your transcript is saved. Continue whenever you want the scorecard.</small>
                  <button type="button" onClick={resumeScoring}>Resume scoring</button>
                </div>
              )}
              {deliveryError && !verdictComputing && (
                <div className="analysis-error" role="alert">
                  <span>{deliveryError} The weighted score leaves Delivery out and rescales the other dimensions.</span>
                  {closingTakeRef.current && (
                    <button className="button button-light" type="button" onClick={retryDeliveryReview}>
                      Retry delivery review
                    </button>
                  )}
                </div>
              )}
              <section className="review-block verdict-review-block" aria-label="Argument review">
                {!analysis && !analysisLoading && <div className="review-head">
                  <h2>Review your argument</h2>
                  {!analysis && (
                    <button className="button button-dark" onClick={() => void reviewDebate()} disabled={analysisLoading || learnerTurns.length === 0}>
                      {analysisLoading ? <><LoaderCircle className="spin" size={15} /> Reading your case</> : <><Sparkles size={15} /> Start the review</>}
                    </button>
                  )}
                </div>}
                {!analysis && !analysisLoading && (
                  <p className="review-intro">
                    {learnerTurns.length === 0
                      ? "This rehearsal has no turns to review. Run a round with at least one argument to get scores."
                      : "Five scores for your argument, the counterpoints you missed, and one thing to fix next. It reads your words only — your voice is reviewed separately under Delivery."}
                  </p>
                )}
                {analysisLoading && !analysis && (
                  <div className="review-intro verdict-computing-status verdict-review-progress" role="status">
                    <span><LoaderCircle className="spin" size={14} /> Building your review. Scores and observations will appear as they’re ready. {reviewElapsed}s</span>
                  </div>
                )}
                {analysisLoading && !analysis && <VerdictLoadingPreview />}
                {analysisError && (
                  <div className="analysis-error" role="alert">
                    {analysisError}
                    {user && recordId && !analysisSaved && <button className="button button-light" type="button" onClick={() => void reviewDebate()} disabled={analysisLoading}>Retry review</button>}
                  </div>
                )}
                {user && recordId && planUpdateStatus !== "idle" && (
                  <div className={`plan-refresh-message is-${planUpdateStatus}`} role={planUpdateStatus === "failed" ? "alert" : "status"}>
                    {planUpdateStatus === "updating" && <><LoaderCircle className="spin" size={14} /> Refreshing your practice plan from this saved review…</>}
                    {planUpdateStatus === "updated" && <><Check size={14} /> Practice plan refreshed using the latest saved review and available history.</>}
                    {planUpdateStatus === "failed" && <>
                      <span>{planUpdateError}</span>
                      {analysisSaved
                        ? <button className="button button-light" type="button" onClick={() => void updatePlanFromSavedWork()} disabled={planUpdateInFlightRef.current}>Retry plan update</button>
                        : <button className="button button-light" type="button" onClick={() => void reviewDebate()} disabled={analysisLoading}>Retry review</button>}
                    </>}
                  </div>
                )}
                {(analysis?.gaps ?? []).length > 0 && (
                  <div className="inline-notice" role="status">
                    <span>Partial review — {analysis?.gaps.join(" ")} The finished sections are below; running it again may complete the rest.</span>
                    <button onClick={() => void reviewDebate()}>Retry review</button>
                  </div>
                )}
                {analysis?.truncated && (
                  <div className="inline-notice" role="status">
                    <span>This review scored your latest {analysis.reviewed_turns} of {analysis.total_turns} turns. Earlier turns are condensed context, not part of the score.</span>
                  </div>
                )}

                {analysis && !analysisComplete && analysisLoading && (
                  <div className="review-intro verdict-computing-status verdict-review-progress" role="status">
                    <span><LoaderCircle className="spin" size={14} /> {analysis.ratings ? "Rubric scores are ready." : "Your review is still building."} Finishing the remaining sections. {reviewElapsed}s</span>
                  </div>
                )}

                  {analysis && <>
                  {!judge && !judgeError && verdictComputing && analysisComplete && <p className="review-intro verdict-computing-status" role="status"><LoaderCircle className="spin" size={14} /> {deliveryLoading ? "Reviewing your closing take. The weighted total follows." : analysisComplete && analysisLoading ? "Updating your review and scorecard." : deliveryResult ? "Scoring your opening, replies, and closing take." : "Weighing the finished sections."}</p>}
                  {judgeError && (
                    <div className="analysis-error" role="alert">
                      {judgeError}
                      <button className="button button-light" type="button" onClick={() => void runJudge(analysis, deliveryResult)}>Score it again</button>
                    </div>
                  )}
                  <div className="verdict-review-columns">
                  {!judge && (verdictComputing ? <VerdictScoreSkeleton /> : scoringStopped ? <VerdictScorePaused /> : <VerdictScoreUnavailable />)}
                  {judge && (
                    <div className="score-summary">
                      <div className="score-figure">
                        <span>WEIGHTED SCORE</span>
                        <b>{Math.round(judge.overall * 20)}<small> / 100</small></b>
                        <p>{unavailableJudgeDimensions.length > 0
                          ? `Argument quality blends clarity, relevance, and persuasion. ${unavailableJudgeDimensions.join(" and ")} ${unavailableJudgeDimensions.length === 1 ? "is" : "are"} not scored yet; weights are rescaled to 100%.`
                          : "Argument quality blends clarity, relevance, and persuasion. Includes your closing take."}</p>
                        <p className="score-coverage">
                          Scored on {judge.dimensions.length} of {SCORE_DIMENSION_ORDER.length} dimensions{unavailableJudgeDimensions.length > 0 ? ` (${unavailableJudgeDimensions.join(" and ")} not scored)` : ""}.{" "}
                          {unavailableJudgeDimensions.length > 0
                            ? `This number is only comparable with rounds that scored the same ${judge.dimensions.length} dimensions, so it is ranked inside that group.`
                            : "This number is comparable with every full round in your archive."}
                        </p>
                      </div>
                      <div className="score-bars">
                        {SCORE_DIMENSION_ORDER.map((key) => {
                          const dim = judge.dimensions.find((dimension) => dimension.key === key);
                          return <div className={`score-bar${dim ? "" : " is-unrated"}`} key={key}>
                            <span>{SCORE_DIMENSION_LABELS[key]}</span>
                            {dim
                              ? <div className="score-track" role="img" aria-label={`${SCORE_DIMENSION_LABELS[key]} scores ${Math.round(dim.score * 20)} of 100`}><i style={{ width: `${Math.min(100, dim.score / 5 * 100)}%` }} /></div>
                              : <div className="score-track is-unrated" role="img" aria-label={`${SCORE_DIMENSION_LABELS[key]} not scored yet`} />}
                            <b>{dim ? Math.round(dim.score * 20) : "—"}</b>
                          </div>
                        })}
                      </div>
                    </div>
                  )}

                  {(analysis.strengths.length > 0 || analysis.next_steps.length > 0) && (
                    <div className="analysis-coaching-grid">
                      {analysis.strengths.length > 0 && (
                        <section className="analysis-coaching-card"><span>WHAT WORKED WELL</span>{analysis.strengths.map((item, index) => <p key={`${index}-${item}`}>{item}</p>)}</section>
                      )}
                      {analysis.next_steps.length > 0 && (
                        <section className="analysis-coaching-card is-next"><span>TOP AREAS TO IMPROVE</span>{analysis.next_steps.map((item, index) => <p key={`${index}-${item}`}>{item}</p>)}</section>
                      )}
                    </div>
                  )}
                  </div>

                  <details className="disclosure verdict-delivery-step" open={deliveryResult !== null}>
                    <summary className="verdict-delivery-summary">
                      <span className="verdict-delivery-copy">
                        <strong>Delivery review</strong>
                        <small>{deliveryLoading
                          ? "Reviewing your closing take before the final weighted score."
                          : deliveryResult
                            ? judgeLoading ? "Closing take reviewed. Updating your final weighted score…" : judgeError ? "Closing take reviewed. Retry scoring to refresh your final weighted score." : "Closing take reviewed. Your weighted score now includes delivery."
                            : "Record a closing take to score delivery and complete your final weighted score."}</small>
                      </span>
                      <span className="verdict-delivery-action">{deliveryLoading ? "REVIEWING" : deliveryResult ? judgeLoading ? "UPDATING" : judgeError ? "RETRY SCORE" : judge ? "FINAL SCORE READY" : "REVIEW TAKE" : "COMPLETE FINAL SCORE"}</span>
                    </summary>
                    <div className="delivery-body">
                      <p className="analysis-intro">Record or upload a closing take. Pace, fillers, and pauses are observable patterns with timestamps, not diagnoses. Your audio is discarded after the review unless you keep it.</p>
                      <Suspense fallback={<div className="inline-notice" role="status">Loading delivery review…</div>}>
                        <PresentationRoom key={`${recordId ?? "new"}-${deliveryResult ? "saved" : "empty"}`} topic={activeTopic} sessionId={recordId} compact model={appSettings.model} initialResult={deliveryResult} onResult={(next) => { setDeliveryError(""); setDeliveryResult(next); void runJudge(analysis, next); }} />
                      </Suspense>
                      <button className="text-link step-aside" type="button" onClick={openDeliveryPractice}>Or practice a take on its own <ArrowUpRight size={15} /></button>
                    </div>
                  </details>

                  {analysis.ratings && (
                    <details className="disclosure">
                      <summary>Argument scores</summary>
                      <div className="analysis-rubric">
                        {([
                          ["clarity", "Clarity"],
                          ["relevance", "Relevance"],
                          ["evidence_strength", "Evidence"],
                          ["logical_consistency", "Logic"],
                          ["persuasiveness", "Persuasion"],
                        ] as const).map(([key, label]) => (
                          <article className="analysis-rating" key={key}>
                            <span>{label}</span><b>{analysis.ratings?.[key]?.score ?? "–"}<small> / 5</small></b><p>{analysis.ratings?.[key]?.note}</p>
                          </article>
                        ))}
                      </div>
                    </details>
                  )}

                  {(analysisComplete || analysis.fallacies.length > 0) && (
                    <details className="disclosure">
                      <summary>Logic watch</summary>
                      <section className="analysis-fallacies">
                        {analysis.gaps.some((gap) => gap.startsWith("fallacies unavailable"))
                          ? <p>The fallacy check could not be completed.</p>
                          : analysis.fallacies.length === 0
                          ? <p>No clear examples of the listed fallacies appeared. Keep checking claims against their evidence.</p>
                          : analysis.fallacies.map((item, index) => <article key={`${item.label}-${index}`}><b>{item.label}</b><blockquote>“{item.quote}”</blockquote><p>{item.explanation}</p><small>TRY THIS: {item.revision}</small></article>)}
                      </section>
                    </details>
                  )}

                  {analysis.counterarguments.length > 0 && (
                    <details className="disclosure">
                      <summary>Counterpoints</summary>
                      <section className="analysis-counterpoints"><div className="counterpoint-grid">
                        {analysis.counterarguments.map((item) => <article key={item.kind}><span>{item.kind.toUpperCase()}</span><p>{item.response}</p><small>ASK: {item.question}</small></article>)}
                      </div></section>
                    </details>
                  )}

                  {judge && (
                    <details className="disclosure">
                      <summary>Score weights</summary>
                      <div className="judge-grid">
                        {judge.dimensions.map((dim) => (
                          <article key={dim.key} className="judge-card">
                            <span>{SCORE_DIMENSION_LABELS[dim.key]} · {dim.weight_pct}%</span>
                            <b>{dim.score.toFixed(1)}<small> / 5</small></b>
                            <p>{dim.note}</p>
                            {dim.citations.length > 0 && <small className="judge-cites">{dim.citations.map((cite) => `“${cite}”`).join(" · ")}</small>}
                          </article>
                        ))}
                      </div>
                      {judge.gaps.length > 0 && (
                        <div className="judge-gaps">
                          <div className="analysis-section-label">DISCLOSED GAPS / {judge.gaps.length.toString().padStart(2, "0")}</div>
                          {judge.gaps.map((gap) => <p key={gap}>{gap}</p>)}
                        </div>
                      )}
                    </details>
                  )}

                  <details className="disclosure">
                    <summary>Transcript</summary>
                    <div className="transcript-recap">
                      {messages.map((message) => (
                        <article key={message.id} className={`recap-turn ${message.speaker}`}>
                          <span>{message.speaker === "learner" ? "YOU" : activePersona.name.toUpperCase()}</span>
                          <div><MarkdownText text={message.content} compact /></div>
                        </article>
                      ))}
                    </div>
                  </details>

                  <p className="analysis-limit">Coaching estimate from an AI model, based only on this transcript. Scores are not objective measures — check each observation against what you meant to say.</p>
                </>}
              </section>
              <div className="verdict-note"><span>WHAT HAPPENS NEXT</span><p>Your lowest score shapes the recommended round below. Rematch keeps every term; a focused round keeps the motion and side and changes the pressure.</p></div>
              <div className="verdict-next">
                <span>RECOMMENDED NEXT</span>
                <h2>{nextPracticeFocus ? `Work on ${nextPracticeFocus.label}.` : "Run the round again with one change."}</h2>
                <p>{nextPracticeFocus?.reason ?? "This review did not have enough scored turns to name a focus. A rematch keeps the same room so you can test a different case."}</p>
                <div className="verdict-actions">
                  {nextPracticeFocus ? (
                    <button className="button button-dark" onClick={openFocusedRound}>Practice {nextPracticeFocus.label} <ArrowRight size={16} /></button>
                  ) : (
                    <button className="button button-dark" onClick={() => setView("setup")}>Run another rehearsal <ArrowRight size={16} /></button>
                  )}
                  <button className="button button-light" onClick={openRematch}>Rematch this round</button>
                  <button className="text-link" type="button" onClick={openPlan}>Revise my plan <ArrowRight size={15} /></button>
                  {!deliveryResult && <button className="text-link" type="button" onClick={openDeliveryPractice}>Practice delivery instead <ArrowUpRight size={15} /></button>}
                </div>
              </div>
            </section>
          </motion.main>
        )}

        {view === "present" && (
          <motion.main key="present" className="verdict-page" {...pageMotion}>
            <section className="verdict-content">
              <div className="verdict-overline"><span className="verdict-seal"><BookOpenText size={22} /></span><span>THE MIC IS YOURS.</span><span className="verdict-overline-context">DELIVERY ROOM / SOLO PRACTICE</span></div>
              <h1>Steady the<br /><span>next take.</span></h1>
              <p className="verdict-summary">Record or upload without a debate. Review pace, pauses, and tutor drills with timestamps. Audio is discarded after review.</p>
              <Suspense fallback={<div className="inline-notice" role="status">Loading delivery room…</div>}>
                <PresentationRoom
                  model={appSettings.model}
                  onTake={(take) => { if (take) setDeliveryRoomHasTake(true); }}
                  onResult={(next) => { if (next) setDeliveryRoomHasTake(true); }}
                />
              </Suspense>
              {/* After a take the room offers one next step only: another take.
                  The retake control lives in the result panel; sending the
                  learner to the arena or home from here is not an option. */}
              {!deliveryRoomHasTake && (
                <div className="verdict-actions">
                  <button className="button button-dark" onClick={openPracticeDebate}>Start a debate <ArrowRight size={16} /></button>
                  <button className="button button-light" onClick={returnHome}>Back home</button>
                </div>
              )}
            </section>
            <div className="verdict-footer"><span>VERDICT / DELIVERY ROOM</span><span>AI PRACTICE ROOM</span></div>
          </motion.main>
        )}
      </AnimatePresence>
    </div>
  );
}
