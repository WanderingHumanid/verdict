import { useRef, type CSSProperties, type ReactNode } from "react";
import { ArrowDownRight, ArrowLeft, ArrowRight, Check, Flag, Mic } from "lucide-react";
import { MarkdownText } from "../../components/Markdown";
import { OpponentEmblem } from "../../components/OpponentEmblem";
import type { AnalysisReport, DebateMessage, JudgeVerdict } from "../../services/debate-api";
import type { PresentationResult } from "../../services/presentation-api";
import type { PersonaKey } from "../debate-catalog";
import "./verdict-review.css";

const RUBRIC_ORDER = [
  "clarity",
  "relevance",
  "evidence_strength",
  "logical_consistency",
  "persuasiveness",
] as const;

const RUBRIC_LABELS: Record<(typeof RUBRIC_ORDER)[number], string> = {
  clarity: "Clarity",
  relevance: "Relevance",
  evidence_strength: "Evidence",
  logical_consistency: "Logic",
  persuasiveness: "Persuasion",
};

const DIMENSION_LABELS: Record<string, string> = {
  argument: "Argument quality",
  evidence: "Evidence & support",
  logical: "Logic",
  rebuttal: "Rebuttal",
  communication: "Delivery",
};

const DIMENSION_ORDER = ["argument", "evidence", "logical", "rebuttal", "communication"] as const;

const DIMENSION_SHORT: Record<string, string> = {
  argument: "Argument",
  evidence: "Evidence",
  logical: "Logic",
  rebuttal: "Rebuttal",
  communication: "Delivery",
};

function displayScore(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function scoreOutOfHundred(value: number) {
  return Math.round(value * 20);
}

function formatStamp(seconds: number) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60).toString().padStart(2, "0");
  const remainder = (total % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

function stripAskPrefix(question: string) {
  return question.replace(/^\s*ask\s*:\s*/i, "");
}

function CounterpointDeck({ items }: { items: { kind: string; response: string; question: string }[] }) {
  const trackRef = useRef<HTMLDivElement>(null);
  const move = (direction: number) => {
    trackRef.current?.scrollBy({ left: direction * 330, behavior: "smooth" });
  };
  return (
    <div className="vr-counterpoint-deck">
      <div className="vr-counterpoint-scroll" ref={trackRef}>
        <div className="vr-counterpoint-grid">
          {items.map((counterpoint, index) => (
            <article className="vr-counterpoint-card" key={`${counterpoint.kind}-${index}`}>
              <span className="vr-counterpoint-no" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span className="vr-counterpoint-kind">{counterpoint.kind}</span>
              <p className="vr-counterpoint-response">{counterpoint.response}</p>
              <div className="vr-counterpoint-ask">
                <span>Ask this</span>
                <p>{stripAskPrefix(counterpoint.question)}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
      <div className="vr-deck-actions">
        <button type="button" aria-label="Show earlier counterpoints" onClick={() => move(-1)}>
          <ArrowLeft size={14} aria-hidden="true" />
        </button>
        <span>Slide the deck</span>
        <button type="button" aria-label="Show more counterpoints" onClick={() => move(1)}>
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function scrollToSection(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
}

type SectionHeadProps = {
  index: string;
  deck: string;
  title: string;
  titleId: string;
  dark?: boolean;
  side?: ReactNode;
};

function SectionHead({ index, deck, title, titleId, dark = false, side }: SectionHeadProps) {
  return (
    <header className={`vr-head${dark ? " is-dark" : ""}`}>
      <span className="vr-head-index" aria-hidden="true">{index}</span>
      <div className="vr-head-copy">
        <h2 id={titleId}>{title}</h2>
        <p className="vr-head-deck">{deck}</p>
      </div>
      {side && <div className="vr-head-side">{side}</div>}
    </header>
  );
}

type StatBlockProps = {
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  dark?: boolean;
};

function StatBlock({ label, value, detail, dark = false }: StatBlockProps) {
  return (
    <div className={`vr-head-stat${dark ? " is-dark" : ""}`}>
      <span>{label}</span>
      <b>{value}</b>
      {detail && <em>{detail}</em>}
    </div>
  );
}

function ReviewJumpNav({ items }: { items: { id: string; no: string; label: string }[] }) {
  return (
    <nav className="vr-jump" aria-label="Review sections">
      <span className="vr-jump-title">IN THIS REVIEW</span>
      <div className="vr-jump-links">
        {items.map((item) => (
          <button key={item.id} type="button" aria-label={`Jump to ${item.label}`} onClick={() => scrollToSection(item.id)}>
            <span>{item.no}</span>
            {item.label}
            <ArrowDownRight size={13} aria-hidden="true" />
          </button>
        ))}
      </div>
    </nav>
  );
}

type VerdictReviewProps = {
  analysis: AnalysisReport;
  analysisComplete: boolean;
  judge: JudgeVerdict | null;
  judgeLoading: boolean;
  judgeError: string;
  messages: DebateMessage[];
  opponentName: string;
  persona: PersonaKey;
  deliveryResult: PresentationResult | null;
  deliveryLoading: boolean;
  deliveryConsole: ReactNode;
};

export function VerdictReview({
  analysis,
  analysisComplete,
  judge,
  judgeLoading,
  judgeError,
  messages,
  opponentName,
  persona,
  deliveryResult,
  deliveryLoading,
  deliveryConsole,
}: VerdictReviewProps) {
  const ratings = analysis.ratings
    ? RUBRIC_ORDER.map((key) => ({ key, label: RUBRIC_LABELS[key], rating: analysis.ratings?.[key] }))
        .filter((entry): entry is { key: (typeof RUBRIC_ORDER)[number]; label: string; rating: { score: number; note: string } } => Boolean(entry.rating))
    : [];
  const rubricAverage = ratings.length
    ? ratings.reduce((total, entry) => total + entry.rating.score, 0) / ratings.length
    : null;
  const strongestRead = ratings.length
    ? ratings.reduce((best, entry) => (entry.rating.score > best.rating.score ? entry : best))
    : null;
  const weakestRead = ratings.length
    ? ratings.reduce((worst, entry) => (entry.rating.score < worst.rating.score ? entry : worst))
    : null;
  const counterpoints = analysis.counterarguments ?? [];
  const fallacies = analysis.fallacies ?? [];
  const learnerTurns = messages.filter((message) => message.speaker === "learner").length;
  // Keep the ledger in the same order as the headline bars, even if the judge
  // returns its dimensions in a different order.
  const orderedDimensions = judge
    ? DIMENSION_ORDER.flatMap((key) => judge.dimensions.filter((dimension) => dimension.key === key))
    : [];

  const deliveryScore = deliveryResult?.report.communication_score ?? null;
  const deliveryState = deliveryLoading
    ? "REVIEWING THE TAKE"
    : deliveryResult
      ? judgeLoading
        ? "UPDATING THE SCORE"
        : judgeError
          ? "SCORE NEEDS A RETRY"
          : judge
            ? "COUNTED IN THE FINAL"
            : "TAKE READY TO WEIGH"
      : "NOT IN THIS SCORE";

  const jumpItems = [
    { id: "verdict-delivery", no: "01", label: "Delivery" },
    ...(ratings.length ? [{ id: "verdict-rubric", no: "02", label: "Rubric" }] : []),
    ...(analysisComplete ? [{ id: "verdict-logic", no: "03", label: "Logic" }] : []),
    ...(analysisComplete && counterpoints.length > 0 ? [{ id: "verdict-counterpoints", no: "04", label: "Counterpoints" }] : []),
    ...(judge ? [{ id: "verdict-weights", no: "05", label: "Weighting" }] : []),
    ...(messages.length ? [{ id: "verdict-transcript", no: "06", label: "Transcript" }] : []),
  ];

  return (
    <div className="verdict-review-deep">
      <ReviewJumpNav items={jumpItems} />

      <div className="vr-board-grid">
        <div className="vr-board-col">
      <section className="vr-section vr-delivery" id="verdict-delivery" aria-labelledby="verdict-delivery-title" tabIndex={-1}>
        <SectionHead
          index="01"
          deck="Delivery review, measured from your closing take. Pace, fillers, and pauses are patterns with timestamps, not diagnoses."
          title="The closing take."
          titleId="verdict-delivery-title"
          dark
          side={
            <StatBlock
              dark
              label="Delivery score"
              value={deliveryScore === null ? "—" : <>{displayScore(deliveryScore)}<small> / 5</small></>}
              detail={deliveryState}
            />
          }
        />
        <div className="vr-delivery-grid">
          <aside className="vr-delivery-poster" aria-label="Delivery summary">
            <span className="vr-poster-kicker">
              Across the microphone{deliveryResult ? ` · ${formatStamp(deliveryResult.signals.duration_sec)} take` : ""}
            </span>
            {deliveryResult && deliveryScore !== null ? (
              <>
                <div className="vr-delivery-number">
                  <b>{displayScore(deliveryScore)}</b><small>/5</small>
                </div>
                <span className="vr-delivery-number-label">Communication read</span>
                <div className="vr-delivery-metrics">
                  <div>
                    <span>Pace</span>
                    <b>{deliveryResult.signals.wpm}<small> wpm</small></b>
                  </div>
                  <div title="The local transcriber drops many filler sounds, so this is a floor, not a true count.">
                    <span>Fillers*</span>
                    <b>{deliveryResult.signals.filler_count}</b>
                  </div>
                  <div>
                    <span>Pauses</span>
                    <b>{deliveryResult.signals.pause_count}</b>
                  </div>
                  <div>
                    <span>Longest pause</span>
                    <b>{deliveryResult.signals.longest_pause_sec.toFixed(1)}<small>s</small></b>
                  </div>
                </div>
                <div className="vr-delivery-next">
                  <span>Next line to land</span>
                  <p>{deliveryResult.report.next_line}</p>
                </div>
                <p className="vr-delivery-status">
                  {judgeLoading
                    ? "Closing take reviewed. Updating your final weighted score…"
                    : judgeError
                      ? "Closing take reviewed. Retry scoring to refresh your final weighted score."
                      : "Closing take reviewed. Your weighted score now includes delivery."}
                </p>
                <div className="vr-delivery-weight">
                  <span>{judge ? "Weighed into the final" : "Ready to be weighed"}</span>
                  <b>15%</b>
                </div>
              </>
            ) : (
              <>
                <div className="vr-delivery-silent" aria-hidden="true">
                  <Mic size={34} />
                  <i />
                </div>
                <h3>{deliveryLoading ? "Listening to the take." : "The microphone is waiting."}</h3>
                <p className="vr-delivery-note">
                  {deliveryLoading
                    ? "The closing take is being reviewed for pace, fillers, and pauses. The weighted score follows."
                    : "Record or upload a closing take to score delivery. Skip it and the other four dimensions absorb its 15% weight."}
                </p>
                <div className="vr-delivery-weight">
                  <span>Delivery weight</span>
                  <b>15%</b>
                </div>
              </>
            )}
          </aside>
          <div className="vr-delivery-console">
            {deliveryResult && deliveryResult.report.strengths.length > 0 && (
              <div className="vr-delivery-wins">
                <span>What landed</span>
                {deliveryResult.report.strengths.map((strength) => (
                  <p key={strength}>{strength}</p>
                ))}
              </div>
            )}
            {deliveryResult ? (
              <details className="vr-take-room">
                <summary>
                  <span>Take room</span>
                  <small>Open the recording controls, timestamps, and drills</small>
                  <i aria-hidden="true">+</i>
                </summary>
                <div className="vr-take-room-body">{deliveryConsole}</div>
              </details>
            ) : (
              <>
                <div className="vr-console-bar">
                  <span>Take room</span>
                  <span>Record · upload · review</span>
                </div>
                {deliveryConsole}
              </>
            )}
          </div>
        </div>
      </section>
      <section className="vr-section vr-rubric" id="verdict-rubric" aria-labelledby="verdict-rubric-title" tabIndex={-1}>
        <SectionHead
          index="02"
          deck="Argument scores, read from your words rather than your voice."
          title="The five reads."
          titleId="verdict-rubric-title"
          side={
            <StatBlock
              label="Rubric average"
              value={rubricAverage === null ? "—" : <>{rubricAverage.toFixed(1)}<small> / 5</small></>}
              detail={ratings.length ? `${ratings.length} of 5 reads` : "Awaiting the rubric"}
            />
          }
        />
        {ratings.length > 0 ? (
          <>
            <div className="vr-rubric-grid">
              {ratings.map((entry, index) => {
                const score = entry.rating.score;
                const rounded = Math.round(score);
                return (
                  <article
                    className="vr-rubric-card"
                    key={entry.key}
                    style={{ "--pct": `${scoreOutOfHundred(score)}%` } as CSSProperties}
                  >
                    <span className="vr-rubric-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                    <span className="vr-rubric-label">{entry.label}</span>
                    <div className="vr-rubric-score">
                      <b>{displayScore(score)}</b><small>/5</small>
                    </div>
                    <div className="vr-rubric-meter" role="img" aria-label={`${entry.label} scores ${displayScore(score)} out of 5`}>
                      {[1, 2, 3, 4, 5].map((step) => (
                        <i key={step} className={step <= rounded ? "is-filled" : ""} />
                      ))}
                    </div>
                    <span className="vr-rubric-pct">{scoreOutOfHundred(score)} / 100</span>
                    <p>{entry.rating.note}</p>
                  </article>
                );
              })}
            </div>
            <div className="vr-rubric-foot">
              <div>
                <span>Rubric average</span>
                <b>{rubricAverage?.toFixed(1)}<small> / 5</small></b>
              </div>
              {strongestRead && (
                <div>
                  <span>Strongest read</span>
                  <b>{strongestRead.label}</b>
                  <em>{displayScore(strongestRead.rating.score)}/5</em>
                </div>
              )}
              {weakestRead && (
                <div>
                  <span>Lowest read</span>
                  <b>{weakestRead.label}</b>
                  <em>{displayScore(weakestRead.rating.score)}/5</em>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="vr-empty">
            <span>The rubric is still open</span>
            <p>The five argument reads are not available in this review yet. The finished sections remain below.</p>
          </div>
        )}
      </section>
      {messages.length > 0 && (
        <details className="vr-section vr-transcript vr-transcript-disclosure" id="verdict-transcript" aria-labelledby="verdict-transcript-title" tabIndex={-1}>
          <summary className="vr-transcript-summary">
            <span className="vr-transcript-index" aria-hidden="true">06</span>
            <span className="vr-transcript-copy">
              <span className="vr-transcript-kicker">Transcript</span>
              <h2 id="verdict-transcript-title">The full exchange.</h2>
            </span>
            <span className="vr-transcript-meta">{messages.length} lines · {learnerTurns} {learnerTurns === 1 ? "turn" : "turns"} from you</span>
            <span className="vr-transcript-toggle" aria-hidden="true">+</span>
          </summary>
          <div className="vr-script">
            {messages.map((message, index) => {
              const learner = message.speaker === "learner";
              const turnNumber = Math.max(1, messages.slice(0, index + 1).filter((entry) => entry.speaker === "learner").length);
              return (
                <article className={`vr-script-turn ${learner ? "is-learner" : "is-opponent"}`} key={message.id}>
                  <div className="vr-script-meta">
                    {!learner && (
                      <span className="vr-script-emblem" aria-hidden="true">
                        <OpponentEmblem persona={persona} label={`${opponentName} emblem`} />
                      </span>
                    )}
                    <span className="vr-script-speaker">{learner ? "You" : opponentName}</span>
                    <span className="vr-script-tag">
                      {message.kind === "challenge" ? "Follow-up" : learner ? "Your case" : "Response"}
                    </span>
                    <span className="vr-script-turnno">Turn {String(turnNumber).padStart(2, "0")}</span>
                  </div>
                  <div className="vr-script-main">
                    {message.challengeTarget && <blockquote className="vr-script-target">“{message.challengeTarget}”</blockquote>}
                    <div className="vr-script-body"><MarkdownText text={message.content} compact /></div>
                  </div>
                </article>
              );
            })}
          </div>
        </details>
      )}
      <details className="vr-method">
        <summary>
          <span>How to read this verdict</span>
          <small>AI coaching limits, scoring, and weights</small>
          <i aria-hidden="true">+</i>
        </summary>
        <div className="vr-method-body">
          <p>Coaching estimate from an AI model, based only on this transcript. Scores are not objective measures — check each observation against what you meant to say.</p>
          <p>The weighted score combines argument quality, evidence, logic, rebuttal, and delivery at 30/20/20/15/15. A dimension without evidence is omitted and the remaining weights are rescaled to 100%.</p>
          <p>Delivery is reviewed only from the closing take. Audio is discarded after review unless you choose to keep it.</p>
        </div>
      </details>
        </div>
        <div className="vr-board-col">
      {analysisComplete && (
        <section className="vr-section vr-logic" id="verdict-logic" aria-labelledby="verdict-logic-title" tabIndex={-1}>
          <SectionHead
            index="03"
            deck="Logic watch, checked against the listed fallacies in your transcript."
            title="Fault lines."
            titleId="verdict-logic-title"
            side={
              <StatBlock
                label="Flags raised"
                value={String(fallacies.length).padStart(2, "0")}
                detail={fallacies.length === 0 ? "A clean check" : "Read the quote, then the fix"}
              />
            }
          />
          {fallacies.length === 0 ? (
            <div className="vr-clear">
              <span className="vr-clear-stamp" aria-hidden="true"><Check size={28} /></span>
              <div>
                <span className="vr-clear-kicker">No flags recorded</span>
                <h3>A clean read.</h3>
                <p>No clear examples of the listed fallacies appeared. Keep checking claims against their evidence.</p>
              </div>
            </div>
          ) : (
            <div className="vr-flag-list">
              {fallacies.map((fallacy, index) => (
                <article className="vr-flag" key={`${fallacy.label}-${index}`}>
                  <div className="vr-flag-side" aria-hidden="true">
                    <span>Flag</span>
                    <b>{String(index + 1).padStart(2, "0")}</b>
                  </div>
                  <div className="vr-flag-main">
                    <div className="vr-flag-top">
                      <span>{fallacy.label}</span>
                      <Flag size={14} aria-hidden="true" />
                    </div>
                    <blockquote>“{fallacy.quote}”</blockquote>
                    <p>{fallacy.explanation}</p>
                    <div className="vr-flag-fix">
                      <span>Rewrite it</span>
                      <p>{fallacy.revision}</p>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
      {analysisComplete && counterpoints.length > 0 && (
        <section className="vr-section vr-counterpoints" id="verdict-counterpoints" aria-labelledby="verdict-counterpoints-title" tabIndex={-1}>
          <SectionHead
            index="04"
            deck="Counterpoints, the questions your case still has to meet."
            title="The other side of the table."
            titleId="verdict-counterpoints-title"
            dark
            side={
              <StatBlock
                dark
                label="Open challenges"
                value={String(counterpoints.length).padStart(2, "0")}
                detail="Questions your case still has to meet"
              />
            }
          />
          <CounterpointDeck items={counterpoints} />
        </section>
      )}
      {judge && (
        <section className="vr-section vr-weights" id="verdict-weights" aria-labelledby="verdict-weights-title" tabIndex={-1}>
          <SectionHead
            index="05"
            deck="Score weights, dimension by dimension, from rubric to final number."
            title="How the verdict was built."
            titleId="verdict-weights-title"
            side={
              <StatBlock
                label="Weighted total"
                value={<>{scoreOutOfHundred(judge.overall)}<small> / 100</small></>}
                detail={`${orderedDimensions.length} of ${RUBRIC_ORDER.length} dimensions`}
              />
            }
          />
          <div
            className="vr-weight-rail"
            role="img"
            aria-label={`Weight distribution: ${orderedDimensions.map((dimension) => `${DIMENSION_LABELS[dimension.key] ?? dimension.key} ${dimension.weight_pct} percent`).join(", ")}`}
          >
            {orderedDimensions.map((dimension, index) => (
              <i
                key={dimension.key}
                className={`vr-weight-segment tone-${index + 1}`}
                style={{ flexGrow: dimension.weight_pct } as CSSProperties}
                aria-hidden="true"
              >
                <span>{DIMENSION_SHORT[dimension.key] ?? dimension.key}</span>
                <b>{dimension.weight_pct}%</b>
              </i>
            ))}
          </div>
          <div className="vr-weight-list">
            {orderedDimensions.map((dimension, index) => (
              <article className="vr-weight-row" key={dimension.key}>
                <span className="vr-weight-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
                <div className="vr-weight-name">
                  <b>{DIMENSION_LABELS[dimension.key] ?? dimension.key}</b>
                  <span>{dimension.weight_pct}% weight</span>
                </div>
                <div className="vr-weight-value">
                  <b>{dimension.score.toFixed(1)}</b>
                  <small>/5</small>
                  <span>{scoreOutOfHundred(dimension.score)}/100</span>
                </div>
                <div className="vr-weight-detail">
                  <div
                    className="vr-weight-meter"
                    role="img"
                    aria-label={`${DIMENSION_LABELS[dimension.key] ?? dimension.key} scores ${displayScore(dimension.score)} out of 5`}
                  >
                    <i style={{ width: `${Math.min(100, (dimension.score / 5) * 100)}%` }} />
                  </div>
                  <p>{dimension.note}</p>
                  {dimension.citations.length > 0 && (
                    <div className="vr-cites">
                      {dimension.citations.map((citation, citationIndex) => (
                        <blockquote key={`${citationIndex}-${citation}`}>“{citation}”</blockquote>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
          {judge.gaps.length > 0 && (
            <div className="vr-gaps">
              <span>Disclosed gaps</span>
              {judge.gaps.map((gap) => <p key={gap}>{gap}</p>)}
            </div>
          )}
          {orderedDimensions.length < RUBRIC_ORDER.length && (
            <p className="vr-weight-rescale">
              A dimension without evidence is left out, and the remaining weights are rescaled to 100%.
            </p>
          )}
        </section>
      )}
        </div>
      </div>
    </div>
  );
}
