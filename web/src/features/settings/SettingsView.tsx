import { useEffect, useMemo, useState } from "react";
import { Check, Cpu, Download, LoaderCircle, LogOut, RefreshCw, Trash2 } from "lucide-react";
import { buildArchiveCsv, deleteAccount, deleteAllPracticeData, downloadCsvFile } from "../../services/account-data";
import { cacheApplicationSettings, DEFAULT_LOCAL_MODEL, type ApplicationSettings, type ThemePreference } from "../../services/app-settings";
import { formatModelSize, loadLocalModels, type LocalModelsStatus } from "../../services/local-models";
import { BYOK_PRESETS, clearByok, loadByok, saveByok, testByok, type ByokConfig, type ByokProvider } from "../../services/byok";
import { emptyProfile, loadProfile, saveProfile, saveProfileAppSettings, type LearnerProfile } from "../../services/profiles";
import {
  FOCUS_OPTIONS,
  GOAL_OPTIONS,
  PURPOSE_OPTIONS,
  buildRecommendation,
  emptyPrefs,
  hasAnswers,
  loadPrefs,
  markOnboardingDone,
  prefsFromProfile,
  prefsToProfileFields,
  savePrefs,
  stampPrefs,
  type FocusKey,
  type LearnerPrefs,
} from "../../services/learner-prefs";
import { difficultyFor, personaFor } from "../debate-catalog";
import { useAuth } from "../auth/AuthProvider";
import { PasswordChange } from "../auth/PasswordChange";
import "./settings.css";

type SettingsViewProps = {
  settings: ApplicationSettings;
  onChange: (next: ApplicationSettings) => void;
  onSignOut: () => Promise<void>;
};

const EXPERIENCE_OPTIONS: { value: NonNullable<LearnerProfile["experience"]>; label: string }[] = [
  { value: "new", label: "New to debating" },
  { value: "developing", label: "Developing" },
  { value: "confident", label: "Confident" },
];

const PROFILE_LOAD_TIMEOUT_MS = 12000;

function profileLoadFailureMessage(error: unknown) {
  const message = error && typeof error === "object" && "message" in error
    ? String((error as { message: unknown }).message)
    : "";
  if (/timeout/i.test(message)) return "Your saved profile took too long to load.";
  if (/PGRST204|42703|column .* does not exist|schema cache/i.test(message)) {
    return "Your account database is missing a settings column. Apply the latest Supabase migrations, then retry.";
  }
  if (/jwt|session|401|403|unauthorized/i.test(message)) {
    return "Your sign-in session could not read your profile. Sign out and back in, then retry.";
  }
  return "We couldn’t load your saved profile.";
}

export function SettingsView({ settings, onChange, onSignOut }: SettingsViewProps) {
  const { user, session } = useAuth();
  const userId = user?.id;
  const [profile, setProfile] = useState<LearnerProfile>(emptyProfile);
  const [prefs, setPrefs] = useState<LearnerPrefs>(emptyPrefs);
  const [profileReady, setProfileReady] = useState(!user);
  // A failed read must not turn into a blank write that erases the account.
  const [profileSyncFailed, setProfileSyncFailed] = useState(false);
  const [profileFailure, setProfileFailure] = useState("");
  const [profileReloadKey, setProfileReloadKey] = useState(0);
  const [saving, setSaving] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [dataBusy, setDataBusy] = useState(false);
  const [dangerConfirm, setDangerConfirm] = useState<"practice" | "account" | null>(null);
  const [notice, setNotice] = useState("");
  const [dataNotice, setDataNotice] = useState("");
  const [localModels, setLocalModels] = useState<LocalModelsStatus | null>(null);
  // The API decides whether local models can run here: a deployed API reports
  // `local: false` even when the page is served from a development proxy.
  const showLocalModels = localModels?.local === true;
  const selectedModelInstalled = localModels?.models.some((option) => option.id === settings.model) ?? false;
  const [byok, setByok] = useState<ByokConfig>(() => loadByok());
  const [byokTest, setByokTest] = useState<{ state: "idle" | "testing" | "ok" | "error"; message: string }>({ state: "idle", message: "" });

  const recommendation = useMemo(
    () => buildRecommendation(profile.experience, prefs),
    [profile.experience, prefs],
  );

  useEffect(() => {
    let active = true;
    void loadLocalModels().then((status) => {
      if (active) setLocalModels(status);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!dangerConfirm) return;
    const timer = window.setTimeout(() => setDangerConfirm(null), 6000);
    return () => window.clearTimeout(timer);
  }, [dangerConfirm]);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    if (!userId) {
      setProfile(emptyProfile());
      setPrefs(emptyPrefs());
      setProfileReady(true);
      setProfileSyncFailed(false);
      setProfileFailure("");
      return () => { active = false; };
    }

    setProfileReady(false);
    setProfileSyncFailed(false);
    setProfileFailure("");
    setNotice("");
    setProfile(emptyProfile());
    setPrefs(loadPrefs(userId));
    const timeout = new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error("profile-load-timeout")), PROFILE_LOAD_TIMEOUT_MS);
    });
    void Promise.race([loadProfile(userId), timeout])
      .then((loaded) => {
        if (!active || !loaded) return;
        setProfile(loaded);
        const savedPrefs = prefsFromProfile(loaded);
        if (hasAnswers(savedPrefs)) {
          setPrefs(savedPrefs);
          savePrefs(userId, savedPrefs);
          markOnboardingDone(user.id);
        }
      })
      .catch((error: unknown) => {
        if (!active) return;
        setProfileSyncFailed(true);
        setProfileFailure(profileLoadFailureMessage(error));
      })
      .finally(() => {
        if (timer !== undefined) window.clearTimeout(timer);
        if (active) setProfileReady(true);
      });
    return () => {
      active = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [userId, profileReloadKey]);

  function updateSettings(patch: Partial<ApplicationSettings>) {
    onChange({ ...settings, ...patch });
    setNotice("");
  }

  function updateByok(patch: Partial<ByokConfig>) {
    setByok((current) => {
      const next = { ...current, ...patch };
      saveByok(next);
      return next;
    });
    setByokTest({ state: "idle", message: "" });
  }

  function choosePreset(provider: ByokProvider) {
    if (provider === "custom") {
      updateByok({ provider: "custom" });
      return;
    }
    const preset = BYOK_PRESETS[provider];
    updateByok({ provider, baseUrl: preset.baseUrl, model: preset.model });
  }

  async function runByokTest() {
    setByokTest({ state: "testing", message: "Checking your key against the provider…" });
    const result = await testByok(session?.access_token, {
      baseUrl: byok.baseUrl,
      model: byok.model,
      apiKey: byok.apiKey,
    });
    setByokTest({ state: result.ok ? "ok" : "error", message: result.message });
  }

  function forgetByok() {
    clearByok();
    setByok(loadByok());
    setByokTest({ state: "idle", message: "Key forgotten on this device." });
  }

  function updateProfile(patch: Partial<LearnerProfile>) {
    setProfile((current) => ({ ...current, ...patch }));
    setNotice("");
  }

  function updatePrefs(patch: Partial<LearnerPrefs>) {
    setPrefs((current) => ({ ...current, ...patch }));
    setNotice("");
  }

  function toggleFocus(key: FocusKey) {
    setPrefs((current) => ({
      ...current,
      focus: current.focus.includes(key)
        ? current.focus.filter((value) => value !== key)
        : [...current.focus, key],
    }));
    setNotice("");
  }

  function retryProfile() {
    if (!user || !profileReady || saving) return;
    setNotice("");
    setProfileReloadKey((key) => key + 1);
  }

  async function save() {
    if (!user || saving || !profileReady) return;
    setSaving(true);
    setNotice("");
    const cached = cacheApplicationSettings(user.id, settings);
    if (profileSyncFailed) {
      try {
        await saveProfileAppSettings(user.id, settings);
        setNotice(cached
          ? "Coach, model and appearance settings are saved. Your profile was left unchanged because it did not load."
          : "Coach, model and appearance settings are saved for this device. Your profile was left unchanged because it did not load.");
      } catch {
        setNotice(cached
          ? "Saved on this device, but the account sync failed. Your profile was left unchanged."
          : "Browser storage is unavailable and the account sync failed. Your profile was left unchanged.");
      } finally {
        setSaving(false);
      }
      return;
    }
    const stamped = stampPrefs({ ...prefs, experience: profile.experience });
    savePrefs(user.id, stamped);
    markOnboardingDone(user.id);
    const nextProfile: LearnerProfile = {
      ...profile,
      display_name: profile.display_name?.trim() || null,
      goals: profile.goals?.trim().slice(0, 500) || null,
      ...prefsToProfileFields(stamped),
      // Saving from Settings means the learner is past the one-time sheet, and
      // the browser flag already says so. Keep the account in step with it.
      onboarding_done: true,
      app_settings: settings,
    };
    try {
      await saveProfile(user.id, nextProfile);
      setProfile(nextProfile);
      setPrefs(stamped);
      setNotice(cached
        ? "Profile, practice preferences, coach and appearance settings are saved to your account."
        : "Settings are saved to your account. Browser storage is unavailable, so they may take a moment to reach the debate room.");
    } catch {
      setNotice(cached
        ? "Saved on this device, but account sync failed. Check your connection and try again."
        : "Account sync failed and browser storage is unavailable. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function exportArchive() {
    if (exporting) return;
    setExporting(true);
    setDataNotice("");
    try {
      downloadCsvFile(await buildArchiveCsv());
      setDataNotice("Your archive is downloading. It includes transcripts, reviews, and delivery takes.");
    } catch {
      setDataNotice("The export could not be built. Check your connection and try again.");
    } finally {
      setExporting(false);
    }
  }

  async function removePracticeData() {
    if (!user || dataBusy) return;
    if (dangerConfirm !== "practice") {
      setDangerConfirm("practice");
      return;
    }
    setDataBusy(true);
    setDataNotice("");
    try {
      await deleteAllPracticeData(user.id);
      setDangerConfirm(null);
      setDataNotice("Saved practice data was deleted. Your profile and sign-in remain.");
    } catch {
      setDataNotice("Practice data could not be fully deleted. Check your connection and try again.");
    } finally {
      setDataBusy(false);
    }
  }

  async function removeAccount() {
    if (!user || dataBusy) return;
    if (dangerConfirm !== "account") {
      setDangerConfirm("account");
      return;
    }
    setDataBusy(true);
    setDataNotice("");
    try {
      await deleteAccount();
      await onSignOut();
    } catch (error) {
      setDataNotice(error instanceof Error ? error.message : "The account could not be deleted.");
      setDangerConfirm(null);
    } finally {
      setDataBusy(false);
    }
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setNotice("");
    try {
      await onSignOut();
    } catch {
      setNotice("We couldn’t sign you out. Check your connection and try again.");
      setSigningOut(false);
    }
  }

  const themes: { value: ThemePreference; title: string; detail: string }[] = [
    { value: "new", title: "Matchday", detail: "Navy, warm ivory and coral, with a focused practice home." },
    { value: "classic", title: "Classic", detail: "The original dark rehearsal notebook and dashboard." },
  ];

  return (
    <main className="settings-view">
      <header className="settings-heading">
        <div>
          <span className="settings-heading-mark" aria-hidden="true">V.</span>
          <h1>Settings</h1>
          <p>Shape your practice room, coach and account in one place.</p>
        </div>
        <div className="settings-account-stamp" aria-live="polite">
          <span>SIGNED IN</span>
          <b>{user?.email ?? "Learner account"}</b>
        </div>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          <a href="#settings-profile">Profile</a>
          <a href="#settings-practice">Your practice</a>
          <a href="#settings-coach">Debate coach</a>
          {showLocalModels ? <a href="#settings-model">Local model</a> : null}
          <a href="#settings-byok">Your API key</a>
          <a href="#settings-appearance">Appearance</a>
          <a href="#settings-security">Account security</a>
          <a href="#settings-data">Your data</a>
        </nav>

        <div className="settings-main">
          <section className="settings-section" id="settings-profile" aria-labelledby="profile-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="profile-settings-title">Your profile</h2><p>Keep the basics and delivery privacy choice that shape your account.</p></div>
            </div>
            {profileReady ? (
              <fieldset className="settings-fieldset settings-profile-grid" disabled={profileSyncFailed}>
                <label className="settings-field">
                  <span>Name shown in Verdict</span>
                  <input type="text" value={profile.display_name ?? ""} maxLength={80} onChange={(event) => updateProfile({ display_name: event.target.value })} placeholder="Your name" />
                </label>
                <label className="settings-field">
                  <span>Debate experience</span>
                  <select value={profile.experience ?? ""} onChange={(event) => updateProfile({ experience: (event.target.value || null) as LearnerProfile["experience"] })}>
                    <option value="">Prefer not to say</option>
                    {EXPERIENCE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
                <label className="settings-field settings-field-wide">
                  <span>Personal practice goals</span>
                  <textarea value={profile.goals ?? ""} rows={3} maxLength={500} onChange={(event) => updateProfile({ goals: event.target.value })} placeholder="What would you like to get better at?" />
                </label>
                <label className="settings-audio-choice">
                  <input type="checkbox" checked={profile.retain_audio} onChange={(event) => updateProfile({ retain_audio: event.target.checked })} />
                  <span><b>Keep delivery recordings in my archive</b><small>Off by default. When off, recordings are discarded after transcription.</small></span>
                </label>
              </fieldset>
            ) : (
              <p className="settings-loading" role="status"><LoaderCircle size={16} className="spin" /> Loading your profile…</p>
            )}
            {profileSyncFailed && <p className="settings-account-note">Profile fields are paused until your saved profile loads. Use “Retry profile” below.</p>}
            {user && <div className="settings-account-actions"><span>Signed in on this device</span><button type="button" onClick={() => void signOut()} disabled={signingOut}>{signingOut ? <LoaderCircle size={15} className="spin" /> : <LogOut size={15} />}{signingOut ? "Signing out" : "Sign out"}</button></div>}
          </section>

          <section className="settings-section" id="settings-practice" aria-labelledby="practice-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="practice-settings-title">Your practice</h2><p>These answers tune the suggested opponent, pressure and first cue. You can still change the match before it starts.</p></div>
            </div>
            {!profileReady ? (
              <p className="settings-loading" role="status"><LoaderCircle size={16} className="spin" /> Loading practice preferences…</p>
            ) : (
              <fieldset className="settings-fieldset" disabled={profileSyncFailed}>
                <fieldset className="settings-choice-field">
                  <legend>Where do you practise?</legend>
                  <div className="settings-choice-list">
                    {PURPOSE_OPTIONS.map((option) => (
                      <label className="settings-choice" key={option.key}>
                        <input type="radio" name="practice-purpose" checked={prefs.purpose === option.key} onChange={() => updatePrefs({ purpose: option.key })} />
                        <span><b>{option.label}</b><small>{option.detail}</small></span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="settings-choice-field">
                  <legend>What are you working on?</legend>
                  <div className="settings-choice-list">
                    {GOAL_OPTIONS.map((option) => (
                      <label className="settings-choice" key={option.key}>
                        <input type="radio" name="practice-goal" checked={prefs.goal === option.key} onChange={() => updatePrefs({ goal: option.key })} />
                        <span><b>{option.label}</b><small>{option.detail}</small></span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="settings-choice-field">
                  <legend>Which areas should get more attention?</legend>
                  <div className="settings-focus-list">
                    {FOCUS_OPTIONS.map((option) => (
                      <label className="settings-focus" key={option.key}>
                        <input type="checkbox" checked={prefs.focus.includes(option.key)} onChange={() => toggleFocus(option.key)} />
                        <span><b>{option.label}</b><small>{option.detail}</small></span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="settings-recommendation">
                  <div><span>YOUR CURRENT STARTING POINT</span><p>{recommendation.reason}</p></div>
                  <dl><div><dt>Opponent</dt><dd>{personaFor(recommendation.persona).name}</dd></div><div><dt>Pressure</dt><dd>{difficultyFor(recommendation.difficulty).label}</dd></div><div><dt>Round</dt><dd>{recommendation.duration} min</dd></div></dl>
                </div>
              </fieldset>
            )}
          </section>

          <section className="settings-section" id="settings-coach" aria-labelledby="coach-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="coach-settings-title">Debate coach</h2><p>These choices apply to future replies. Saved transcripts stay in your archive either way.</p></div>
            </div>
            <div className="settings-rows">
              <div className="settings-row"><div><h3>Adaptive debate moves</h3><p>Use adaptive tactics when they are available for a turn.</p></div><label className="settings-switch"><span className="visually-hidden">Use adaptive debate moves</span><input type="checkbox" checked={settings.adaptiveTactics} onChange={(event) => updateSettings({ adaptiveTactics: event.target.checked })} /><i aria-hidden="true" /></label></div>
              <div className="settings-row"><div><h3>Use saved practice history</h3><p>Allow short summaries from earlier sessions to guide the opponent. Turn this off to keep past practice out of debate prompts.</p></div><label className="settings-switch"><span className="visually-hidden">Use saved practice history</span><input type="checkbox" checked={settings.usePracticeHistory} onChange={(event) => updateSettings({ usePracticeHistory: event.target.checked })} /><i aria-hidden="true" /></label></div>
              <div className="settings-row"><div><h3>Reveal replies progressively</h3><p>Typed rounds reveal the opponent's checked reply line by line; the voice room shows each sentence as it is spoken. Turn this off to wait for the full, checked reply.</p></div><label className="settings-switch"><span className="visually-hidden">Reveal replies progressively</span><input type="checkbox" checked={settings.streamReplies} onChange={(event) => updateSettings({ streamReplies: event.target.checked })} /><i aria-hidden="true" /></label></div>
              <div className="settings-row settings-row-length"><div><h3>Opponent reply length</h3><p>Choose a concise point or a fuller response.</p></div><div className="reply-options" role="group" aria-label="Opponent reply length"><button type="button" aria-pressed={settings.replyLength === "concise"} className={settings.replyLength === "concise" ? "selected" : ""} onClick={() => updateSettings({ replyLength: "concise" })}>Short</button><button type="button" aria-pressed={settings.replyLength === "standard"} className={settings.replyLength === "standard" ? "selected" : ""} onClick={() => updateSettings({ replyLength: "standard" })}>Standard</button></div></div>
            </div>
          </section>

          {showLocalModels && (
          <section className="settings-section" id="settings-model" aria-labelledby="model-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="model-settings-title">Local model</h2><p>Choose which Ollama model answers debate turns, reviews, plans, and delivery coaching. Every model pulled into Ollama on this machine appears here.</p></div>
            </div>
            {localModels && localModels.models.length > 0 ? (
              <div className="model-options" role="radiogroup" aria-label="Local model">
                {localModels.models.map((option) => {
                  const selected = settings.model === option.id;
                  const measured = [option.parameterSize, formatModelSize(option.sizeBytes)].filter(Boolean).join(" · ");
                  return (
                    <button
                      key={option.id}
                      className={`model-option${selected ? " selected" : ""}`}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => updateSettings({ model: option.id })}
                    >
                      <span className="model-option-mark" aria-hidden="true"><Cpu size={17} /></span>
                      <span className="model-option-copy">
                        <b>{option.label}</b>
                        <small>{measured ? `${measured} · pulled on this machine.` : "Pulled on this machine."}</small>
                        <code>ollama pull {option.id}</code>
                      </span>
                      <span className="model-option-check" aria-hidden="true">{selected && <Check size={17} />}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="settings-model-note" role="status">
                {localModels?.hint || <>No local models found yet. Start Ollama and pull one: <code>ollama pull {DEFAULT_LOCAL_MODEL}</code>.</>}
              </p>
            )}
            {localModels && localModels.models.length > 0 && localModels.hint ? (
              <p className="settings-model-note" role="status">{localModels.hint}</p>
            ) : null}
            {localModels && localModels.models.length > 0 && !selectedModelInstalled ? (
              <p className="settings-model-note" role="status">
                <b>{settings.model}</b> is selected but is not pulled on this machine. Run <code>ollama pull {settings.model}</code> or pick one above.
              </p>
            ) : null}
            <p className="settings-model-note">Switching applies to the next turn or review; no restart is needed. The selected model is warmed when the app opens and right after a switch, so the first turn is not cold. Voice, delivery, and plan requests use the same choice. When you enable your own API key below, it is used instead of this local model.</p>
          </section>
          )}

          <section className="settings-section" id="settings-byok" aria-labelledby="byok-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="byok-settings-title">Your own API key</h2><p>Route model calls through your own OpenAI-compatible endpoint — debate turns, reviews, delivery coaching, voice and practice plans. The key stays in this browser; the API uses it per request and stores nothing.</p></div>
            </div>
            <div className="byok-presets" role="group" aria-label="Choose a provider">
              {(["groq", "openai", "custom"] as ByokProvider[]).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={`byok-preset${byok.provider === preset ? " selected" : ""}`}
                  aria-pressed={byok.provider === preset}
                  onClick={() => choosePreset(preset)}
                >
                  <b>{preset === "groq" ? "Groq" : preset === "openai" ? "OpenAI" : "Custom"}</b>
                  <small>{preset === "groq" ? BYOK_PRESETS.groq.hint : preset === "openai" ? BYOK_PRESETS.openai.hint : "any OpenAI-compatible /chat/completions endpoint"}</small>
                </button>
              ))}
            </div>
            <div className="byok-fields">
              <label className="settings-field settings-field-wide"><span>API key</span><input type="password" autoComplete="off" spellCheck={false} placeholder="gsk_… or sk-…" value={byok.apiKey} onChange={(event) => updateByok({ apiKey: event.target.value })} /></label>
              <label className="settings-field"><span>Base URL</span><input type="text" autoComplete="off" spellCheck={false} placeholder="https://api.groq.com/openai/v1" value={byok.baseUrl} onChange={(event) => updateByok({ baseUrl: event.target.value, provider: "custom" })} /></label>
              <label className="settings-field"><span>Model</span><input type="text" autoComplete="off" spellCheck={false} placeholder="openai/gpt-oss-20b" value={byok.model} onChange={(event) => updateByok({ model: event.target.value, provider: "custom" })} /></label>
            </div>
            <div className="settings-row">
              <div><h3>Use my key for model calls</h3><p>Turns, reviews, delivery coaching, voice and plans go through your endpoint instead of the deployment's.</p></div>
              <label className="settings-switch"><span className="visually-hidden">Use my key for model calls</span><input type="checkbox" checked={byok.enabled} onChange={(event) => updateByok({ enabled: event.target.checked })} /><i aria-hidden="true" /></label>
            </div>
            <div className="byok-foot">
              <button type="button" className="byok-test-button" disabled={byokTest.state === "testing"} onClick={() => void runByokTest()}>{byokTest.state === "testing" ? "Testing…" : "Test connection"}</button>
              <button type="button" className="byok-forget-button" onClick={forgetByok}>Forget key</button>
            </div>
            {byokTest.message ? <p className={`byok-test${byokTest.state === "ok" ? " ok" : byokTest.state === "error" ? " error" : ""}`} role="status">{byokTest.message}</p> : null}
            <p className="settings-model-note">The key is stored only in this browser's local storage and is sent with each AI request; the API validates it per request and never writes it to disk or logs. Clear it with <b>Forget key</b> or by clearing site data. The base URL must allow calls from the API's origin.</p>
          </section>

          <section className="settings-section" id="settings-appearance" aria-labelledby="appearance-title">
            <div className="settings-section-heading">
              <div><h2 id="appearance-title">Appearance</h2><p>Switch between Matchday and the original Verdict experience.</p></div>
            </div>
            <div className="theme-options" role="group" aria-label="Choose appearance">
              {themes.map((theme) => (
                <button className={`theme-option theme-option-${theme.value}${settings.theme === theme.value ? " selected" : ""}`} key={theme.value} type="button" aria-pressed={settings.theme === theme.value} onClick={() => updateSettings({ theme: theme.value })}>
                  <span className="theme-swatch" aria-hidden="true"><i /><i /><i /></span>
                  <span className="theme-option-copy"><b>{theme.title}</b><small>{theme.detail}</small></span>
                  <span className="theme-check" aria-hidden="true">{settings.theme === theme.value && <Check size={17} />}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="settings-section" id="settings-security" aria-labelledby="security-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="security-settings-title">Account security</h2><p>Change the password you sign in with. Your email and saved work stay as they are.</p></div>
            </div>
            <PasswordChange />
          </section>

          <section className="settings-section settings-data-section" id="settings-data" aria-labelledby="data-settings-title">
            <div className="settings-section-heading">
              <div><h2 id="data-settings-title">Your data</h2><p>Download your archive or remove saved work from this account.</p></div>
            </div>
            <div className="settings-data-actions">
              <button className="settings-data-export" type="button" onClick={() => void exportArchive()} disabled={exporting}><Download size={16} />{exporting ? "Building archive CSV" : "Download archive CSV"}</button>
              <button className={`settings-data-danger${dangerConfirm === "practice" ? " armed" : ""}`} type="button" onClick={() => void removePracticeData()} disabled={dataBusy}><Trash2 size={16} />{dangerConfirm === "practice" ? "Tap again to delete practice data" : "Delete all practice data"}</button>
              <button className={`settings-data-danger${dangerConfirm === "account" ? " armed" : ""}`} type="button" onClick={() => void removeAccount()} disabled={dataBusy}><Trash2 size={16} />{dangerConfirm === "account" ? "Tap again to delete my account" : "Delete my account"}</button>
            </div>
            <p className="settings-data-note">Practice data includes saved debates, reviews, delivery reports, plans and your topic bank. Deleting your account also removes the sign-in itself. These actions cannot be undone; download your archive first if you want a copy.</p>
            {dataNotice && <p className="settings-status" role="status">{dataNotice}</p>}
          </section>

          <footer className="settings-footer">
            <div className="settings-footer-copy">
              <p className={notice ? "has-notice" : ""} role="status">
                {notice || (profileSyncFailed
                  ? `${profileFailure || "Your saved profile did not load."} Coach, model and appearance settings can still be saved.`
                  : "Save profile, practice preferences, coach and appearance changes together.")}
              </p>
              {profileSyncFailed && (
                <button className="settings-inline-action" type="button" onClick={retryProfile} disabled={!profileReady || saving}>
                  <RefreshCw size={14} /> Retry profile
                </button>
              )}
            </div>
            <button className="settings-save" type="button" onClick={() => void save()} disabled={saving || !profileReady}>
              {saving || !profileReady ? <LoaderCircle size={16} className="spin" /> : <Check size={16} />}
              {saving ? "Saving" : !profileReady ? "Loading profile" : profileSyncFailed ? "Save app settings" : "Save all settings"}
            </button>
          </footer>
        </div>
      </div>
    </main>
  );
}
