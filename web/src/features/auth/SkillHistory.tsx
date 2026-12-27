import { useState } from "react";
import type { AnalysisReport } from "../../services/debate-api";
import type { DebateRecord } from "../../services/debate-records";
import type { CriterionKey } from "../../services/plan-api";

const labels: Record<CriterionKey, string> = {
  evidence_strength: "Evidence",
  persuasiveness: "Persuasiveness",
  clarity: "Clarity",
  relevance: "Relevance",
  logical_consistency: "Logical consistency",
};

type Review = {
  session: DebateRecord;
  analysis: AnalysisReport | null;
  unavailable?: boolean;
};

export type SkillSnapshot = {
  owner: string;
  reviews: Review[];
};

// Derive history from current reviews. A revision replaces its old source,
// and neither notes nor inferred skill states enter the progress cache.
export function SkillHistory({ reviews, onOpen, busy }: {
  reviews: Review[];
  onOpen: (id: string) => void;
  busy: boolean;
}) {
  const [skill, setSkill] = useState<CriterionKey>("evidence_strength");
  const [expanded, setExpanded] = useState(false);
  const history = reviews.flatMap(({ session, analysis }) => {
    const rating = analysis?.ratings?.[skill];
    if (session.status !== "completed" || !rating || !Number.isInteger(rating.score)
      || rating.score < 1 || rating.score > 5) return [];
    return [{ session, rating }];
  }).sort((a, b) => Date.parse(b.session.started_at) - Date.parse(a.session.started_at));
  const average = history.length
    ? (history.reduce((sum, row) => sum + row.rating.score, 0) / history.length).toFixed(1)
    : null;

  return (
    <section className="skill-history" aria-labelledby="skill-history-heading">
      <div className="analysis-section-head">
        <div>
          <h3 id="skill-history-heading">Skill history</h3>
          <p>Current reviews of completed debates from your last 12 rounds. Scores reflect each performance.</p>
        </div>
        <select aria-label="Skill to review" value={skill} onChange={(event) => {
          setSkill(event.target.value as CriterionKey);
          setExpanded(false);
        }}>
          {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {reviews.some((row) => row.unavailable) && <p>Some reviews could not be loaded. Only available scores are shown.</p>}
      <p aria-live="polite">{average
        ? `${labels[skill]} · ${average}/5 average across ${history.length} rated ${history.length === 1 ? "debate" : "debates"}`
        : `No current ratings for ${labels[skill].toLowerCase()} yet.`}</p>
      <ol>
        {history.slice(0, expanded ? history.length : 3).map(({ session, rating }) => (
          <li key={session.id}>
            <strong>{rating.score}/5</strong>
            <div>
              <time dateTime={session.started_at}>{new Date(session.started_at).toLocaleString()}</time>
              <h4>{session.topic}</h4>
              <p>{rating.note}</p>
            </div>
            <button type="button" className="dash-text-link" disabled={busy}
              aria-label={`Open debate: ${session.topic}`} onClick={() => onOpen(session.id)}>Open debate</button>
          </li>
        ))}
      </ol>
      {history.length > 3 && <button type="button" className="dash-text-link" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>{expanded ? "Show latest three" : `Show all ${history.length} reviews`}</button>}
    </section>
  );
}
