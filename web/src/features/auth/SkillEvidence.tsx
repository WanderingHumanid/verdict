import { useState } from "react";
import type { LocalModel } from "../../services/app-settings";
import type { PresentationFeedback } from "../../services/presentation-records";
import {
  checkDebate, deliverySource, forgetEvidence, loadProfile, saveChecks, saveDelivery,
  type Assistance, type Profile, type State,
} from "../../services/skill-evidence";
import type { SkillSnapshot } from "./SkillHistory";

const statuses: Record<State, string> = {
  unassessed: "Unassessed", observed: "Observed", practising: "Needs practice",
  retest: "Ready for a retest", demonstrated: "Demonstrated on two topics",
};
const outcomes = {success: "Worked", difficulty: "Difficulty", signal: "Measured event"};
const help = {unknown: "Help unknown", assisted: "With help", independent: "Independent"};
const date = (value: string) => new Date(value).toLocaleString();

// Match the database's import window and interval bounds for older recordings.
function hasIntervals(take: PresentationFeedback) {
  const { events, duration_sec } = take.signals;
  return Array.isArray(events) && Number.isFinite(duration_sec) &&
    events.slice(0, 30).some(event => Number.isFinite(event?.start) && Number.isFinite(event?.end)
      && event.start >= 0 && event.end > event.start && event.end <= duration_sec);
}

export function SkillEvidence({reviews, takes, model, onOpen}: {
  reviews: SkillSnapshot["reviews"];
  takes: PresentationFeedback[];
  model: LocalModel;
  onOpen: (id: string) => void;
}) {
  const debates = reviews.filter(r => r.session.status === "completed" && r.analysis);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [selected, setSelected] = useState("claim_scope");
  const [source, setSource] = useState("");
  const [assistance, setAssistance] = useState<Assistance>("unknown");
  const [pending, setPending] = useState<Awaited<ReturnType<typeof checkDebate>> | null>(null);
  const [removing, setRemoving] = useState("");
  const [transcript, setTranscript] = useState<{id: string; text: string} | null>(null);
  const [limit, setLimit] = useState(5);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try { await work(); }
    catch (error) { setNotice(error instanceof Error ? error.message : "Skill history unavailable. Try again."); }
    finally { setBusy(false); }
  }

  async function refresh() {
    const current = await loadProfile();
    if (profile?.preview !== current.preview) {
      setPending(null);
      setSource("");
    }
    setProfile(current);
  }

  function choose(id: string) {
    setSelected(id);
    setTranscript(null);
    setRemoving("");
    setLimit(5);
  }

  async function inspect() {
    if (source.startsWith("take:")) {
      const count = await saveDelivery(source.slice(5));
      choose("delivery");
      await refresh();
      setNotice(count === 0 ? "All timed events from this take were already saved."
        : count === 1 ? "Saved 1 timed event." : `Saved ${count} timed events.`);
    } else {
      const result = await checkDebate(source, model, profile?.preview);
      if (result.items.length) setPending(result);
      else setNotice("No exact learner passages supported a judgement. Try a different round.");
    }
  }

  const rows = profile?.rows.filter(r => r.skill_id === selected) ?? [];
  const parents = profile?.edges.filter(e => e.dependent === selected) ?? [];
  const children = profile?.edges.filter(e => e.prerequisite === selected) ?? [];
  const name = (id: string) => profile?.skills.find(s => s.id === id)?.label ?? id.replaceAll("_", " ");
  const state = (id: string) => statuses[profile?.states[id]?.state ?? "unassessed"];
  const isTake = source.startsWith("take:");
  const canImport = !isTake || takes.some(t => t.id === source.slice(5) && hasIntervals(t));

  return <section className="skill-history evidence" aria-labelledby="evidence-title" aria-busy={busy}>
    <div className="analysis-section-head">
      <div><h3 id="evidence-title">Skill evidence</h3>
        <p>Trace reasoning to your own words and delivery to a moment in a recording.</p></div>
      <button className="dash-text-link" type="button" disabled={busy} onClick={() => void run(refresh)}>
        {profile ? "Refresh evidence" : "Open skill map"}
      </button>
    </div>
    {busy && <p role="status">Checking your evidence…</p>}
    {notice && <p role="status">{notice}</p>}
    {profile && <>
      {profile.preview && <p role="status">Preview only. You can check a debate while skill storage is being set up. Results will not be saved.</p>}
      <div className="evidence-controls">
        <label>Practice record
          <select value={source} disabled={busy} onChange={e => {
            setSource(e.target.value); setPending(null); setNotice(""); setAssistance("unknown");
          }}>
            <option value="">{profile.preview ? "Choose a debate" : "Choose a debate or take"}</option>
            {debates.map(({session}) => <option key={session.id} value={session.id}>
              {date(session.started_at)} · {session.topic}</option>)}
            {!profile.preview && takes.map(t => <option key={t.id} value={"take:" + t.id}>
              {date(t.created_at)} · Delivery · {t.topic ?? "Solo take"}{hasIntervals(t) ? "" : " · No timed events"}</option>)}
          </select>
        </label>
        {!isTake && !profile.preview && <label>Did you use hints?
          <select disabled={busy} value={assistance} onChange={e => setAssistance(e.target.value as Assistance)}>
            <option value="unknown">Unsure</option>
            <option value="independent">No, independent</option>
            <option value="assisted">Yes, with help</option>
          </select>
        </label>}
        <button className="button button-light" type="button" disabled={!source || busy || !!pending || !canImport}
          onClick={() => void run(inspect)}>{isTake ? "Save timed events" : "Check reasoning"}</button>
      </div>
      <p>{!canImport ? "This take has no measured intervals to save. Choose a different take."
        : isTake ? "Saves up to 30 measured intervals. No recording is sent to the model."
        : profile.preview ? "One model call reviews your recent turns."
        : "One model call reviews your recent turns. Review the passages before saving. Existing judgements for this debate stay unchanged."}</p>
      {pending && <div className="evidence-preview">
        <h4>{profile.preview ? "Reasoning check" : "Review before saving"}</h4>
        {pending.items.map(item => <article key={item.skill_id}>
          <b>{name(item.skill_id)} · {outcomes[item.outcome]}</b>
          <blockquote>{item.quote}</blockquote><p>{item.note}</p>
        </article>)}
        {!profile.preview && <button type="button" className="button button-dark" disabled={busy} onClick={() => void run(async () => {
          const count = await saveChecks(pending, assistance);
          choose(pending.items[0].skill_id);
          setPending(null);
          await refresh();
          setNotice(count === 0 ? "These observations were already saved."
            : count === 1 ? "Saved 1 new observation." : `Saved ${count} new observations.`);
        })}>Save observations</button>}
        <button type="button" className="dash-text-link" disabled={busy} onClick={() => setPending(null)}>Discard</button>
      </div>}
      {!profile.preview && <>
      <div className="evidence-map" role="group" aria-label="Skills and practice status">
        {profile.skills.map(s => <button key={s.id} type="button" aria-pressed={selected === s.id}
          onClick={() => choose(s.id)}>{s.label}<small>{state(s.id)}</small></button>)}
      </div>
      {selected === "delivery"
        ? <p>Delivery events mark moments to review. They do not count toward a reasoning skill.</p>
        : <p>Demonstration requires independent successes on two different topics at least 24 hours apart since the last difficulty. Help is self-reported. This is a practice estimate.</p>}
      <h4>{name(selected)} · {state(selected)}</h4>
      {parents.map(e => <p key={e.prerequisite}>Practise first · <button type="button" className="dash-text-link"
        onClick={() => choose(e.prerequisite)}>{name(e.prerequisite)} · {state(e.prerequisite)}</button></p>)}
      {children.map(e => <p key={e.dependent}>Builds toward · <button type="button" className="dash-text-link"
        onClick={() => choose(e.dependent)}>{name(e.dependent)}</button></p>)}
      {rows.length === 0 && <p>No saved evidence for this skill yet.</p>}
      {profile.rows.length === 500 && <p>Showing the latest 500 observations across all skills.</p>}
      <ol>{rows.slice(0,limit).map(r => <li key={r.id}>
        <div>
          <time dateTime={r.observed_at}>{date(r.observed_at)}</time>
          <h4>{r.topic} · {outcomes[r.outcome]}{r.source_type === "debate" && ` · ${help[r.assistance]}`}</h4>
          {r.quote ? <blockquote>{r.quote}</blockquote> : <p>{r.span_start}–{r.span_end} seconds</p>}
          <p>{r.note}</p>
          {r.source_type === "debate" ?
            <button type="button" className="dash-text-link" onClick={() => onOpen(r.source_id)}>Open source debate</button> :
            <button type="button" className="dash-text-link" disabled={busy} onClick={() => void run(async () => {
              setTranscript(transcript?.id === r.id ? null : {id:r.id, text:await deliverySource(r.source_id)});
            })}>{transcript?.id === r.id ? "Hide transcript" : "View source transcript"}</button>}
          {transcript?.id === r.id && <p>{transcript.text}</p>}
          {removing === r.id ? <>
            <button type="button" className="dash-text-link" disabled={busy} onClick={() => void run(async () => {
              await forgetEvidence(r.id); setRemoving(""); await refresh();
            })}>Confirm removal</button>
            <button type="button" className="dash-text-link" onClick={() => setRemoving("")}>Cancel</button>
          </> : <button type="button" className="dash-text-link" onClick={() => setRemoving(r.id)}>Forget observation</button>}
        </div>
      </li>)}</ol>
      {rows.length > limit && <button type="button" className="dash-text-link" onClick={() => setLimit(limit+5)}>Show older evidence</button>}
      </>}
    </>}
  </section>;
}
